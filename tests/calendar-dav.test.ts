import { describe, expect, it } from "vitest";
import {
  CalendarSyncService,
  MemoryCalendarSecretStore,
  discoverCalDavCollections,
  fetchCalDavEvents,
  splitTimeRange,
  type CalendarCacheFile,
  type HttpRequestOptions,
  type HttpResponse,
  type HttpTransport,
  type RemoteCalendarSource
} from "../src/calendar";

const FEISHU_ICS_CST = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Lark//Feishu CalDAV//EN",
  "BEGIN:VEVENT",
  "UID:feishu-evt-001@feishu.cn",
  "DTSTART;TZID=China Standard Time:20261210T093000",
  "DTEND;TZID=China Standard Time:20261210T103000",
  "SUMMARY:热控方案评审会",
  "LOCATION:飞书视频会议",
  "DESCRIPTION:讨论卫星热控边界条件",
  "END:VEVENT",
  "END:VCALENDAR"
].join("\r\n");

describe("CalDAV protocol & Mock Feishu Server", () => {
  it("handles Feishu GET 403 by using RFC 4791 calendar-multiget 207 and maps China Standard Time", async () => {
    const calls: Array<{ method: string; url: string; body?: string }> = [];

    const mockFeishuTransport: HttpTransport = async (req: HttpRequestOptions): Promise<HttpResponse> => {
      calls.push({ method: req.method, url: req.url, body: req.body });

      // Simulate Feishu blocking direct single-file GET *.ics with 403 Forbidden
      if (req.method === "GET") {
        return { status: 403, headers: {}, text: "Forbidden" };
      }

      // Level 1: calendar-query REPORT returns only href + getetag (no inline calendar-data)
      if (req.method === "REPORT" && req.body?.includes("calendar-query")) {
        return {
          status: 207,
          headers: { "content-type": "application/xml" },
          text: `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:response>
    <D:href>/dav/feishu/primary/evt-001.ics</D:href>
    <D:propstat>
      <D:prop>
        <D:getetag>"etag-feishu-1"</D:getetag>
      </D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
</D:multistatus>`
        };
      }

      // Level 2: calendar-multiget REPORT returns 207 Multi-Status with calendar-data
      if (req.method === "REPORT" && req.body?.includes("calendar-multiget")) {
        return {
          status: 207,
          headers: { "content-type": "application/xml" },
          text: `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/dav/feishu/primary/evt-001.ics</d:href>
    <d:propstat>
      <d:prop>
        <d:getetag>"etag-feishu-1"</d:getetag>
        <cal:calendar-data>${FEISHU_ICS_CST}</cal:calendar-data>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`
        };
      }

      return { status: 404, headers: {}, text: "Not Found" };
    };

    const source: RemoteCalendarSource = {
      id: "feishu-1",
      name: "飞书日历",
      kind: "caldav",
      serverUrl: "https://caldav.feishu.cn",
      collectionUrl: "https://caldav.feishu.cn/dav/feishu/primary/",
      username: "user@example.com",
      color: "#0D9488",
      readOnly: true,
      enabled: true
    };

    const secrets = new MemoryCalendarSecretStore();
    await secrets.setPassword(source.id, "feishu-app-password");

    let persistedCache: CalendarCacheFile | undefined;
    const service = new CalendarSyncService({
      getSources: () => [source],
      secrets,
      cache: {
        read: async () => persistedCache,
        write: async (cache) => {
          persistedCache = structuredClone(cache);
        }
      },
      transport: mockFeishuTransport,
      minSyncIntervalMs: 0
    });

    const snapshot = await service.snapshot(new Date("2026-12-01T00:00:00Z"), new Date("2026-12-31T23:59:59Z"), true);

    expect(snapshot.state).toBe("ready");
    expect(snapshot.detailedEvents).toHaveLength(1);
    const evt = snapshot.detailedEvents[0];
    expect(evt.title).toBe("热控方案评审会");
    expect(evt.externalUid).toBe("feishu-evt-001@feishu.cn");
    expect(evt.date).toBe("2026-12-10");
    // Verify China Standard Time was mapped to Asia/Shanghai (UTC+8 => 01:30Z), not UTC 09:30Z
    expect(evt.startIso).toBe("2026-12-10T01:30:00.000Z");
    expect(evt.endIso).toBe("2026-12-10T02:30:00.000Z");
    // Verify zero GET requests were attempted (multiget succeeded)
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(0);
    expect(calls.some((c) => c.method === "REPORT" && c.body?.includes("calendar-multiget"))).toBe(true);

    // Second sync with unchanged ETag should skip multiget completely (cache hit)
    const callCountBeforeSecondSync = calls.length;
    const secondSnapshot = await service.snapshot(new Date("2026-12-01T00:00:00Z"), new Date("2026-12-31T23:59:59Z"), true);
    expect(secondSnapshot.detailedEvents).toHaveLength(1);
    const secondSyncCalls = calls.slice(callCountBeforeSecondSync);
    expect(secondSyncCalls.some((c) => c.body?.includes("calendar-multiget"))).toBe(false);
  });

  it("falls back to single-file GET only when calendar-multiget returns 405 or 501", async () => {
    const calls: string[] = [];
    const transport: HttpTransport = async (req): Promise<HttpResponse> => {
      calls.push(req.method);
      if (req.method === "REPORT" && req.body?.includes("calendar-query")) {
        return {
          status: 207,
          headers: {},
          text: `<d:multistatus xmlns:d="DAV:">
            <d:response>
              <d:href>/cal/item1.ics</d:href>
              <d:propstat><d:prop><d:getetag>"e1"</d:getetag></d:prop></d:propstat>
            </d:response>
          </d:multistatus>`
        };
      }
      if (req.method === "REPORT" && req.body?.includes("calendar-multiget")) {
        return { status: 405, headers: {}, text: "Method Not Allowed" };
      }
      if (req.method === "GET" && req.url.endsWith("/cal/item1.ics")) {
        return { status: 200, headers: { etag: '"e1"' }, text: FEISHU_ICS_CST };
      }
      return { status: 404, headers: {}, text: "" };
    };

    const result = await fetchCalDavEvents({
      collectionUrl: "https://dav.internal.local/cal/",
      creds: { username: "u", password: "p" },
      start: new Date("2026-12-01T00:00:00Z"),
      end: new Date("2026-12-31T23:59:59Z"),
      transport
    });

    expect(result.strategy).toBe("get-fallback");
    expect(Object.keys(result.fetched)).toEqual(["/cal/item1.ics"]);
    expect(calls).toEqual(["REPORT", "REPORT", "GET"]);
  });

  it("performs 3-step auto-discovery with 301 redirect and detects readOnly privilege", async () => {
    const transport: HttpTransport = async (req): Promise<HttpResponse> => {
      if (req.url === "https://caldav.icloud.com/.well-known/caldav") {
        return {
          status: 301,
          headers: { location: "https://p42-caldav.icloud.com/" },
          text: ""
        };
      }
      if (req.url === "https://p42-caldav.icloud.com/" && req.body?.includes("current-user-principal")) {
        return {
          status: 207,
          headers: {},
          text: `<multistatus xmlns="DAV:">
            <response><propstat><prop><current-user-principal><href>/12345/principal/</href></current-user-principal></prop></propstat></response>
          </multistatus>`
        };
      }
      if (req.url === "https://p42-caldav.icloud.com/12345/principal/" && req.body?.includes("calendar-home-set")) {
        return {
          status: 207,
          headers: {},
          text: `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
            <d:response><d:propstat><d:prop><c:calendar-home-set><d:href>/12345/calendars/</d:href></c:calendar-home-set></d:prop></d:propstat></d:response>
          </d:multistatus>`
        };
      }
      if (req.url === "https://p42-caldav.icloud.com/12345/calendars/" && req.headers?.Depth === "1") {
        return {
          status: 207,
          headers: {},
          text: `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/">
            <d:response>
              <d:href>/12345/calendars/work/</d:href>
              <d:propstat><d:prop>
                <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
                <d:displayname>工作日程</d:displayname>
                <a:calendar-color>#2563EBFF</a:calendar-color>
                <d:current-user-privilege-set><d:privilege><d:read/></d:privilege><d:privilege><d:write/></d:privilege></d:current-user-privilege-set>
              </d:prop></d:propstat>
            </d:response>
            <d:response>
              <d:href>/12345/calendars/feishu-ro/</d:href>
              <d:propstat><d:prop>
                <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
                <d:displayname>飞书只读</d:displayname>
                <d:current-user-privilege-set><d:privilege><d:read/></d:privilege></d:current-user-privilege-set>
              </d:prop></d:propstat>
            </d:response>
          </d:multistatus>`
        };
      }
      return { status: 404, headers: {}, text: "" };
    };

    const collections = await discoverCalDavCollections(
      "https://caldav.icloud.com",
      { username: "apple@example.com", password: "app-specific-password" },
      transport
    );

    expect(collections).toHaveLength(2);
    expect(collections[0]).toEqual({
      name: "工作日程",
      collectionUrl: "https://p42-caldav.icloud.com/12345/calendars/work/",
      color: "#2563EB",
      readOnly: false
    });
    expect(collections[1]).toEqual({
      name: "飞书只读",
      collectionUrl: "https://p42-caldav.icloud.com/12345/calendars/feishu-ro/",
      color: undefined,
      readOnly: true
    });
  });

  it("chunks windows longer than 90 days into <= 90-day slices", () => {
    const chunks = splitTimeRange(new Date("2026-01-01T00:00:00Z"), new Date("2026-10-01T00:00:00Z"), 90);
    expect(chunks.length).toBeGreaterThanOrEqual(4);
    for (const chunk of chunks) {
      const days = (chunk.end.getTime() - chunk.start.getTime()) / 86_400_000;
      expect(days).toBeLessThanOrEqual(90);
    }
  });
});
