<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { Notice, setIcon } from "obsidian";
  import type { WorkbenchController, WorkbenchSnapshot } from "../../ui/controller";
  import type { TaskRecord } from "../../core/types";
  import {
    buildScheduleEntries,
    buildTaskDeadlineEntries,
    groupScheduleAgenda,
    type CalendarEntry
  } from "../../domain/calendar-entries";
  import { buildMonthCalendar, calendarDateLabel, calendarMonthLabel, shiftCalendarMonth } from "../../domain/calendar";
  import { taskTitle } from "../../domain/task-presentation";
  import MiniCal from "./MiniCal.svelte";
  import TimeGrid from "./TimeGrid.svelte";
  import EventSearch from "./EventSearch.svelte";

  type CalendarDisplayMode = "day" | "week" | "month" | "agenda";

  export let controller: WorkbenchController;
  export let initialMode: CalendarDisplayMode = "week";
  export let onModeChange: (mode: CalendarDisplayMode) => void = () => {};

  const WEEKDAY_NAMES = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

  let snapshot: WorkbenchSnapshot = controller.getSnapshot();
  let unsubscribe: (() => void) | undefined;

  let mode: CalendarDisplayMode = initialMode;
  let today = localDateKey(new Date());
  let selectedDate = today;
  let sidebarOpen = true;
  let searchOpen = false;
  let syncing = false;
  let busy = false;
  let activeEntry: CalendarEntry | null = null;

  let hiddenFilters = new Set<string>();

  onMount(() => {
    unsubscribe = controller.subscribe((next) => {
      snapshot = next;
    });
  });

  onDestroy(() => {
    unsubscribe?.();
  });

  function obsidianIcon(node: HTMLElement, name: string) {
    setIcon(node, name);
    return { update(next: string) { setIcon(node, next); } };
  }

  function localDateKey(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function parseDateKey(key: string): Date {
    const [y, m, d] = key.split("-").map(Number);
    return new Date(y, m - 1, d, 12, 0, 0, 0);
  }

  function shiftDate(key: string, days: number): string {
    const d = parseDateKey(key);
    d.setDate(d.getDate() + days);
    return localDateKey(d);
  }

  function weekStartFor(key: string): string {
    const d = parseDateKey(key);
    const mondayOffset = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - mondayOffset);
    return localDateKey(d);
  }

  function setMode(next: CalendarDisplayMode): void {
    mode = next;
    onModeChange(next);
  }

  function movePeriod(delta: number): void {
    if (mode === "day") selectedDate = shiftDate(selectedDate, delta);
    else if (mode === "week") selectedDate = shiftDate(selectedDate, delta * 7);
    else if (mode === "month") {
      const nextMonth = shiftCalendarMonth(selectedDate.slice(0, 7), delta);
      selectedDate = `${nextMonth}-01`;
    } else {
      selectedDate = shiftDate(selectedDate, delta * 14);
    }
  }

  function goToday(): void {
    today = localDateKey(new Date());
    selectedDate = today;
  }

  function toggleFilter(id: string): void {
    const next = new Set(hiddenFilters);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    hiddenFilters = next;
  }

  function relativeDayTag(date: string): string {
    if (date === today) return "今天";
    if (date === shiftDate(today, 1)) return "明天";
    if (date === shiftDate(today, -1)) return "昨天";
    return "";
  }

  function roleBadgeLabel(entry: CalendarEntry): string {
    if (entry.dateRole === "due") return entry.overdue ? "已逾期" : "截止";
    if (entry.kind === "meeting") return "纪要";
    if (entry.kind === "task") return "计划";
    return entry.calendarName || "日程";
  }

  $: remoteSources = (controller.settings.remoteCalendars ?? []).filter((s) => s.enabled && s.kind !== "local");

  $: scheduleEntries = buildScheduleEntries(
    snapshot.tasks,
    snapshot.meetings.map((m) => ({
      path: m.path,
      name: m.name,
      due: m.due,
      startTime: m.startTime,
      endTime: m.endTime,
      project: m.project,
      client: m.client,
      externalUid: m.externalUid
    })),
    snapshot.calendar.events
  );

  $: deadlineEntries = buildTaskDeadlineEntries(snapshot.tasks, today);

  $: allEntries = [...scheduleEntries, ...deadlineEntries];

  $: visibleEntries = allEntries.filter((entry) => {
    if (entry.dateRole === "due" && hiddenFilters.has("__local_due")) return false;
    if (entry.dateRole === "scheduled" && hiddenFilters.has("__local_tasks")) return false;
    if (entry.kind === "meeting" && hiddenFilters.has("__local_meetings")) return false;
    if (entry.kind === "event" && entry.sourceId && hiddenFilters.has(entry.sourceId)) return false;
    return true;
  });

  $: busyDates = new Set(visibleEntries.map((e) => e.date));

  $: weekStart = weekStartFor(selectedDate);
  $: weekDays = Array.from({ length: 7 }, (_, i) => {
    const date = shiftDate(weekStart, i);
    const d = parseDateKey(date);
    return {
      date,
      weekday: WEEKDAY_NAMES[i],
      dayNum: d.getDate(),
      isToday: date === today
    };
  });

  $: activeDays = mode === "day"
    ? weekDays.filter((d) => d.date === selectedDate)
    : weekDays;

  $: selectedDayEntries = entriesForDay(selectedDate);

  $: monthKey = selectedDate.slice(0, 7);
  $: monthCells = buildMonthCalendar(monthKey, today);

  $: agendaGroups = groupScheduleAgenda(visibleEntries, selectedDate, 30);

  $: headerTitle = mode === "month"
    ? calendarMonthLabel(monthKey)
    : mode === "day"
      ? calendarDateLabel(selectedDate)
      : mode === "agenda"
        ? `未来 30 天议程 · ${selectedDate.slice(0, 7)}`
        : `${weekDays[0].date.slice(5)} — ${weekDays[6].date.slice(5)} · ${selectedDate.slice(0, 4)}`;

  $: unscheduledTasks = snapshot.tasks
    .filter((t) => !t.completed && t.scope !== "meeting-draft" && !t.scheduled)
    .slice(0, 14);

  function entriesForDay(date: string): CalendarEntry[] {
    return visibleEntries
      .filter((e) => e.date === date)
      .sort((a, b) => (a.startTime ?? "24:00").localeCompare(b.startTime ?? "24:00") || a.title.localeCompare(b.title, "zh-CN"));
  }

  function accentFor(entry: CalendarEntry): string {
    if (entry.color) return entry.color;
    if (entry.dateRole === "due") return entry.overdue ? "#DC2626" : "#D97706";
    if (entry.kind === "meeting") return "#0D9488";
    if (entry.kind === "task") return "#EA580C";
    return "#2563EB";
  }

  async function handleSync(): Promise<void> {
    if (syncing) return;
    syncing = true;
    try {
      await controller.syncCalendars();
      new Notice("日历同步完成");
    } catch (error) {
      new Notice(`日历同步失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      syncing = false;
    }
  }

  async function handleScheduleTask(task: TaskRecord): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      await controller.scheduleTaskInCalendar(task, selectedDate);
      new Notice(`已将「${task.text}」排期到 ${selectedDate}`);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error));
    } finally {
      busy = false;
    }
  }

  async function handleOpenNote(entry: CalendarEntry): Promise<void> {
    if (!entry.path) return;
    await controller.openPath(entry.path);
  }

  async function handleCreateMinutes(entry: CalendarEntry): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      await controller.createMeetingFromEvent({
        id: entry.id,
        date: entry.date,
        title: entry.title,
        calendarName: entry.calendarName,
        startTime: entry.startTime,
        endTime: entry.endTime,
        allDay: Boolean(entry.allDay || !entry.startTime),
        isTask: false,
        completed: false,
        externalUid: entry.externalUid,
        location: entry.location,
        description: entry.description
      });
      activeEntry = null;
      new Notice(`已套用会议模板创建纪要：${entry.title}`);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error));
    } finally {
      busy = false;
    }
  }
</script>

<div class="qwb-cal-shell">
  <!-- Top Apple-Minimal Toolbar -->
  <header class="qwb-cal-toolbar">
    <div class="qwb-cal-toolbar-left">
      <button
        type="button"
        class="qwb-cal-icon-btn"
        use:obsidianIcon={"panel-left"}
        aria-label={sidebarOpen ? "收起侧栏" : "展开侧栏"}
        title={sidebarOpen ? "收起侧栏" : "展开侧栏"}
        on:click={() => (sidebarOpen = !sidebarOpen)}
      ></button>
      <button type="button" class="qwb-cal-today-btn" on:click={goToday}>今天</button>
      <div class="qwb-cal-nav-group">
        <button
          type="button"
          class="qwb-cal-icon-btn"
          use:obsidianIcon={"chevron-left"}
          aria-label="上一周期"
          title="上一周期"
          on:click={() => movePeriod(-1)}
        ></button>
        <button
          type="button"
          class="qwb-cal-icon-btn"
          use:obsidianIcon={"chevron-right"}
          aria-label="下一周期"
          title="下一周期"
          on:click={() => movePeriod(1)}
        ></button>
      </div>
      <h1 class="qwb-cal-title">{headerTitle}</h1>
    </div>

    <div class="qwb-cal-toolbar-right">
      <div class="qwb-cal-segmented" role="tablist" aria-label="日历视图切换">
        {#each [["day", "日"], ["week", "周"], ["month", "月"], ["agenda", "议程"]] as [id, label]}
          <button
            type="button"
            role="tab"
            class="qwb-cal-seg-btn"
            class:is-active={mode === id}
            aria-selected={mode === id}
            on:click={() => setMode(id as CalendarDisplayMode)}
          >
            {label}
          </button>
        {/each}
      </div>

      <span class="qwb-page-nav-divider" aria-hidden="true"></span>
      <div class="qwb-cal-page-nav qwb-page-nav" role="toolbar" aria-label="Asterism 页面跳转">
        <button type="button" class="qwb-cal-icon-btn" use:obsidianIcon={"asterism-mark"} aria-label="打开工作台" title="工作台" on:click={() => controller.openWorkbench()}></button>
        <button type="button" class="qwb-cal-icon-btn" use:obsidianIcon={"list-todo"} aria-label="打开任务看板" title="任务看板" on:click={() => controller.openTaskBoard()}></button>
        <button type="button" class="qwb-cal-icon-btn" use:obsidianIcon={"clipboard-check"} aria-label="打开项目审阅" title="项目审阅" on:click={() => controller.openProjectReview()}></button>
        <button type="button" class="qwb-cal-icon-btn is-current" use:obsidianIcon={"calendar-days"} aria-label="当前页面：完整日程" title="完整日程" aria-current="page" on:click={() => controller.openCalendar()}></button>
        <button type="button" class="qwb-cal-icon-btn" use:obsidianIcon={"panel-right-open"} aria-label="打开上下文侧栏" title="上下文侧栏" on:click={() => controller.openContextPanel()}></button>
      </div>
      <span class="qwb-page-nav-divider" aria-hidden="true"></span>

      <button
        type="button"
        class="qwb-cal-icon-btn"
        use:obsidianIcon={"search"}
        aria-label="搜索日程"
        title="搜索日程"
        on:click={() => (searchOpen = true)}
      ></button>
      <button
        type="button"
        class="qwb-cal-icon-btn"
        class:is-spinning={syncing}
        use:obsidianIcon={"refresh-cw"}
        aria-label="立即同步 CalDAV/ICS"
        title="立即同步 CalDAV/ICS"
        disabled={syncing}
        on:click={handleSync}
      ></button>
      <button
        type="button"
        class="qwb-cal-icon-btn"
        use:obsidianIcon={"sliders-horizontal"}
        aria-label="配置日历源"
        title="配置日历源"
        on:click={() => controller.openCalendarConfig()}
      ></button>
    </div>
  </header>

  <!-- Quick DateStrip (Day & Agenda modes) -->
  {#if mode === "day" || mode === "agenda"}
    <nav class="qwb-cal-datestrip" aria-label="本周日期快速切换">
      {#each weekDays as day (day.date)}
        <button
          type="button"
          class="qwb-cal-datestrip-item"
          class:is-today={day.isToday}
          class:is-selected={selectedDate === day.date}
          on:click={() => (selectedDate = day.date)}
        >
          <span>{day.weekday}</span>
          <strong>{day.dayNum}</strong>
          {#if busyDates.has(day.date)}<i aria-hidden="true"></i>{/if}
        </button>
      {/each}
    </nav>
  {/if}

  {#if snapshot.calendar.error}
    <div class="qwb-cal-sync-banner" role="status">
      <span use:obsidianIcon={"alert-triangle"} aria-hidden="true"></span>
      <span>部分日历源同步异常：{snapshot.calendar.error}</span>
      <button type="button" class="qwb-cal-link-btn" on:click={() => controller.openCalendarConfig()}>检查配置</button>
    </div>
  {/if}

  <div class="qwb-cal-workspace">
    <!-- Collapsible Left Rail -->
    {#if sidebarOpen}
      <aside class="qwb-cal-rail" aria-label="日历侧栏">
        <MiniCal
          {selectedDate}
          {today}
          {busyDates}
          onSelectDate={(d) => (selectedDate = d)}
        />

        <section class="qwb-cal-rail-section">
          <header class="qwb-cal-rail-head">
            <h3>日历来源</h3>
            <button
              type="button"
              class="qwb-cal-icon-btn"
              use:obsidianIcon={"plus"}
              aria-label="添加日历源"
              title="添加日历源"
              on:click={() => controller.openCalendarConfig()}
            ></button>
          </header>
          <div class="qwb-cal-filter-list">
            <button
              type="button"
              class="qwb-cal-filter-item"
              class:is-muted={hiddenFilters.has("__local_meetings")}
              aria-pressed={!hiddenFilters.has("__local_meetings")}
              on:click={() => toggleFilter("__local_meetings")}
            >
              <i style="background: #0D9488;" aria-hidden="true"></i>
              <span>本地会议纪要</span>
            </button>
            <button
              type="button"
              class="qwb-cal-filter-item"
              class:is-muted={hiddenFilters.has("__local_tasks")}
              aria-pressed={!hiddenFilters.has("__local_tasks")}
              on:click={() => toggleFilter("__local_tasks")}
            >
              <i style="background: #EA580C;" aria-hidden="true"></i>
              <span>已排期任务</span>
            </button>
            <button
              type="button"
              class="qwb-cal-filter-item"
              class:is-muted={hiddenFilters.has("__local_due")}
              aria-pressed={!hiddenFilters.has("__local_due")}
              on:click={() => toggleFilter("__local_due")}
            >
              <i style="background: #D97706;" aria-hidden="true"></i>
              <span>任务截止日期</span>
            </button>
            {#each remoteSources as src (src.id)}
              <button
                type="button"
                class="qwb-cal-filter-item"
                class:is-muted={hiddenFilters.has(src.id)}
                aria-pressed={!hiddenFilters.has(src.id)}
                on:click={() => toggleFilter(src.id)}
              >
                <i style={`background: ${src.color};`} aria-hidden="true"></i>
                <span>{src.name}</span>
                {#if src.readOnly}<small>只读</small>{/if}
              </button>
            {/each}
          </div>
        </section>

        <section class="qwb-cal-rail-section">
          <header class="qwb-cal-rail-head">
            <h3>待排期任务</h3>
            <span class="qwb-cal-count">{unscheduledTasks.length}</span>
          </header>
          <div class="qwb-cal-backlog">
            {#each unscheduledTasks as task (task.id)}
              <div class="qwb-cal-backlog-card">
                <button
                  type="button"
                  class="qwb-cal-backlog-title"
                  title={`${taskTitle(task)}（${task.sourceName}）`}
                  on:click={() => controller.openPath(task.path)}
                >
                  {taskTitle(task)}
                </button>
                <div class="qwb-cal-backlog-foot">
                  <small class="qwb-cal-backlog-meta" title={task.sourceName}>
                    {task.sourceName}{task.due ? ` · 截止 ${task.due}` : ""}
                  </small>
                  <button
                    type="button"
                    class="qwb-cal-schedule-btn"
                    disabled={!controller.settings.writesEnabled || busy}
                    title={controller.settings.writesEnabled ? `将计划日期设为 ${selectedDate}（不改截止日期）` : "请先在设置中启用写入"}
                    on:click={() => handleScheduleTask(task)}
                  >
                    {selectedDate === today ? "今天执行" : `排到 ${selectedDate.slice(5)}`}
                  </button>
                </div>
              </div>
            {:else}
              <p class="qwb-cal-rail-empty">暂无待排期任务。</p>
            {/each}
          </div>
        </section>
      </aside>
    {/if}

    <!-- Main Calendar Canvas -->
    <main class="qwb-cal-canvas">
      {#if mode === "day"}
        <div class="qwb-cal-day-split">
          <div class="qwb-cal-day-timeline">
            <TimeGrid
              days={activeDays}
              entries={visibleEntries}
              onSelectEntry={(entry) => (activeEntry = entry)}
              onSelectDay={(date) => (selectedDate = date)}
            />
          </div>

          <aside class="qwb-cal-day-inspector" aria-label="当日日程清单">
            <header class="qwb-cal-day-inspector-head">
              <div>
                <strong>{calendarDateLabel(selectedDate)}</strong>
                <small>{selectedDate} · 共 {selectedDayEntries.length} 项</small>
              </div>
              {#if relativeDayTag(selectedDate)}
                <span class="qwb-cal-rel-pill">{relativeDayTag(selectedDate)}</span>
              {/if}
            </header>

            <div class="qwb-cal-day-inspector-list">
              {#each selectedDayEntries as entry (entry.id)}
                <div class="qwb-cal-day-card" class:completed={entry.completed}>
                  <i class="qwb-cal-day-card-bar" style={`background: ${accentFor(entry)};`} aria-hidden="true"></i>
                  <div class="qwb-cal-day-card-body">
                    <div class="qwb-cal-day-card-top">
                      <span class="qwb-cal-day-card-time">{entry.time || "全天"}</span>
                      <em class="qwb-cal-badge" data-kind={entry.dateRole === "due" ? "due" : entry.kind}>
                        {roleBadgeLabel(entry)}
                      </em>
                    </div>
                    <button
                      type="button"
                      class="qwb-cal-day-card-title"
                      on:click={() => (activeEntry = entry)}
                    >
                      {entry.title}
                    </button>
                    <small class="qwb-cal-day-card-sub">
                      {entry.subtitle}{entry.location ? ` · ${entry.location}` : ""}
                    </small>
                    <div class="qwb-cal-day-card-actions">
                      {#if entry.path}
                        <button
                          type="button"
                          class="qwb-cal-mini-action"
                          on:click={() => handleOpenNote(entry)}
                        >
                          {entry.kind === "meeting" ? "打开纪要" : "打开笔记"}
                        </button>
                      {:else}
                        <button
                          type="button"
                          class="qwb-cal-mini-action is-accent"
                          disabled={!controller.settings.writesEnabled || busy}
                          on:click={() => handleCreateMinutes(entry)}
                        >
                          一键建纪要
                        </button>
                      {/if}
                    </div>
                  </div>
                </div>
              {:else}
                <div class="qwb-cal-empty-state">
                  <span use:obsidianIcon={"calendar-check"} aria-hidden="true"></span>
                  <strong>这一天暂无日程或截止任务</strong>
                  <p>可从左侧“待排期任务”点击「排到当天」，或切换到周/月视图浏览。</p>
                </div>
              {/each}
            </div>
          </aside>
        </div>
      {:else if mode === "week"}
        <TimeGrid
          days={weekDays}
          entries={visibleEntries}
          onSelectEntry={(entry) => (activeEntry = entry)}
          onSelectDay={(date) => {
            selectedDate = date;
            setMode("day");
          }}
        />
      {:else if mode === "month"}
        <div class="qwb-cal-month">
          <div class="qwb-cal-month-weekdays" aria-hidden="true">
            {#each WEEKDAY_NAMES as w}
              <span>{w}</span>
            {/each}
          </div>
          <div class="qwb-cal-month-grid">
            {#each monthCells as cell (cell.date)}
              {@const items = entriesForDay(cell.date)}
              <div
                class="qwb-cal-month-cell"
                class:outside={!cell.inMonth}
                class:today={cell.isToday}
                class:selected={selectedDate === cell.date}
              >
                <button
                  type="button"
                  class="qwb-cal-month-daynum"
                  on:click={() => (selectedDate = cell.date)}
                >
                  {cell.day}
                </button>
                <div class="qwb-cal-month-events">
                  {#each items.slice(0, 3) as item (item.id)}
                    <button
                      type="button"
                      class="qwb-cal-month-pill"
                      class:completed={item.completed}
                      style={`--pill-accent: ${accentFor(item)};`}
                      title={`${item.time || "全天"} ${item.title}`}
                      on:click={() => (activeEntry = item)}
                    >
                      {#if item.startTime}<time>{item.startTime}</time>{/if}
                      <span>{item.title}</span>
                    </button>
                  {/each}
                  {#if items.length > 3}
                    <button
                      type="button"
                      class="qwb-cal-month-more"
                      on:click={() => {
                        selectedDate = cell.date;
                        setMode("day");
                      }}
                    >
                      +{items.length - 3} 项
                    </button>
                  {/if}
                </div>
              </div>
            {/each}
          </div>
        </div>
      {:else}
        <div class="qwb-cal-agenda">
          {#each agendaGroups as group (group.date)}
            {@const rel = relativeDayTag(group.date)}
            <section class="qwb-cal-agenda-group">
              <header class="qwb-cal-agenda-date">
                <strong>{calendarDateLabel(group.date)}</strong>
                {#if rel}<span class="qwb-cal-rel-pill">{rel}</span>{/if}
                <span class="qwb-cal-agenda-date-iso">{group.date}</span>
                <span class="qwb-cal-agenda-date-count">{group.entries.length} 项</span>
              </header>
              <div class="qwb-cal-agenda-list">
                {#each group.entries as entry (entry.id)}
                  <div class="qwb-cal-agenda-row" class:completed={entry.completed}>
                    <i class="qwb-cal-agenda-bar" style={`background: ${accentFor(entry)};`} aria-hidden="true"></i>
                    <time class="qwb-cal-agenda-time">{entry.time || "全天"}</time>
                    <button
                      type="button"
                      class="qwb-cal-agenda-content"
                      on:click={() => (activeEntry = entry)}
                    >
                      <strong>{entry.title}</strong>
                      <small>{entry.subtitle}{entry.location ? ` · ${entry.location}` : ""}</small>
                    </button>
                    <em class="qwb-cal-badge" data-kind={entry.dateRole === "due" ? "due" : entry.kind}>
                      {roleBadgeLabel(entry)}
                    </em>
                    {#if entry.path}
                      <button
                        type="button"
                        class="qwb-cal-mini-action"
                        on:click={() => handleOpenNote(entry)}
                      >
                        打开
                      </button>
                    {:else}
                      <button
                        type="button"
                        class="qwb-cal-mini-action is-accent"
                        disabled={!controller.settings.writesEnabled || busy}
                        on:click={() => handleCreateMinutes(entry)}
                      >
                        建纪要
                      </button>
                    {/if}
                  </div>
                {/each}
              </div>
            </section>
          {:else}
            <div class="qwb-cal-empty-state">
              <span use:obsidianIcon={"calendar-check"} aria-hidden="true"></span>
              <strong>未来 30 天暂无日程或截止任务</strong>
              <p>可以从左侧“待排期任务”一键安排，或点击右上角配置飞书 / iCloud / CalDAV 日历源。</p>
            </div>
          {/each}
        </div>
      {/if}
    </main>
  </div>

  <!-- Event Detail Popover -->
  {#if activeEntry}
    <div
      class="qwb-cal-detail-backdrop"
      role="presentation"
      on:click|self={() => (activeEntry = null)}
      on:keydown={(e) => { if (e.key === "Escape") activeEntry = null; }}
    >
      <div class="qwb-cal-detail-card" role="dialog" aria-modal="true" aria-label={activeEntry.title}>
        <header class="qwb-cal-detail-head">
          <span class="qwb-cal-detail-dot" style={`background: ${accentFor(activeEntry)};`} aria-hidden="true"></span>
          <div class="qwb-cal-detail-titles">
            <em class="qwb-cal-badge" data-kind={activeEntry.dateRole === "due" ? "due" : activeEntry.kind}>
              {roleBadgeLabel(activeEntry)}
            </em>
            <h3>{activeEntry.title}</h3>
          </div>
          <button
            type="button"
            class="qwb-cal-icon-btn"
            use:obsidianIcon={"x"}
            aria-label="关闭详情"
            on:click={() => (activeEntry = null)}
          ></button>
        </header>

        <dl class="qwb-cal-detail-meta">
          <div>
            <dt><span use:obsidianIcon={"clock"} aria-hidden="true"></span>时间</dt>
            <dd>{activeEntry.date}{activeEntry.endDate && activeEntry.endDate !== activeEntry.date ? ` ~ ${activeEntry.endDate}` : ""} · {activeEntry.time || "全天"}</dd>
          </div>
          {#if activeEntry.location}
            <div>
              <dt><span use:obsidianIcon={"map-pin"} aria-hidden="true"></span>地点</dt>
              <dd>{activeEntry.location}</dd>
            </div>
          {/if}
          {#if activeEntry.subtitle}
            <div>
              <dt><span use:obsidianIcon={"tag"} aria-hidden="true"></span>来源</dt>
              <dd>{activeEntry.subtitle}</dd>
            </div>
          {/if}
        </dl>

        {#if activeEntry.description}
          <div class="qwb-cal-detail-desc">
            <p>{activeEntry.description}</p>
          </div>
        {/if}

        <footer class="qwb-cal-detail-actions">
          {#if activeEntry.path}
            <button type="button" class="qwb-cal-btn-primary" on:click={() => activeEntry && handleOpenNote(activeEntry)}>
              <span use:obsidianIcon={"file-text"} aria-hidden="true"></span>
              <span>{activeEntry.kind === "meeting" ? "打开会议纪要" : "打开来源笔记"}</span>
            </button>
          {:else}
            <button
              type="button"
              class="qwb-cal-btn-primary"
              disabled={!controller.settings.writesEnabled || busy}
              title={controller.settings.writesEnabled ? "套用 TP 会议纪要 v2 创建本地会议笔记并自动关联 external_uid" : "请先在 Asterism 设置中启用写入"}
              on:click={() => activeEntry && handleCreateMinutes(activeEntry)}
            >
              <span use:obsidianIcon={"file-plus-2"} aria-hidden="true"></span>
              <span>一键生成会议纪要</span>
            </button>
          {/if}
          <button type="button" class="qwb-cal-btn-subtle" on:click={() => (activeEntry = null)}>关闭</button>
        </footer>
      </div>
    </div>
  {/if}

  <!-- Instant Event Search -->
  {#if searchOpen}
    <EventSearch
      entries={visibleEntries}
      onSelectEntry={(entry) => {
        selectedDate = entry.date;
        activeEntry = entry;
      }}
      onClose={() => (searchOpen = false)}
    />
  {/if}
</div>
