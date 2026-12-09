import { describe, expect, it, vi } from "vitest";
import {
  CalendarReminderScheduler,
  expandIcsToEvents,
  normalizeTimezoneId
} from "../src/calendar";

const SOURCE = {
  id: "src-1",
  name: "测试日历",
  color: "#0D9488",
  readOnly: true
};

describe("ICS parsing, RRULE/EXDATE/RECURRENCE-ID & Windows TZID", () => {
  it("normalizes Windows TZIDs including China Standard Time", () => {
    expect(normalizeTimezoneId("China Standard Time")).toBe("Asia/Shanghai");
    expect(normalizeTimezoneId('"China Standard Time"')).toBe("Asia/Shanghai");
    expect(normalizeTimezoneId("(UTC+08:00) Beijing, Chongqing, Hong Kong, Urumqi")).toBe("Asia/Shanghai");
    expect(normalizeTimezoneId("Pacific Standard Time")).toBe("America/Los_Angeles");
    expect(normalizeTimezoneId("Asia/Shanghai")).toBe("Asia/Shanghai");
  });

  it("expands RRULE with EXDATE exclusion and RECURRENCE-ID reschedule override", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:weekly-sync-001",
      "DTSTART;TZID=China Standard Time:20261207T100000",
      "DTEND;TZID=China Standard Time:20261207T110000",
      "RRULE:FREQ=WEEKLY;COUNT=4",
      "EXDATE;TZID=China Standard Time:20261214T100000",
      "SUMMARY:项目周会",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:weekly-sync-001",
      "RECURRENCE-ID;TZID=China Standard Time:20261221T100000",
      "DTSTART;TZID=China Standard Time:20261222T140000",
      "DTEND;TZID=China Standard Time:20261222T153000",
      "SUMMARY:项目周会（改期）",
      "END:VEVENT",
      "END:VCALENDAR"
    ].join("\r\n");

    const events = expandIcsToEvents(ics, {
      source: SOURCE,
      rangeStart: new Date("2026-12-01T00:00:00Z"),
      rangeEnd: new Date("2026-12-31T23:59:59Z")
    });

    // 4 occurrences minus 1 EXDATE (Dec 14) = 3 events; Dec 21 overridden to Dec 22
    expect(events).toHaveLength(3);
    expect(events.map((e) => e.date)).toEqual(["2026-12-07", "2026-12-22", "2026-12-28"]);
    expect(events[1].title).toBe("项目周会（改期）");
    expect(events[1].startIso).toBe("2026-12-22T06:00:00.000Z");
  });

  it("handles all-day multi-day events with inclusive endDate", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:allday-001",
      "DTSTART;VALUE=DATE:20261215",
      "DTEND;VALUE=DATE:20261218",
      "SUMMARY:热试验出差",
      "END:VEVENT",
      "END:VCALENDAR"
    ].join("\r\n");

    const events = expandIcsToEvents(ics, {
      source: SOURCE,
      rangeStart: new Date("2026-12-01T00:00:00Z"),
      rangeEnd: new Date("2026-12-31T23:59:59Z")
    });

    expect(events).toHaveLength(1);
    expect(events[0].allDay).toBe(true);
    expect(events[0].date).toBe("2026-12-15");
    expect(events[0].endDate).toBe("2026-12-17");
  });

  it("fires desktop reminder once per occurrence within lead window", () => {
    const notify = vi.fn();
    const scheduler = new CalendarReminderScheduler({ notify });
    const now = Date.parse("2026-12-10T01:22:00.000Z");
    const event = {
      id: "feishu-1:evt-1",
      uid: "evt-1",
      externalUid: "evt-1",
      sourceId: "feishu-1",
      calendarName: "飞书日历",
      title: "热控评审",
      date: "2026-12-10",
      startTime: "09:30",
      endTime: "10:30",
      startIso: "2026-12-10T01:30:00.000Z",
      endIso: "2026-12-10T02:30:00.000Z",
      allDay: false,
      readOnly: true
    };

    scheduler.checkNow([event], 10, now);
    scheduler.checkNow([event], 10, now + 60_000);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(event, 8);
  });
});
