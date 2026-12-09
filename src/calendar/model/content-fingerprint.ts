import type { CalendarEventRecord } from "./event";

/**
 * Computes a deterministic, lightweight fingerprint for a calendar event or ICS payload.
 * Used for deduplication and change detection without relying on Node's crypto module
 * (keeping the plugin 100% mobile-compatible).
 */
export function fnv1aHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function eventContentFingerprint(
  event: Pick<CalendarEventRecord, "uid" | "date" | "startTime" | "endTime" | "title" | "location" | "allDay">
): string {
  const normalized = [
    event.uid.trim().toLowerCase(),
    event.date,
    event.allDay ? "all-day" : `${event.startTime ?? ""}-${event.endTime ?? ""}`,
    event.title.trim().toLocaleLowerCase("zh-CN"),
    (event.location ?? "").trim().toLocaleLowerCase("zh-CN")
  ].join("|");
  return fnv1aHash(normalized);
}

export function normalizeExternalUid(uid: string | undefined): string {
  return (uid ?? "").trim().toLowerCase();
}
