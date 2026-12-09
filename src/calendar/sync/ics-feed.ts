import type { HttpTransport } from "./dav";

export interface IcsFeedResult {
  status: "updated" | "not-modified";
  etag?: string;
  rawIcs?: string;
}

export function normalizeIcsFeedUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) throw new Error("请输入 ICS 订阅链接。");
  if (/^webcal:\/\//i.test(trimmed)) return trimmed.replace(/^webcal:\/\//i, "https://");
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

/**
 * Fetches a read-only ICS subscription feed via injected HttpTransport (`requestUrl` in Obsidian)
 * with optional ETag caching.
 */
export async function fetchIcsFeed(options: {
  url: string;
  etag?: string;
  transport: HttpTransport;
}): Promise<IcsFeedResult> {
  const transport = options.transport;
  const normalizedUrl = normalizeIcsFeedUrl(options.url);
  const headers: Record<string, string> = {
    Accept: "text/calendar, text/plain, */*"
  };
  if (options.etag) {
    headers["If-None-Match"] = options.etag;
  }

  const response = await transport({
    url: normalizedUrl,
    method: "GET",
    headers,
    throw: false
  });

  if (response.status === 304) {
    return { status: "not-modified", etag: options.etag };
  }
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`ICS 订阅拉取失败（HTTP ${response.status}）。`);
  }
  if (!response.text.includes("BEGIN:VCALENDAR")) {
    throw new Error("订阅链接返回的内容不是有效的 ICS 日历格式。");
  }

  return {
    status: "updated",
    etag: response.headers.etag?.trim(),
    rawIcs: response.text
  };
}
