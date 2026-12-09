import { App, Modal } from "obsidian";
import { mount, unmount } from "svelte";
import type { WorkbenchController } from "../../ui/controller";
import CalendarConfigModalView from "./CalendarConfigModal.svelte";

export class CalendarConfigModal extends Modal {
  private component?: Record<string, unknown>;

  constructor(app: App, private readonly controller: WorkbenchController) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("qwb-cal-config-modal");
    this.contentEl.empty();
    this.component = mount(CalendarConfigModalView, {
      target: this.contentEl,
      props: {
        controller: this.controller,
        onClose: () => this.close()
      }
    }) as Record<string, unknown>;
  }

  onClose(): void {
    if (this.component) {
      void unmount(this.component);
      this.component = undefined;
    }
    this.contentEl.empty();
    this.modalEl.removeClass("qwb-cal-config-modal");
  }
}
