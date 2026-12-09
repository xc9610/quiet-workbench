import type { DiscoveredCalendarCollection } from "../model/event";

export interface HttpRequestOptions {
  url: string;
  method: string;
  headers?: Record<string, string>;
  body?: string;
  throw?: boolean;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
}

export type HttpTransport = (request: HttpRequestOptions) => Promise<HttpResponse>;

export interface DavCredentials {
  username: string;
  password: string;
}

export interface DavResourceRef {
  href: string;
  etag: string;
  calendarData?: string;
}

export interface DavSyncWindowResult {
  /** All resources currently present in the requested time range on the server. */
  refs: DavResourceRef[];
  /** Newly fetched or updated raw ICS payloads keyed by normalized href. */
  fetched: Record<string, { href: string; etag: string; rawIcs: string }>;
  /** Strategy actually used for fetching payloads ("inline" | "multiget" | "get-fallback" | "cache-hit"). */
  strategy: "inline" | "multiget" | "get-fallback" | "cache-hit";
}

const MULTIGET_BATCH_SIZE = 50;
const CHUNK_DAYS = 90;
const MAX_REDIRECTS = 5;

function requireTransport(transport?: HttpTransport): HttpTransport {
  if (!transport) {
    throw new Error("未配置 HTTP 传输层（请传入 obsidianHttpTransport 或自定义 HttpTransport）。");
  }
  return transport;
}

export function buildBasicAuthHeader(creds: DavCredentials): Record<string, string> {
  if (!creds.username && !creds.password) return {};
  const raw = `${creds.username}:${creds.password}`;
  const encoded = encodeBase64Utf8(raw);
  return { Authorization: `Basic ${encoded}` };
}

function encodeBase64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Executes a CalDAV request while following 301/302/307/308 redirects (critical for iCloud
 * regional partitions and `.well-known/caldav` discovery).
 */
export async function davRequest(
  transport: HttpTransport,
  options: HttpRequestOptions,
  creds: DavCredentials
): Promise<{ response: HttpResponse; finalUrl: string }> {
  let currentUrl = options.url;
  const authHeaders = buildBasicAuthHeader(creds);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await transport({
      url: currentUrl,
      method: options.method,
      headers: {
        ...authHeaders,
        ...options.headers
      },
      body: options.body,
      throw: false
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.location;
      if (location) {
        currentUrl = resolveHref(currentUrl, location);
        continue;
      }
    }
    return { response, finalUrl: currentUrl };
  }
  throw new Error(`CalDAV 重定向次数过多：${options.url}`);
}

export function resolveHref(baseUrl: string, href: string): string {
  try {
    return new URL(href, baseUrl).toString();
  } catch {
    return href;
  }
}

/**
 * Three-step RFC 6764 / RFC 4791 CalDAV auto-discovery:
 * 1. `/.well-known/caldav` (following 301/302 redirects)
 * 2. `PROPFIND current-user-principal`
 * 3. `PROPFIND calendar-home-set` -> `Depth: 1 PROPFIND` enumerating collections
 */
export async function discoverCalDavCollections(
  serverUrl: string,
  creds: DavCredentials,
  transport?: HttpTransport
): Promise<DiscoveredCalendarCollection[]> {
  const activeTransport = requireTransport(transport);
  const normalizedBase = normalizeServerUrl(serverUrl);
  const wellKnownUrl = new URL("/.well-known/caldav", normalizedBase).toString();

  // Step 1: Probe /.well-known/caldav (or fall back to provided serverUrl)
  const principalBody = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:current-user-principal/>
  </d:prop>
</d:propfind>`;

  let entryUrl: string;
  let principalXml: string;

  const wkAttempt = await davRequest(
    activeTransport,
    {
      url: wellKnownUrl,
      method: "PROPFIND",
      headers: { Depth: "0", "Content-Type": "application/xml; charset=utf-8" },
      body: principalBody
    },
    creds
  );

  if (wkAttempt.response.status === 207) {
    entryUrl = wkAttempt.finalUrl;
    principalXml = wkAttempt.response.text;
  } else if (wkAttempt.response.status === 401 || wkAttempt.response.status === 403) {
    throw new Error(`CalDAV 认证失败（HTTP ${wkAttempt.response.status}），请检查账号与专用密码。`);
  } else {
    const directAttempt = await davRequest(
      activeTransport,
      {
        url: normalizedBase,
        method: "PROPFIND",
        headers: { Depth: "0", "Content-Type": "application/xml; charset=utf-8" },
        body: principalBody
      },
      creds
    );
    if (directAttempt.response.status === 401 || directAttempt.response.status === 403) {
      throw new Error(`CalDAV 认证失败（HTTP ${directAttempt.response.status}），请检查账号与专用密码。`);
    }
    if (directAttempt.response.status !== 207) {
      throw new Error(`无法发现 CalDAV 服务（HTTP ${directAttempt.response.status}）。若服务器禁用了自动发现，请直接填写集合 URL。`);
    }
    entryUrl = directAttempt.finalUrl;
    principalXml = directAttempt.response.text;
  }

  // Step 2: current-user-principal -> calendar-home-set
  const principalHref = extractNestedHref(principalXml, "current-user-principal");
  const principalUrl = principalHref ? resolveHref(entryUrl, principalHref) : entryUrl;

  const homeSetBody = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <c:calendar-home-set/>
  </d:prop>
</d:propfind>`;

  const homeAttempt = await davRequest(
    activeTransport,
    {
      url: principalUrl,
      method: "PROPFIND",
      headers: { Depth: "0", "Content-Type": "application/xml; charset=utf-8" },
      body: homeSetBody
    },
    creds
  );

  if (homeAttempt.response.status !== 207) {
    throw new Error(`获取 calendar-home-set 失败（HTTP ${homeAttempt.response.status}）。`);
  }

  const homeHref = extractNestedHref(homeAttempt.response.text, "calendar-home-set");
  const homeUrl = homeHref ? resolveHref(homeAttempt.finalUrl, homeHref) : homeAttempt.finalUrl;

  // Step 3: Depth: 1 PROPFIND to enumerate calendar collections
  const listBody = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/">
  <d:prop>
    <d:resourcetype/>
    <d:displayname/>
    <a:calendar-color/>
    <d:current-user-privilege-set/>
    <c:supported-calendar-component-set/>
  </d:prop>
</d:propfind>`;

  const listAttempt = await davRequest(
    activeTransport,
    {
      url: homeUrl,
      method: "PROPFIND",
      headers: { Depth: "1", "Content-Type": "application/xml; charset=utf-8" },
      body: listBody
    },
    creds
  );

  if (listAttempt.response.status !== 207) {
    throw new Error(`枚举日历集合失败（HTTP ${listAttempt.response.status}）。`);
  }

  return parseCalendarCollections(listAttempt.response.text, listAttempt.finalUrl);
}

/**
 * Three-tier adaptive CalDAV fetch pipeline:
 * - Splits ranges > 90 days into 90-day chunks
 * - Level 1: `calendar-query REPORT` requesting `getetag` + `calendar-data`
 * - Level 2: `calendar-multiget REPORT` (RFC 4791 §7.9) in batches of <= 50 hrefs
 * - Level 3: Single-file `GET` fallback ONLY when `multiget` returns 400 / 405 / 501
 */
export async function fetchCalDavEvents(options: {
  collectionUrl: string;
  creds: DavCredentials;
  start: Date;
  end: Date;
  cachedEtags?: Record<string, string>;
  transport?: HttpTransport;
}): Promise<DavSyncWindowResult> {
  const transport = requireTransport(options.transport);
  const cachedEtags = options.cachedEtags ?? {};
  const chunks = splitTimeRange(options.start, options.end, CHUNK_DAYS);

  const allRefs = new Map<string, DavResourceRef>();
  const fetched: Record<string, { href: string; etag: string; rawIcs: string }> = {};
  let usedStrategy: DavSyncWindowResult["strategy"] = "cache-hit";

  for (const chunk of chunks) {
    const queryBody = buildCalendarQueryXml(chunk.start, chunk.end);
    const { response, finalUrl } = await davRequest(
      transport,
      {
        url: options.collectionUrl,
        method: "REPORT",
        headers: {
          Depth: "1",
          "Content-Type": "application/xml; charset=utf-8"
        },
        body: queryBody
      },
      options.creds
    );

    if (response.status === 401 || response.status === 403) {
      throw new Error(`CalDAV 访问被拒绝（HTTP ${response.status}），请检查凭据或集合权限。`);
    }
    if (response.status !== 207 && (response.status < 200 || response.status >= 300)) {
      throw new Error(`CalDAV calendar-query 失败（HTTP ${response.status}）。`);
    }

    const parsed = parseMultiStatusResources(response.text, finalUrl);
    for (const item of parsed) {
      if (!item.href) continue;
      allRefs.set(item.href, item);
      if (item.calendarData) {
        fetched[item.href] = {
          href: item.href,
          etag: item.etag,
          rawIcs: item.calendarData
        };
        if (usedStrategy === "cache-hit") usedStrategy = "inline";
      }
    }
  }

  // Determine hrefs that were NOT returned inline and either are new or have a changed ETag
  const missingHrefs: DavResourceRef[] = [];
  for (const ref of allRefs.values()) {
    if (fetched[ref.href]) continue;
    const prevEtag = cachedEtags[ref.href];
    if (prevEtag && ref.etag && prevEtag === ref.etag) {
      continue; // Unchanged — serve from local cache!
    }
    missingHrefs.push(ref);
  }

  if (missingHrefs.length === 0) {
    return {
      refs: [...allRefs.values()],
      fetched,
      strategy: usedStrategy
    };
  }

  // Level 2: RFC 4791 §7.9 calendar-multiget REPORT in batches <= 50
  let multigetUnsupported = false;
  for (let i = 0; i < missingHrefs.length; i += MULTIGET_BATCH_SIZE) {
    const batch = missingHrefs.slice(i, i + MULTIGET_BATCH_SIZE);
    const multigetXml = buildCalendarMultigetXml(batch.map((item) => item.href));
    const { response, finalUrl } = await davRequest(
      transport,
      {
        url: options.collectionUrl,
        method: "REPORT",
        headers: {
          Depth: "1",
          "Content-Type": "application/xml; charset=utf-8"
        },
        body: multigetXml
      },
      options.creds
    );

    if (response.status === 400 || response.status === 405 || response.status === 501) {
      multigetUnsupported = true;
      break;
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error(`CalDAV calendar-multiget 权限不足（HTTP ${response.status}）。`);
    }
    if (response.status !== 207 && (response.status < 200 || response.status >= 300)) {
      throw new Error(`CalDAV calendar-multiget 失败（HTTP ${response.status}）。`);
    }

    usedStrategy = "multiget";
    const batchResources = parseMultiStatusResources(response.text, finalUrl);
    for (const item of batchResources) {
      if (item.calendarData) {
        const ref = allRefs.get(item.href);
        fetched[item.href] = {
          href: item.href,
          etag: item.etag || ref?.etag || "",
          rawIcs: item.calendarData
        };
      }
    }
  }

  // Level 3: Single-file GET fallback ONLY when server explicitly does not support multiget (400/405/501)
  if (multigetUnsupported) {
    usedStrategy = "get-fallback";
    for (const ref of missingHrefs) {
      if (fetched[ref.href]) continue;
      const targetUrl = resolveHref(options.collectionUrl, ref.href);
      const { response } = await davRequest(
        transport,
        {
          url: targetUrl,
          method: "GET",
          headers: { Accept: "text/calendar, */*" }
        },
        options.creds
      );
      if (response.status >= 200 && response.status < 300 && response.text.includes("BEGIN:VCALENDAR")) {
        fetched[ref.href] = {
          href: ref.href,
          etag: cleanEtag(response.headers.etag) || ref.etag,
          rawIcs: response.text
        };
      }
    }
  }

  return {
    refs: [...allRefs.values()],
    fetched,
    strategy: usedStrategy
  };
}

export function splitTimeRange(start: Date, end: Date, chunkDays = CHUNK_DAYS): Array<{ start: Date; end: Date }> {
  const chunks: Array<{ start: Date; end: Date }> = [];
  const stepMs = Math.max(1, chunkDays) * 86_400_000;
  let cursor = start.getTime();
  const limit = end.getTime();
  while (cursor < limit) {
    const next = Math.min(limit, cursor + stepMs);
    chunks.push({ start: new Date(cursor), end: new Date(next) });
    cursor = next;
  }
  return chunks.length ? chunks : [{ start, end }];
}

function formatCalDavUtc(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  return `${y}${m}${d}T${hh}${mm}${ss}Z`;
}

function buildCalendarQueryXml(start: Date, end: Date): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:getetag/>
    <c:calendar-data/>
  </d:prop>
  <c:filter>
    <c:comp-filter name="VCALENDAR">
      <c:comp-filter name="VEVENT">
        <c:time-range start="${formatCalDavUtc(start)}" end="${formatCalDavUtc(end)}"/>
      </c:comp-filter>
    </c:comp-filter>
  </c:filter>
</c:calendar-query>`;
}

function buildCalendarMultigetXml(hrefs: string[]): string {
  const hrefLines = hrefs
    .map((href) => `  <d:href>${escapeXml(href)}</d:href>`)
    .join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:getetag/>
    <c:calendar-data/>
  </d:prop>
${hrefLines}
</c:calendar-multiget>`;
}

function normalizeServerUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) throw new Error("请输入 CalDAV 服务器地址。");
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function decodeXmlText(value: string): string {
  const cdataStripped = value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  return cdataStripped
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function cleanEtag(value: string | undefined): string {
  return (value ?? "").trim().replace(/^W\//i, "").replace(/^"|"$/g, "");
}

// ---------------------------------------------------------------------------
// Namespace-prefix-agnostic XML extraction (matches strictly by localName)
// Works identically in Browser (Obsidian Desktop/Mobile) and Node (Vitest).
// ---------------------------------------------------------------------------

/** Extracts all top-level `<*:response>...</*:response>` blocks from a 207 Multi-Status XML. */
function extractResponseBlocks(xml: string): string[] {
  const blocks: string[] = [];
  const regex = /<(?:[a-zA-Z0-9_-]+:)?response(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?response>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    blocks.push(match[1]);
  }
  return blocks;
}

/** Extracts the inner text of the first element matching `localName` (any namespace prefix). */
function extractElementInner(xml: string, localName: string): string | undefined {
  const regex = new RegExp(
    `<(?:[a-zA-Z0-9_-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${localName}>`,
    "i"
  );
  const match = regex.exec(xml);
  return match ? match[1] : undefined;
}

/** Checks whether an element with `localName` (self-closing or paired) exists inside `xml`. */
function hasLocalElement(xml: string, localName: string): boolean {
  const regex = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${localName}(?:\\s[^>]*)?\\/?>`, "i");
  return regex.test(xml);
}

function extractNestedHref(xml: string, parentLocalName: string): string | undefined {
  const parentInner = extractElementInner(xml, parentLocalName);
  if (!parentInner) return undefined;
  const href = extractElementInner(parentInner, "href");
  return href ? decodeXmlText(href).trim() : undefined;
}

export function parseMultiStatusResources(xml: string, baseUrl: string): DavResourceRef[] {
  const blocks = extractResponseBlocks(xml);
  const results: DavResourceRef[] = [];
  for (const block of blocks) {
    const rawHref = extractElementInner(block, "href");
    if (!rawHref) continue;
    const hrefText = decodeXmlText(rawHref).trim();
    // Skip the collection root itself when it has no calendar-data and no etag
    const rawEtag = extractElementInner(block, "getetag");
    const rawCalData = extractElementInner(block, "calendar-data");
    const etag = cleanEtag(rawEtag ? decodeXmlText(rawEtag) : "");
    const calendarData = rawCalData ? decodeXmlText(rawCalData).trim() : undefined;
    if (!etag && !calendarData) continue;

    // Normalize href path (keep path portion if same origin so multiget hrefs match server expectations)
    const normalizedHref = normalizeDavHref(hrefText, baseUrl);
    results.push({
      href: normalizedHref,
      etag,
      calendarData: calendarData && calendarData.includes("BEGIN:VCALENDAR") ? calendarData : undefined
    });
  }
  return results;
}

function normalizeDavHref(href: string, baseUrl: string): string {
  try {
    const base = new URL(baseUrl);
    const resolved = new URL(href, base);
    if (resolved.origin === base.origin) {
      return resolved.pathname + resolved.search;
    }
    return resolved.toString();
  } catch {
    return href;
  }
}

export function parseCalendarCollections(xml: string, homeUrl: string): DiscoveredCalendarCollection[] {
  const blocks = extractResponseBlocks(xml);
  const collections: DiscoveredCalendarCollection[] = [];

  for (const block of blocks) {
    const resourceType = extractElementInner(block, "resourcetype") ?? "";
    if (!hasLocalElement(resourceType, "calendar")) continue;

    // Exclude VTODO-only / VJOURNAL-only collections if supported-calendar-component-set is present
    const compSet = extractElementInner(block, "supported-calendar-component-set");
    if (compSet && !/name\s*=\s*["']VEVENT["']/i.test(compSet)) continue;

    const rawHref = extractElementInner(block, "href");
    if (!rawHref) continue;
    const href = decodeXmlText(rawHref).trim();
    const collectionUrl = resolveHref(homeUrl, href);

    const rawName = extractElementInner(block, "displayname");
    const name = (rawName ? decodeXmlText(rawName).trim() : "") || fallbackNameFromUrl(collectionUrl);

    const rawColor = extractElementInner(block, "calendar-color");
    const color = rawColor ? normalizeCalendarColor(decodeXmlText(rawColor).trim()) : undefined;

    const privSet = extractElementInner(block, "current-user-privilege-set");
    // If privilege-set is present and lacks DAV:write / DAV:write-content / DAV:all -> readOnly = true
    const readOnly = privSet
      ? !(hasLocalElement(privSet, "write") || hasLocalElement(privSet, "write-content") || hasLocalElement(privSet, "all"))
      : false;

    collections.push({ name, collectionUrl, color, readOnly });
  }
  return collections;
}

function fallbackNameFromUrl(url: string): string {
  const parts = url.replace(/\/+$/u, "").split("/").filter(Boolean);
  const last = parts[parts.length - 1] ?? "日历";
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

function normalizeCalendarColor(value: string): string | undefined {
  const hex = value.match(/^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/);
  if (hex) return `#${hex[1].toUpperCase()}`;
  return undefined;
}
