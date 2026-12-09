import ICAL from "ical.js";
import { normalizeIcsTimezones, normalizeTimezoneId, zonedWallTimeToDate } from "./windows-tz";

export interface ParsedIcsComponent {
  uid: string;
  summary: string;
  description?: string;
  location?: string;
  status?: "confirmed" | "tentative" | "cancelled";
  allDay: boolean;
  start: Date;
  end: Date;
  startDateKey: string;
  endDateKey: string;
  isRecurring: boolean;
  recurrenceIdKey?: string;
  exdateKeys: Set<string>;
  rawEvent: ICAL.Event;
  tzid?: string;
}

export interface ParsedIcsCalendar {
  masters: ParsedIcsComponent[];
  overrides: Map<string, Map<string, ParsedIcsComponent>>;
}

/**
 * Parses raw ICS text using pure-JS `ical.js` after normalizing Windows TZIDs
 * (such as `China Standard Time` -> `Asia/Shanghai`).
 */
export function parseIcsText(rawIcs: string): ParsedIcsCalendar {
  const normalizedIcs = normalizeIcsTimezones(rawIcs);
  const jcal = ICAL.parse(normalizedIcs) as unknown[];
  const vcalendar = new ICAL.Component(jcal);

  // Register any embedded VTIMEZONE components into ICAL.TimezoneService if not present
  const vtimezones = vcalendar.getAllSubcomponents("vtimezone");
  for (const vtz of vtimezones) {
    try {
      const tz = new ICAL.Timezone(vtz);
      if (tz.tzid && !ICAL.TimezoneService.has(tz.tzid)) {
        ICAL.TimezoneService.register(tz);
      }
    } catch {
      // Ignore malformed VTIMEZONE blocks; our Intl + Windows TZID fallback handles them.
    }
  }

  const vevents = vcalendar.getAllSubcomponents("vevent");
  const masters: ParsedIcsComponent[] = [];
  const overrides = new Map<string, Map<string, ParsedIcsComponent>>();

  for (const vevent of vevents) {
    try {
      const parsed = parseVEventComponent(vevent);
      if (!parsed) continue;
      if (parsed.recurrenceIdKey) {
        let bucket = overrides.get(parsed.uid);
        if (!bucket) {
          bucket = new Map<string, ParsedIcsComponent>();
          overrides.set(parsed.uid, bucket);
        }
        bucket.set(parsed.recurrenceIdKey, parsed);
      } else {
        masters.push(parsed);
      }
    } catch {
      // Skip individual corrupted VEVENT rather than failing the whole calendar
    }
  }

  return { masters, overrides };
}

function parseVEventComponent(vevent: ICAL.Component): ParsedIcsComponent | undefined {
  const event = new ICAL.Event(vevent);
  const uid = (event.uid || "").trim();
  const summary = (event.summary || "").trim();
  if (!uid && !summary) return undefined;

  const dtstartProp = vevent.getFirstProperty("dtstart");
  if (!dtstartProp) return undefined;

  const dtstartVal = dtstartProp.getFirstValue() as ICAL.Time | null;
  if (!dtstartVal) return undefined;

  const allDay = Boolean(dtstartVal.isDate);
  const tzidParam = normalizeTimezoneId(dtstartProp.getParameter("tzid") as string | undefined);
  const start = icalTimeToJsDate(dtstartVal, tzidParam);

  const dtendProp = vevent.getFirstProperty("dtend");
  const dtendVal = dtendProp?.getFirstValue() as ICAL.Time | null | undefined;
  let end: Date;
  if (dtendVal) {
    const endTzid = normalizeTimezoneId(dtendProp?.getParameter("tzid") as string | undefined) ?? tzidParam;
    end = icalTimeToJsDate(dtendVal, endTzid);
  } else if (event.duration) {
    end = new Date(start.getTime() + event.duration.toSeconds() * 1000);
  } else {
    end = allDay
      ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1)
      : new Date(start.getTime() + 60 * 60_000);
  }

  const startDateKey = allDay ? formatIcalDateKey(dtstartVal) : formatLocalDateKey(start);
  const endDateKey = allDay
    ? formatAllDayInclusiveEndKey(dtstartVal, dtendVal)
    : formatLocalDateKey(end);

  // Collect EXDATE keys
  const exdateKeys = new Set<string>();
  for (const exProp of vevent.getAllProperties("exdate")) {
    const exTz = normalizeTimezoneId(exProp.getParameter("tzid") as string | undefined) ?? tzidParam;
    const values = exProp.getValues() as ICAL.Time[];
    for (const val of values) {
      if (!val) continue;
      exdateKeys.add(recurrenceComparisonKey(val, exTz));
      exdateKeys.add(formatIcalDateKey(val));
    }
  }

  const recIdProp = vevent.getFirstProperty("recurrence-id");
  const recIdVal = recIdProp?.getFirstValue() as ICAL.Time | null | undefined;
  const recIdTz = normalizeTimezoneId(recIdProp?.getParameter("tzid") as string | undefined) ?? tzidParam;
  const recurrenceIdKey = recIdVal ? recurrenceComparisonKey(recIdVal, recIdTz) : undefined;

  const statusRaw = String(vevent.getFirstPropertyValue("status") ?? "").trim().toLowerCase();
  const status: ParsedIcsComponent["status"] =
    statusRaw === "cancelled" ? "cancelled"
      : statusRaw === "tentative" ? "tentative"
        : statusRaw === "confirmed" ? "confirmed"
          : undefined;

  return {
    uid: uid || `${startDateKey}:${summary}`,
    summary: summary || "(无标题日程)",
    description: cleanText(event.description),
    location: cleanText(event.location),
    status,
    allDay,
    start,
    end,
    startDateKey,
    endDateKey,
    isRecurring: event.isRecurring(),
    recurrenceIdKey,
    exdateKeys,
    rawEvent: event,
    tzid: tzidParam
  };
}

export function icalTimeToJsDate(time: ICAL.Time, explicitTzid?: string): Date {
  if (time.isDate) {
    return new Date(time.year, time.month - 1, time.day, 0, 0, 0, 0);
  }
  const zoneId = normalizeTimezoneId(explicitTzid ?? time.zone?.tzid);
  if (zoneId === "UTC" || zoneId === "Z" || time.zone === ICAL.Timezone.utcTimezone) {
    return new Date(Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute, time.second));
  }
  if (zoneId && zoneId !== "floating") {
    return zonedWallTimeToDate(time.year, time.month, time.day, time.hour, time.minute, time.second, zoneId);
  }
  // Floating time -> interpret in local device timezone
  return new Date(time.year, time.month - 1, time.day, time.hour, time.minute, time.second);
}

export function recurrenceComparisonKey(time: ICAL.Time, explicitTzid?: string): string {
  if (time.isDate) return formatIcalDateKey(time);
  return icalTimeToJsDate(time, explicitTzid).toISOString();
}

export function formatIcalDateKey(time: ICAL.Time): string {
  return `${time.year}-${String(time.month).padStart(2, "0")}-${String(time.day).padStart(2, "0")}`;
}

export function formatLocalDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function formatLocalTime(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function formatAllDayInclusiveEndKey(startVal: ICAL.Time, endVal?: ICAL.Time | null): string {
  if (!endVal) return formatIcalDateKey(startVal);
  // RFC 5545: DTEND for DATE values is non-inclusive, so subtract 1 day for inclusive endDate
  const endDate = new Date(endVal.year, endVal.month - 1, endVal.day - 1);
  const startDate = new Date(startVal.year, startVal.month - 1, startVal.day);
  if (endDate.getTime() < startDate.getTime()) return formatIcalDateKey(startVal);
  return formatLocalDateKey(endDate);
}

function cleanText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}
