import type { LayoutSchema, SidebarProfileId } from "./core/types";
import { DEFAULT_HERO_SETTINGS, type HeroCopySettings } from "./core/hero-copy";
import { DEFAULT_SIDEBAR_PROFILES } from "./core/sidebar-context";
import type { RemoteCalendarSource } from "./calendar/model/event";

export type HeroShortcutKind = "builtin" | "command" | "note";

export interface HeroShortcut {
  id: string;
  label: string;
  icon: string;
  kind: HeroShortcutKind;
  target: string;
  enabled?: boolean;
}

export const DEFAULT_HERO_SHORTCUTS: HeroShortcut[] = [
  { id: "task-board", label: "任务看板", icon: "list-todo", kind: "builtin", target: "task-board", enabled: true },
  { id: "project-review", label: "项目审阅", icon: "clipboard-check", kind: "builtin", target: "project-review", enabled: true },
  { id: "calendar", label: "完整日程", icon: "calendar-days", kind: "builtin", target: "calendar", enabled: true },
  { id: "sticky-note", label: "悬浮便签", icon: "sticky-note", kind: "builtin", target: "sticky-note", enabled: true },
  { id: "context-panel", label: "上下文侧栏", icon: "panel-right-open", kind: "builtin", target: "context-panel", enabled: true }
];

export interface QuietWorkbenchSettings {
  writesEnabled: boolean;
  openWorkbenchOnStartup: boolean;
  workspaceLabel: string;
  heroShortcuts: HeroShortcut[];
  pinnedNotes: string[];
  projectAnimals: Record<string, string>;
  projectFolder: string;
  clientFolder: string;
  meetingFolder: string;
  supplierFolder: string;
  solutionAssetsFolder: string;
  knowledgeFolder: string;
  formalKnowledgeFolder: string;
  knowledgeTemplate: string;
  memoPath: string;
  templates: Record<"project" | "client" | "meeting" | "supplier", string>;
  clientAliases: Record<string, string[]>;
  enabledPacks: Record<string, boolean>;
  hero: HeroCopySettings;
  activeWorkbenchLayout: string;
  activeSidebarLayout: string;
  sidebarProfiles: Record<SidebarProfileId, string>;
  layouts: LayoutSchema[];
  /** Layout engine marker and reversible snapshot from before ordered-grid migration. */
  orderedGridVersion: number;
  legacyPositionedLayouts: LayoutSchema[];
  transactionLimit: number;
  /** Built-in CalDAV / ICS remote calendar sources (non-sensitive metadata only; passwords live in app.secretStorage). */
  remoteCalendars: RemoteCalendarSource[];
  /** Enable pre-meeting desktop reminders for timed calendar events. */
  calendarRemindersEnabled: boolean;
  /** Minutes before event start to show a reminder notice. */
  calendarReminderMinutes: number;
}

export const DEFAULT_SETTINGS: QuietWorkbenchSettings = {
  writesEnabled: false,
  openWorkbenchOnStartup: true,
  workspaceLabel: "",
  heroShortcuts: structuredClone(DEFAULT_HERO_SHORTCUTS),
  pinnedNotes: [],
  projectAnimals: {},
  projectFolder: "10_业务_Business/02_项目_Projects",
  clientFolder: "10_业务_Business/01_客户_Clients",
  meetingFolder: "10_业务_Business/03_会议_Meetings",
  supplierFolder: "10_业务_Business/08_供应商_Suppliers",
  solutionAssetsFolder: "10_业务_Business/04_方案资产_SolutionAssets",
  knowledgeFolder: "20_技术_Technology",
  formalKnowledgeFolder: "20_技术_Technology/90_待整理_Inbox",
  knowledgeTemplate: "",
  memoPath: "00_工作台_Home/01_捕获_Inbox/Asterism 速记.md",
  templates: {
    project: "40_管理_Management/03_模板_Templates/TP 项目记录 v3.md",
    client: "40_管理_Management/03_模板_Templates/TP 客户记录 v2.md",
    meeting: "40_管理_Management/03_模板_Templates/TP 会议纪要 v2.md",
    supplier: "40_管理_Management/03_模板_Templates/TP 供应商记录 v1.md"
  },
  clientAliases: {
    organization_type: ["company_type"],
    business_domains: ["business_type"],
    relationship_status: ["stage"],
    followup_date: ["next_followup"]
  },
  enabledPacks: {
    projects: true,
    clients: true,
    suppliers: true,
    meetings: true,
    tasks: true,
    knowledge: true
  },
  hero: structuredClone(DEFAULT_HERO_SETTINGS),
  activeWorkbenchLayout: "workbench",
  activeSidebarLayout: "sidebar-default",
  sidebarProfiles: { ...DEFAULT_SIDEBAR_PROFILES },
  layouts: [],
  orderedGridVersion: 0,
  legacyPositionedLayouts: [],
  transactionLimit: 50,
  remoteCalendars: [],
  calendarRemindersEnabled: true,
  calendarReminderMinutes: 10
};
