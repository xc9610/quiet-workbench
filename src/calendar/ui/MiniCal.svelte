<script lang="ts">
  import { setIcon } from "obsidian";
  import { buildMonthCalendar, calendarMonthLabel, shiftCalendarMonth } from "../../domain/calendar";

  export let selectedDate: string;
  export let today: string;
  export let busyDates: Set<string> = new Set();
  export let onSelectDate: (date: string) => void = () => {};

  let displayMonth = selectedDate.slice(0, 7);
  let lastSelectedMonth = displayMonth;

  $: if (selectedDate.slice(0, 7) !== lastSelectedMonth) {
    lastSelectedMonth = selectedDate.slice(0, 7);
    displayMonth = lastSelectedMonth;
  }

  $: cells = buildMonthCalendar(displayMonth, today);
  $: label = calendarMonthLabel(displayMonth);

  function obsidianIcon(node: HTMLElement, name: string) {
    setIcon(node, name);
    return { update(next: string) { setIcon(node, next); } };
  }

  function moveMonth(offset: number): void {
    displayMonth = shiftCalendarMonth(displayMonth, offset);
  }
</script>

<section class="qwb-cal-minical" aria-label="迷你月历导航">
  <header class="qwb-cal-minical-header">
    <strong class="qwb-cal-minical-title">{label}</strong>
    <div class="qwb-cal-minical-nav">
      <button
        type="button"
        class="qwb-cal-icon-btn"
        use:obsidianIcon={"chevron-left"}
        aria-label="上个月"
        title="上个月"
        on:click={() => moveMonth(-1)}
      ></button>
      <button
        type="button"
        class="qwb-cal-icon-btn"
        use:obsidianIcon={"chevron-right"}
        aria-label="下个月"
        title="下个月"
        on:click={() => moveMonth(1)}
      ></button>
    </div>
  </header>

  <div class="qwb-cal-minical-weekdays" aria-hidden="true">
    {#each ["一", "二", "三", "四", "五", "六", "日"] as day}
      <span>{day}</span>
    {/each}
  </div>

  <div class="qwb-cal-minical-grid" role="grid">
    {#each cells as cell (cell.date)}
      {@const hasEvents = busyDates.has(cell.date)}
      <button
        type="button"
        class="qwb-cal-minical-cell"
        class:outside={!cell.inMonth}
        class:today={cell.isToday}
        class:selected={selectedDate === cell.date}
        aria-label={`${cell.date}${hasEvents ? "，有日程" : ""}`}
        aria-pressed={selectedDate === cell.date}
        on:click={() => onSelectDate(cell.date)}
      >
        <time>{cell.day}</time>
        {#if hasEvents}
          <i class="qwb-cal-minical-dot" aria-hidden="true"></i>
        {/if}
      </button>
    {/each}
  </div>
</section>
