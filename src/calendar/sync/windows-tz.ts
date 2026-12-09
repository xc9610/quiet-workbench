/**
 * Windows TZID and common non-IANA timezone aliases mapped to canonical IANA identifiers.
 * Critical for Feishu / Exchange / Outlook ICS feeds which emit `TZID=China Standard Time`
 * or quoted Windows zone names; without normalization, parsers fall back to UTC and shift
 * times by 8 hours.
 */
const WINDOWS_TO_IANA: Record<string, string> = {
  "china standard time": "Asia/Shanghai",
  "beijing": "Asia/Shanghai",
  "asia/beijing": "Asia/Shanghai",
  "prc": "Asia/Shanghai",
  "cst": "Asia/Shanghai",
  "taipei standard time": "Asia/Taipei",
  "singapore standard time": "Asia/Singapore",
  "hong kong standard time": "Asia/Hong_Kong",
  "tokyo standard time": "Asia/Tokyo",
  "korea standard time": "Asia/Seoul",
  "india standard time": "Asia/Kolkata",
  "se asia standard time": "Asia/Bangkok",
  "aus eastern standard time": "Australia/Sydney",
  "e. australia standard time": "Australia/Brisbane",
  "new zealand standard time": "Pacific/Auckland",
  "utc": "UTC",
  "gmt standard time": "Europe/London",
  "greenwich standard time": "Etc/GMT",
  "w. europe standard time": "Europe/Berlin",
  "central europe standard time": "Europe/Budapest",
  "central european standard time": "Europe/Warsaw",
  "romance standard time": "Europe/Paris",
  "russian standard time": "Europe/Moscow",
  "eastern standard time": "America/New_York",
  "us eastern standard time": "America/Indianapolis",
  "central standard time": "America/Chicago",
  "mountain standard time": "America/Denver",
  "us mountain standard time": "America/Phoenix",
  "pacific standard time": "America/Los_Angeles",
  "alaskan standard time": "America/Anchorage",
  "hawaiian standard time": "Pacific/Honolulu",
  "atlantic standard time": "America/Halifax",
  "e. south america standard time": "America/Sao_Paulo",
  "arabian standard time": "Asia/Dubai",
  "arab standard time": "Asia/Riyadh",
  "israel standard time": "Asia/Jerusalem"
};

/** Fixed UTC offset in minutes for known Windows / IANA zones when Intl cannot resolve. */
const FALLBACK_OFFSETS_MINUTES: Record<string, number> = {
  "UTC": 0,
  "Etc/GMT": 0,
  "Asia/Shanghai": 480,
  "Asia/Taipei": 480,
  "Asia/Singapore": 480,
  "Asia/Hong_Kong": 480,
  "Asia/Tokyo": 540,
  "Asia/Seoul": 540,
  "Asia/Kolkata": 330,
  "Asia/Bangkok": 420
};

export function normalizeTimezoneId(rawTzid: string | undefined | null): string | undefined {
  if (!rawTzid) return undefined;
  const cleaned = rawTzid.trim().replace(/^["']|["']$/g, "").replace(/^\/freeassociation\.sourceforge\.net\//i, "");
  if (!cleaned) return undefined;
  const lowered = cleaned.toLowerCase();
  if (WINDOWS_TO_IANA[lowered]) return WINDOWS_TO_IANA[lowered];
  // Handle Feishu / Exchange style "(UTC+08:00) Beijing, Chongqing, Hong Kong, Urumqi"
  if (lowered.includes("beijing") || lowered.includes("chongqing") || lowered.includes("shanghai") || lowered.includes("china")) {
    return "Asia/Shanghai";
  }
  const utcOffset = cleaned.match(/^(?:UTC|GMT)\s*([+-])(\d{1,2})(?::?(\d{2}))?$/i);
  if (utcOffset) {
    const sign = utcOffset[1] === "+" ? "-" : "+"; // Etc/GMT sign is inverted
    const hours = Number.parseInt(utcOffset[2], 10);
    const minutes = Number.parseInt(utcOffset[3] ?? "0", 10);
    if (minutes === 0 && hours >= 0 && hours <= 14) {
      return hours === 0 ? "UTC" : `Etc/GMT${sign}${hours}`;
    }
  }
  return cleaned;
}

/**
 * Rewrites non-IANA TZID parameters and VTIMEZONE TZID lines inside raw ICS text
 * so `ical.js` and `Intl.DateTimeFormat` consistently see canonical IANA timezone IDs.
 */
export function normalizeIcsTimezones(rawIcs: string): string {
  // Replace ;TZID=...: or ;TZID="...": in property lines
  let out = rawIcs.replace(/;TZID=("[^"]+"|[^:;]+)/gi, (_match, rawValue: string) => {
    const mapped = normalizeTimezoneId(rawValue);
    return mapped ? `;TZID=${mapped}` : `;TZID=${rawValue}`;
  });
  // Replace TZID:... lines inside VTIMEZONE
  out = out.replace(/^TZID:(.+)$/gim, (_match, rawValue: string) => {
    const mapped = normalizeTimezoneId(rawValue.trim());
    return `TZID:${mapped ?? rawValue.trim()}`;
  });
  return out;
}

/**
 * Converts a wall-clock date/time in a specific IANA timezone into a JS Date (UTC epoch).
 * Uses standard `Intl.DateTimeFormat` with safe fallback for common zones.
 */
export function zonedWallTimeToDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  tzid: string
): Date {
  const canonical = normalizeTimezoneId(tzid) ?? tzid;
  const guessUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  try {
    const offset = getTimezoneOffsetMinutes(new Date(guessUtc), canonical);
    const adjusted = new Date(guessUtc - offset * 60_000);
    // Re-evaluate once to account for DST transitions around the boundary
    const refinedOffset = getTimezoneOffsetMinutes(adjusted, canonical);
    if (refinedOffset !== offset) {
      return new Date(guessUtc - refinedOffset * 60_000);
    }
    return adjusted;
  } catch {
    const fallback = FALLBACK_OFFSETS_MINUTES[canonical];
    if (fallback !== undefined) {
      return new Date(guessUtc - fallback * 60_000);
    }
    return new Date(year, month - 1, day, hour, minute, second);
  }
}

function getTimezoneOffsetMinutes(date: Date, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  });
  const parts = formatter.formatToParts(date);
  const map: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = Number.parseInt(part.value, 10);
  }
  const hour = map.hour === 24 ? 0 : (map.hour ?? 0);
  const asUtc = Date.UTC(map.year ?? 1970, (map.month ?? 1) - 1, map.day ?? 1, hour, map.minute ?? 0, map.second ?? 0);
  return Math.round((asUtc - date.getTime()) / 60_000);
}
