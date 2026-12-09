import type {
  CalendarCacheFile,
  CalendarEventRecord,
  CalendarSnapshot,
  CalendarSourceCache,
  DiscoveredCalendarCollection,
  RemoteCalendarSource
} from "../model/event";
import { toCalendarEventSummary } from "../model/event";
import { expandIcsToEvents } from "../core/occurrences";
import {
  discoverCalDavCollections,
  fetchCalDavEvents,
  type HttpTransport
} from "./dav";
import { fetchIcsFeed } from "./ics-feed";
import type { CalendarSecretStore } from "./secret-store";

export interface CalendarCachePersistence {
  read(): Promise<CalendarCacheFile | undefined>;
  write(cache: CalendarCacheFile): Promise<void>;
}

export interface CalendarSyncServiceOptions {
  getSources(): RemoteCalendarSource[];
  secrets: CalendarSecretStore;
  cache: CalendarCachePersistence;
  transport: HttpTransport;
  /** Minimum interval (ms) between automatic network syncs; defaults to 5 minutes. */
  minSyncIntervalMs?: number;
}

const DEFAULT_PAST_DAYS = 30;
const DEFAULT_FUTURE_DAYS = 90;
const DEFAULT_MIN_SYNC_INTERVAL_MS = 5 * 60_000;

export class CalendarSyncService {
  private cacheData: CalendarCacheFile = { version: 1, sources: {} };
  private cacheLoaded = false;
  private inflightSync?: Promise<CalendarSnapshot>;
  private lastNetworkSyncAt = 0;
  private sourceErrors: Record<string, string> = {};

  constructor(private readonly options: CalendarSyncServiceOptions) {}

  async discover(serverUrl: string, username: string, password: string): Promise<DiscoveredCalendarCollection[]> {
    return discoverCalDavCollections(
      serverUrl,
      { username, password },
      this.options.transport
    );
  }

  /**
   * Returns a `CalendarSnapshot` for `[start, end]`.
   * - Cold start loads immediately from `calendar-cache.json` (0ms perceived delay)
   *   and triggers an incremental network sync if stale or if `forceSync` is true.
   */
  async snapshot(start: Date, end: Date, forceSync = false): Promise<CalendarSnapshot> {
    await this.ensureCacheLoaded();
    const sources = this.enabledRemoteSources();
    if (sources.length === 0) {
      return {
        state: "empty",
        available: true,
        authorized: true,
        events: [],
        detailedEvents: [],
        lastSyncAt: this.lastNetworkSyncAt || undefined
      };
    }

    const minInterval = this.options.minSyncIntervalMs ?? DEFAULT_MIN_SYNC_INTERVAL_MS;
    const isStale = forceSync || (Date.now() - this.lastNetworkSyncAt) >= minInterval;
    if (isStale) {
      await this.syncAllSources();
    }

    return this.buildSnapshotFromCache(start, end);
  }

  /** Reads directly from in-memory/disk cache without any network I/O. */
  async cachedSnapshot(start: Date, end: Date): Promise<CalendarSnapshot> {
    await this.ensureCacheLoaded();
    return this.buildSnapshotFromCache(start, end);
  }

  async syncNow(start?: Date, end?: Date): Promise<CalendarSnapshot> {
    await this.ensureCacheLoaded();
    await this.syncAllSources();
    const range = defaultDisplayWindow(start, end);
    return this.buildSnapshotFromCache(range.start, range.end);
  }

  async removeSourceCache(sourceId: string): Promise<void> {
    await this.ensureCacheLoaded();
    if (this.cacheData.sources[sourceId]) {
      delete this.cacheData.sources[sourceId];
      await this.persistCache();
    }
    delete this.sourceErrors[sourceId];
  }

  private enabledRemoteSources(): RemoteCalendarSource[] {
    return this.options.getSources().filter((source) => source.enabled && source.kind !== "local");
  }

  private async ensureCacheLoaded(): Promise<void> {
    if (this.cacheLoaded) return;
    this.cacheLoaded = true;
    try {
      const loaded = await this.options.cache.read();
      if (loaded && loaded.version === 1 && loaded.sources) {
        this.cacheData = loaded;
        const timestamps = Object.values(loaded.sources).map((s) => s.lastSyncAt || 0);
        if (timestamps.length) this.lastNetworkSyncAt = Math.max(...timestamps);
      }
    } catch (error) {
      console.warn("Asterism: ignored unreadable calendar cache", error);
    }
  }

  private async persistCache(): Promise<void> {
    try {
      await this.options.cache.write(this.cacheData);
    } catch (error) {
      console.warn("Asterism: failed to write calendar cache", error);
    }
  }

  private syncAllSources(): Promise<CalendarSnapshot> {
    if (this.inflightSync) return this.inflightSync;
    const run = this.doSyncAllSources().finally(() => {
      if (this.inflightSync === run) this.inflightSync = undefined;
    });
    this.inflightSync = run;
    return run;
  }

  private async doSyncAllSources(): Promise<CalendarSnapshot> {
    const sources = this.enabledRemoteSources();
    const nextErrors: Record<string, string> = {};
    const transport = this.options.transport;

    for (const source of sources) {
      try {
        if (source.kind === "ics") {
          await this.syncIcsSource(source, transport);
        } else {
          await this.syncCalDavSource(source, transport);
        }
      } catch (error) {
        nextErrors[source.id] = error instanceof Error ? error.message : String(error);
      }
    }

    this.sourceErrors = nextErrors;
    this.lastNetworkSyncAt = Date.now();
    await this.persistCache();
    const range = defaultDisplayWindow();
    return this.buildSnapshotFromCache(range.start, range.end);
  }

  private async syncIcsSource(source: RemoteCalendarSource, transport: HttpTransport): Promise<void> {
    const url = (source.collectionUrl || source.serverUrl).trim();
    if (!url) throw new Error(`日历“${source.name}”缺少 ICS 订阅链接。`);
    const existing = this.cacheData.sources[source.id];
    const result = await fetchIcsFeed({
      url,
      etag: existing?.feedEtag,
      transport
    });

    if (result.status === "not-modified" && existing) {
      existing.lastSyncAt = Date.now();
      return;
    }

    this.cacheData.sources[source.id] = {
      sourceId: source.id,
      lastSyncAt: Date.now(),
      feedEtag: result.etag,
      resources: result.rawIcs
        ? {
            feed: {
              href: url,
              etag: result.etag ?? "",
              rawIcs: result.rawIcs
            }
          }
        : {}
    };
  }

  private async syncCalDavSource(source: RemoteCalendarSource, transport: HttpTransport): Promise<void> {
    const collectionUrl = (source.collectionUrl || source.serverUrl).trim();
    if (!collectionUrl) throw new Error(`日历“${source.name}”缺少集合 URL。`);
    const password = await this.options.secrets.getPassword(source.id);
    const existing: CalendarSourceCache = this.cacheData.sources[source.id] ?? {
      sourceId: source.id,
      lastSyncAt: 0,
      resources: {}
    };

    const cachedEtags: Record<string, string> = {};
    for (const [href, entry] of Object.entries(existing.resources)) {
      cachedEtags[href] = entry.etag;
    }

    const now = new Date();
    const pastDays = source.syncPastDays ?? DEFAULT_PAST_DAYS;
    const futureDays = source.syncFutureDays ?? DEFAULT_FUTURE_DAYS;
    const start = new Date(now.getTime() - pastDays * 86_400_000);
    const end = new Date(now.getTime() + futureDays * 86_400_000);

    const result = await fetchCalDavEvents({
      collectionUrl,
      creds: { username: source.username, password },
      start,
      end,
      cachedEtags,
      transport
    });

    const nextResources: CalendarSourceCache["resources"] = {};
    // Keep only resources currently returned by the server within the window
    for (const ref of result.refs) {
      const newlyFetched = result.fetched[ref.href];
      if (newlyFetched) {
        nextResources[ref.href] = newlyFetched;
      } else if (existing.resources[ref.href]) {
        nextResources[ref.href] = existing.resources[ref.href];
      }
    }

    this.cacheData.sources[source.id] = {
      sourceId: source.id,
      lastSyncAt: Date.now(),
      resources: nextResources
    };
  }

  private buildSnapshotFromCache(start: Date, end: Date): CalendarSnapshot {
    const sources = this.enabledRemoteSources();
    const detailed: CalendarEventRecord[] = [];

    for (const source of sources) {
      const cached = this.cacheData.sources[source.id];
      if (!cached) continue;
      for (const resource of Object.values(cached.resources)) {
        try {
          const expanded = expandIcsToEvents(resource.rawIcs, {
            source,
            rangeStart: start,
            rangeEnd: end,
            etag: resource.etag,
            href: resource.href
          });
          detailed.push(...expanded);
        } catch {
          // Ignore malformed individual cached ICS resource
        }
      }
    }

    detailed.sort((a, b) =>
      a.date.localeCompare(b.date)
      || (a.allDay === b.allDay ? 0 : a.allDay ? -1 : 1)
      || (a.startTime ?? "24:00").localeCompare(b.startTime ?? "24:00")
      || a.title.localeCompare(b.title, "zh-CN")
    );

    const errorMessages = Object.entries(this.sourceErrors).map(([id, msg]) => {
      const name = sources.find((s) => s.id === id)?.name ?? id;
      return `${name}：${msg}`;
    });
    const hasErrors = errorMessages.length > 0;

    return {
      state: sources.length === 0 ? "empty" : hasErrors && detailed.length === 0 ? "error" : "ready",
      available: true,
      authorized: true,
      events: detailed.map(toCalendarEventSummary),
      detailedEvents: detailed,
      lastSyncAt: this.lastNetworkSyncAt || undefined,
      error: hasErrors ? errorMessages.join("；") : undefined,
      sourceErrors: hasErrors ? { ...this.sourceErrors } : undefined
    };
  }
}

function defaultDisplayWindow(start?: Date, end?: Date): { start: Date; end: Date } {
  const now = new Date();
  return {
    start: start ?? new Date(now.getFullYear(), now.getMonth() - 2, 1),
    end: end ?? new Date(now.getFullYear(), now.getMonth() + 4, 0, 23, 59, 59, 999)
  };
}
