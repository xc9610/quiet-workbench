<script lang="ts">
  import { onMount, tick } from "svelte";
  import type { ActivityDay } from "../../core/types";
  import { activityStats, buildActivityCalendar } from "../../domain/activity";

  export let activity: ActivityDay[] = [];

  let scrollEl: HTMLDivElement | undefined;

  $: summary = activityStats(activity);
  $: cells = buildActivityCalendar(activity);

  onMount(async () => {
    await tick();
    if (scrollEl) {
      scrollEl.scrollLeft = scrollEl.scrollWidth;
    }
  });
</script>

<div class="qwb-activity-wrap">
  <div class="qwb-activity-layout">
    <div class="qwb-activity-summary">
      <span><strong>{summary.total}</strong><small>一年更新</small></span>
      <span><strong>{summary.activeDays}</strong><small>活跃天数</small></span>
      <span><strong>{summary.currentStreak}</strong><small>当前连续</small></span>
      <span><strong>{summary.longestStreak}</strong><small>最长连续</small></span>
    </div>
    <div class="qwb-activity-map">
      <div bind:this={scrollEl} class="qwb-activity-scroll" aria-label="最近一年笔记活动热力图">
        <div class="qwb-activity-weekdays" aria-hidden="true"><span>一</span><span></span><span>三</span><span></span><span>五</span><span></span><span>日</span></div>
        <div class="qwb-activity-grid">
          {#each cells as cell (cell.date)}
            <span class={`level-${cell.level}`} class:out-of-range={!cell.inRange} title={`${cell.date} · ${cell.count} 次更新`} aria-label={`${cell.date}，${cell.count} 次更新`}></span>
          {/each}
        </div>
      </div>
      <div class="qwb-activity-legend"><small>少</small>{#each [0, 1, 2, 3, 4] as level}<i class={`level-${level}`}></i>{/each}<small>多</small></div>
    </div>
  </div>
</div>
