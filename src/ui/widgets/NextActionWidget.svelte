<script lang="ts">
  import { setIcon } from "obsidian";
  import type { TaskRecord } from "../../core/types";
  import type { NextActionCandidate } from "../../domain/next-action";

  export let candidates: NextActionCandidate[] = [];
  export let writesEnabled = false;
  export let busy = false;
  export let onOpenPath: (path: string) => void = () => {};
  export let onOpenReview: () => void = () => {};
  export let onCompleteTask: (task: TaskRecord) => void = () => {};

  let index = 0;
  $: safeIndex = candidates.length > 0 ? index % candidates.length : 0;
  $: current = candidates[safeIndex];

  function obsidianIcon(node: HTMLElement, name: string) {
    setIcon(node, name);
    return { update(next: string) { setIcon(node, next); } };
  }

  function cycleNext(): void {
    if (candidates.length > 1) index = (safeIndex + 1) % candidates.length;
  }

  function openCurrent(): void {
    if (!current) return;
    if (current.kind === "review") onOpenReview();
    else if (current.path) onOpenPath(current.path);
  }
</script>

{#if current}
  <div class={`qwb-next-action is-${current.tier}`}>
    <header class="qwb-next-action-head">
      <span class="qwb-next-action-kicker">
        <span class="qwb-next-action-badge">{current.tierCode} · {current.tierLabel}</span>
        <span>建议优先推进</span>
      </span>
      {#if candidates.length > 1}
        <button type="button" class="qwb-next-action-cycle" on:click={cycleNext} title="查看下一条建议">
          <i use:obsidianIcon={"refresh-cw"}></i>
          <span>换一条（{safeIndex + 1}/{candidates.length}）</span>
        </button>
      {/if}
    </header>

    <button type="button" class="qwb-next-action-body" on:click={openCurrent}>
      <strong>{current.title}</strong>
      <p>{current.reason}</p>
      <span class="qwb-next-action-meta">{current.meta}</span>
    </button>

    <footer class="qwb-next-action-actions">
      {#if current.task && writesEnabled}
        <button
          type="button"
          class="qwb-next-action-done"
          disabled={busy}
          on:click={() => current?.task && onCompleteTask(current.task)}
        >
          <i use:obsidianIcon={"check"}></i>
          <span>标记完成</span>
        </button>
      {/if}
      <button type="button" class="qwb-next-action-open" on:click={openCurrent}>
        <span>{current.kind === "review" ? "进入审阅" : "打开处理"}</span>
        <i use:obsidianIcon={"arrow-up-right"}></i>
      </button>
    </footer>
  </div>
{:else}
  <p class="qwb-empty">当前没有待推进事项，保持好节奏。</p>
{/if}
