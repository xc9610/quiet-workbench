import { RefreshCoordinator, type RefreshBatch } from "./core/refresh-coordinator";
import { isProjectAnimalId } from "./ui/project-animals";
import {
  addIcon,
  Notice,
  Platform,
  Plugin,
  TAbstractFile,
  TFile,
  TFolder,
  View,
  normalizePath
} from "obsidian";
import type { ActivityDay, ContextSurface, EntityKind, EntityRecord, LayoutItem, LayoutSchema, TaskRecord, TaskUpdatePatch, TransactionReceipt } from "./core/types";
import { DiagnosticService, type DiagnosticVaultReader } from "./core/diagnostic";
import { createBuiltinWidgetRegistry } from "./core/widget-registry";
import { ensureActivityHeatmap, ensureContextSidebarLayouts, ensureScheduleOverview, ensureSingleWorkbenchLayout, ensureUnscheduledTaskList, getDefaultLayouts, upgradePersistedLayouts, validateLayout } from "./core/layout";
import { DEFAULT_SIDEBAR_PROFILES } from "./core/sidebar-context";
import {
  migrateLayoutToOrderedGrid,
  migrateLayoutsToOrderedGrid,
  normalizeOrderedItems,
  ORDERED_GRID_VERSION
} from "./core/ordered-grid";
import {
  EntityIndex,
  KnowledgePublicationPlanner,
  MeetingMigrationService,
  ObsidianVaultAdapter,
  ProjectReviewService,
  ProjectTaskService,
  TasksApiAdapter,
  TemplateService,
  TransactionJournal,
  WriteTransactionExecutor,
  contentRevision,
  normalizeVaultPath,
  type DetailedTransactionReceipt,
  type LegacyTransactionJournalData,
  type TransactionJournalData,
  type KnowledgePublicationInput,
  type KnowledgePublicationPreview,
  type MeetingMigrationBatchResult,
  type TasksApiV1,
  type VaultPort
} from "./services";
import {
  CalendarReminderScheduler,
  CalendarSyncService,
  ObsidianCalendarSecretStore,
  type CalendarCacheFile,
  type CalendarEventRecord,
  type CalendarEventSummary,
  type DiscoveredCalendarCollection,
  type RemoteCalendarSource
} from "./calendar";
import { obsidianHttpTransport } from "./calendar/sync/obsidian-transport";
import { CalendarConfigModal } from "./calendar/ui/CalendarConfigModal";
import { isTasksApiV1 } from "./services/tasks-api-adapter";
import { DEFAULT_HERO_SHORTCUTS, DEFAULT_SETTINGS, type HeroShortcut, type QuietWorkbenchSettings } from "./settings";
import { setFrontmatterFields } from "./domain/frontmatter-writer";
import { appendQuickMemoContent, normalizeQuickMemoEntry, recentQuickMemoEntries } from "./domain/memo";
import { renderNoteMarkdown } from "./domain/note";
import {
  buildProjectReviewAiPrompt,
  buildProjectReviewEvidence,
  serializeProjectReviewEvidence,
  type ProjectReviewInput
} from "./domain/project-review";
import { projectFolderForType } from "./domain/project-type";
import { formatDate } from "./services/template-service";
import { enhanceProjectTimeline, renderProjectRelatedFiles } from "./services/project-note-enhancer";
import { QuietWorkbenchSettingTab } from "./settings-tab";
import type {
  AddProjectTaskInput,
  ContextSnapshot,
  CreateEntityInput,
  CreateNoteInput,
  DiagnosticItem,
  EntitySummary,
  RecentNoteSummary,
  WorkbenchController,
  WorkbenchSnapshot
} from "./ui/controller";
import { EMPTY_SNAPSHOT } from "./ui/controller";
import {
  CONTEXT_PANEL_VIEW_TYPE,
  ContextPanelView
} from "./views/ContextPanelView";
import {
  WORKBENCH_VIEW_TYPE,
  WorkbenchItemView
} from "./views/WorkbenchItemView";
import {
  TASK_BOARD_VIEW_TYPE,
  TaskBoardItemView
} from "./views/TaskBoardItemView";
import {
  PROJECT_REVIEW_VIEW_TYPE,
  ProjectReviewItemView
} from "./views/ProjectReviewItemView";
import {
  ASTERISM_CALENDAR_VIEW_TYPE,
  AsterismCalendarView
} from "./views/AsterismCalendarView";
import {
  STICKY_NOTE_VIEW_TYPE,
  StickyNoteView
} from "./views/StickyNoteView";
import { loadStickyWindowState } from "./sticky/window-controller";

type JournalData = TransactionJournalData | LegacyTransactionJournalData;

interface PersistedPluginData extends Partial<QuietWorkbenchSettings> {
  settingsSchemaVersion?: number;
  /** Before 0.8.18 the journal lived in data.json; it now has its own device-local file. */
  transactionJournal?: JournalData;
}

const JOURNAL_FILE = "transaction-journal.json";
const CALENDAR_CACHE_FILE = "calendar-cache.json";

const CURRENT_SETTINGS_SCHEMA_VERSION = 12;
const LEGACY_MEMO_PATHS = new Set([
  "40_管理_Management/01_工作_Work/Workbench速记.md",
  "40_管理_Management/01_工作_Work/Quiet Workbench 速记.md"
]);
const ASTERISM_ICON_ID = "asterism-mark";
// Native 100x100 Obsidian icon coordinate space with bold silhouette for 16-18px Ribbon legibility.
const ASTERISM_ICON_SVG = `
  <path d="M44 10 L53.5 34.5 L78 44 L53.5 53.5 L44 78 L34.5 53.5 L10 44 L34.5 34.5 Z" fill="currentColor" stroke="none" />
  <path d="M79 12 L83.5 23.5 L95 28 L83.5 32.5 L79 44 L74.5 32.5 L63 28 L74.5 23.5 Z" fill="currentColor" stroke="none" />
  <circle cx="77" cy="76" r="9.5" fill="currentColor" stroke="none" />
  <path d="M56 36 L71 30 M56 57 L70 70" fill="none" stroke="currentColor" stroke-width="6.5" stroke-linecap="round" />
`;

class ObsidianDiagnosticReader implements DiagnosticVaultReader {
  constructor(private readonly vault: VaultPort, private readonly app?: QuietWorkbenchPlugin["app"]) {}

  exists(path: string): Promise<boolean> {
    return this.vault.exists(path);
  }

  read(path: string): Promise<string> {
    return this.vault.readCached ? this.vault.readCached(path) : this.vault.read(path);
  }

  async listMarkdownFiles(folder: string): Promise<string[]> {
    return (await this.vault.listMarkdownFiles(folder)).map((file) => file.path);
  }

  pluginEnabled(id: string): boolean {
    // app.plugins is not part of the public API; degrade to "not enabled" if it is unavailable.
    const registry = (this.app as unknown as { plugins?: { enabledPlugins?: Set<string> } } | undefined)?.plugins;
    return Boolean(registry?.enabledPlugins?.has(id));
  }
}

export class PluginWorkbenchController implements WorkbenchController {
  async setProjectAnimal(path: string, animalId: string): Promise<void> {
    if (!path || (animalId && !isProjectAnimalId(animalId))) throw new Error("项目动物选项无效。");
    const projectAnimals = { ...this.plugin.settings.projectAnimals };
    if (animalId) projectAnimals[path] = animalId;
    else delete projectAnimals[path];
    const previous = this.plugin.settings.projectAnimals;
    this.plugin.settings.projectAnimals = projectAnimals;
    try {
      await this.plugin.saveSettings();
    } catch (error) {
      this.plugin.settings.projectAnimals = previous;
      throw error;
    }
    this.emit();
  }

  private readonly listeners = new Set<(snapshot: WorkbenchSnapshot) => void>();
  private readonly vaultPort: ObsidianVaultAdapter;
  private readonly journal: TransactionJournal;
  private readonly transactions: WriteTransactionExecutor;
  private readonly tasks: ProjectTaskService;
  private readonly calendarSecrets: ObsidianCalendarSecretStore;
  private readonly calendarSync: CalendarSyncService;
  private readonly calendarReminders: CalendarReminderScheduler;
  private readonly projectReviews: ProjectReviewService;
  private readonly meetingMigrations: MeetingMigrationService;
  private readonly knowledgePublications: KnowledgePublicationPlanner;
  private readonly templates = new TemplateService();
  private readonly diagnostics: DiagnosticService;
  private index: EntityIndex;
  private indexSignature: string;
  private current: WorkbenchSnapshot = structuredClone(EMPTY_SNAPSHOT);
  private disposed = false;
  private staged?: WorkbenchSnapshot;
  private readonly refreshCoordinator = new RefreshCoordinator(async (batch) => {
    try { await this.refreshBatch(batch); }
    catch (error) {
      if (!this.disposed) { this.current = { ...this.current, refreshError: errorMessage(error) }; this.emit(); }
      throw error;
    }
  }, () => this.publishRefresh());
  private refreshedDay = "";

  private fullRefresh?: Promise<void>;
  private scanned = false;

  /** Full rescan. Concurrent callers (startup, views opening, buttons) share one run. */
  refresh(): Promise<void> {
    if (this.fullRefresh) return this.fullRefresh;
    const run = this.refreshCoordinator.request({ full: true })
      .then(() => { this.scanned = true; })
      .finally(() => { if (this.fullRefresh === run) this.fullRefresh = undefined; });
    this.fullRefresh = run;
    return run;
  }

  refreshOnOpen(): Promise<void> {
    return this.scanned && !this.fullRefresh ? this.refreshVisible() : this.refresh();
  }

  refreshVisible(): Promise<void> {
    const day = formatDate(new Date(), "YYYY-MM-DD");
    const changed = day !== this.refreshedDay;
    return this.refreshCoordinator.request({ calendar: true, activity: changed });
  }

  /**
   * @param structural create/delete/rename events. Diagnostics only check folders, templates and
   * client field usage, so ordinary saves (Obsidian autosaves every few seconds while typing) skip them.
   */
  schedulePaths(paths: string[], full = false, structural = true): void {
    const entityPaths = paths.filter((path) => path.toLowerCase().endsWith(".md") && this.index.includesPath(path));
    this.refreshCoordinator.schedule({
      full,
      paths: entityPaths,
      memo: paths.includes(this.plugin.settings.memoPath),
      activity: true,
      diagnostics: structural && (entityPaths.length > 0 || paths.some((path) => this.isConfiguredTemplatePath(path)))
    }, (error) => console.error("Asterism automatic refresh failed", error));
  }

  private refreshPaths(paths: string[]): Promise<void> {
    return this.refreshCoordinator.request({ paths, memo: paths.includes(this.plugin.settings.memoPath), activity: true });
  }

  constructor(private readonly plugin: QuietWorkbenchPlugin, journalData?: JournalData) {
    this.vaultPort = new ObsidianVaultAdapter(plugin.app.vault, plugin.app.fileManager);
    this.journal = new TransactionJournal(plugin.settings.transactionLimit);
    if (journalData) {
      try {
        this.journal.hydrate(journalData);
        // Old journals held full note copies; rewrite them in the compact format right away.
        if (journalData.version === 1) void this.persistJournal().catch((error) => console.warn("Asterism: could not compact the transaction journal", error));
      } catch (error) {
        console.warn("Asterism: ignored invalid transaction journal", error);
      }
    }
    this.transactions = new WriteTransactionExecutor(this.vaultPort, this.journal, {
      isPathProtected: (path) => this.isConfiguredTemplatePath(path)
    });
    this.tasks = new ProjectTaskService(
      this.vaultPort,
      this.transactions,
      new TasksApiAdapter(() => resolveTasksApi(plugin))
    );
    this.calendarSecrets = new ObsidianCalendarSecretStore(plugin.app);
    this.calendarSync = new CalendarSyncService({
      getSources: () => plugin.settings.remoteCalendars ?? [],
      secrets: this.calendarSecrets,
      cache: {
        read: () => plugin.loadCalendarCache(),
        write: (cache) => plugin.saveCalendarCache(cache)
      },
      transport: obsidianHttpTransport
    });
    this.calendarReminders = new CalendarReminderScheduler({
      notify: (event, minutesBefore) => {
        const when = minutesBefore <= 0 ? "即将开始" : `${minutesBefore} 分钟后开始`;
        new Notice(`日程提醒：${event.title}（${event.startTime ?? ""}，${when}）`, 10_000);
      }
    });
    this.calendarReminders.start(
      () => this.current.calendar.detailedEvents ?? [],
      () => plugin.settings.calendarReminderMinutes ?? 10,
      () => plugin.settings.calendarRemindersEnabled !== false
    );
    this.projectReviews = new ProjectReviewService(this.vaultPort, this.transactions);
    this.meetingMigrations = new MeetingMigrationService(this.vaultPort, this.transactions);
    this.knowledgePublications = new KnowledgePublicationPlanner(this.vaultPort);
    this.diagnostics = new DiagnosticService(new ObsidianDiagnosticReader(this.vaultPort, plugin.app));
    this.index = this.createIndex();
    this.indexSignature = this.makeIndexSignature();
  }

  get settings(): QuietWorkbenchSettings {
    return this.plugin.settings;
  }

  getSnapshot(): WorkbenchSnapshot {
    return this.current;
  }

  subscribe(listener: (snapshot: WorkbenchSnapshot) => void): () => void {
    if (this.disposed) return () => undefined;
    this.listeners.add(listener);
    listener(this.current);
    return () => this.listeners.delete(listener);
  }

  private async refreshBatch(batch: RefreshBatch): Promise<void> {
    if (this.disposed) return;
    const nextSignature = this.makeIndexSignature();
    if (nextSignature !== this.indexSignature) {
      this.index = this.createIndex();
      this.indexSignature = nextSignature;
      batch.full = true;
    }
    const previous = this.staged ?? this.current;
    const calendarRange = scheduleReadRange();
    const [indexResult, reportResult, memoResult, activityResult, calendarResult] = await Promise.allSettled([
      batch.full ? this.index.scan() : this.refreshIndexPaths(batch.paths),
      batch.full || batch.diagnostics ? this.diagnostics.run(this.plugin.settings) : Promise.resolve(undefined),
      batch.full || batch.memo ? this.readQuickMemo() : Promise.resolve(previous.memo),
      batch.full || batch.activity ? this.readActivityAndRecent() : Promise.resolve({ activity: previous.activity, recentNotes: previous.recentNotes ?? [] }),
      batch.full || batch.calendar ? this.calendarSync.snapshot(calendarRange.start, calendarRange.end) : Promise.resolve(previous.calendar)
    ]);
    if (this.disposed) return;
    // Only a failure of the index scan itself is fatal. Unreadable single files and failing
    // auxiliary sources degrade to diagnostics so the rest of the workbench keeps updating.
    if (indexResult.status === "rejected") throw indexResult.reason;
    const update: { errors: { path: string; message: string }[] } = indexResult.value;
    const failures: DiagnosticItem[] = [];
    const settled = <T>(result: PromiseSettledResult<T>, fallback: T, id: string, label: string): T => {
      if (result.status === "fulfilled") return result.value;
      failures.push({ id, label, detail: errorMessage(result.reason), status: "warning" });
      return fallback;
    };
    const report = settled(reportResult, undefined, "refresh.diagnostics", "诊断未完成");
    const memo = settled(memoResult, previous.memo, "refresh.memo", "速记读取失败");
    const activityBundle = settled(activityResult, { activity: previous.activity, recentNotes: previous.recentNotes ?? [] }, "refresh.activity", "活动统计读取失败");
    const activity = activityBundle.activity;
    const recentNotes = activityBundle.recentNotes;
    const calendar = settled(calendarResult, previous.calendar, "refresh.calendar", "日程读取失败");
    if ((batch.full || batch.calendar) && calendarResult.status === "fulfilled") this.refreshedDay = formatDate(new Date(), "YYYY-MM-DD");
    const transient = (id: string) => id === "memo.path" || id === "calendar.sync" || id.startsWith("index.") || id.startsWith("refresh.");
    const diagnostics: DiagnosticItem[] = report ? report.items.map((item) => ({
      id: item.id,
      label: item.title,
      detail: item.path ? `${item.detail} · ${item.path}` : item.detail,
      status: item.status === "pass" ? "ok" : item.status === "warn" ? "warning" : "ok"
    })) : previous.diagnostics.filter((item) => !transient(item.id));
    diagnostics.push(...failures);
    diagnostics.push(
      ...update.errors.map((error, index) => ({
        id: `index.${index}`,
        label: "索引失败（已跳过该文件，其余内容照常更新）",
        detail: `${error.path} · ${error.message}`,
        status: "error" as const
      }))
    );
    if (memo.error) {
      diagnostics.push({
        id: "memo.path",
        label: "速记不可用",
        detail: memo.error,
        status: "warning"
      });
    }
    if (calendar.state === "error" || calendar.error) {
      diagnostics.push({
        id: "calendar.sync",
        label: "日历同步异常",
        detail: calendar.error || "部分 CalDAV / ICS 日历源同步失败。",
        status: "warning"
      });
    }
    this.staged = {
      ...previous,
      scannedAt: Date.now(),
      refreshError: undefined,
      diagnostics,
      projects: this.summaries("project").filter((entry) => !isClosedStatus(entry.status)),
      clients: this.summaries("client"),
      suppliers: this.summaries("supplier"),
      meetings: this.summaries("meeting"),
      knowledge: this.summaries("knowledge"),
      tasks: this.index.listTasks(),
      activity,
      recentNotes,
      calendar,
      transactionHistory: this.journal.list(),
      memo,
      context: this.buildContext(this.current.context.path, this.current.context.surface)
    };
  }

  private publishRefresh(): void {
    if (this.disposed || !this.staged) return;
    this.current = {
      ...this.staged,
      lastReceipt: this.current.lastReceipt,
      context: this.buildContext(this.current.context.path, this.current.context.surface)
    };
    this.staged = undefined;
    this.emit();
  }

  private async refreshIndexPaths(paths: Set<string>) {
    const updates = [];
    for (const path of paths) updates.push(await this.index.refreshPath(path));
    return { errors: updates.flatMap((update) => update.errors) };
  }

  async openTaskBoard(view?: "list" | "board" | "calendar"): Promise<void> {
    await this.plugin.activateTaskBoard(view);
  }

  async openProjectReview(): Promise<void> {
    await this.plugin.activateProjectReview();
  }

  async openCalendar(): Promise<void> {
    await this.plugin.activateCalendar();
  }

  openCalendarConfig(): void {
    new CalendarConfigModal(this.plugin.app, this).open();
  }

  async syncCalendars(): Promise<void> {
    const calendarRange = scheduleReadRange();
    const calendar = await this.calendarSync.syncNow(calendarRange.start, calendarRange.end);
    this.current = { ...this.current, calendar };
    this.emit();
  }

  async discoverCalDav(serverUrl: string, username: string, password: string): Promise<DiscoveredCalendarCollection[]> {
    return this.calendarSync.discover(serverUrl, username, password);
  }

  async saveRemoteCalendar(source: RemoteCalendarSource, password?: string): Promise<void> {
    if (password !== undefined) {
      await this.calendarSecrets.setPassword(source.id, password);
    }
    const list = [...(this.plugin.settings.remoteCalendars ?? [])];
    const index = list.findIndex((item) => item.id === source.id);
    if (index >= 0) list[index] = source;
    else list.push(source);
    this.plugin.settings.remoteCalendars = list;
    await this.plugin.saveSettings();
    await this.syncCalendars();
  }

  async deleteRemoteCalendar(sourceId: string): Promise<void> {
    this.plugin.settings.remoteCalendars = (this.plugin.settings.remoteCalendars ?? []).filter((item) => item.id !== sourceId);
    await this.calendarSecrets.deletePassword(sourceId);
    await this.calendarSync.removeSourceCache(sourceId);
    await this.plugin.saveSettings();
    await this.refreshVisible();
  }

  async createMeetingFromEvent(event: CalendarEventSummary | CalendarEventRecord): Promise<TransactionReceipt> {
    return this.createEntity({
      kind: "meeting",
      name: event.title,
      date: event.date,
      startTime: event.allDay ? undefined : event.startTime,
      endTime: event.allDay ? undefined : event.endTime,
      allDay: event.allDay,
      location: event.location,
      description: event.description,
      externalUid: event.externalUid || event.id,
      calendarName: event.calendarName,
      openAfterCreate: true
    });
  }

  async openGlobalSearch(): Promise<void> {
    const commands = (this.plugin.app as typeof this.plugin.app & {
      commands?: { executeCommandById(id: string): boolean };
    }).commands;
    const opened = commands?.executeCommandById("omnisearch:show-modal")
      || commands?.executeCommandById("global-search:open");
    if (!opened) throw new Error("Omnisearch 与 Obsidian 全局搜索当前都不可用。");
  }

  async runHeroShortcut(shortcut: HeroShortcut): Promise<void> {
    if (shortcut.kind === "builtin") {
      if (shortcut.target === "workbench") await this.openWorkbench();
      else if (shortcut.target === "task-board") await this.openTaskBoard();
      else if (shortcut.target === "project-review") await this.openProjectReview();
      else if (shortcut.target === "calendar") await this.openCalendar();
      else if (shortcut.target === "sticky-note") await this.plugin.activateStickyNote();
      else if (shortcut.target === "context-panel") await this.openContextPanel();
      else throw new Error(`不支持的内置入口：${shortcut.target}`);
      return;
    }
    if (shortcut.kind === "note") {
      const target = normalizePath(shortcut.target.trim());
      if (!target) throw new Error("快捷笔记路径为空。");
      await this.openPath(target);
      return;
    }
    const commands = (this.plugin.app as typeof this.plugin.app & {
      commands?: { executeCommandById(id: string): boolean };
    }).commands;
    const ok = commands?.executeCommandById(shortcut.target.trim());
    if (!ok) throw new Error(`命令当前不可用：${shortcut.target}`);
  }

  async togglePinnedNote(path: string): Promise<void> {
    const normalized = normalizePath(path.trim());
    if (!normalized) return;
    const current = this.plugin.settings.pinnedNotes ?? [];
    const next = current.includes(normalized)
      ? current.filter((item) => item !== normalized)
      : [normalized, ...current].slice(0, 20);
    this.plugin.settings.pinnedNotes = next;
    await this.plugin.saveSettings();
    this.emit();
  }

  async openWorkbench(): Promise<void> {
    await this.plugin.activateWorkbench();
  }

  async openContextPanel(): Promise<void> {
    await this.plugin.activateContextPanel();
  }

  async createBlankNote(): Promise<void> {
    await this.plugin.activateWorkbench();
    const view = this.plugin.app.workspace.getLeavesOfType(WORKBENCH_VIEW_TYPE)[0]?.view;
    if (view instanceof WorkbenchItemView) view.openNoteForm();
  }

  async createNote(input: CreateNoteInput): Promise<TransactionReceipt> {
    this.requireWrites();
    const { path, content } = await this.previewNote(input);
    const receipt = await this.transactions.execute({
      label: `Create note: ${sanitizeTitle(input.title)}`,
      operations: [{ kind: "create", path, content }]
    });
    await this.afterReceipt(receipt, path);
    if (receipt.status === "committed" && input.openAfterCreate !== false) await this.openPath(path);
    return receipt;
  }

  async previewNote(input: CreateNoteInput): Promise<{ path: string; content: string }> {
    const title = sanitizeTitle(input.title);
    const folder = input.folder?.trim() ? normalizeVaultPath(input.folder.trim()) : "";
    const path = normalizeVaultPath(folder ? `${folder}/${title}.md` : `${title}.md`);
    const content = renderNoteMarkdown({
      title,
      body: input.body,
      relatedClient: input.relatedClient ? normalizeVaultPath(input.relatedClient) : undefined,
      relatedProject: input.relatedProject ? normalizeVaultPath(input.relatedProject) : undefined
    }, formatDate(new Date(), "YYYY-MM-DD"));
    return { path, content };
  }

  async setActivePath(path?: string, surface: ContextSurface = "note"): Promise<void> {
    this.current = { ...this.current, context: this.buildContext(path, surface) };
    this.emit();
  }

  async openPath(path: string): Promise<void> {
    const file = this.plugin.app.vault.getAbstractFileByPath(normalizePath(path));
    if (!(file instanceof TFile)) throw new Error(`文件不存在：${path}`);
    const reviewing = this.plugin.app.workspace.getActiveViewOfType(ProjectReviewItemView);
    await this.plugin.app.workspace.getLeaf(reviewing ? "tab" : false).openFile(file);
  }

  async createEntity(input: CreateEntityInput): Promise<TransactionReceipt> {
    this.requireWrites();
    const { path, content } = await this.previewEntity(input);
    const receipt = await this.transactions.execute({
      label: `Create ${input.kind}: ${sanitizeTitle(input.name)}`,
      operations: [{ kind: "create", path, content }]
    });
    await this.afterReceipt(receipt, path);
    if (receipt.status === "committed" && input.openAfterCreate !== false) await this.openPath(path);
    return receipt;
  }

  async previewEntity(input: CreateEntityInput): Promise<{ path: string; content: string }> {
    const name = sanitizeTitle(input.name);
    const folder = input.kind === "project"
      ? projectFolderForType(this.folderForKind(input.kind), input.projectType)
      : this.folderForKind(input.kind);
    const templatePath = this.plugin.settings.templates[input.kind];
    const templateFile = this.plugin.app.vault.getAbstractFileByPath(normalizePath(templatePath));
    if (!(templateFile instanceof TFile)) throw new Error(`模板不存在：${templatePath}`);
    const template = await this.plugin.app.vault.read(templateFile);
    const stem = input.kind === "meeting" && input.date ? `${input.date} ${name}` : name;
    let content = this.templates.render(template, { title: stem, now: parseDate(input.date) });
    content = applyEntityContext(content, input);
    const path = normalizeVaultPath(`${folder}/${stem}.md`);
    return { path, content };
  }

  async addProjectTask(input: AddProjectTaskInput): Promise<TransactionReceipt> {
    this.requireWrites();
    const receipt = await this.tasks.addTask(input.projectPath, {
      text: input.text,
      due: input.due,
      priority: input.priority
    });
    await this.afterReceipt(receipt, input.projectPath);
    return receipt;
  }

  tasksIntegrationAvailable(): boolean {
    return this.tasks.isTasksIntegrationAvailable();
  }

  async addProjectTaskWithTasks(projectPath: string): Promise<"committed" | "cancelled" | "unavailable"> {
    this.requireWrites();
    const result = await this.tasks.addTaskWithTasks(projectPath);
    if (result.status !== "committed") return result.status;
    await this.afterReceipt(result.receipt, projectPath);
    return "committed";
  }

  async editTaskWithTasks(task: TaskRecord): Promise<"committed" | "cancelled" | "unavailable"> {
    this.requireWrites();
    const result = await this.tasks.editTaskWithTasks(task);
    if (result.status !== "committed") return result.status;
    await this.afterReceipt(result.receipt, task.path);
    return "committed";
  }

  async scheduleTaskInCalendar(task: TaskRecord, date: string): Promise<void> {
    this.requireWrites();
    if (task.scope === "meeting-draft") throw new Error("会议草稿需先迁移，再安排到日程。");
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(date)) throw new Error("请选择有效的计划日期。");
    const current = await this.tasks.resolveCurrentTask(task);
    const receipt = await this.tasks.update(current, { scheduled: date });
    await this.afterReceipt(receipt, task.path);
  }

  async updateTask(task: TaskRecord, patch: TaskUpdatePatch): Promise<TransactionReceipt> {
    this.requireWrites();
    const receipt = await this.tasks.update(task, patch);
    await this.afterReceipt(receipt, task.path);
    return receipt;
  }

  async migrateMeetingTask(task: TaskRecord, targetPath: string): Promise<TransactionReceipt | undefined> {
    this.requireWrites();
    const result = await this.meetingMigrations.migrate({ sourceTask: task, targetPath, targetScope: this.migrationTargetScope(targetPath) });
    if (!result.receipt) {
      await this.refreshPaths([task.path]);
      return undefined;
    }
    await this.refreshPaths([task.path]);
    await this.afterReceipt(result.receipt, targetPath);
    return result.receipt;
  }

  async moveTask(task: TaskRecord, targetPath: string): Promise<TransactionReceipt> {
    this.requireWrites();
    this.migrationTargetScope(targetPath);
    const source = this.index.getEntity(task.path);
    if (!source || (source.kind !== "project" && source.kind !== "client")) throw new Error("任务来源不是已索引的项目或客户。");
    const receipt = await this.tasks.moveTask(task, targetPath);
    await this.afterReceipt(receipt);
    return receipt;
  }

  async migrateMeetingTasks(tasks: TaskRecord[], targetPath: string) {
    this.requireWrites();
    const targetScope = this.migrationTargetScope(targetPath);
    const result = await this.meetingMigrations.migrateBatch({
      items: tasks.map((sourceTask) => ({ sourceTask, targetPath, targetScope })),
      stopOnFailure: true
    });
    await this.refreshMeetingBatchPaths(result);
    return result;
  }

  async retryMeetingMigration(batch: MeetingMigrationBatchResult) {
    this.requireWrites();
    const result = await this.meetingMigrations.retryBatch(batch, { stopOnFailure: true });
    await this.refreshMeetingBatchPaths(result);
    return result;
  }

  async updateKnowledge(path: string, status: string, projectPath?: string): Promise<TransactionReceipt> {
    this.requireWrites();
    if (!["待处理", "待沉淀", "待读", "已归档", "重复"].includes(status)) {
      throw new Error("不支持的知识处理状态。");
    }
    const before = await this.vaultPort.read(path);
    let after = setFrontmatterField(before, "triage_status", status);
    if (projectPath !== undefined) after = setFrontmatterField(after, "project", projectPath ? toWikiLink(projectPath) : "");
    const receipt = await this.transactions.execute({
      label: `Update knowledge: ${path}`,
      operations: [{ kind: "write", path, content: after, expectedRevision: contentRevision(before) }]
    });
    await this.afterReceipt(receipt, path);
    return receipt;
  }

  async previewKnowledgePublication(input: KnowledgePublicationInput): Promise<KnowledgePublicationPreview> {
    return this.knowledgePublications.preview(input);
  }

  async publishKnowledge(preview: KnowledgePublicationPreview): Promise<TransactionReceipt> {
    this.requireWrites();
    const receipt = await this.transactions.execute(preview.plan);
    await this.afterReceipt(receipt, preview.sourcePath);
    return receipt;
  }

  async appendQuickMemo(text: string): Promise<TransactionReceipt> {
    this.requireWrites();
    const configuredPath = this.plugin.settings.memoPath.trim();
    if (!configuredPath) throw new Error("请先在 Asterism 设置中配置速记文件。");
    const path = normalizeVaultPath(configuredPath);
    const entry = normalizeQuickMemoEntry(text);
    const exists = await this.vaultPort.exists(path);
    const before = exists ? await this.vaultPort.read(path) : "";
    const content = appendQuickMemoContent(before, entry);
    const receipt = await this.transactions.execute({
      label: "Append quick memo",
      operations: [exists
        ? { kind: "write", path, content, expectedRevision: contentRevision(before) }
        : { kind: "create", path, content }]
    });
    await this.afterReceipt(receipt);
    return receipt;
  }

  async saveProjectReview(input: ProjectReviewInput): Promise<TransactionReceipt> {
    this.requireWrites();
    const receipt = await this.projectReviews.save(input);
    await this.afterReceipt(receipt, input.projectPath);
    return receipt;
  }

  async openProjectReviewInYolo(projectPath: string): Promise<void> {
    const project = this.current.projects.find((entry) => entry.path === projectPath);
    if (!project) throw new Error("项目不在当前索引中，请先刷新后重试。");
    const today = formatDate(new Date(), "YYYY-MM-DD");
    const evidence = buildProjectReviewEvidence(
      project,
      this.current.tasks,
      this.current.meetings,
      today,
      Date.now(),
      this.current.knowledge
    );
    const prompt = `${buildProjectReviewAiPrompt(evidence, today)}\n\n${serializeProjectReviewEvidence(evidence, today)}`;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(prompt);
    } catch {
      throw new Error("无法复制审阅说明，请检查 Obsidian 的剪贴板权限后重试。");
    }
    await this.openYolo(project.path);
  }

  async openYolo(path?: string): Promise<void> {
    if (path) {
      const file = this.plugin.app.vault.getAbstractFileByPath(normalizePath(path));
      if (!(file instanceof TFile)) throw new Error(`文件不存在：${path}`);
      const leaf = this.plugin.app.workspace.getLeaf("tab");
      await leaf.openFile(file);
      await this.plugin.app.workspace.revealLeaf(leaf);
    }
    const commands = (this.plugin.app as typeof this.plugin.app & {
      commands?: { executeCommandById(id: string): boolean };
    }).commands;
    const commandId = path ? "yolo:new-chat-current-view" : "yolo:open-new-chat";
    const opened = commands?.executeCommandById(commandId)
      || (path ? commands?.executeCommandById("yolo:open-new-chat") : false);
    if (!opened) {
      throw new Error("YOLO 未安装、未启用，或没有提供“打开新对话”命令。");
    }
  }

  async saveLayout(sceneId: string, items: LayoutItem[]): Promise<void> {
    const registry = createBuiltinWidgetRegistry();
    const candidate: LayoutSchema = {
      version: 1,
      id: sceneId,
      name: this.plugin.settings.layouts.find((layout) => layout.id === sceneId)?.name ?? sceneName(sceneId),
      surface: "workbench",
      items: normalizeOrderedItems(items)
    };
    const result = validateLayout(candidate, registry);
    if (!result.valid) throw new Error(result.issues.map((issue) => `${issue.path}: ${issue.message}`).join("；"));
    const index = this.plugin.settings.layouts.findIndex((layout) => layout.surface === "workbench" && layout.id === sceneId);
    if (index >= 0) this.plugin.settings.layouts[index] = result.layout;
    else this.plugin.settings.layouts.push(result.layout);
    this.plugin.settings.activeWorkbenchLayout = sceneId;
    await this.plugin.saveSettings();
  }

  async activateLayout(sceneId: string): Promise<void> {
    this.requireLayout(sceneId);
    this.plugin.settings.activeWorkbenchLayout = sceneId;
    await this.plugin.saveSettings();
  }

  async copyLayout(sceneId: string, name: string): Promise<string> {
    const source = this.requireLayout(sceneId);
    const id = `layout-${Date.now().toString(36)}`;
    this.plugin.settings.layouts.push({ ...structuredClone(source), id, name: name.trim() || `${source.name} 副本` });
    this.plugin.settings.activeWorkbenchLayout = id;
    await this.plugin.saveSettings();
    return id;
  }

  async renameLayout(sceneId: string, name: string): Promise<void> {
    const layout = this.requireLayout(sceneId);
    if (!name.trim()) throw new Error("布局名称不能为空。");
    layout.name = name.trim();
    await this.plugin.saveSettings();
  }

  async restoreLayout(sceneId: string): Promise<void> {
    const original = getDefaultLayouts().find((layout) => layout.id === sceneId);
    if (!original) throw new Error("自定义布局没有内置默认值，可复制其他布局后继续调整。");
    const index = this.plugin.settings.layouts.findIndex((layout) => layout.id === sceneId && layout.surface === "workbench");
    const migrated = migrateLayoutToOrderedGrid(original);
    if (index >= 0) this.plugin.settings.layouts[index] = migrated;
    else this.plugin.settings.layouts.push(migrated);
    await this.plugin.saveSettings();
  }

  exportLayout(sceneId: string): string {
    return JSON.stringify(this.requireLayout(sceneId), null, 2);
  }

  async importLayout(payload: string): Promise<string> {
    let value: unknown;
    try { value = JSON.parse(payload); } catch { throw new Error("布局 JSON 无法解析。"); }
    const result = validateLayout(value, createBuiltinWidgetRegistry());
    if (!result.valid) throw new Error(result.issues.map((issue) => `${issue.path}: ${issue.message}`).join("；"));
    if (result.layout.surface !== "workbench") throw new Error("工作台只能导入 workbench 布局；侧栏布局请在设置页导入。");
    if (this.plugin.settings.layouts.some((layout) => layout.id === result.layout.id)) {
      throw new Error(`布局 ID 已存在：${result.layout.id}`);
    }
    this.plugin.settings.layouts.push(migrateLayoutToOrderedGrid(result.layout));
    this.plugin.settings.activeWorkbenchLayout = result.layout.id;
    await this.plugin.saveSettings();
    return result.layout.id;
  }

  async undoLastTransaction(): Promise<TransactionReceipt | undefined> {
    this.requireWrites();
    const receipt = await this.transactions.undo();
    await this.afterReceipt(receipt);
    return receipt;
  }

  async persistJournal(): Promise<void> {
    await this.plugin.saveJournal(this.journal.serialize());
  }

  dispose(): void {
    this.disposed = true;
    this.calendarReminders.stop();
    this.refreshCoordinator.dispose();
    this.staged = undefined;
    this.listeners.clear();
  }

  private createIndex(): EntityIndex {
    const settings = this.plugin.settings;
    return new EntityIndex(this.vaultPort, {
      definitions: [
        { kind: "project", folder: settings.projectFolder, typeValues: ["project", "项目"] },
        { kind: "client", folder: settings.clientFolder, typeValues: ["client", "客户"], aliases: settings.clientAliases },
        { kind: "meeting", folder: settings.meetingFolder, typeValues: ["meeting", "会议", "会议纪要"] },
        { kind: "supplier", folder: settings.supplierFolder, typeValues: ["supplier", "供应商"] },
        { kind: "knowledge", folder: settings.solutionAssetsFolder, typeValues: ["项目文件", "方案", "方案资产", "note"], allowUntyped: true, acceptAllTypes: true },
        { kind: "knowledge", folder: settings.knowledgeFolder, typeValues: ["knowledge", "note", "知识"], allowUntyped: true, acceptAllTypes: true }
      ]
    });
  }

  private makeIndexSignature(): string {
    const settings = this.plugin.settings;
    return JSON.stringify({
      projectFolder: settings.projectFolder,
      clientFolder: settings.clientFolder,
      meetingFolder: settings.meetingFolder,
      supplierFolder: settings.supplierFolder,
      solutionAssetsFolder: settings.solutionAssetsFolder,
      knowledgeFolder: settings.knowledgeFolder,
      clientAliases: settings.clientAliases
    });
  }

  private summaries(kind: EntityKind): EntitySummary[] {
    return this.index.listEntities(kind).map((entity) => entitySummary(entity));
  }

  private buildContext(path?: string, surface: ContextSurface = "note"): ContextSnapshot {
    if (!path) {
      const title = surface === "workbench" ? "工作台" : surface === "task-board" ? "任务看板" : "未选择笔记";
      return { surface, title, relatedProjects: [], tasks: [], meetings: [] };
    }
    const entity = this.index.getEntity(path);
    const title = entity?.name ?? path.split("/").pop()?.replace(/\.md$/i, "") ?? path;
    const relatedProjects = this.index
      .listEntities("project")
      .filter((project) => project.path === path || entityReferences(project, entity, path))
      .map(entitySummary);
    const tasks = this.index
      .listTasks()
      .filter((task) => task.path === path || relatedProjects.some((project) => task.path === project.path));
    const meetings = this.index
      .listEntities("meeting")
      .filter((meeting) => meeting.path === path || entityReferences(meeting, entity, path))
      .map(entitySummary);
    return {
      surface,
      path,
      title,
      kind: entity?.kind,
      status: entity ? fieldString(entity.fields, ["status", "relationship_status", "triage_status"]) : undefined,
      relatedProjects,
      tasks,
      meetings
    };
  }

  private async readActivityAndRecent(): Promise<{ activity: ActivityDay[]; recentNotes: RecentNoteSummary[] }> {
    const counts = new Map<string, number>();
    const now = new Date();
    const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 370).getTime();
    const recent: RecentNoteSummary[] = [];
    for (const file of await this.vaultPort.listMarkdownFiles("")) {
      if (file.path.split("/").some((segment) => segment.startsWith("."))) continue;
      if (file.mtime >= cutoff) {
        const date = localDateKey(file.mtime);
        counts.set(date, (counts.get(date) ?? 0) + 1);
      }
      const parts = file.path.split("/");
      const fileName = (parts.pop() ?? file.path).replace(/\.md$/iu, "");
      recent.push({
        path: file.path,
        name: fileName,
        folder: parts.join("/"),
        mtime: file.mtime
      });
    }
    recent.sort((left, right) => right.mtime - left.mtime);
    const activity = [...counts.entries()]
      .map(([date, count]) => ({ date, count }))
      .sort((left, right) => left.date.localeCompare(right.date));
    return { activity, recentNotes: recent.slice(0, 24) };
  }

  private findTask(expected: TaskRecord): TaskRecord {
    const fresh = this.index.listTasks(expected.scope).find((task) => task.id === expected.id || (task.path === expected.path && task.line === expected.line));
    if (!fresh) throw new Error("任务已被外部修改或删除，请刷新后重试。");
    return fresh;
  }

  private requireLayout(id: string): LayoutSchema {
    const layout = this.plugin.settings.layouts.find((entry) => entry.id === id && entry.surface === "workbench");
    if (!layout) throw new Error(`布局不存在：${id}`);
    return layout;
  }

  private migrationTargetScope(path: string): "project" | "client" {
    const kind = this.index.getEntity(path)?.kind;
    if (kind === "project" || kind === "client") return kind;
    throw new Error("会议行动项只能迁移到已索引的项目或客户笔记。");
  }

  private async refreshMeetingBatchPaths(result: MeetingMigrationBatchResult): Promise<void> {
    await this.persistJournal();
    await this.refreshPaths(result.items.flatMap((item) => [item.sourcePath, item.targetPath]));
  }

  private isConfiguredTemplatePath(path: string): boolean {
    const normalized = comparableVaultPath(path);
    return [...Object.values(this.plugin.settings.templates), this.plugin.settings.knowledgeTemplate].some((templatePath) => {
      if (!templatePath.trim()) return false;
      try {
        return comparableVaultPath(templatePath) === normalized;
      } catch {
        return false;
      }
    });
  }

  private folderForKind(kind: Exclude<EntityKind, "knowledge">): string {
    const key: Record<typeof kind, keyof Pick<QuietWorkbenchSettings, "projectFolder" | "clientFolder" | "meetingFolder" | "supplierFolder">> = {
      project: "projectFolder",
      client: "clientFolder",
      meeting: "meetingFolder",
      supplier: "supplierFolder"
    };
    return normalizeVaultPath(this.plugin.settings[key[kind]]);
  }

  private requireWrites(): void {
    if (this.disposed) throw new Error("Asterism 已重载，请关闭当前旧页面后重新打开。");
    if (!this.plugin.settings.writesEnabled) {
      throw new Error("当前为只读诊断模式。请先在 Asterism 设置中明确启用写入。");
    }
  }

  private async afterReceipt(receipt: DetailedTransactionReceipt, path?: string): Promise<void> {
    this.current = { ...this.current, lastReceipt: receipt };
    await this.persistJournal();
    await this.refreshPaths(path ? [path, ...receipt.affectedPaths] : receipt.affectedPaths);
    if (receipt.status !== "committed") {
      const unresolved = receipt.unresolvedPaths.length ? ` 未恢复：${receipt.unresolvedPaths.join("、")}` : "";
      throw new Error(`操作未完成（${receipt.status}）。${receipt.messages.join(" ")}${unresolved}`);
    }
  }

  private async readQuickMemo(): Promise<WorkbenchSnapshot["memo"]> {
    const configuredPath = this.plugin.settings.memoPath.trim();
    if (!configuredPath) return { path: "", exists: false, recent: [], error: "尚未配置速记文件路径。" };
    try {
      const path = normalizeVaultPath(configuredPath);
      if (!(await this.vaultPort.exists(path))) return { path, exists: false, recent: [] };
      const content = await this.vaultPort.readCached(path);
      return { path, exists: true, recent: recentQuickMemoEntries(content) };
    } catch (error) {
      return { path: configuredPath, exists: false, recent: [], error: `无法读取速记文件：${errorMessage(error)}` };
    }
  }

  private emit(): void {
    for (const listener of this.listeners) listener(this.current);
  }
}

export default class QuietWorkbenchPlugin extends Plugin {
  settings: QuietWorkbenchSettings = structuredClone(DEFAULT_SETTINGS);
  private controller?: PluginWorkbenchController;
  private startupRefreshTimer?: number;
  private journalData?: JournalData;
  private journalWrite: Promise<void> = Promise.resolve();
  private lastPrimaryContext: { path?: string; surface: ContextSurface } = { surface: "note" };

  async onload(): Promise<void> {
    await this.loadSettings();
    this.applyAppearanceMode();
    addIcon(ASTERISM_ICON_ID, ASTERISM_ICON_SVG);
    this.controller = new PluginWorkbenchController(this, this.journalData);

    this.registerView(WORKBENCH_VIEW_TYPE, (leaf) => new WorkbenchItemView(leaf, this.requireController()));
    this.registerView(TASK_BOARD_VIEW_TYPE, (leaf) => new TaskBoardItemView(leaf, this.requireController()));
    this.registerView(PROJECT_REVIEW_VIEW_TYPE, (leaf) => new ProjectReviewItemView(leaf, this.requireController()));
    this.registerView(ASTERISM_CALENDAR_VIEW_TYPE, (leaf) => new AsterismCalendarView(leaf, this.requireController()));
    this.registerView(STICKY_NOTE_VIEW_TYPE, (leaf) => new StickyNoteView(leaf, this.requireController()));
    this.registerView(CONTEXT_PANEL_VIEW_TYPE, (leaf) => new ContextPanelView(leaf, this.requireController()));
    this.registerMarkdownPostProcessor((el, context) => enhanceProjectTimeline(el, context));
    this.registerMarkdownCodeBlockProcessor("asterism-related-files", (source, el, context) => {
      renderProjectRelatedFiles(this.app, source, el, context);
    });
    this.addSettingTab(new QuietWorkbenchSettingTab(this.app, this));

    this.addRibbonIcon(ASTERISM_ICON_ID, this.settings.workspaceLabel ? `打开 Asterism · ${this.settings.workspaceLabel}` : "打开 Asterism 工作台", () => void this.activateWorkbench());
    this.addRibbonIcon("list-todo", "打开任务（列表 / 看板 / 月历）", () => void this.activateTaskBoard());
    this.addRibbonIcon("calendar-days", "打开 Asterism 日程", () => void this.activateCalendar());
    this.addRibbonIcon("sticky-note", "打开悬浮速记便签", () => void this.activateStickyNote());
    this.addRibbonIcon("clipboard-check", "打开项目审阅", () => void this.activateProjectReview());
    this.addCommand({ id: "open-workbench", name: "打开工作台", callback: () => void this.activateWorkbench() });
    this.addCommand({ id: "open-task-board", name: "打开任务（列表 / 看板 / 月历）", callback: () => void this.activateTaskBoard() });
    this.addCommand({ id: "open-task-calendar", name: "打开任务月历", callback: () => void this.activateTaskBoard("calendar") });
    this.addCommand({ id: "open-project-review", name: "打开项目审阅", callback: () => void this.activateProjectReview() });
    this.addCommand({
      id: "open-calendar",
      name: "打开完整日程",
      callback: () => void this.activateCalendar()
    });
    this.addCommand({
      id: "configure-calendars",
      name: "配置 CalDAV / ICS 日历源",
      callback: () => this.openCalendarConfig()
    });
    this.addCommand({
      id: "open-sticky-note",
      name: "打开悬浮速记便签",
      callback: () => void this.activateStickyNote()
    });
    this.addCommand({ id: "open-context-panel", name: "打开上下文侧栏", callback: () => void this.activateContextPanel() });
    this.addCommand({
      id: "create-blank-note",
      name: "新建笔记",
      callback: () => void this.requireController().createBlankNote().catch((error) => new Notice(errorMessage(error)))
    });
    this.addCommand({ id: "refresh-workbench", name: "刷新索引并运行诊断", callback: () => void this.refreshWorkbench() });
    this.addCommand({
      id: "undo-last-transaction",
      name: "撤销最近一次业务写入",
      callback: () => void this.requireController().undoLastTransaction().catch((error) => new Notice(errorMessage(error)))
    });
    this.registerObsidianProtocolHandler("asterism", () => void this.activateWorkbench());
    this.registerObsidianProtocolHandler("asterism-task-board", () => void this.activateTaskBoard());
    this.registerObsidianProtocolHandler("asterism-project-review", () => void this.activateProjectReview());
    this.registerObsidianProtocolHandler("asterism-calendar", () => void this.activateCalendar());
    this.registerObsidianProtocolHandler("asterism-sticky", () => void this.activateStickyNote());

    this.registerEvent(this.app.workspace.on("active-leaf-change", () => {
      void this.syncActiveFile();
    }));
    const resumeRefresh = () => { if (!document.hidden) void this.controller?.refreshVisible().catch((error) => console.error("Asterism resume refresh failed", error)); };
    this.registerDomEvent(document, "visibilitychange", resumeRefresh);
    let localDay = formatDate(new Date(), "YYYY-MM-DD");
    this.registerInterval(window.setInterval(() => {
      const nextDay = formatDate(new Date(), "YYYY-MM-DD");
      if (nextDay !== localDay) { localDay = nextDay; resumeRefresh(); }
    }, 60_000));
    this.registerEvent(this.app.vault.on("create", (file) => this.scheduleRefresh(file)));
    this.registerEvent(this.app.vault.on("modify", (file) => this.scheduleRefresh(file, undefined, false)));
    this.registerEvent(this.app.vault.on("delete", (file) => this.scheduleRefresh(file)));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => this.scheduleRefresh(file, oldPath)));
    this.register(() => {
      if (this.startupRefreshTimer !== undefined) window.clearTimeout(this.startupRefreshTimer);
    });

    this.app.workspace.onLayoutReady(() => {
      void this.rebindStaleViews()
        .then(() => Promise.all([
          this.refreshWorkbench(),
          this.syncActiveFile()
        ]))
        .then(() => this.settings.openWorkbenchOnStartup ? this.activateWorkbench() : undefined)
        .catch((error) => console.error("Asterism startup failed", error));
      this.startupRefreshTimer = window.setTimeout(() => void this.refreshWorkbench(), 800);
    });
  }

  onunload(): void {
    document.body.classList.remove("qwb-clear-mode");
    // The journal is persisted after every transaction, so nothing needs to be written while unloading.
    this.controller?.dispose();
  }

  async activateWorkbench(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(WORKBENCH_VIEW_TYPE)[0];
    const leaf = existing ?? this.app.workspace.getLeaf("tab");
    if (!existing) await leaf.setViewState({ type: WORKBENCH_VIEW_TYPE, active: true });
    await this.app.workspace.revealLeaf(leaf);
  }

  async activateTaskBoard(view?: "list" | "board" | "calendar"): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(TASK_BOARD_VIEW_TYPE)[0];
    const leaf = existing ?? this.app.workspace.getLeaf("tab");
    if (!existing) await leaf.setViewState({ type: TASK_BOARD_VIEW_TYPE, active: true, state: view ? { view } : undefined });
    else if (view && leaf.view instanceof TaskBoardItemView) leaf.view.selectTaskView(view);
    await this.app.workspace.revealLeaf(leaf);
  }

  async activateProjectReview(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(PROJECT_REVIEW_VIEW_TYPE)[0];
    const leaf = existing ?? this.app.workspace.getLeaf("tab");
    if (!existing) await leaf.setViewState({ type: PROJECT_REVIEW_VIEW_TYPE, active: true });
    await this.app.workspace.revealLeaf(leaf);
  }

  async activateCalendar(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(ASTERISM_CALENDAR_VIEW_TYPE)[0];
    const leaf = existing ?? this.app.workspace.getLeaf("tab");
    if (!existing) await leaf.setViewState({ type: ASTERISM_CALENDAR_VIEW_TYPE, active: true });
    await this.app.workspace.revealLeaf(leaf);
  }

  async activateStickyNote(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(STICKY_NOTE_VIEW_TYPE)[0];
    if (existing) {
      await this.app.workspace.revealLeaf(existing);
      return;
    }
    const saved = loadStickyWindowState();
    const leaf = Platform.isDesktopApp && typeof this.app.workspace.openPopoutLeaf === "function"
      ? this.app.workspace.openPopoutLeaf({ size: { width: saved.width, height: saved.height } })
      : this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: STICKY_NOTE_VIEW_TYPE, active: true });
    await this.app.workspace.revealLeaf(leaf);
  }

  openCalendarConfig(): void {
    this.requireController().openCalendarConfig();
  }

  async activateContextPanel(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(CONTEXT_PANEL_VIEW_TYPE)[0];
    const leaf = existing ?? this.app.workspace.getRightLeaf(false);
    if (!leaf) throw new Error("无法创建右侧面板。");
    if (!existing) await leaf.setViewState({ type: CONTEXT_PANEL_VIEW_TYPE, active: true });
    await this.app.workspace.revealLeaf(leaf);
  }

  async refreshWorkbench(): Promise<void> {
    try {
      await this.requireController().refresh();
    } catch (error) {
      console.error("Asterism refresh failed", error);
      new Notice(`Asterism 刷新失败：${errorMessage(error)}`);
    }
  }

  async saveSettings(): Promise<void> {
    this.applyAppearanceMode();
    await this.saveData({
      ...this.settings,
      settingsSchemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION
    });
  }

  /** Writes the undo journal to its own file so data.json stays small and contains no note text. */
  saveJournal(journal: TransactionJournalData): Promise<void> {
    this.journalData = journal;
    const write = this.journalWrite.then(() => this.app.vault.adapter.write(this.journalPath(), JSON.stringify(journal)));
    this.journalWrite = write.catch(() => undefined);
    return write;
  }

  private journalPath(): string {
    return normalizePath(`${this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`}/${JOURNAL_FILE}`);
  }

  private calendarCachePath(): string {
    return normalizePath(`${this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`}/${CALENDAR_CACHE_FILE}`);
  }

  async loadCalendarCache(): Promise<CalendarCacheFile | undefined> {
    try {
      const path = this.calendarCachePath();
      if (!(await this.app.vault.adapter.exists(path))) return undefined;
      return JSON.parse(await this.app.vault.adapter.read(path)) as CalendarCacheFile;
    } catch (error) {
      console.warn("Asterism: ignored unreadable calendar cache", error);
      return undefined;
    }
  }

  async saveCalendarCache(cache: CalendarCacheFile): Promise<void> {
    await this.app.vault.adapter.write(this.calendarCachePath(), JSON.stringify(cache));
  }

  private async loadJournalFile(): Promise<JournalData | undefined> {
    try {
      const path = this.journalPath();
      if (!(await this.app.vault.adapter.exists(path))) return undefined;
      return JSON.parse(await this.app.vault.adapter.read(path)) as JournalData;
    } catch (error) {
      console.warn("Asterism: ignored unreadable transaction journal", error);
      return undefined;
    }
  }

  private applyAppearanceMode(): void {
    document.body.classList.add("qwb-clear-mode");
  }

  private async loadSettings(): Promise<void> {
    const data = (await this.loadData()) as PersistedPluginData | null;
    const legacyJournal = data?.transactionJournal;
    this.journalData = (await this.loadJournalFile()) ?? legacyJournal;
    let journalMigrated = !legacyJournal;
    if (legacyJournal && this.journalData === legacyJournal) {
      try {
        await this.app.vault.adapter.write(this.journalPath(), JSON.stringify(legacyJournal));
        journalMigrated = true;
      } catch (error) {
        console.warn("Asterism: kept the transaction journal in data.json because its file could not be written", error);
      }
    } else if (legacyJournal) {
      journalMigrated = true;
    }
    const positionedLayouts = ensureUnscheduledTaskList(ensureScheduleOverview(ensureActivityHeatmap(ensureContextSidebarLayouts(ensureSingleWorkbenchLayout(
      upgradePersistedLayouts(data?.layouts?.length ? data.layouts : getDefaultLayouts()),
      data?.activeWorkbenchLayout
    )))));
    const needsOrderedGridMigration = data?.orderedGridVersion !== ORDERED_GRID_VERSION;
    const layouts = migrateLayoutsToOrderedGrid(positionedLayouts, needsOrderedGridMigration);
    const legacyPositionedLayouts = needsOrderedGridMigration && data?.layouts?.length
      ? structuredClone(positionedLayouts)
      : structuredClone(data?.legacyPositionedLayouts ?? []);
    const memoPath = !data?.memoPath || LEGACY_MEMO_PATHS.has(data.memoPath)
      ? DEFAULT_SETTINGS.memoPath
      : data.memoPath;
    const hero = {
      ...DEFAULT_SETTINGS.hero,
      ...data?.hero,
      customCopies: data?.hero?.customCopies ?? DEFAULT_SETTINGS.hero.customCopies
    };
    this.settings = {
      ...structuredClone(DEFAULT_SETTINGS),
      ...knownSettings(data),
      workspaceLabel: data?.workspaceLabel ?? "",
      heroShortcuts: Array.isArray(data?.heroShortcuts) && data.heroShortcuts.length
        ? data.heroShortcuts
        : structuredClone(DEFAULT_HERO_SHORTCUTS),
      pinnedNotes: Array.isArray(data?.pinnedNotes) ? data.pinnedNotes.filter((item): item is string => typeof item === "string") : [],
      templates: normalizeTemplatePaths({ ...DEFAULT_SETTINGS.templates, ...data?.templates }),
      clientAliases: { ...DEFAULT_SETTINGS.clientAliases, ...data?.clientAliases },
      enabledPacks: { ...DEFAULT_SETTINGS.enabledPacks, ...data?.enabledPacks },
      projectAnimals: { ...DEFAULT_SETTINGS.projectAnimals, ...data?.projectAnimals },
      hero,
      sidebarProfiles: { ...DEFAULT_SIDEBAR_PROFILES, ...data?.sidebarProfiles },
      memoPath,
      activeWorkbenchLayout: "workbench",
      layouts,
      orderedGridVersion: ORDERED_GRID_VERSION,
      legacyPositionedLayouts
    };
    const hasUnknownKeys = Boolean(data && Object.keys(data).some((key) => !(key in DEFAULT_SETTINGS) && key !== "settingsSchemaVersion" && key !== "transactionJournal"));
    if (data && (data.settingsSchemaVersion !== CURRENT_SETTINGS_SCHEMA_VERSION || needsOrderedGridMigration || (legacyJournal && journalMigrated) || hasUnknownKeys)) {
      await this.saveData({
        ...this.settings,
        settingsSchemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION,
        ...(journalMigrated ? {} : { transactionJournal: legacyJournal })
      });
    }
  }

  private async syncActiveFile(): Promise<void> {
    const viewType = this.app.workspace.getActiveViewOfType(View)?.getViewType();
    if (viewType === CONTEXT_PANEL_VIEW_TYPE) {
      await this.requireController().setActivePath(this.lastPrimaryContext.path, this.lastPrimaryContext.surface);
      return;
    }
    if (viewType === WORKBENCH_VIEW_TYPE) {
      this.lastPrimaryContext = { surface: "workbench" };
      await this.requireController().setActivePath(undefined, this.lastPrimaryContext.surface);
      return;
    }
    if (viewType === TASK_BOARD_VIEW_TYPE) {
      this.lastPrimaryContext = { surface: "task-board" };
      await this.requireController().setActivePath(undefined, this.lastPrimaryContext.surface);
      return;
    }
    if (viewType === PROJECT_REVIEW_VIEW_TYPE || viewType === ASTERISM_CALENDAR_VIEW_TYPE || viewType === STICKY_NOTE_VIEW_TYPE) {
      this.lastPrimaryContext = { surface: "workbench" };
      await this.requireController().setActivePath(undefined, this.lastPrimaryContext.surface);
      return;
    }
    this.lastPrimaryContext = { path: this.app.workspace.getActiveFile()?.path, surface: "note" };
    await this.requireController().setActivePath(this.lastPrimaryContext.path, this.lastPrimaryContext.surface);
  }

  private scheduleRefresh(file: TAbstractFile, oldPath?: string, structural = true): void {
    if (!(file instanceof TFile || file instanceof TFolder)) return;
    const paths = [file.path, ...(oldPath ? [oldPath] : [])];
    if (file instanceof TFile && !paths.some((path) => path.toLowerCase().endsWith(".md"))) return;
    this.controller?.schedulePaths(paths, file instanceof TFolder, structural);
  }

  private async rebindStaleViews(): Promise<void> {
    const controller = this.requireController();
    const entries = [
      {
        type: WORKBENCH_VIEW_TYPE,
        current: (view: unknown) => view instanceof WorkbenchItemView && view.usesController(controller)
      },
      {
        type: TASK_BOARD_VIEW_TYPE,
        current: (view: unknown) => view instanceof TaskBoardItemView && view.usesController(controller)
      },
      {
        type: PROJECT_REVIEW_VIEW_TYPE,
        current: (view: unknown) => view instanceof ProjectReviewItemView && view.usesController(controller)
      },
      {
        type: ASTERISM_CALENDAR_VIEW_TYPE,
        current: (view: unknown) => view instanceof AsterismCalendarView && view.usesController(controller)
      },
      {
        type: STICKY_NOTE_VIEW_TYPE,
        current: (view: unknown) => view instanceof StickyNoteView && view.usesController(controller)
      },
      {
        type: CONTEXT_PANEL_VIEW_TYPE,
        current: (view: unknown) => view instanceof ContextPanelView && view.usesController(controller)
      }
    ];
    for (const entry of entries) {
      for (const leaf of this.app.workspace.getLeavesOfType(entry.type)) {
        if (entry.current(leaf.view)) continue;
        const state = leaf.getViewState();
        await leaf.setViewState({ type: "empty", active: false });
        await leaf.setViewState({ ...state, type: entry.type });
      }
    }
  }

  private requireController(): PluginWorkbenchController {
    if (!this.controller) throw new Error("Asterism 尚未初始化。");
    return this.controller;
  }
}

/** Only known settings keys are taken from data.json; obsolete keys are dropped on the next save. */
function knownSettings(data: PersistedPluginData | null): Partial<QuietWorkbenchSettings> {
  if (!data) return {};
  const source: Record<string, unknown> = { ...data };
  const known: Record<string, unknown> = {};
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (Object.prototype.hasOwnProperty.call(source, key)) known[key] = source[key];
  }
  return known;
}

function entitySummary(entity: EntityRecord): EntitySummary {
  return {
    kind: entity.kind,
    name: entity.name,
    path: entity.path,
    aliases: entity.aliases,
    status: entity.kind === "knowledge"
      ? fieldString(entity.fields, ["triage_status", "status"])
      : fieldString(entity.fields, ["status", "project_status", "relationship_status"]),
    related: fieldString(entity.fields, ["project", "projects", "client", "customer", "organization"]),
    detail: fieldString(entity.fields, ["next_action", "main_requirement", "topic", "profile_summary"]),
    due: fieldString(entity.fields, ["due", "target_date", "followup_date", "meeting_date"]),
    startTime: fieldString(entity.fields, ["startTime", "start_time"]),
    endTime: fieldString(entity.fields, ["endTime", "end_time"]),
    phase: fieldString(entity.fields, ["phase", "project_phase"]),
    projectType: fieldString(entity.fields, ["project_type"]),
    client: fieldString(entity.fields, ["client", "customer", "organization"]),
    project: fieldString(entity.fields, ["project", "projects"]),
    organizationType: fieldString(entity.fields, ["organization_type", "company_type"]),
    businessDomains: fieldString(entity.fields, ["business_domains", "business_type"]),
    relationshipStatus: fieldString(entity.fields, ["relationship_status", "stage", "status"]),
    followupDate: fieldString(entity.fields, ["followup_date", "next_followup"]),
    owner: fieldString(entity.fields, ["owner", "project_owner"]),
    businessType: fieldString(entity.fields, ["business_type", "business_domain"]),
    nextAction: fieldString(entity.fields, ["next_action"]),
    waitingOn: fieldString(entity.fields, ["waiting_on", "waiting_for", "waiting_review"]),
    reviewStatus: fieldString(entity.fields, ["review_status"]),
    reviewDue: fieldString(entity.fields, ["review_due"]),
    reviewNote: fieldString(entity.fields, ["review_note"]),
    reviewTrigger: fieldString(entity.fields, ["review_trigger"]),
    externalUid: fieldString(entity.fields, ["external_uid", "calendar_uid", "uid"]),
    updatedAt: entity.mtime
  };
}


function fieldString(fields: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = fields[key];
    if (Array.isArray(value) && value.length) {
      const text = value.map(safeScalarString).filter(Boolean).join("、");
      if (text) return text;
    }
    const text = safeScalarString(value);
    if (text) return text;
  }
  return undefined;
}

function safeScalarString(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return `${value}`;
  return "";
}

function entityReferences(candidate: EntityRecord, active: EntityRecord | undefined, activePath: string): boolean {
  const haystack = JSON.stringify(candidate.fields).toLowerCase();
  const pathName = activePath.split("/").pop()?.replace(/\.md$/i, "").toLowerCase() ?? "";
  const activeName = active?.name.toLowerCase() ?? pathName;
  return Boolean(activeName && (haystack.includes(activeName) || haystack.includes(activePath.toLowerCase())));
}

function isClosedStatus(status?: string): boolean {
  return ["closed", "done", "completed", "archived", "归档", "停止", "完成", "已完成", "已关闭", "已归档"].includes((status ?? "").trim().toLowerCase());
}

function sanitizeTitle(value: string): string {
  const title = value.trim().replace(/[\\/:*?"<>|]/g, "-").replace(/\s{2,}/g, " ");
  if (!title || title === "." || title === "..") throw new Error("名称不能为空。");
  return title;
}

function parseDate(value?: string): Date | undefined {
  if (!value) return undefined;
  const date = new Date(`${value}T12:00:00`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function localDateKey(value: number | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function applyEntityContext(content: string, input: CreateEntityInput): string {
  let result = content;
  if (input.kind === "project" && input.projectType) result = setFrontmatterField(result, "project_type", input.projectType);
  if (input.relatedClient) result = setFrontmatterField(result, "client", toWikiLink(input.relatedClient));
  if (input.relatedProject) result = setFrontmatterField(result, "project", toWikiLink(input.relatedProject));
  if (input.date) {
    result = setFrontmatterField(result, "date", input.date);
    result = setFrontmatterField(result, "meeting_date", input.date);
    result = result.replaceAll("{{date}}", input.date).replaceAll("{{ date }}", input.date);
  }
  if (input.startTime) result = setFrontmatterField(result, "startTime", input.startTime);
  if (input.endTime) result = setFrontmatterField(result, "endTime", input.endTime);
  if (input.startTime || input.endTime) result = setFrontmatterField(result, "allDay", "false", false);
  else if (input.allDay !== undefined) result = setFrontmatterField(result, "allDay", input.allDay ? "true" : "false", false);
  if (input.location) result = setFrontmatterField(result, "location", input.location);
  if (input.description) result = setFrontmatterField(result, "description", input.description);
  if (input.calendarName) result = setFrontmatterField(result, "calendar", input.calendarName);
  if (input.externalUid) result = setFrontmatterField(result, "external_uid", input.externalUid);
  return result;
}

function toWikiLink(path: string): string {
  const target = normalizeVaultPath(path).replace(/\.md$/iu, "");
  return `[[${target}]]`;
}

function setFrontmatterField(content: string, key: string, value: string, encode = true): string {
  return setFrontmatterFields(content, { [key]: encode ? value : { raw: value } }, {
    missing: { error: "目标模板或知识笔记缺少 YAML frontmatter。" }
  });
}


function sceneName(sceneId: string): string {
  return { workbench: "工作台", today: "今日执行", projects: "项目管理", knowledge: "知识整理" }[sceneId] ?? sceneId;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface PluginRegistryAccess {
  plugins?: { getPlugin(id: string): unknown };
  commands?: { executeCommandById(id: string): boolean };
}

function resolveTasksApi(plugin: QuietWorkbenchPlugin): TasksApiV1 | undefined {
  const registry = (plugin.app as unknown as PluginRegistryAccess).plugins;
  const tasksPlugin = registry?.getPlugin("obsidian-tasks-plugin") as { apiV1?: unknown } | undefined;
  return isTasksApiV1(tasksPlugin?.apiV1) ? tasksPlugin.apiV1 : undefined;
}

function scheduleReadRange(): { start: Date; end: Date } {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - 6, 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 13, 0, 23, 59, 59, 999);
  return { start, end };
}

function comparableVaultPath(path: string): string {
  return normalizeVaultPath(normalizePath(path)).normalize("NFC").toLowerCase();
}

function normalizeTemplatePaths(
  templates: QuietWorkbenchSettings["templates"]
): QuietWorkbenchSettings["templates"] {
  return Object.fromEntries(
    Object.entries(templates).map(([kind, path]) => [kind, normalizePath(path.trim())])
  ) as QuietWorkbenchSettings["templates"];
}
