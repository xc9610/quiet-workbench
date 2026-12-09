import type ICAL from "ical.js";
import type { CalendarEventRecord, RemoteCalendarSource } from "../model/event";
import {
  formatIcalDateKey,
  formatLocalDateKey,
  formatLocalTime,
  icalTimeToJsDate,
  parseIcsText,
  recurrenceComparisonKey,
  type ParsedIcsComponent
} from "../sync/ical";

const MAX_OCCURRENCES_PER_SERIES = 500;

export interface ExpandOptions {
  source: Pick<RemoteCalendarSource, "id" | "name" | "color" | "readOnly">;
  rangeStart: Date;
  rangeEnd: Date;
  etag?: string;
  href?: string;
}

/**
 * Expands raw ICS content into concrete `CalendarEventRecord` occurrences within
 * `[rangeStart, rangeEnd]`, honoring `RRULE`, `EXDATE`, and `RECURRENCE-ID` overrides.
 */
export function expandIcsToEvents(rawIcs: string, options: ExpandOptions): CalendarEventRecord[] {
  const { masters, overrides } = parseIcsText(rawIcs);
  const results: CalendarEventRecord[] = [];
  const consumedOverrides = new Set<string>();
  const rangeStartMs = options.rangeStart.getTime();
  const rangeEndMs = options.rangeEnd.getTime();

  for (const master of masters) {
    if (master.status === "cancelled") continue;
    const uidOverrides = overrides.get(master.uid);

    if (!master.isRecurring) {
      if (overlapsRange(master.start, master.end, rangeStartMs, rangeEndMs)) {
        results.push(componentToRecord(master, options));
      }
      continue;
    }

    const durationMs = Math.max(0, master.end.getTime() - master.start.getTime());
    const iterator = master.rawEvent.iterator();
    let count = 0;

    let next: ICAL.Time | null | undefined;
    while ((next = iterator.next()) != null && count < MAX_OCCURRENCES_PER_SERIES) {
      count += 1;
      const occStart = icalTimeToJsDate(next, master.tzid);
      if (occStart.getTime() > rangeEndMs) break;

      const occEnd = master.allDay
        ? new Date(occStart.getTime() + Math.max(86_400_000, durationMs))
        : new Date(occStart.getTime() + durationMs);

      const recKey = recurrenceComparisonKey(next, master.tzid);
      const dateKey = next.isDate ? formatIcalDateKey(next) : formatLocalDateKey(occStart);

      // Skip EXDATE exclusions
      if (master.exdateKeys.has(recKey) || master.exdateKeys.has(dateKey)) {
        continue;
      }

      // Check RECURRENCE-ID override (matches either exact ISO key or date key)
      const override = uidOverrides?.get(recKey) ?? findOverrideByDate(uidOverrides, dateKey);
      if (override) {
        consumedOverrides.add(`${master.uid}::${override.recurrenceIdKey}`);
        if (override.status !== "cancelled" && overlapsRange(override.start, override.end, rangeStartMs, rangeEndMs)) {
          results.push(componentToRecord(override, options, true));
        }
        continue;
      }

      if (!overlapsRange(occStart, occEnd, rangeStartMs, rangeEndMs)) {
        continue;
      }

      const endDateKey = master.allDay
        ? formatLocalDateKey(new Date(occEnd.getTime() - 86_400_000))
        : formatLocalDateKey(occEnd);

      results.push({
        id: `${options.source.id}:${master.uid}:${recKey}`,
        uid: master.uid,
        externalUid: master.uid,
        sourceId: options.source.id,
        calendarName: options.source.name,
        color: options.source.color,
        title: master.summary,
        description: master.description,
        location: master.location,
        date: dateKey,
        endDate: endDateKey !== dateKey ? endDateKey : undefined,
        startTime: master.allDay ? undefined : formatLocalTime(occStart),
        endTime: master.allDay ? undefined : formatLocalTime(occEnd),
        startIso: occStart.toISOString(),
        endIso: occEnd.toISOString(),
        allDay: master.allDay,
        readOnly: options.source.readOnly,
        isRecurring: true,
        recurrenceId: recKey,
        etag: options.etag,
        href: options.href,
        status: master.status
      });
    }
  }

  // Include any standalone RECURRENCE-ID overrides whose original slot was outside the window
  // (e.g., an event rescheduled into the current window from outside)
  for (const [uid, map] of overrides.entries()) {
    for (const [recKey, override] of map.entries()) {
      if (consumedOverrides.has(`${uid}::${recKey}`)) continue;
      if (override.status === "cancelled") continue;
      if (overlapsRange(override.start, override.end, rangeStartMs, rangeEndMs)) {
        results.push(componentToRecord(override, options, true));
      }
    }
  }

  return results;
}

function componentToRecord(
  comp: ParsedIcsComponent,
  options: ExpandOptions,
  forceRecurring = false
): CalendarEventRecord {
  const idSuffix = comp.recurrenceIdKey ? `:${comp.recurrenceIdKey}` : "";
  return {
    id: `${options.source.id}:${comp.uid}${idSuffix}`,
    uid: comp.uid,
    externalUid: comp.uid,
    sourceId: options.source.id,
    calendarName: options.source.name,
    color: options.source.color,
    title: comp.summary,
    description: comp.description,
    location: comp.location,
    date: comp.startDateKey,
    endDate: comp.endDateKey !== comp.startDateKey ? comp.endDateKey : undefined,
    startTime: comp.allDay ? undefined : formatLocalTime(comp.start),
    endTime: comp.allDay ? undefined : formatLocalTime(comp.end),
    startIso: comp.start.toISOString(),
    endIso: comp.end.toISOString(),
    allDay: comp.allDay,
    readOnly: options.source.readOnly,
    isRecurring: forceRecurring || comp.isRecurring || Boolean(comp.recurrenceIdKey),
    recurrenceId: comp.recurrenceIdKey,
    etag: options.etag,
    href: options.href,
    status: comp.status
  };
}

function findOverrideByDate(
  uidOverrides: Map<string, ParsedIcsComponent> | undefined,
  dateKey: string
): ParsedIcsComponent | undefined {
  if (!uidOverrides) return undefined;
  for (const [key, comp] of uidOverrides.entries()) {
    if (key === dateKey || key.startsWith(dateKey)) return comp;
  }
  return undefined;
}

function overlapsRange(start: Date, end: Date, rangeStartMs: number, rangeEndMs: number): boolean {
  const startMs = start.getTime();
  const endMs = Math.max(startMs, end.getTime());
  return startMs <= rangeEndMs && endMs >= rangeStartMs;
}
