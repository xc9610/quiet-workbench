<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { currentDayPhase } from "../core/day-phase";
  import { Platform, setIcon } from "obsidian";
  import type { TaskRecord, TaskScope } from "../core/types";
  import {
    effectiveTaskDate,
    suggestedTaskBoardDrop,
    type TaskBoardDateColumn
  } from "../domain/widget-data";
  import { resolveEntityReference } from "../domain/focus";
  import { matchesProjectType, PROJECT_TYPES, type ProjectType } from "../domain/project-type";
  import type { WorkbenchController, WorkbenchSnapshot } from "../ui/controller";
  import { EMPTY_SNAPSHOT } from "../ui/controller";
  import { matchesTaskStatus, type TaskStatusFilter } from "../domain/task-calendar";
  import TaskItem from "../ui/TaskItem.svelte";
  import SearchableSelect from "../ui/SearchableSelect.svelte";
  import { compareTaskRows, groupTasks, matchesTaskList, searchTask, TASK_LIST_VIEWS,
    type TaskGrouping, type TaskListView, type TaskPatch } from "../domain/task-presentation";

  import { subscribeVisible } from "../ui/view-subscription";
  let shellEl: HTMLElement;
  export let controller: WorkbenchController;
  export let initialView: "list" | "board" = "list";
  export let onViewChange: (view: "list" | "board") => void = () => {};

  type BoardMode = "timeline" | "status";
  type ScopeFilter = TaskScope | "all";
  type TimelineColumnId = TaskBoardDateColumn;
  type ColumnId = TimelineColumnId | "todo" | "doing" | "waiting" | "cancelled";

  interface BoardColumn {
    id: ColumnId;
    title: string;
    hint: string;
    tone: string;
    tasks: TaskRecord[];
  }

  const timelineColumns: Omit<BoardColumn, "tasks">[] = [
    { id: "backlog", title: "Backlog", hint: "七天以后", tone: "backlog" },
    { id: "due", title: "今天与过去", hint: "计划错过不等于截止逾期", tone: "due" },
    { id: "next-seven", title: "未来 7 天", hint: "即将到期", tone: "next" },
    { id: "undated", title: "无日期", hint: "尚未排期", tone: "undated" },
    { id: "done", title: "已完成", hint: "最近完成项", tone: "done" },
    { id: "cancelled", title: "已取消", hint: "保留记录，可恢复", tone: "cancelled" }
  ];

  const statusColumns: Omit<BoardColumn, "tasks">[] = [
    { id: "todo", title: "待办", hint: "默认状态", tone: "backlog" },
    { id: "doing", title: "进行中", hint: "#doing / #进行中", tone: "next" },
    { id: "waiting", title: "等待", hint: "#waiting / #blocked", tone: "due" },
    { id: "done", title: "已完成", hint: "已勾选", tone: "done" },
    { id: "cancelled", title: "已取消", hint: "保留记录，可恢复", tone: "cancelled" }
  ];

  let snapshot: WorkbenchSnapshot = controller.getSnapshot() ?? EMPTY_SNAPSHOT;
  let mode: BoardMode = "timeline";
  let layout = initialView;
  let status: TaskStatusFilter = "all";
  let today = localDateKey(new Date());
  let listView: TaskListView = "today";
  let grouping: TaskGrouping = "section";
  let focused = false;
  let searchEl: HTMLInputElement;
  let scope: ScopeFilter = "all";
  let projectTypeFilter: "all" | ProjectType = "all";
  let clientFilter = "all";
  let priorityFilter: "all" | NonNullable<TaskRecord["priority"]> = "all";
  let query = "";
  let unsubscribe = () => {};
  let busyKey = "";
  let message = "";
  let editingKey = "";
  let editingTask: TaskRecord | undefined;
  let migratingKey = "";
  let migratingTask: TaskRecord | undefined;
  let migrationTarget = "";
  let movingTask: TaskRecord | undefined;
  let moveTarget = "";
  let editDue = "";
  let editPriority: TaskRecord["priority"] = "normal";
  let editCompleted: boolean | undefined;
  let editReason = "";
  let draggedTask: TaskRecord | undefined;
  let dragOverColumn: TimelineColumnId | undefined;
  const isDesktop = !Platform.isMobile;

  function obsidianIcon(node: HTMLElement, name: string) {
    setIcon(node, name);
    return { update(next: string) { setIcon(node, next); } };
  }

  function splitRelatedValues(value: string): string[] {
    const links = [...value.matchAll(/\[\[([^\]]+)\]\]/gu)].map((match) => `[[${match[1]}]]`);
    return links.length ? links : value.split(/[、,，;]/u).map((entry) => entry.trim()).filter(Boolean);
  }

  function taskProjectFor(task: TaskRecord) {
    if (task.scope === "project") return snapshot.projects.find((project) => project.path === task.path);
    if (task.scope === "meeting-draft") {
      const meeting = snapshot.meetings.find((entry) => entry.path === task.path);
      return resolveEntityReference(meeting?.project, snapshot.projects);
    }
    return undefined;
  }

  function taskClientPathsFor(task: TaskRecord): string[] {
    if (task.scope === "client") return [task.path];
    const sourceProject = task.scope === "project" ? snapshot.projects.find((project) => project.path === task.path) : undefined;
    const sourceMeeting = task.scope === "meeting-draft" ? snapshot.meetings.find((meeting) => meeting.path === task.path) : undefined;
    const relatedProject = sourceProject ?? resolveEntityReference(sourceMeeting?.project, snapshot.projects);
    const values = [sourceMeeting?.client, relatedProject?.client].filter((value): value is string => Boolean(value));
    return [...new Set(
      values.flatMap(splitRelatedValues)
        .map((value) => resolveEntityReference(value, snapshot.clients)?.path)
        .filter((value): value is string => Boolean(value))
    )];
  }

  $: clientFilterOptions = snapshot.clients
    .map((client) => ({ path: client.path, name: client.name }))
    .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));

  $: hasActiveFilters = scope !== "all"
    || projectTypeFilter !== "all"
    || clientFilter !== "all"
    || priorityFilter !== "all"
    || Boolean(query.trim())
    || (layout === "board" && status !== "all");

  function resetFilters(): void {
    scope = "all";
    projectTypeFilter = "all";
    clientFilter = "all";
    priorityFilter = "all";
    query = "";
    if (layout === "board") status = "all";
  }

  $: filteredTasks = snapshot.tasks
    .filter((task) => !task.migrated)
    .filter((task) => scope === "all" || task.scope === scope)
    .filter((task) => matchesTaskStatus(task, status))
    .filter((task) => projectTypeFilter === "all" || matchesProjectType(taskProjectFor(task)?.projectType, projectTypeFilter))
    .filter((task) => clientFilter === "all" || taskClientPathsFor(task).includes(clientFilter))
    .filter((task) => priorityFilter === "all" || (task.priority ?? "normal") === priorityFilter)
    .filter((task) => searchTask(task, query))
    .sort(compareTasks);
  $: columns = (mode === "timeline" ? timelineColumns : statusColumns).map((column) => ({
    ...column,
    tasks: filteredTasks.filter((task) => bucketFor(task, mode) === column.id)
  }));
  $: today = (snapshot.scannedAt, localDateKey(new Date()));
  $: dayPhase = (snapshot.scannedAt, currentDayPhase());
  $: onViewChange(layout);

  export function selectView(next: "list" | "board"): void {
    layout = next;
    if (next === "list") status = "all";
    finishDrag();
  }
  $: listTasks = filteredTasks.filter((task) => matchesTaskList(task, listView, today)).sort((a, b) => compareTaskRows(a, b, today));
  $: groups = groupTasks(listTasks, grouping);
  $: navViews = TASK_LIST_VIEWS.map((view) => ({ ...view, count: filteredTasks.filter((task) => matchesTaskList(task, view.id, today)).length }));
  $: heroOverdueCount = navViews.find((v) => v.id === "overdue")?.count ?? 0;
  $: heroTodayCount = navViews.find((v) => v.id === "today")?.count ?? 0;
  $: heroUpcomingCount = navViews.find((v) => v.id === "upcoming")?.count ?? 0;
  $: heroOpenCount = navViews.find((v) => v.id === "all")?.count ?? 0;
  function jumpToTaskListView(target: TaskListView): void {
    listView = target;
    selectView("list");
  }
  $: currentView = TASK_LIST_VIEWS.find((view) => view.id === listView)!;
  $: targets = [...snapshot.projects, ...snapshot.clients].map((entry) => ({ value: entry.path, label: entry.name, description: entry.kind === "project" ? "项目" : "客户" }));

  onMount(() => {
    const subscription = subscribeVisible(controller, shellEl, (next) => (snapshot = next));
    unsubscribe = () => subscription.dispose();
  });
  onDestroy(() => unsubscribe());

  function taskKey(task: TaskRecord): string {
    return `${task.scope}:${task.path}:${task.line}:${task.id}`;
  }

  function taskDate(task: TaskRecord): string | undefined {
    return normalizeDate(effectiveTaskDate(task));
  }

  function taskDue(task: TaskRecord): string | undefined {
    return normalizeDate(task.due);
  }

  function normalizeDate(value?: string): string | undefined {
    return value?.match(/\d{4}-\d{2}-\d{2}/)?.[0];
  }

  function localDateKey(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function daysFromToday(days: number): string {
    const date = new Date();
    date.setHours(12, 0, 0, 0);
    date.setDate(date.getDate() + days);
    return localDateKey(date);
  }

  function bucketFor(task: TaskRecord, boardMode: BoardMode): ColumnId {
    if (task.cancelled) return "cancelled";
    if (task.completed) return "done";
    if (boardMode === "status") return statusBucket(task);
    const date = taskDate(task);
    if (!date) return "undated";
    const today = localDateKey(new Date());
    if (date <= today) return "due";
    if (date <= daysFromToday(7)) return "next-seven";
    return "backlog";
  }

  function statusBucket(task: TaskRecord): ColumnId {
    const text = task.text.toLocaleLowerCase("zh-CN");
    if (/#(?:doing|in-progress)\b/u.test(text) || /#进行中(?=\s|$)/u.test(text) || /status::\s*(?:doing|in-progress|进行中)/u.test(text)) return "doing";
    if (/#(?:waiting|blocked)\b/u.test(text) || /#(?:等待|阻塞)(?=\s|$)/u.test(text) || /status::\s*(?:waiting|blocked|等待|阻塞)/u.test(text)) return "waiting";
    return "todo";
  }

  function compareTasks(left: TaskRecord, right: TaskRecord): number {
    if (Boolean(left.cancelled) !== Boolean(right.cancelled)) return left.cancelled ? 1 : -1;
    if (left.completed !== right.completed) return left.completed ? 1 : -1;
    const leftDate = taskDate(left) ?? "9999-12-31";
    const rightDate = taskDate(right) ?? "9999-12-31";
    return leftDate.localeCompare(rightDate) || priorityRank(left.priority) - priorityRank(right.priority) || left.text.localeCompare(right.text, "zh-CN");
  }

  function priorityRank(priority?: TaskRecord["priority"]): number {
    return ({ highest: 0, high: 1, normal: 2, low: 3, lowest: 4 } as const)[priority ?? "normal"];
  }

  function sourceLabel(task: TaskRecord): string {
    return task.scope === "project" ? "项目" : task.scope === "client" ? "客户行动" : "会议草稿";
  }

  async function run(task: TaskRecord, action: () => Promise<unknown>, success: string): Promise<boolean> {
    if (busyKey) return false;
    const key = taskKey(task);
    busyKey = key;
    message = "";
    try {
      await action();
      message = success;
      return true;
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
      snapshot = { ...snapshot };
      return false;
    } finally {
      busyKey = "";
    }
  }

  function updateTask(task: TaskRecord, patch: TaskPatch): void {
    void run(task, () => controller.updateTask(task, patch), patch.scheduled !== undefined ? "计划已更新，截止日期保持不变" : "任务已更新");
  }

  function beginMove(task: TaskRecord): void {
    movingTask = task;
    moveTarget = "";
    migratingKey = "";
    cancelEdit();
    message = "";
  }

  async function saveMove(): Promise<void> {
    if (!movingTask || !moveTarget) return;
    if (await run(movingTask, () => controller.moveTask(movingTask!, moveTarget), "任务已调整归属；来源保留链接，可撤销")) movingTask = undefined;
  }

  function beginEdit(task: TaskRecord): void {
    editingKey = taskKey(task);
    editingTask = { ...task };
    migratingKey = "";
    editDue = taskDue(task) ?? "";
    editPriority = task.priority ?? "normal";
    editCompleted = undefined;
    editReason = "";
    message = "";
  }

  async function beginPreferredEdit(task: TaskRecord): Promise<void> {
    if (busyKey) return;
    if (!controller.tasksIntegrationAvailable()) {
      beginEdit(task);
      return;
    }
    const key = taskKey(task);
    busyKey = key;
    message = "";
    try {
      const result = await controller.editTaskWithTasks(task);
      if (result === "committed") message = "任务已通过 Tasks 更新";
      else if (result === "unavailable") beginEdit(task);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    } finally {
      busyKey = "";
    }
  }

  function beginMigration(task: TaskRecord): void {
    migratingKey = taskKey(task);
    migratingTask = task;
    editingKey = "";
    editingTask = undefined;
    migrationTarget = "";
    message = "";
  }

  async function saveMigration(task: TaskRecord): Promise<void> {
    if (!migrationTarget) {
      message = "请先选择迁移目标项目或客户。";
      return;
    }
    const targetName = [...snapshot.projects, ...snapshot.clients].find((entry) => entry.path === migrationTarget)?.name ?? migrationTarget;
    if (await run(task, () => controller.migrateMeetingTask(task, migrationTarget), `已迁移到「${targetName}」`)) {
      migratingKey = "";
      migratingTask = undefined;
      migrationTarget = "";
    }
  }

  function cancelEdit(): void {
    editingKey = "";
    editingTask = undefined;
    editCompleted = undefined;
    editReason = "";
  }

  async function undo(): Promise<void> {
    if (busyKey) return;
    busyKey = "undo";
    message = "";
    try {
      await controller.undoLastTransaction();
      message = "已撤销上一次操作";
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    } finally {
      busyKey = "";
    }
  }

  async function saveEdit(): Promise<void> {
    if (!editingTask) return;
    const task = editingTask;
    const patch: { completed?: boolean; due?: string | null; priority?: TaskRecord["priority"] } = {};
    const currentDate = taskDue(task) ?? "";
    if (editDue !== currentDate) patch.due = editDue || null;
    if (editPriority !== (task.priority ?? "normal")) patch.priority = editPriority;
    if (editCompleted !== undefined && editCompleted !== task.completed) patch.completed = editCompleted;
    if (Object.keys(patch).length === 0) {
      cancelEdit();
      return;
    }
    const success = editReason ? "任务已移动" : "任务已更新";
    if (await run(task, () => controller.updateTask(task, patch), success)) cancelEdit();
  }

  function handleBoardKeydown(event: KeyboardEvent): void {
    // Ignore Esc pressed in another pane or window.
    const target = event.target;
    const inBoard = target instanceof Node && shellEl?.contains(target);
    const onActivePage = target === shellEl?.ownerDocument.body && Boolean(shellEl?.closest(".workspace-leaf.mod-active"));
    if (!inBoard && !onActivePage) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f" && !movingTask && !migratingKey && !editingKey) {
      event.preventDefault();
      searchEl?.focus();
      return;
    }
    if (event.key === "Escape" && !event.defaultPrevented) {
      if (movingTask && !busyKey) movingTask = undefined;
      else if (migratingKey && !busyKey) { migratingKey = ""; migratingTask = undefined; }
      else if (editingKey && !busyKey) cancelEdit();
      else if (focused) focused = false;
    }
  }

  /** Moves focus into the confirmation dialog so keyboard users land on it. */
  function focusOnMount(node: HTMLElement) {
    const previous = node.ownerDocument.activeElement;
    node.focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const controls = [...node.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]')];
      const first = controls[0];
      const last = controls.at(-1);
      const active = node.ownerDocument.activeElement;
      if (event.shiftKey && (active === first || active === node)) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (active === last || active === node)) { event.preventDefault(); first?.focus(); }
    };
    node.addEventListener("keydown", trap);
    return { destroy() { node.removeEventListener("keydown", trap); if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); } };
  }

  function canDrag(task: TaskRecord): boolean {
    return isDesktop
      && controller.settings.writesEnabled
      && mode === "timeline"
      && task.scope !== "meeting-draft"
      && !task.cancelled
      && !task.scheduled
      && !busyKey;
  }

  function dragHint(task: TaskRecord): string {
    if (!isDesktop) return "移动端请使用编辑 / 改期。";
    if (mode !== "timeline") return "按状态视图暂不支持拖拽。";
    if (task.scope === "meeting-draft") return "会议草稿必须先迁移。";
    if (task.cancelled) return "已取消任务请先恢复。";
    if (task.scheduled) return "含计划日期的任务请使用编辑 / 改期。";
    return "拖到其他日期列；放下后确认再写入。";
  }

  function startDrag(event: DragEvent, task: TaskRecord): void {
    if (!canDrag(task)) {
      event.preventDefault();
      return;
    }
    draggedTask = task;
    event.dataTransfer?.setData("text/plain", task.id);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
  }

  function finishDrag(): void {
    draggedTask = undefined;
    dragOverColumn = undefined;
  }

  function allowDrop(event: DragEvent, column: ColumnId): void {
    if (!draggedTask || mode !== "timeline" || !isTimelineColumn(column)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    dragOverColumn = column;
  }

  function dropTask(event: DragEvent, column: ColumnId): void {
    event.preventDefault();
    const task = draggedTask;
    finishDrag();
    if (!task || mode !== "timeline" || !isTimelineColumn(column) || bucketFor(task, mode) === column) return;
    editingKey = taskKey(task);
    editingTask = { ...task };
    migratingKey = "";
    editPriority = task.priority ?? "normal";
    const suggestion = suggestedTaskBoardDrop(column, localDateKey(new Date()), task.completed);
    editCompleted = suggestion.completed;
    editDue = suggestion.due === null ? "" : suggestion.due ?? taskDue(task) ?? "";
    editReason = column === "done"
      ? "将任务移入“已完成”。确认后才会勾选原 Markdown 任务。"
      : `将任务移入“${timelineColumns.find((entry) => entry.id === column)?.title ?? column}”。已填入建议日期，可先调整再保存。`;
    message = "";
  }

  function isTimelineColumn(column: ColumnId): column is TimelineColumnId {
    return ["backlog", "due", "next-seven", "undated", "done"].includes(column);
  }

  async function refresh(): Promise<void> {
    message = "";
    try {
      await controller.refresh();
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
  }
</script>

<svelte:window on:keydown={handleBoardKeydown} />

<div bind:this={shellEl} class="qwb-task-board" class:is-focused={focused}>
  <header class="qwb-task-board-header qwb-ambient-surface" data-phase={dayPhase}>
    <div class="qwb-task-board-header-top">
      <div class="qwb-task-board-heading">
        <h1>任务</h1>
        <p>项目任务、客户行动和会议草稿 · 列表与看板同步</p>
      </div>
      <div class="qwb-task-board-actions qwb-page-nav" role="toolbar" aria-label="Asterism 页面导航与任务看板操作">
        <span class:enabled={controller.settings.writesEnabled} class="qwb-task-board-write-state">
          <i></i>{controller.settings.writesEnabled ? "可编辑" : "只读诊断"}
        </span>
        <span class="qwb-page-nav-divider" aria-hidden="true"></span>
        <button class="qwb-task-board-icon-button" use:obsidianIcon={"asterism-mark"} aria-label="打开工作台" title="工作台" on:click={() => controller.openWorkbench()}></button>
        <button class="qwb-task-board-icon-button is-current" use:obsidianIcon={"list-todo"} aria-label="当前页面：任务看板" title="任务看板" aria-current="page" on:click={() => controller.openTaskBoard()}></button>
        <button class="qwb-task-board-icon-button" use:obsidianIcon={"clipboard-check"} aria-label="打开项目审阅" title="项目审阅" on:click={() => controller.openProjectReview()}></button>
        <button class="qwb-task-board-icon-button" use:obsidianIcon={"calendar-days"} aria-label="打开完整日程" title="完整日程" on:click={() => controller.openCalendar()}></button>
        <button class="qwb-task-board-icon-button" use:obsidianIcon={"panel-right-open"} aria-label="打开上下文侧栏" title="上下文侧栏" on:click={() => controller.openContextPanel()}></button>
        <span class="qwb-page-nav-divider" aria-hidden="true"></span>
        <button class="qwb-task-board-icon-button" use:obsidianIcon={"refresh-cw"} aria-label="刷新任务" title="刷新" on:click={refresh}></button>
        <button class="qwb-task-board-icon-button" use:obsidianIcon={"undo-2"} disabled={!controller.settings.writesEnabled || Boolean(busyKey) || !snapshot.lastReceipt} aria-label="撤销上一次操作" title="撤销上一次操作" on:click={undo}></button>
      </div>
    </div>
    <div class="qwb-task-board-summary" role="group" aria-label="任务状态速览">
      <button type="button" class="qwb-task-hero-pill" class:is-danger={heroOverdueCount > 0} class:is-active={layout === "list" && listView === "overdue"} on:click={() => jumpToTaskListView("overdue")}>
        <span>逾期</span><b>{heroOverdueCount}</b>
      </button>
      <button type="button" class="qwb-task-hero-pill" class:is-accent={heroTodayCount > 0} class:is-active={layout === "list" && listView === "today"} on:click={() => jumpToTaskListView("today")}>
        <span>今天</span><b>{heroTodayCount}</b>
      </button>
      <button type="button" class="qwb-task-hero-pill" class:is-active={layout === "list" && listView === "upcoming"} on:click={() => jumpToTaskListView("upcoming")}>
        <span>接下来</span><b>{heroUpcomingCount}</b>
      </button>
      <button type="button" class="qwb-task-hero-pill" class:is-active={layout === "list" && listView === "all"} on:click={() => jumpToTaskListView("all")}>
        <span>全部待办</span><b>{heroOpenCount}</b>
      </button>
    </div>
  </header>

  <div class="qwb-task-board-toolbar">
    <div class="qwb-task-board-segmented" role="group" aria-label="任务布局">
      <button class:active={layout === "list"} aria-pressed={layout === "list"} on:click={() => selectView("list")}>列表</button>
      <button class:active={layout === "board"} aria-pressed={layout === "board"} on:click={() => selectView("board")}>看板</button>
    </div>
    <label>
      <span>来源</span>
      <select bind:value={scope}>
        <option value="all">全部来源</option>
        <option value="project">项目任务</option>
        <option value="client">客户行动</option>
        <option value="meeting-draft">会议草稿</option>
      </select>
    </label>
    <label>
      <span>类型</span>
      <select bind:value={projectTypeFilter} aria-label="按项目类型筛选">
        <option value="all">全部类型</option>
        {#each PROJECT_TYPES as pt}<option value={pt}>{pt}</option>{/each}
      </select>
    </label>
    {#if clientFilterOptions.length > 0}
      <label>
        <span>客户</span>
        <select bind:value={clientFilter} aria-label="按客户筛选">
          <option value="all">全部客户</option>
          {#each clientFilterOptions as client}<option value={client.path}>{client.name}</option>{/each}
        </select>
      </label>
    {/if}
    <label>
      <span>优先级</span>
      <select bind:value={priorityFilter} aria-label="按优先级筛选">
        <option value="all">全部优先级</option>
        <option value="highest">最高</option>
        <option value="high">高</option>
        <option value="normal">普通</option>
        <option value="low">低</option>
      </select>
    </label>
    {#if layout !== "list"}<label><span>状态</span><select bind:value={status}><option value="all">全部状态</option><option value="open">未完成</option><option value="completed">已完成</option><option value="cancelled">已取消</option></select></label>{/if}
    <label class="qwb-task-board-search">
      <span>搜索</span>
      <input bind:this={searchEl} bind:value={query} type="search" placeholder="任务、来源或文件…" aria-keyshortcuts="Meta+F Control+F" />
    </label>
    {#if hasActiveFilters}
      <button type="button" class="qwb-task-board-reset" on:click={resetFilters}>重置</button>
    {/if}
    {#if layout === "list"}
      <label class="qwb-task-board-grouping"><span>分组</span><select bind:value={grouping}><option value="section">项目与小节</option><option value="project">项目</option><option value="none">不分组</option></select></label>
    {:else if layout === "board"}
      <div class="qwb-task-board-segmented" role="group" aria-label="看板分组方式">
        <button class:active={mode === "timeline"} aria-pressed={mode === "timeline"} on:click={() => (mode = "timeline")}>按日期</button>
        <button class:active={mode === "status"} aria-pressed={mode === "status"} on:click={() => (mode = "status")}>按状态</button>
      </div>
    {/if}
    <button class="qwb-task-board-focus" class:active={focused} aria-pressed={focused} on:click={() => (focused = !focused)}>{focused ? "退出专注" : "专注"}</button>
    <strong>{layout === "list" ? listTasks.length : filteredTasks.length} 项</strong>
  </div>

  {#if message}<div class="qwb-task-board-message" role="status" aria-live="polite">{message}</div>{/if}

  <nav class="qwb-task-board-list-nav" class:is-hidden={layout !== "list" || focused} aria-label="任务清单">
    {#each navViews as view (view.id)}
      <button class:active={listView === view.id} aria-current={listView === view.id ? "page" : undefined} on:click={() => { listView = view.id; status = "all"; }}>
        <span>{view.title}</span><small>{view.count}</small>
      </button>
    {/each}
  </nav>

  {#if layout === "list"}
    <main class="qwb-task-board-list" class:is-focused={focused}>
      <header class="qwb-task-list-heading"><div><h2>{currentView.title}</h2><p>{currentView.hint}</p></div><small>{listTasks.length} 项</small></header>
      {#if listTasks.length === 0}
        <section class="qwb-task-list-empty"><strong>{query ? "没有匹配的行动" : currentView.title === "今天" ? "今天暂时没有安排" : "这里暂时没有行动"}</strong><p>{query ? "试试缩短关键词，或更换来源筛选。" : "试试调整日期、分组或查看其他清单。"}</p></section>
      {:else}
        {#each groups as group (group.key)}
          <section class="qwb-task-list-group" aria-label={group.title}>
            {#if grouping !== "none"}
              <header><button title={`打开 ${group.path}`} on:click={() => controller.openPath(group.path)}>{group.title}</button><small>{group.tasks.length}</small></header>
            {/if}
            <div class="qwb-task-list-rows">
              {#each group.tasks as task (taskKey(task))}
                <TaskItem task={task} writesEnabled={controller.settings.writesEnabled} busy={Boolean(busyKey)}
                  allowMove={task.scope !== "meeting-draft" && targets.length > 1}
                  onUpdate={updateTask} onOpen={(item) => controller.openPath(item.path)}
                  onAdvancedEdit={(item) => beginPreferredEdit(item)} onMove={beginMove} onMigrate={beginMigration} />
            {/each}</div>
          </section>
        {/each}
      {/if}
    </main>
  {:else}
  <main class="qwb-task-board-columns" class:status-mode={mode === "status"}>
    {#each columns as column (column.id)}
      <section role="group" aria-label={`${column.title}任务列`} class:drag-over={dragOverColumn === column.id} class="qwb-task-board-column" data-tone={column.tone} on:dragover={(event) => allowDrop(event, column.id)} on:drop={(event) => dropTask(event, column.id)}>
        <header>
          <div><h2>{column.title}</h2><small>{column.hint}</small></div>
          <strong>{column.tasks.length}</strong>
        </header>

        <div class="qwb-task-board-stack">
          {#each column.tasks as task (taskKey(task))}
            <article class:completed={task.completed && !task.cancelled} class:cancelled={task.cancelled} class:busy={busyKey === taskKey(task)} class:draggable={canDrag(task)} class:drop-pending={editingKey === taskKey(task) && Boolean(editReason)} class="qwb-task-board-card">
              <div class="qwb-task-board-card-topline">
                <span class="qwb-task-board-scope {task.scope}">{sourceLabel(task)}</span>
                <span class="qwb-task-board-card-controls">
                {#if mode === "timeline"}<button class="qwb-task-board-drag-handle" use:obsidianIcon={"grip-vertical"} draggable={canDrag(task)} disabled={!canDrag(task)} aria-label={`拖动任务：${task.text}`} title={dragHint(task)} on:dragstart={(event) => startDrag(event, task)} on:dragend={finishDrag}></button>{/if}
                </span>
              </div>

              <TaskItem task={task} writesEnabled={controller.settings.writesEnabled} busy={Boolean(busyKey)}
                allowMove={task.scope !== "meeting-draft" && targets.length > 1}
                onUpdate={updateTask} onOpen={(item) => controller.openPath(item.path)}
                onAdvancedEdit={(item) => beginPreferredEdit(item)} onMove={beginMove} onMigrate={beginMigration} />
            </article>
          {:else}
            <p class="qwb-task-board-empty">这一栏暂时没有任务。</p>
          {/each}
        </div>
      </section>
    {/each}
  </main>
  {/if}

  {#if editingTask}
    <div class="qwb-task-board-drop-backdrop" role="presentation" on:click={(event) => event.currentTarget === event.target && !busyKey && cancelEdit()}>
      <div class="qwb-task-board-drop-dialog" use:focusOnMount role="dialog" aria-modal="true" aria-labelledby="qwb-task-board-drop-title" tabindex="-1">
        <header>
          <div><small>{editReason ? "移动任务" : "编辑任务"}</small><h2 id="qwb-task-board-drop-title">{editReason ? "确认新的任务位置" : "调整任务详情"}</h2></div>
          <button type="button" aria-label="关闭" disabled={Boolean(busyKey)} on:click={cancelEdit}>×</button>
        </header>
        <div class="qwb-task-board-drop-task">
          <strong>{editingTask.text}</strong>
          <span>{sourceLabel(editingTask)} · {editingTask.sourceName}</span>
        </div>
        {#if editReason}<p class="qwb-task-board-edit-reason">{editReason}</p>{/if}
        {#if editCompleted !== true}
          <label><span>新的截止日期</span><input type="date" bind:value={editDue} /></label>
        {:else}
          <div class="qwb-task-board-drop-complete">完成后会保留原截止日期，并在 Markdown 任务上写入完成状态。</div>
        {/if}
        {#if !editReason}<label><span>优先级</span><select bind:value={editPriority}><option value="highest">最高</option><option value="high">高</option><option value="normal">普通</option><option value="low">低</option><option value="lowest">最低</option></select></label>{/if}
        <footer><button type="button" disabled={Boolean(busyKey)} on:click={cancelEdit}>取消</button><button type="button" class="primary" disabled={Boolean(busyKey)} on:click={saveEdit}>{editReason ? "确认移动" : "保存"}</button></footer>
      </div>
    </div>
  {/if}
  {#if migratingTask && migratingKey}
    <div class="qwb-task-board-drop-backdrop" role="presentation" on:click={(event) => { if (event.currentTarget === event.target && !busyKey) { migratingKey = ""; migratingTask = undefined; } }}>
      <div class="qwb-task-board-drop-dialog" use:focusOnMount role="dialog" aria-modal="true" aria-labelledby="qwb-task-migrate-title" tabindex="-1">
        <header><div><small>会议行动</small><h2 id="qwb-task-migrate-title">确认行动归属</h2></div><button type="button" aria-label="关闭" disabled={Boolean(busyKey)} on:click={() => { migratingKey = ""; migratingTask = undefined; }}>×</button></header>
        <div class="qwb-task-board-drop-task"><strong>{migratingTask.text}</strong><span>{migratingTask.sourceName} · 确认后才写入正式任务</span></div>
        <SearchableSelect id="qwb-task-migrate-target" label="目标项目或客户" bind:value={migrationTarget} options={targets} emptyLabel="请选择一个目标" help="沿用现有会议迁移与事务回执，不改变批量迁移规则。" />
        <footer><button type="button" disabled={Boolean(busyKey)} on:click={() => { migratingKey = ""; migratingTask = undefined; }}>取消</button><button type="button" class="primary" disabled={!migrationTarget || Boolean(busyKey)} on:click={() => migratingTask && saveMigration(migratingTask)}>预检并迁移</button></footer>
      </div>
    </div>
  {/if}
  {#if movingTask}
    <div class="qwb-task-board-drop-backdrop" role="presentation" on:click={(event) => event.currentTarget === event.target && !busyKey && (movingTask = undefined)}>
      <div class="qwb-task-board-drop-dialog qwb-task-move-dialog" use:focusOnMount role="dialog" aria-modal="true" aria-labelledby="qwb-task-move-title" tabindex="-1">
        <header><div><small>调整任务归属</small><h2 id="qwb-task-move-title">移动到其他项目或客户</h2></div><button type="button" aria-label="关闭" disabled={Boolean(busyKey)} on:click={() => (movingTask = undefined)}>×</button></header>
        <div class="qwb-task-board-drop-task"><strong>{movingTask.text}</strong><span>{movingTask.sourceName} · 来源将留下指向新任务的链接</span></div>
        <SearchableSelect id="qwb-task-move-target" label="目标项目或客户" bind:value={moveTarget} options={targets.filter((target) => target.value !== movingTask?.path)} placeholder="搜索目标…" emptyLabel="请选择一个目标" help="任务、子任务和备注会作为整体移动；事务成功后保留可撤销记录。" />
        <footer><button type="button" disabled={Boolean(busyKey)} on:click={() => (movingTask = undefined)}>取消</button><button type="button" class="primary" disabled={!moveTarget || Boolean(busyKey)} on:click={saveMove}>{busyKey ? "正在移动…" : "预检并移动"}</button></footer>
      </div>
    </div>
  {/if}
</div>
