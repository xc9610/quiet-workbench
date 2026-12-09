import type { CalendarEventRecord } from "../model/event";

export interface ReminderNotifier {
  notify(event: CalendarEventRecord, minutesBefore: number): void;
}

/**
 * Lightweight pre-meeting reminder scheduler.
 * Checks upcoming timed events every 60s and fires each occurrence once when it enters
 * the configured lead window (default 10 minutes before start).
 */
export class CalendarReminderScheduler {
  private readonly fired = new Set<string>();
  private timer?: number;

  constructor(private readonly notifier: ReminderNotifier) {}

  start(getEvents: () => CalendarEventRecord[], getLeadMinutes: () => number, isEnabled: () => boolean): void {
    this.stop();
    const tick = () => {
      if (!isEnabled()) return;
      const leadMinutes = Math.max(1, Math.min(120, getLeadMinutes()));
      this.checkNow(getEvents(), leadMinutes, Date.now());
    };
    tick();
    this.timer = window.setInterval(tick, 60_000);
  }

  checkNow(events: CalendarEventRecord[], leadMinutes: number, nowMs: number): void {
    const windowMs = leadMinutes * 60_000;
    for (const event of events) {
      if (event.allDay || event.status === "cancelled" || !event.startIso) continue;
      const startMs = Date.parse(event.startIso);
      if (Number.isNaN(startMs)) continue;
      const delta = startMs - nowMs;
      if (delta < 0 || delta > windowMs) continue;
      const key = `${event.id}::${event.startIso}`;
      if (this.fired.has(key)) continue;
      this.fired.add(key);
      const mins = Math.max(0, Math.round(delta / 60_000));
      this.notifier.notify(event, mins);
    }
    // Keep memory bounded across multi-day Obsidian sessions
    if (this.fired.size > 400) {
      const entries = [...this.fired];
      this.fired.clear();
      for (const keep of entries.slice(-200)) this.fired.add(keep);
    }
  }

  stop(): void {
    if (this.timer !== undefined) {
      window.clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
