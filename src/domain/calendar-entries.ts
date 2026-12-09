import type { TaskRecord } from "../core/types";
import type { CalendarEventSummary } from "../calendar/model/event";
import { normalizeExternalUid } from "../calendar/model/content-fingerprint";
import { taskTitle } from "./task-presentation";

export type CalendarEntryKind = "task" | "meeting" | "event";
export type CalendarDateRole = "due" | "scheduled" | "meeting" | "event";

export interface CalendarEntry {
  id: string;
  date: string;
  endDate?: string;
  title: string;
  subtitle: string;
  time?: string;
  startTime?: string;
  endTime?: string;
  allDay?: boolean;
  path?: string;
  kind: CalendarEntryKind;
  dateRole: CalendarDateRole;
  overdue: boolean;
  completed: boolean;
  externalUid?: string;
  sourceId?: string;
  calendarName?: string;
  color?: string;
  location?: string;
  description?: string;
  readOnly?: boolean;
}

export interface CalendarMeeting {
  path: string;
  name: string;
  due?: string;
  startTime?: string;
  endTime?: string;
  project?: string;
  client?: string;
  externalUid?: string;
}

export interface CalendarAgendaGroup {
  date: string;
  entries: CalendarEntry[];
}

export function buildTaskDeadlineEntries(tasks: TaskRecord[], today: string): CalendarEntry[] {
  return tasks.flatMap((task) => {
    const due = datePart(task.due);
    if (!due) return [];
    const scheduled = datePart(task.scheduled);
    if (scheduled === due) return [];
    return [{
      id: `due:${task.id}`,
      date: due,
      title: taskTitle(task),
      subtitle: `${scopeLabel(task.scope)} · ${task.sourceName}${scheduled ? ` · 计划 ${scheduled}` : ""}`,
      path: task.path,
      kind: "task" as const,
      dateRole: "due" as const,
      allDay: true,
      overdue: !task.completed && due < today,
      completed: task.completed
    }];
  });
}

export function buildMeetingEntries(meetings: CalendarMeeting[]): CalendarEntry[] {
  return meetings.flatMap((meeting) => {
    const date = datePart(meeting.due);
    if (!date) return [];
    return [{
      id: `meeting:${meeting.path}`,
      date,
      title: meeting.name,
      subtitle: meeting.project || meeting.client || "会议记录",
      time: meeting.startTime && meeting.endTime
        ? `${meeting.startTime}–${meeting.endTime}`
        : meeting.startTime,
      startTime: meeting.startTime,
      endTime: meeting.endTime,
      allDay: !meeting.startTime,
      path: meeting.path,
      kind: "meeting" as const,
      dateRole: "meeting" as const,
      overdue: false,
      completed: false,
      externalUid: meeting.externalUid
    }];
  });
}

export function buildScheduleEntries(
  tasks: TaskRecord[],
  meetings: CalendarMeeting[],
  events: CalendarEventSummary[]
): CalendarEntry[] {
  const scheduledTasks: CalendarEntry[] = tasks.flatMap((task) => {
    const scheduled = datePart(task.scheduled);
    if (!scheduled) return [];
    const due = datePart(task.due);
    const deadlineNote = due === scheduled ? " · 同日截止" : due ? ` · 截止 ${due}` : "";
    return [{
      id: `scheduled:${task.id}`,
      date: scheduled,
      title: taskTitle(task),
      subtitle: `${scopeLabel(task.scope)} · ${task.sourceName}${deadlineNote}`,
      path: task.path,
      kind: "task" as const,
      dateRole: "scheduled" as const,
      allDay: true,
      overdue: false,
      completed: task.completed
    }];
  });
  const external: CalendarEntry[] = events
    .filter((event) => !event.isTask)
    .map((event) => ({
      id: `cal:${event.id}`,
      date: event.date,
      endDate: event.endDate,
      title: event.title,
      subtitle: event.calendarName || "远程日历",
      time: event.startTime && event.endTime ? `${event.startTime}–${event.endTime}` : event.startTime,
      startTime: event.startTime,
      endTime: event.endTime,
      allDay: event.allDay,
      kind: "event" as const,
      dateRole: "event" as const,
      overdue: false,
      completed: event.completed,
      externalUid: event.externalUid,
      sourceId: event.sourceId,
      calendarName: event.calendarName,
      color: event.color,
      location: event.location,
      description: event.description,
      readOnly: event.readOnly
    }));
  return deduplicateEntries([...scheduledTasks, ...buildMeetingEntries(meetings), ...external]);
}

export function groupScheduleAgenda(
  entries: CalendarEntry[],
  startDate: string,
  days = 7
): CalendarAgendaGroup[] {
  const finalDate = shiftDate(startDate, Math.max(1, Math.round(days)) - 1);
  const groups = new Map<string, CalendarEntry[]>();
  for (const entry of entries) {
    if (entry.date < startDate || entry.date > finalDate) continue;
    groups.set(entry.date, [...(groups.get(entry.date) ?? []), entry]);
  }
  return [...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([date, rows]) => ({
      date,
      entries: [...rows].sort((left, right) => (left.time || "24:00").localeCompare(right.time || "24:00") || left.title.localeCompare(right.title, "zh-CN"))
    }));
}

/**
 * Deduplicates and merges local meeting notes with remote CalDAV/ICS events:
 * 1. Exact `external_uid` match on the same date (highest priority) merges remote metadata
 *    (color, location, time, calendarName) into the local meeting note while keeping `path`.
 * 2. Fallback match on `date + normalized title` prefers the local note (`path` present).
 */
function deduplicateEntries(entries: CalendarEntry[]): CalendarEntry[] {
  const result: CalendarEntry[] = [];
  const byExternalUid = new Map<string, number>();
  const byDateTitle = new Map<string, number>();

  for (const entry of entries) {
    const normUid = normalizeExternalUid(entry.externalUid);
    const uidKey = normUid ? `${entry.date}::uid::${normUid}` : "";
    const titleKey = `${entry.date}::${entry.title.trim().toLocaleLowerCase("zh-CN")}`;

    const existingIndex = (uidKey && byExternalUid.has(uidKey))
      ? byExternalUid.get(uidKey)!
      : byDateTitle.get(titleKey);

    if (existingIndex === undefined) {
      const idx = result.length;
      result.push(entry);
      if (uidKey) byExternalUid.set(uidKey, idx);
      byDateTitle.set(titleKey, idx);
    } else {
      const merged = mergeCalendarEntries(result[existingIndex], entry);
      result[existingIndex] = merged;
      const mergedUid = normalizeExternalUid(merged.externalUid);
      if (mergedUid) byExternalUid.set(`${merged.date}::uid::${mergedUid}`, existingIndex);
    }
  }
  return result;
}

function mergeCalendarEntries(current: CalendarEntry, incoming: CalendarEntry): CalendarEntry {
  const preferred = incoming.path && !current.path ? incoming : current;
  const secondary = preferred === current ? incoming : current;
  return {
    ...preferred,
    time: preferred.time || secondary.time,
    startTime: preferred.startTime || secondary.startTime,
    endTime: preferred.endTime || secondary.endTime,
    allDay: preferred.startTime || secondary.startTime ? false : preferred.allDay,
    externalUid: preferred.externalUid || secondary.externalUid,
    sourceId: preferred.sourceId || secondary.sourceId,
    calendarName: preferred.calendarName || secondary.calendarName,
    color: preferred.color || secondary.color,
    location: preferred.location || secondary.location,
    description: preferred.description || secondary.description
  };
}

function scopeLabel(scope: TaskRecord["scope"]): string {
  return { project: "项目", client: "客户", "meeting-draft": "会议草稿" }[scope];
}

function datePart(value?: string): string | undefined {
  const date = value?.slice(0, 10);
  return date && /^\d{4}-\d{2}-\d{2}$/u.test(date) ? date : undefined;
}

function shiftDate(date: string, offset: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const value = new Date(year, month - 1, day + offset);
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}
