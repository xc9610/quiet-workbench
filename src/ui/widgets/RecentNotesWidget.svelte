<script lang="ts">
  import { setIcon } from "obsidian";
  import type { RecentNoteSummary } from "../controller";

  export let pinnedPaths: string[] = [];
  export let recentNotes: RecentNoteSummary[] = [];
  export let limit = 12;
  export let onOpen: (path: string) => void;
  export let onTogglePin: (path: string) => void;

  function obsidianIcon(node: HTMLElement, name: string) {
    setIcon(node, name);
    return {
      update(next: string) {
        setIcon(node, next);
      }
    };
  }

  function noteName(path: string): string {
    const base = path.split("/").pop() ?? path;
    return base.replace(/\.md$/iu, "");
  }

  function noteFolder(path: string): string {
    const parts = path.split("/");
    parts.pop();
    return parts.join("/");
  }

  function relativeTime(mtime: number): string {
    const diffMin = Math.max(0, Math.floor((Date.now() - mtime) / 60_000));
    if (diffMin < 1) return "刚刚";
    if (diffMin < 60) return `${diffMin} 分钟前`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr} 小时前`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 7) return `${diffDay} 天前`;
    return new Date(mtime).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
  }

  $: pinnedSet = new Set(pinnedPaths);
  $: unpinnedRecent = recentNotes.filter((item) => !pinnedSet.has(item.path)).slice(0, limit);
</script>

<div class="qwb-recent-notes">
  {#if pinnedPaths.length}
    <div class="qwb-recent-section">
      <div class="qwb-recent-heading">置顶</div>
      {#each pinnedPaths as path (path)}
        <div class="qwb-recent-row is-pinned">
          <button type="button" class="qwb-recent-open" on:click={() => onOpen(path)}>
            <strong>{noteName(path)}</strong>
            {#if noteFolder(path)}<small>{noteFolder(path)}</small>{/if}
          </button>
          <button
            type="button"
            class="qwb-recent-pin is-active"
            aria-label="取消置顶"
            title="取消置顶"
            on:click={() => onTogglePin(path)}
            use:obsidianIcon={"pin-off"}
          ></button>
        </div>
      {/each}
    </div>
  {/if}

  <div class="qwb-recent-section">
    {#if pinnedPaths.length}<div class="qwb-recent-heading">最近更新</div>{/if}
    {#each unpinnedRecent as note (note.path)}
      <div class="qwb-recent-row">
        <button type="button" class="qwb-recent-open" on:click={() => onOpen(note.path)}>
          <strong>{note.name}</strong>
          <small>{note.folder || "根目录"} · {relativeTime(note.mtime)}</small>
        </button>
        <button
          type="button"
          class="qwb-recent-pin"
          aria-label="置顶笔记"
          title="置顶到上方"
          on:click={() => onTogglePin(note.path)}
          use:obsidianIcon={"pin"}
        ></button>
      </div>
    {:else}
      <p class="qwb-empty">暂无最近编辑的笔记。</p>
    {/each}
  </div>
</div>
