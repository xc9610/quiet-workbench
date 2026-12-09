<script context="module" lang="ts">
  let instanceCount = 0;
</script>
<script lang="ts">
  import type { TaskRecord } from "../core/types";
  import type { TaskPatch } from "../domain/task-presentation";
  import { deadlineOverdue, missedPlan, quickPlanDate, taskDateText, taskTitle } from "../domain/task-presentation";
  import { formatDate } from "../services/template-service";
  import { stableHash } from "../domain/markdown";

  export let task: TaskRecord;
  export let writesEnabled = false;
  export let busy = false;
  export let onUpdate: (task: TaskRecord, patch: TaskPatch) => void;
  export let onOpen: (task: TaskRecord) => void;
  export let onAdvancedEdit: (task: TaskRecord) => void = () => {};
  export let onMove: (task: TaskRecord) => void = () => {};
  export let onMigrate: (task: TaskRecord) => void = () => {};
  export let allowMove = false;
  let expanded = false;
  let planEl: HTMLDetailsElement;
  let planned = "";
  let deadline = "";
  let priority: TaskRecord["priority"] = "normal";
  let openUpward = false;
  let syncedRevision = "";
  const instance = ++instanceCount;
  $: today = formatDate(new Date(), "YYYY-MM-DD");
  $: title = taskTitle(task);
  $: detailId = `qwb-task-${instance}-${stableHash(task.id)}`;
  $: if (!expanded || (task.revision !== syncedRevision && !busy)) {
    planned = task.scheduled ?? "";
    deadline = task.due ?? "";
    priority = task.priority ?? "normal";
    syncedRevision = task.revision;
  }
  $: readOnly = !writesEnabled || busy || task.scope === "meeting-draft";

  function toggle() {
    expanded = !expanded;
    planned = task.scheduled ?? "";
    deadline = task.due ?? "";
    priority = task.priority ?? "normal";
  }
  function plan(date: string | null) {
    onUpdate(task, { scheduled: date });
    if (planEl) planEl.open = false;
  }
  function positionPlan() {
    const bounds = planEl.getBoundingClientRect();
    openUpward = bounds.bottom + 330 > planEl.ownerDocument.defaultView!.innerHeight && bounds.top > 330;
  }
  function save() {
    const patch: TaskPatch = {};
    if (planned !== (task.scheduled ?? "")) patch.scheduled = planned || null;
    if (deadline !== (task.due ?? "")) patch.due = deadline || null;
    if (priority !== (task.priority ?? "normal")) patch.priority = priority;
    if (Object.keys(patch).length) onUpdate(task, patch);
  }
  function handleKey(event: KeyboardEvent) {
    if (event.key === "Escape" && event.target instanceof Node && planEl?.contains(event.target)) {
      event.preventDefault();
      event.stopPropagation();
      planEl.open = false;
      planEl.querySelector("summary")?.focus();
    }
  }
  function managePopoverKeys(node: HTMLDivElement) {
    node.addEventListener("keydown", handleKey);
    return { destroy() { node.removeEventListener("keydown", handleKey); } };
  }
</script>

<article class="qwb-action-item" class:is-ended={task.completed} class:is-expanded={expanded} class:is-busy={busy}>
  <div class="qwb-action-line">
    {#if task.cancelled}
      <button class="qwb-action-restore" disabled={readOnly} aria-label={`恢复：${title}`} on:click={() => onUpdate(task, { cancelled: false, completed: false })}>恢复</button>
    {:else}<label class="qwb-action-check">
      <input type="checkbox" checked={task.completed} disabled={readOnly} aria-label={`${task.completed ? "恢复" : "完成"}：${title}`}
        on:change={(event) => onUpdate(task, { completed: event.currentTarget.checked })} />
    </label>{/if}
    <button class="qwb-action-title" aria-expanded={expanded} aria-controls={detailId} title={title} disabled={busy} on:click={toggle}>
      <span>{#if task.priority === "highest" || task.priority === "high"}<b class="qwb-action-important" title="高优先级" aria-label="高优先级">!</b>{/if}{title}</span>
      <small>{task.sourceName}{task.heading ? ` · ${task.heading}` : ""}{task.scope === "meeting-draft" ? " · 待确认行动" : ""}</small>
    </button>
    <span class="qwb-action-date" class:is-overdue={deadlineOverdue(task, today)} class:is-missed={missedPlan(task, today)}>{taskDateText(task, today)}</span>
    {#if !task.completed && task.scope !== "meeting-draft"}
      <details class="qwb-plan-popover" class:opens-up={openUpward} bind:this={planEl}>
        <summary aria-label={`安排：${title}`} title="安排日期" on:click={positionPlan}>安排</summary>
        <div class="qwb-plan-menu" use:managePopoverKeys>
          <strong>何时处理</strong>
          <button disabled={readOnly} on:click={() => plan(quickPlanDate("today", today))}>今天</button>
          <button disabled={readOnly} on:click={() => plan(quickPlanDate("tomorrow", today))}>明天</button>
          <button disabled={readOnly} on:click={() => plan(quickPlanDate("week", today))}>一周后</button>
          <label>选日期<input aria-label="计划日期" type="date" value={task.scheduled ?? ""} disabled={readOnly}
            on:change={(event) => event.currentTarget.value && plan(event.currentTarget.value)} /></label>
          <button disabled={readOnly || !task.scheduled} on:click={() => plan(null)}>取消安排</button>
          <small>仅调整计划，保留截止日期。</small>
        </div>
      </details>
    {/if}
  </div>
  {#if expanded}
    <div id={detailId} class="qwb-action-detail">
      <p class="qwb-action-original">{task.text}</p>
      <div class="qwb-action-fields">
        <label>计划日期<input type="date" bind:value={planned} disabled={readOnly} /></label>
        <label>截止日期<input type="date" bind:value={deadline} disabled={readOnly} /></label>
        <label>优先级<select bind:value={priority} disabled={readOnly}><option value="highest">最高</option><option value="high">高</option><option value="normal">普通</option><option value="low">低</option><option value="lowest">最低</option></select></label>
      </div>
      {#if task.start}<p class="qwb-action-help">最早可开始：{task.start}</p>{/if}
      <footer class="qwb-action-tools">
        <button disabled={busy} on:click={() => onOpen(task)}>打开任务与资料</button>
        {#if task.scope === "meeting-draft"}<button disabled={!writesEnabled || busy} on:click={() => onMigrate(task)}>确认归属</button>
        {:else}
          {#if allowMove}<button disabled={readOnly} on:click={() => onMove(task)}>调整归属</button>{/if}
          <button disabled={readOnly} on:click={() => onAdvancedEdit(task)}>更多编辑</button>
          {#if !task.cancelled}<button disabled={readOnly} on:click={() => onUpdate(task, { cancelled: true })}>取消任务</button>{/if}
          <button class="qwb-action-save" disabled={readOnly || (planned === (task.scheduled ?? "") && deadline === (task.due ?? "") && priority === (task.priority ?? "normal"))} on:click={save}>保存修改</button>
        {/if}
      </footer>
    </div>
  {/if}
</article>
