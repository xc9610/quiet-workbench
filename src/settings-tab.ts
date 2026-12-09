import { App, Modal, Notice, PluginSettingTab, Setting, normalizePath, setIcon } from "obsidian";
import { validateLayout } from "./core/layout";
import { createBuiltinWidgetRegistry } from "./core/widget-registry";
import { DEFAULT_HERO_SHORTCUTS, type HeroShortcut, type HeroShortcutKind, type QuietWorkbenchSettings } from "./settings";
import type { LayoutItem, LayoutSchema, SidebarProfileId } from "./core/types";
import { SIDEBAR_PROFILE_NAMES } from "./core/sidebar-context";
import {
  DEFAULT_HERO_COPIES,
  parseHeroCopyLines,
  serializeHeroCopies,
  type HeroCopyMode
} from "./core/hero-copy";

type SettingsTabId = "general" | "home" | "paths" | "calendar" | "sidebar";

const SETTINGS_TABS: readonly { id: SettingsTabId; label: string; icon: string }[] = [
  { id: "general", label: "通用", icon: "sliders-horizontal" },
  { id: "home", label: "首页", icon: "home" },
  { id: "paths", label: "路径", icon: "folder-tree" },
  { id: "calendar", label: "日历", icon: "calendar-days" },
  { id: "sidebar", label: "侧栏", icon: "panel-right" }
];

const SIDEBAR_COMPONENTS = [
  ["core.context", "当前笔记"],
  ["tasks.upcoming", "近期待办"],
  ["capture.memo", "速记"],
  ["tasks.context", "相关任务"],
  ["projects.context", "关联项目"],
  ["meetings.context", "相关会议"],
  ["core.quick-create", "快捷入口"]
] as const;

export interface QuietWorkbenchSettingsHost {
  app: App;
  settings: QuietWorkbenchSettings;
  saveSettings(): Promise<void>;
  refreshWorkbench(): Promise<void>;
  openCalendarConfig(): void;
}

class WriteConfirmationModal extends Modal {
  private resolved = false;

  constructor(app: App, private readonly resolve: (confirmed: boolean) => void) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass("qwb-confirm-modal");
    contentEl.createEl("h2", { text: "启用 Asterism 写入" });
    contentEl.createEl("p", {
      text: "启用后，插件可以按照已配置的目录和模板创建或修改 Markdown 文件。写入前仍会执行冲突检查，并记录可撤销的事务。"
    });
    const list = contentEl.createEl("ul");
    list.createEl("li", { text: "请先确认诊断页没有路径或模板错误。" });
    list.createEl("li", { text: "建议保持 Vault 同步或备份正常。" });
    list.createEl("li", { text: "插件不会批量改写历史笔记。" });
    const actions = contentEl.createDiv({ cls: "qwb-modal-actions" });
    const cancel = actions.createEl("button", { text: "保持只读" });
    const confirm = actions.createEl("button", { text: "我已了解，启用写入", cls: "mod-cta" });
    cancel.addEventListener("click", () => this.finish(false));
    confirm.addEventListener("click", () => this.finish(true));
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.resolved) this.resolve(false);
  }

  private finish(value: boolean): void {
    this.resolved = true;
    this.resolve(value);
    this.close();
  }
}

export class QuietWorkbenchSettingTab extends PluginSettingTab {
  private activeTab: SettingsTabId = "general";
  private sidebarProfile: SidebarProfileId = "workbench";
  private pendingEdits = new Map<string, () => void>();
  private saveTimer?: number;

  constructor(app: App, private readonly host: QuietWorkbenchSettingsHost) {
    super(app, host as never);
  }

  /**
   * Text fields change on every keystroke. Applying and saving them only after typing pauses keeps
   * data.json from being rewritten per character and avoids rebuilding the index for half-typed paths.
   */
  private queueTextEdit(key: string, apply: () => void): void {
    this.pendingEdits.set(key, apply);
    if (this.saveTimer !== undefined) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void this.flushTextEdits(), 600);
  }

  private async flushTextEdits(): Promise<void> {
    if (this.saveTimer !== undefined) window.clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (!this.pendingEdits.size) return;
    const edits = [...this.pendingEdits.values()];
    this.pendingEdits.clear();
    for (const apply of edits) apply();
    await this.host.saveSettings();
  }

  hide(): void {
    void this.flushTextEdits();
    super.hide();
  }

  display(): void {
    void this.flushTextEdits();
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("qwb-settings");

    const nav = containerEl.createDiv({ cls: "qwb-settings-tabs", attr: { role: "tablist", "aria-label": "Asterism 设置分类" } });
    for (const tab of SETTINGS_TABS) {
      const button = nav.createEl("button", {
        type: "button",
        cls: `qwb-settings-tab${this.activeTab === tab.id ? " is-active" : ""}`,
        attr: {
          role: "tab",
          "aria-selected": String(this.activeTab === tab.id)
        }
      });
      const iconEl = button.createSpan({ cls: "qwb-settings-tab-icon", attr: { "aria-hidden": "true" } });
      setIcon(iconEl, tab.icon);
      button.createSpan({ text: tab.label });
      button.addEventListener("click", () => {
        if (this.activeTab === tab.id) return;
        this.activeTab = tab.id;
        void this.flushTextEdits().finally(() => this.display());
      });
    }

    const panel = containerEl.createDiv({ cls: "qwb-settings-panel", attr: { role: "tabpanel" } });
    if (this.activeTab === "general") this.renderGeneralTab(panel);
    else if (this.activeTab === "home") this.renderHomeTab(panel);
    else if (this.activeTab === "paths") this.renderPathsTab(panel);
    else if (this.activeTab === "calendar") this.renderCalendarTab(panel);
    else this.renderSidebarTab(panel);
  }

  private renderGeneralTab(containerEl: HTMLElement): void {
    containerEl.createEl("p", {
      text: "所有业务数据仍保存在 Markdown 中。首次使用请先检查路径和模板，再明确启用写入。",
      cls: "setting-item-description"
    });

    new Setting(containerEl)
      .setName("运行模式")
      .setDesc(this.host.settings.writesEnabled ? "写入已启用。所有写入仍会执行预检查和记录回执。" : "只读诊断模式，不会修改业务笔记。")
      .addToggle((toggle) =>
        toggle.setValue(this.host.settings.writesEnabled).onChange(async (value) => {
          if (value) {
            const confirmed = await new Promise<boolean>((resolve) => new WriteConfirmationModal(this.app, resolve).open());
            if (!confirmed) {
              toggle.setValue(false);
              return;
            }
          }
          this.host.settings.writesEnabled = value;
          await this.host.saveSettings();
          await this.host.refreshWorkbench();
          new Notice(value ? "Asterism 写入已启用" : "Asterism 已切换为只读模式");
          this.redisplayPreservingScroll();
        })
      );

    new Setting(containerEl)
      .setName("重新运行诊断")
      .setDesc("检查业务目录、模板和当前字段兼容情况，不写入任何笔记。")
      .addButton((button) =>
        button.setButtonText("运行诊断").onClick(async () => {
          button.setDisabled(true);
          await this.host.refreshWorkbench();
          button.setDisabled(false);
          new Notice("诊断完成，请在 Asterism 工作台中查看结果");
        })
      );

    new Setting(containerEl)
      .setName("启动时打开 Asterism")
      .setDesc("Obsidian 工作区加载完成后，复用或新建 Asterism 工作台标签并切换到前台；不会关闭其他已打开的笔记。")
      .addToggle((toggle) => toggle
        .setValue(this.host.settings.openWorkbenchOnStartup)
        .onChange(async (value) => {
          this.host.settings.openWorkbenchOnStartup = value;
          await this.host.saveSettings();
          new Notice(value ? "Asterism 已设为启动主页" : "Asterism 启动主页已关闭");
        }));

    new Setting(containerEl).setName("历史与撤销").setHeading();
    new Setting(containerEl)
      .setName("设备本地事务记录数")
      .setDesc("默认保存最近 50 次操作回执。布局撤销与业务撤销相互独立。")
      .addText((text) =>
        text.setValue(String(this.host.settings.transactionLimit)).onChange((value) => {
          const parsed = Number.parseInt(value, 10);
          if (Number.isFinite(parsed)) {
            this.queueTextEdit("transactionLimit", () => { this.host.settings.transactionLimit = Math.max(10, Math.min(200, parsed)); });
          }
        })
      );

    const privacy = containerEl.createDiv({ cls: "qwb-settings-note" });
    privacy.createEl("strong", { text: "本地优先" });
    privacy.createEl("p", {
      text: "Asterism 本地优先、不收集遥测；内置 CalDAV / ICS 同步仅连接你主动配置的服务器，且密码仅存于本机钥匙串（app.secretStorage），绝不写入 data.json。Dataview、Tasks 与 Templater 仅作为可选增强。"
    });
  }

  private renderHomeTab(containerEl: HTMLElement): void {
    new Setting(containerEl).setName("工作区标识").setHeading();
    new Setting(containerEl)
      .setName("库的称呼")
      .setDesc("显示在工作台顶栏与标签页名称中，例如“工作库”或“私人库”；留空显示“Asterism · 星序”。")
      .addText((text) => text.setPlaceholder("例如：工作库").setValue(this.host.settings.workspaceLabel).onChange((value) => {
        this.queueTextEdit("workspaceLabel", () => { this.host.settings.workspaceLabel = value.trim(); });
      }));

    new Setting(containerEl).setName("首页摘要").setHeading();
    new Setting(containerEl)
      .setName("Hero 文案模式")
      .setDesc("每日轮换在同一天保持稳定；状态感知会根据待办情况选择文案；自定义从下方文案库轮换。")
      .addDropdown((dropdown) => dropdown
        .addOption("daily", "每日轮换")
        .addOption("contextual", "状态感知")
        .addOption("custom", "自定义文案库")
        .setValue(this.host.settings.hero.mode)
        .onChange(async (value) => {
          this.host.settings.hero.mode = value as HeroCopyMode;
          await this.host.saveSettings();
          await this.host.refreshWorkbench();
        }));

    let heroCopyDraft = serializeHeroCopies(
      this.host.settings.hero.customCopies.length ? this.host.settings.hero.customCopies : DEFAULT_HERO_COPIES
    );
    new Setting(containerEl)
      .setName("自定义 Hero 文案")
      .setDesc("每行一组，格式为“标题｜副标题”。保存后在自定义模式下按日期轮换；至少保留一组有效文案。")
      .addTextArea((area) => {
        area.setPlaceholder("今天，继续推进｜先看清下一步，再把分散的信息带回项目。")
          .setValue(heroCopyDraft)
          .onChange((value) => { heroCopyDraft = value; });
        area.inputEl.rows = 7;
        area.inputEl.cols = 56;
      })
      .addButton((button) => button.setButtonText("保存文案库").onClick(async () => {
        const copies = parseHeroCopyLines(heroCopyDraft);
        if (!copies.length) {
          new Notice("没有有效文案；请使用“标题｜副标题”格式");
          return;
        }
        this.host.settings.hero.customCopies = copies;
        await this.host.saveSettings();
        await this.host.refreshWorkbench();
        new Notice(`已保存 ${copies.length} 组 Hero 文案`);
      }));

    new Setting(containerEl).setName("右上角快捷按钮").setHeading();
    containerEl.createEl("p", {
      text: "自定义工作台右上角的快捷入口（内置视图、Obsidian 命令或库内笔记）；刷新、编辑布局和撤销按钮固定保留。",
      cls: "setting-item-description"
    });
    const shortcuts = this.host.settings.heroShortcuts ?? structuredClone(DEFAULT_HERO_SHORTCUTS);
    shortcuts.forEach((shortcut, idx) => {
      const kindLabel = shortcut.kind === "builtin" ? "内置视图" : shortcut.kind === "note" ? "笔记" : "命令";
      new Setting(containerEl)
        .setName(shortcut.label || shortcut.target)
        .setDesc(`${kindLabel} · ${shortcut.target}`)
        .addExtraButton((button) => button.setIcon("arrow-up").setTooltip("上移").setDisabled(idx === 0).onClick(async () => {
          [shortcuts[idx - 1], shortcuts[idx]] = [shortcuts[idx], shortcuts[idx - 1]];
          this.host.settings.heroShortcuts = [...shortcuts];
          await this.host.saveSettings();
          await this.host.refreshWorkbench();
          this.redisplayPreservingScroll();
        }))
        .addExtraButton((button) => button.setIcon("arrow-down").setTooltip("下移").setDisabled(idx === shortcuts.length - 1).onClick(async () => {
          [shortcuts[idx + 1], shortcuts[idx]] = [shortcuts[idx], shortcuts[idx + 1]];
          this.host.settings.heroShortcuts = [...shortcuts];
          await this.host.saveSettings();
          await this.host.refreshWorkbench();
          this.redisplayPreservingScroll();
        }))
        .addToggle((toggle) => toggle.setTooltip("显示").setValue(shortcut.enabled !== false).onChange(async (value) => {
          shortcut.enabled = value;
          this.host.settings.heroShortcuts = [...shortcuts];
          await this.host.saveSettings();
          await this.host.refreshWorkbench();
        }))
        .addExtraButton((button) => button.setIcon("trash-2").setTooltip("移除").onClick(async () => {
          this.host.settings.heroShortcuts = shortcuts.filter((_, i) => i !== idx);
          await this.host.saveSettings();
          await this.host.refreshWorkbench();
          this.redisplayPreservingScroll();
        }));
    });

    let draftKind: HeroShortcutKind = "note";
    let draftLabel = "";
    let draftTarget = "";
    let draftIcon = "file-text";
    new Setting(containerEl)
      .setName("添加快捷按钮")
      .setDesc("笔记填写库内路径（如 00_工作台_Home/索引.md），命令填写 Obsidian 命令 ID。")
      .addDropdown((dropdown) => dropdown
        .addOption("note", "笔记")
        .addOption("command", "命令")
        .addOption("builtin", "内置视图")
        .setValue(draftKind)
        .onChange((value) => {
          draftKind = value as HeroShortcutKind;
          draftIcon = draftKind === "note" ? "file-text" : draftKind === "command" ? "terminal" : "layout-grid";
        }))
      .addText((text) => text.setPlaceholder("按钮名称").onChange((value) => { draftLabel = value.trim(); }))
      .addText((text) => text.setPlaceholder("笔记路径 / 命令 ID").onChange((value) => { draftTarget = value.trim(); }))
      .addButton((button) => button.setButtonText("添加").setCta().onClick(async () => {
        if (!draftTarget) {
          new Notice("请填写笔记路径或命令 ID");
          return;
        }
        const next: HeroShortcut = {
          id: `custom-${Date.now().toString(36)}`,
          label: draftLabel || draftTarget.split("/").pop()?.replace(/\.md$/iu, "") || draftTarget,
          icon: draftIcon,
          kind: draftKind,
          target: draftKind === "note" ? normalizePath(draftTarget) : draftTarget,
          enabled: true
        };
        this.host.settings.heroShortcuts = [...shortcuts, next];
        await this.host.saveSettings();
        await this.host.refreshWorkbench();
        new Notice(`已添加快捷按钮「${next.label}」`);
        this.redisplayPreservingScroll();
      }));

    new Setting(containerEl)
      .setName("恢复默认快捷按钮")
      .addButton((button) => button.setButtonText("恢复默认").onClick(async () => {
        this.host.settings.heroShortcuts = structuredClone(DEFAULT_HERO_SHORTCUTS);
        await this.host.saveSettings();
        await this.host.refreshWorkbench();
        new Notice("已恢复默认快捷按钮");
        this.redisplayPreservingScroll();
      }));
  }

  private renderPathsTab(containerEl: HTMLElement): void {
    new Setting(containerEl).setName("业务目录").setHeading();
    this.addPathSetting(containerEl, "项目目录", "projectFolder");
    this.addPathSetting(containerEl, "客户目录", "clientFolder");
    this.addPathSetting(containerEl, "会议目录", "meetingFolder");
    this.addPathSetting(containerEl, "供应商目录", "supplierFolder");
    this.addPathSetting(containerEl, "方案资产目录", "solutionAssetsFolder");
    this.addPathSetting(containerEl, "知识目录", "knowledgeFolder");
    this.addPathSetting(containerEl, "正式知识目录", "formalKnowledgeFolder");

    new Setting(containerEl).setName("速记").setHeading();
    this.addFilePathSetting(containerEl, "速记文件", "memoPath", "快速输入会追加到此 Markdown 文件；不会修改任何模板。");

    new Setting(containerEl).setName("模板").setHeading();
    this.addTemplateSetting(containerEl, "项目模板", "project");
    this.addTemplateSetting(containerEl, "客户模板", "client");
    this.addTemplateSetting(containerEl, "会议模板", "meeting");
    this.addTemplateSetting(containerEl, "供应商模板", "supplier");
    new Setting(containerEl)
      .setName("知识模板（可选）")
      .setDesc("留空时使用插件内置安全模板；模板只读取，不会被插件修改，也不会执行 JavaScript。")
      .addText((text) => text.setValue(this.host.settings.knowledgeTemplate).onChange((value) => {
        this.queueTextEdit("knowledgeTemplate", () => { this.host.settings.knowledgeTemplate = value.trim() ? normalizePath(value.trim()) : ""; });
      }));

    const aliasesDetails = containerEl.createEl("details", { cls: "qwb-settings-details" });
    aliasesDetails.createEl("summary", { text: "高级：客户字段兼容别名" });
    aliasesDetails.createEl("p", {
      text: "左侧为标准字段；输入用逗号分隔的历史字段名。读取时优先使用标准字段。",
      cls: "setting-item-description"
    });
    for (const canonical of ["organization_type", "business_domains", "relationship_status", "followup_date"]) {
      new Setting(aliasesDetails)
        .setName(canonical)
        .addText((text) =>
          text
            .setPlaceholder("legacy_field, old_field")
            .setValue((this.host.settings.clientAliases[canonical] ?? []).join(", "))
            .onChange(async (value) => {
              this.host.settings.clientAliases[canonical] = value
                .split(",")
                .map((item) => item.trim())
                .filter(Boolean);
              await this.host.saveSettings();
            })
        );
    }
  }

  private renderCalendarTab(containerEl: HTMLElement): void {
    new Setting(containerEl).setName("内置日历与 CalDAV / ICS 同步").setHeading();
    const remoteCount = (this.host.settings.remoteCalendars ?? []).filter((item) => item.kind !== "local").length;
    new Setting(containerEl)
      .setName("日历源配置")
      .setDesc(remoteCount > 0
        ? `已配置 ${remoteCount} 个远程日历源（支持飞书、iCloud、通用 CalDAV 与只读 ICS）。密码仅存于本机钥匙串。`
        : "零外部日历插件依赖。支持飞书、iCloud、Nextcloud 等通用 CalDAV 与只读 ICS 订阅。")
      .addButton((button) =>
        button.setButtonText("管理日历源").setCta().onClick(() => {
          this.host.openCalendarConfig();
        })
      );

    new Setting(containerEl).setName("提醒").setHeading();
    new Setting(containerEl)
      .setName("会前桌面提醒")
      .setDesc("在带具体时间的日程开始前，通过 Obsidian 通知栏提醒。")
      .addToggle((toggle) =>
        toggle.setValue(this.host.settings.calendarRemindersEnabled !== false).onChange(async (value) => {
          this.host.settings.calendarRemindersEnabled = value;
          await this.host.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("提前提醒分钟数")
      .setDesc("默认提前 10 分钟提醒（1–120 分钟）。")
      .addText((text) =>
        text.setValue(String(this.host.settings.calendarReminderMinutes ?? 10)).onChange((value) => {
          const parsed = Number.parseInt(value, 10);
          if (Number.isFinite(parsed)) {
            this.queueTextEdit("calendarReminderMinutes", () => {
              this.host.settings.calendarReminderMinutes = Math.max(1, Math.min(120, parsed));
            });
          }
        })
      );
  }

  private renderSidebarTab(containerEl: HTMLElement): void {
    new Setting(containerEl).setName("功能模块").setHeading();
    const packs: Record<string, string> = {
      projects: "项目管理",
      tasks: "任务管理",
      clients: "客户管理",
      meetings: "会议管理",
      suppliers: "供应商管理",
      knowledge: "知识整理"
    };
    for (const [id, label] of Object.entries(packs)) {
      new Setting(containerEl)
        .setName(label)
        .setDesc("关闭后隐藏对应组件；不会删除或修改已有笔记。")
        .addToggle((toggle) =>
          toggle.setValue(this.host.settings.enabledPacks[id] !== false).onChange(async (value) => {
            this.host.settings.enabledPacks[id] = value;
            await this.host.saveSettings();
            await this.host.refreshWorkbench();
          })
        );
    }

    new Setting(containerEl).setName("上下文侧栏布局").setHeading();
    new Setting(containerEl)
      .setName("正在配置")
      .setDesc("侧栏会根据工作台、任务看板或当前笔记类型自动选择对应配置。")
      .addDropdown((dropdown) => {
        for (const [id, label] of Object.entries(SIDEBAR_PROFILE_NAMES)) dropdown.addOption(id, label);
        dropdown.setValue(this.sidebarProfile).onChange((value) => {
          this.sidebarProfile = value as SidebarProfileId;
          this.redisplayPreservingScroll();
        });
      });

    const selectedSidebarLayoutId = this.host.settings.sidebarProfiles[this.sidebarProfile]
      ?? this.host.settings.activeSidebarLayout;
    const activeSidebar = this.host.settings.layouts.find(
      (layout) => layout.surface === "sidebar" && layout.id === selectedSidebarLayoutId
    );
    if (activeSidebar) {
      containerEl.createEl("p", { text: "常用组件可在这里排序、隐藏、折叠或移除；变更只影响侧栏布局，不会修改笔记。", cls: "setting-item-description" });
      activeSidebar.items.slice().sort((left, right) => left.y - right.y).forEach((item, position, rows) => {
        const label = SIDEBAR_COMPONENTS.find(([id]) => id === item.widgetId)?.[1] ?? item.widgetId;
        new Setting(containerEl)
          .setName(label)
          .setDesc(item.hidden ? "已隐藏" : item.collapsed ? "已折叠" : "正在显示")
          .addExtraButton((button) => button.setIcon("arrow-up").setTooltip("上移").setDisabled(position === 0).onClick(async () => this.moveSidebarItem(activeSidebar, rows, position, -1)))
          .addExtraButton((button) => button.setIcon("arrow-down").setTooltip("下移").setDisabled(position === rows.length - 1).onClick(async () => this.moveSidebarItem(activeSidebar, rows, position, 1)))
          .addToggle((toggle) => toggle.setTooltip("显示").setValue(!item.hidden).onChange(async (value) => { item.hidden = !value; await this.saveSidebarLayout(activeSidebar); this.redisplayPreservingScroll(); }))
          .addToggle((toggle) => toggle.setTooltip("折叠").setValue(Boolean(item.collapsed)).onChange(async (value) => { item.collapsed = value; await this.saveSidebarLayout(activeSidebar); this.redisplayPreservingScroll(); }))
          .addExtraButton((button) => button.setIcon("trash-2").setTooltip("移除").onClick(async () => { activeSidebar.items = activeSidebar.items.filter((entry) => entry !== item); await this.saveSidebarLayout(activeSidebar); this.redisplayPreservingScroll(); }));
      });
      let selectedSidebarWidget: string = SIDEBAR_COMPONENTS.find(([id]) => !activeSidebar.items.some((item) => item.widgetId === id))?.[0] ?? SIDEBAR_COMPONENTS[0][0];
      new Setting(containerEl)
        .setName("添加侧栏组件")
        .addDropdown((dropdown) => { for (const [id, label] of SIDEBAR_COMPONENTS) dropdown.addOption(id, label); dropdown.setValue(selectedSidebarWidget).onChange((value) => { selectedSidebarWidget = value; }); })
        .addButton((button) => button.setButtonText("添加").onClick(async () => {
          if (activeSidebar.items.some((item) => item.widgetId === selectedSidebarWidget)) { new Notice("该侧栏组件已经存在，可直接调整显示或顺序"); return; }
          const definition = createBuiltinWidgetRegistry().get(selectedSidebarWidget);
          if (!definition?.surfaces.includes("sidebar")) { new Notice("该组件不支持侧栏"); return; }
          activeSidebar.items.push({ widgetId: selectedSidebarWidget, x: 0, y: activeSidebar.items.length, width: 1, height: definition.defaultSize.height });
          await this.saveSidebarLayout(activeSidebar);
          this.redisplayPreservingScroll();
        }));
    }

    const jsonDetails = containerEl.createEl("details", { cls: "qwb-settings-details" });
    jsonDetails.createEl("summary", { text: "高级：侧栏布局 JSON 导入 / 导出" });
    let sidebarJson = JSON.stringify(activeSidebar, null, 2);
    new Setting(jsonDetails)
      .setName("侧栏布局 JSON")
      .setDesc("可调整组件顺序、隐藏与折叠状态；应用前会验证版本、组件和单列约束。")
      .addTextArea((area) => area.setValue(sidebarJson).onChange((value) => { sidebarJson = value; }))
      .addButton((button) => button.setButtonText("复制").onClick(async () => {
        await navigator.clipboard.writeText(sidebarJson);
        new Notice("侧栏布局已复制");
      }))
      .addButton((button) => button.setButtonText("验证并应用").setCta().onClick(async () => {
        let parsed: unknown;
        try { parsed = JSON.parse(sidebarJson); } catch { new Notice("侧栏布局 JSON 无法解析"); return; }
        const result = validateLayout(parsed, createBuiltinWidgetRegistry());
        if (!result.valid) { new Notice(result.issues.map((issue) => `${issue.path}: ${issue.message}`).join("；")); return; }
        if (result.layout.surface !== "sidebar") { new Notice("这里仅接受 sidebar 布局"); return; }
        const index = this.host.settings.layouts.findIndex((layout) => layout.id === result.layout.id);
        if (index >= 0) this.host.settings.layouts[index] = result.layout;
        else this.host.settings.layouts.push(result.layout);
        this.host.settings.sidebarProfiles[this.sidebarProfile] = result.layout.id;
        this.host.settings.activeSidebarLayout = result.layout.id;
        await this.host.saveSettings();
        await this.host.refreshWorkbench();
        new Notice("侧栏布局已应用");
      }));
  }

  private addPathSetting(container: HTMLElement, label: string, key: "projectFolder" | "clientFolder" | "meetingFolder" | "supplierFolder" | "solutionAssetsFolder" | "knowledgeFolder" | "formalKnowledgeFolder"): void {
    new Setting(container)
      .setName(label)
      .setDesc("相对于 Vault 根目录；保存时会规范化路径。")
      .addText((text) =>
        text.setValue(this.host.settings[key]).onChange((value) => {
          this.queueTextEdit(`folder.${key}`, () => { this.host.settings[key] = normalizePath(value.trim()); });
        })
      );
  }

  private addFilePathSetting(container: HTMLElement, label: string, key: "memoPath", description: string): void {
    new Setting(container)
      .setName(label)
      .setDesc(description)
      .addText((text) =>
        text.setValue(this.host.settings[key]).onChange((value) => {
          this.queueTextEdit(`folder.${key}`, () => { this.host.settings[key] = normalizePath(value.trim()); });
        })
      );
  }

  private addTemplateSetting(container: HTMLElement, label: string, key: keyof QuietWorkbenchSettings["templates"]): void {
    new Setting(container)
      .setName(label)
      .setDesc("模板内可使用标题和日期占位符；不会执行任意 JavaScript。")
      .addText((text) =>
        text.setValue(this.host.settings.templates[key]).onChange((value) => {
          this.queueTextEdit(`template.${key}`, () => { this.host.settings.templates[key] = normalizePath(value.trim()); });
        })
      );
  }

  private async moveSidebarItem(layout: LayoutSchema, rows: LayoutItem[], position: number, offset: -1 | 1): Promise<void> {
    const target = position + offset;
    if (target < 0 || target >= rows.length) return;
    [rows[position], rows[target]] = [rows[target], rows[position]];
    rows.forEach((item, index) => { item.y = index; });
    layout.items = rows;
    await this.saveSidebarLayout(layout);
    this.redisplayPreservingScroll();
  }

  private redisplayPreservingScroll(): void {
    const scroller = this.containerEl.closest<HTMLElement>(".vertical-tab-content-container")
      ?? this.containerEl.parentElement
      ?? this.containerEl;
    const scrollTop = scroller.scrollTop;
    this.display();
    window.requestAnimationFrame(() => { scroller.scrollTop = scrollTop; });
  }

  private async saveSidebarLayout(layout: LayoutSchema): Promise<void> {
    const result = validateLayout(layout, createBuiltinWidgetRegistry());
    if (!result.valid) throw new Error(result.issues.map((issue) => `${issue.path}: ${issue.message}`).join("；"));
    const index = this.host.settings.layouts.findIndex((entry) => entry.id === layout.id && entry.surface === "sidebar");
    if (index >= 0) this.host.settings.layouts[index] = result.layout;
    else this.host.settings.layouts.push(result.layout);
    await this.host.saveSettings();
    await this.host.refreshWorkbench();
  }
}
