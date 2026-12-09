<script lang="ts">
  import type { CalendarEntry } from "../../domain/calendar-entries";

  export let days: Array<{ date: string; weekday: string; dayNum: number; isToday: boolean }> = [];
  export let entries: CalendarEntry[] = [];
  export let onSelectEntry: (entry: CalendarEntry) => void = () => {};
  export let onSelectDay: (date: string) => void = () => {};

  const DEFAULT_START_HOUR = 8;
  const DEFAULT_END_HOUR = 21;
  const HOUR_HEIGHT = 52;
  const TOP_PAD = 14;
  const BOTTOM_PAD = 18;

  interface PositionedBlock {
    entry: CalendarEntry;
    topPx: number;
    heightPx: number;
    col: number;
    cols: number;
    accentColor: string;
  }

  $: daySet = new Set(days.map((d) => d.date));
  $: visibleEntries = entries.filter((e) => daySet.has(e.date));
  $: allDayByDate = groupByDate(visibleEntries.filter((e) => e.allDay || !e.startTime));
  $: timedEntries = visibleEntries.filter((e) => !e.allDay && Boolean(e.startTime));

  $: startHour = computeStartHour(timedEntries);
  $: endHour = computeEndHour(timedEntries);
  $: hours = Array.from({ length: endHour - startHour + 1 }, (_, i) => startHour + i);
  $: totalHeightPx = (endHour - startHour) * HOUR_HEIGHT + TOP_PAD + BOTTOM_PAD;

  $: timedByDate = computeLayoutByDate(timedEntries, startHour, endHour);
  $: nowLineTop = computeNowLineTop(startHour, endHour);

  function parseMinutes(hhmm?: string): number | undefined {
    if (!hhmm) return undefined;
    const m = /^(\d{1,2}):(\d{2})/.exec(hhmm.trim());
    if (!m) return undefined;
    return Number(m[1]) * 60 + Number(m[2]);
  }

  function computeStartHour(list: CalendarEntry[]): number {
    let minHour = DEFAULT_START_HOUR;
    for (const item of list) {
      const mins = parseMinutes(item.startTime);
      if (mins !== undefined) {
        const h = Math.floor(mins / 60);
        if (h < minHour) minHour = Math.max(0, h);
      }
    }
    return minHour;
  }

  function computeEndHour(list: CalendarEntry[]): number {
    let maxHour = DEFAULT_END_HOUR;
    for (const item of list) {
      const mins = parseMinutes(item.endTime) ?? (parseMinutes(item.startTime) ?? 0) + 60;
      const h = Math.ceil(mins / 60);
      if (h > maxHour) maxHour = Math.min(24, h);
    }
    return maxHour;
  }

  function groupByDate(list: CalendarEntry[]): Map<string, CalendarEntry[]> {
    const map = new Map<string, CalendarEntry[]>();
    for (const item of list) {
      const bucket = map.get(item.date) ?? [];
      bucket.push(item);
      map.set(item.date, bucket);
    }
    return map;
  }

  function computeLayoutByDate(
    list: CalendarEntry[],
    sHour: number,
    eHour: number
  ): Map<string, PositionedBlock[]> {
    const byDate = groupByDate(list);
    const result = new Map<string, PositionedBlock[]>();
    for (const [date, items] of byDate.entries()) {
      const parsed = items
        .map((entry) => {
          const startMin = parseMinutes(entry.startTime) ?? sHour * 60;
          const endMin = Math.max(startMin + 30, parseMinutes(entry.endTime) ?? startMin + 60);
          return { entry, startMin, endMin };
        })
        .sort((a, b) => a.startMin - b.startMin || (b.endMin - b.startMin) - (a.endMin - a.startMin));

      const columnEnds: number[] = [];
      const placed: Array<{ entry: CalendarEntry; startMin: number; endMin: number; col: number }> = [];
      for (const item of parsed) {
        let col = columnEnds.findIndex((end) => end <= item.startMin);
        if (col === -1) {
          col = columnEnds.length;
          columnEnds.push(item.endMin);
        } else {
          columnEnds[col] = item.endMin;
        }
        placed.push({ ...item, col });
      }

      const blocks: PositionedBlock[] = placed.map((item) => {
        const overlapping = placed.filter((other) => other.startMin < item.endMin && other.endMin > item.startMin);
        const cols = Math.max(1, ...overlapping.map((o) => o.col + 1));
        const clampedStart = Math.max(sHour * 60, Math.min(eHour * 60 - 15, item.startMin));
        const clampedEnd = Math.max(clampedStart + 25, Math.min(eHour * 60, item.endMin));
        const topPx = TOP_PAD + ((clampedStart - sHour * 60) / 60) * HOUR_HEIGHT;
        const heightPx = Math.max(24, ((clampedEnd - clampedStart) / 60) * HOUR_HEIGHT);
        return {
          entry: item.entry,
          topPx,
          heightPx,
          col: item.col,
          cols,
          accentColor: accentFor(item.entry)
        };
      });
      result.set(date, blocks);
    }
    return result;
  }

  function accentFor(entry: CalendarEntry): string {
    if (entry.color) return entry.color;
    if (entry.dateRole === "due") return entry.overdue ? "#DC2626" : "#D97706";
    if (entry.kind === "meeting") return "#0D9488";
    if (entry.kind === "task") return "#EA580C";
    return "#2563EB";
  }

  function computeNowLineTop(sHour: number, eHour: number): number | null {
    const now = new Date();
    const mins = now.getHours() * 60 + now.getMinutes();
    if (mins < sHour * 60 || mins > eHour * 60) return null;
    return TOP_PAD + ((mins - sHour * 60) / 60) * HOUR_HEIGHT;
  }
</script>

<div class="qwb-cal-timegrid" style={`--cal-cols: ${days.length}; --cal-hour-h: ${HOUR_HEIGHT}px;`}>
  <!-- Sticky Day Headers + All-Day Strip -->
  <div class="qwb-cal-tg-head">
    <div class="qwb-cal-tg-gutter-head">全天</div>
    <div class="qwb-cal-tg-day-headers">
      {#each days as day (day.date)}
        {@const allDayItems = allDayByDate.get(day.date) ?? []}
        <div class="qwb-cal-tg-day-col-head" class:today={day.isToday}>
          <button
            type="button"
            class="qwb-cal-tg-day-btn"
            on:click={() => onSelectDay(day.date)}
          >
            <span class="qwb-cal-tg-weekday">{day.weekday}</span>
            <strong class="qwb-cal-tg-daynum">{day.dayNum}</strong>
          </button>
          {#if allDayItems.length > 0}
            <div class="qwb-cal-tg-allday-list">
              {#each allDayItems.slice(0, 4) as item (item.id)}
                <button
                  type="button"
                  class="qwb-cal-allday-pill"
                  class:completed={item.completed}
                  style={`--pill-accent: ${accentFor(item)};`}
                  title={`${item.title} · ${item.subtitle}`}
                  on:click={() => onSelectEntry(item)}
                >
                  <span class="qwb-cal-allday-pill-text">{item.title}</span>
                </button>
              {/each}
              {#if allDayItems.length > 4}
                <button
                  type="button"
                  class="qwb-cal-tg-allday-more"
                  on:click={() => onSelectDay(day.date)}
                >
                  +{allDayItems.length - 4} 项全天
                </button>
              {/if}
            </div>
          {/if}
        </div>
      {/each}
    </div>
  </div>

  <!-- Scrollable Hourly Timeline -->
  <div class="qwb-cal-tg-scroll">
    <div class="qwb-cal-tg-body" style={`height: ${totalHeightPx}px;`}>
      <div class="qwb-cal-tg-hours" aria-hidden="true">
        {#each hours as hour (hour)}
          <div class="qwb-cal-tg-hour-label" style={`top: ${TOP_PAD + (hour - startHour) * HOUR_HEIGHT}px;`}>
            {String(hour).padStart(2, "0")}:00
          </div>
        {/each}
      </div>

      <div class="qwb-cal-tg-columns">
        {#each hours as hour (hour)}
          <div
            class="qwb-cal-tg-gridline"
            style={`top: ${TOP_PAD + (hour - startHour) * HOUR_HEIGHT}px;`}
            aria-hidden="true"
          ></div>
        {/each}

        {#each days as day (day.date)}
          {@const blocks = timedByDate.get(day.date) ?? []}
          <div class="qwb-cal-tg-col" class:today={day.isToday}>
            {#if day.isToday && nowLineTop !== null}
              <div class="qwb-cal-now-line" style={`top: ${nowLineTop}px;`} aria-hidden="true">
                <i class="qwb-cal-now-dot"></i>
              </div>
            {/if}

            {#each blocks as block (block.entry.id)}
              <button
                type="button"
                class="qwb-cal-event-block"
                class:is-meeting={block.entry.kind === "meeting"}
                style={`top: ${block.topPx}px; height: ${block.heightPx}px; left: calc(${(block.col / block.cols) * 100}% + 3px); width: calc(${(1 / block.cols) * 100}% - 6px); --event-accent: ${block.accentColor};`}
                title={`${block.entry.time ?? ""} ${block.entry.title}${block.entry.location ? ` · ${block.entry.location}` : ""}`}
                on:click={() => onSelectEntry(block.entry)}
              >
                <span class="qwb-cal-event-time">{block.entry.startTime}{block.entry.endTime ? `–${block.entry.endTime}` : ""}</span>
                <strong class="qwb-cal-event-title">{block.entry.title}</strong>
                {#if block.heightPx >= 46 && (block.entry.location || block.entry.calendarName)}
                  <small class="qwb-cal-event-meta">{block.entry.location || block.entry.calendarName}</small>
                {/if}
              </button>
            {/each}
          </div>
        {/each}
      </div>
    </div>
  </div>
</div>
