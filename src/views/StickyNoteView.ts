import { ItemView, Platform, WorkspaceLeaf } from "obsidian";
import { mount, unmount } from "svelte";
import type { WorkbenchController } from "../ui/controller";
import StickyNotePanel from "../sticky/StickyNotePanel.svelte";
import { StickyWindowController } from "../sticky/window-controller";

export const STICKY_NOTE_VIEW_TYPE = "quiet-workbench-sticky-note";

export class StickyNoteView extends ItemView {
  private component?: Record<string, unknown>;
  private windowController?: StickyWindowController;

  constructor(leaf: WorkspaceLeaf, private readonly controller: WorkbenchController) {
    super(leaf);
  }

  getViewType(): string {
    return STICKY_NOTE_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "Asterism 速记便签";
  }

  getIcon(): string {
    return "sticky-note";
  }

  usesController(controller: WorkbenchController): boolean {
    return this.controller === controller;
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass("quiet-workbench-sticky-host");

    const containerWin = (this.leaf.getContainer() as unknown as { win?: Window } | undefined)?.win;
    const hostWindow = containerWin ?? this.contentEl.win ?? window;
    const isPopout = Platform.isDesktopApp && hostWindow !== window;
    this.windowController = new StickyWindowController(hostWindow, isPopout);
    this.windowController.attach();

    this.component = mount(StickyNotePanel, {
      target: this.contentEl,
      props: {
        controller: this.controller,
        windowController: this.windowController
      }
    }) as Record<string, unknown>;

    void (this.controller.refreshOnOpen?.() ?? this.controller.refresh()).catch((error) => {
      console.error("Asterism sticky note refresh failed", error);
    });
  }

  async onClose(): Promise<void> {
    if (this.component) {
      await unmount(this.component);
      this.component = undefined;
    }
    this.windowController?.dispose();
    this.windowController = undefined;
    this.contentEl.removeClass("quiet-workbench-sticky-host");
  }
}
