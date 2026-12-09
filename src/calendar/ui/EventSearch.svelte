<script lang="ts">
  import { setIcon } from "obsidian";
  import type { CalendarEntry } from "../../domain/calendar-entries";

  export let entries: CalendarEntry[] = [];
  export let onSelectEntry: (entry: CalendarEntry) => void = () => {};
  export let onClose: () => void = () => {};

  let query = "";

  $: normalizedQuery = query.trim().toLocaleLowerCase("zh-CN");
  $: matches = normalizedQuery
    ? entries
        .filter((e) =>
          e.title.toLocaleLowerCase("zh-CN").includes(normalizedQuery)
          || e.subtitle.toLocaleLowerCase("zh-CN").includes(normalizedQuery)
          || (e.location ?? "").toLocaleLowerCase("zh-CN").includes(normalizedQuery)
          || (e.calendarName ?? "").toLocaleLowerCase("zh-CN").includes(normalizedQuery)
          || e.date.includes(normalizedQuery)
        )
        .slice(0, 30)
    : entries.slice(0, 15);

  function obsidianIcon(node: HTMLElement, name: string) {
    setIcon(node, name);
    return { update(next: string) { setIcon(node, next); } };
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") onClose();
  }
</script>

<div class="qwb-cal-search-backdrop" role="presentation" on:click|self={onClose} on:keydown={handleKeydown}>
  <div class="qwb-cal-search-panel" role="dialog" aria-modal="true" aria-label="搜索日程与会议">
    <div class="qwb-cal-search-bar">
      <span class="qwb-cal-search-icon" use:obsidianIcon={"search"} aria-hidden="true"></span>
      <!-- svelte-ignore a11y-autofocus -->
      <input
        type="search"
        class="qwb-cal-search-input"
        placeholder="搜索日程标题、地点、日历来源或日期（如 2026-12）…"
        bind:value={query}
        autofocus
      />
      <button
        type="button"
        class="qwb-cal-icon-btn"
        use:obsidianIcon={"x"}
        aria-label="关闭搜索"
        title="关闭 (Esc)"
        on:click={onClose}
      ></button>
    </div>

    <div class="qwb-cal-search-results">
      {#each matches as entry (entry.id)}
        <button
          type="button"
          class="qwb-cal-search-item"
          on:click={() => {
            onSelectEntry(entry);
            onClose();
          }}
        >
          <span class="qwb-cal-search-date">
            <strong>{entry.date}</strong>
            <small>{entry.time || "全天"}</small>
          </span>
          <span class="qwb-cal-search-body">
            <strong>{entry.title}</strong>
            <small>{entry.subtitle}{entry.location ? ` · ${entry.location}` : ""}</small>
          </span>
          <em class="qwb-cal-badge" data-kind={entry.kind}>
            {entry.kind === "meeting" ? "纪要" : entry.kind === "task" ? "任务" : "日程"}
          </em>
        </button>
      {:else}
        <p class="qwb-cal-search-empty">没有找到匹配的日程或会议。</p>
      {/each}
    </div>
  </div>
</div>
