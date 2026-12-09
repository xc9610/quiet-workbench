<script lang="ts">
  import type { TaskRecord } from "../../core/types";
  import TaskItem from "../TaskItem.svelte";
  import type { TaskPatch } from "../../domain/task-presentation";
  import WidgetState from "./WidgetState.svelte";
  export let rows: TaskRecord[] = [];
  export let count = 0;
  export let search = "";
  export let writesEnabled = false;
  export let busy = false;
  export let loaded = true;
  export let error = "";
  export let allowAdd = true;
  export let onSearch: (value: string) => void;
  export let onUpdate: (task: TaskRecord, patch: TaskPatch) => void;
  export let onOpen: (path: string) => void;
  export let onMigrate: (task: TaskRecord) => void;
  export let onEdit: (task: TaskRecord) => void;
  export let onAdd: () => void;
  export let onRetry: () => void;
</script>
<div class="qwb-widget-search"><input value={search} aria-label="搜索任务" placeholder="搜索任务" on:input={(event) => onSearch(event.currentTarget.value)} /><span>{count}</span></div>
{#if error}<WidgetState kind="error" message={`刷新失败，保留上次数据。${error}`} actionLabel="重新刷新" onAction={onRetry} />{/if}
{#if !loaded && !rows.length}<WidgetState kind="loading" message="正在读取本地任务…" />{/if}
<div class="qwb-task-list">
  {#each rows as task (task.id)}
    <TaskItem {task} {writesEnabled} {busy} {onUpdate} onOpen={(item) => onOpen(item.path)} onAdvancedEdit={onEdit} onMigrate={onMigrate} />
  {:else}
    {#if loaded}<WidgetState kind={search ? "filtered" : "empty"} message={search ? "当前筛选下没有任务。" : "当前组件范围内没有任务。"} actionLabel={search ? "清除搜索" : ""} onAction={() => onSearch("")} />{/if}
  {/each}
</div>
{#if allowAdd}<button class="qwb-text-action" on:click={onAdd}>＋ 添加项目任务</button>{/if}
