import { ItemView, WorkspaceLeaf, type ViewStateResult } from "obsidian";
import { mount, unmount } from "svelte";
import type { WorkbenchController } from "../ui/controller";
import CalendarPanel from "../calendar/ui/CalendarPanel.svelte";

export const ASTERISM_CALENDAR_VIEW_TYPE = "quiet-workbench-calendar";
export type CalendarDisplayMode = "day" | "week" | "month" | "agenda";

export class AsterismCalendarView extends ItemView {
  private component?: Record<string, unknown>;
  private mode: CalendarDisplayMode = "week";

  constructor(leaf: WorkspaceLeaf, private readonly controller: WorkbenchController) {
    super(leaf);
  }

  getViewType(): string {
    return ASTERISM_CALENDAR_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "Asterism 日程";
  }

  getIcon(): string {
    return "calendar-days";
  }

  usesController(controller: WorkbenchController): boolean {
    return this.controller === controller;
  }

  getState(): Record<string, unknown> {
    return { mode: this.mode };
  }

  async setState(state: Record<string, unknown>, result: ViewStateResult): Promise<void> {
    if (state.mode === "day" || state.mode === "week" || state.mode === "month" || state.mode === "agenda") {
      this.mode = state.mode;
    }
    await super.setState(state, result);
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass("quiet-workbench-calendar-host");
    this.component = mount(CalendarPanel, {
      target: this.contentEl,
      props: {
        controller: this.controller,
        initialMode: this.mode,
        onModeChange: (nextMode: CalendarDisplayMode) => {
          if (this.mode === nextMode) return;
          this.mode = nextMode;
          this.app.workspace.requestSaveLayout();
        }
      }
    }) as Record<string, unknown>;
    await (this.controller.refreshOnOpen?.() ?? this.controller.refresh());
  }

  async onClose(): Promise<void> {
    if (this.component) {
      await unmount(this.component);
      this.component = undefined;
    }
    this.contentEl.removeClass("quiet-workbench-calendar-host");
  }
}
