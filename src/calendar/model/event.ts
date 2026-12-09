export type RemoteCalendarKind = "local" | "icloud" | "caldav" | "ics";

export interface RemoteCalendarSource {
  id: string;
  name: string;
  kind: RemoteCalendarKind;
  serverUrl: string;
  collectionUrl: string;
  username: string;
  color: string;
  readOnly: boolean;
  enabled: boolean;
  syncPastDays?: number;
  syncFutureDays?: number;
  lastSyncAt?: number;
  lastError?: string;
}

export interface CalendarEventRecord {
  id: string;
  uid: string;
  externalUid: string;
  sourceId: string;
  calendarName: string;
  color?: string;
  title: string;
  description?: string;
  location?: string;
  date: string;
  endDate?: string;
  startTime?: string;
  endTime?: string;
  startIso?: string;
  endIso?: string;
  allDay: boolean;
  readOnly: boolean;
  isRecurring?: boolean;
  recurrenceId?: string;
  etag?: string;
  href?: string;
  status?: "confirmed" | "tentative" | "cancelled";
}

export interface CalendarEventSummary {
  id: string;
  date: string;
  title: string;
  calendarName?: string;
  startTime?: string;
  endTime?: string;
  allDay: boolean;
  isTask: boolean;
  completed: boolean;
  /** Extended fields for built-in Asterism CalDAV / ICS integration */
  sourceId?: string;
  externalUid?: string;
  color?: string;
  location?: string;
  description?: string;
  readOnly?: boolean;
  endDate?: string;
}

export type CalendarSyncState = "ready" | "empty" | "syncing" | "error";

export interface CalendarSnapshot {
  state: CalendarSyncState;
  available: boolean;
  authorized: boolean;
  events: CalendarEventSummary[];
  detailedEvents: CalendarEventRecord[];
  lastSyncAt?: number;
  error?: string;
  sourceErrors?: Record<string, string>;
}

export interface DiscoveredCalendarCollection {
  name: string;
  collectionUrl: string;
  color?: string;
  readOnly: boolean;
}

export interface CachedResourceEntry {
  href: string;
  etag: string;
  rawIcs: string;
}

export interface CalendarSourceCache {
  sourceId: string;
  lastSyncAt: number;
  feedEtag?: string;
  resources: Record<string, CachedResourceEntry>;
}

export interface CalendarCacheFile {
  version: 1;
  sources: Record<string, CalendarSourceCache>;
}

export const DEFAULT_CALENDAR_COLORS = [
  "#0D9488",
  "#2563EB",
  "#7C3AED",
  "#DB2777",
  "#EA580C",
  "#CA8A04",
  "#16A34A",
  "#475569"
] as const;

export function toCalendarEventSummary(record: CalendarEventRecord): CalendarEventSummary {
  return {
    id: record.id,
    date: record.date,
    title: record.title,
    calendarName: record.calendarName,
    startTime: record.startTime,
    endTime: record.endTime,
    allDay: record.allDay,
    isTask: false,
    completed: false,
    sourceId: record.sourceId,
    externalUid: record.externalUid,
    color: record.color,
    location: record.location,
    description: record.description,
    readOnly: record.readOnly,
    endDate: record.endDate
  };
}
