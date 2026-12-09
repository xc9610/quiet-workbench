import { describe, expect, it } from "vitest";
import {
  DEFAULT_STICKY_STATE,
  STICKY_COLLAPSED_HEIGHT,
  clampStickyBounds,
  loadStickyWindowState,
  saveStickyWindowState,
  type DisplayWorkArea,
  type StickyWindowState
} from "../src/sticky/window-controller";

class MemoryStorage {
  private readonly store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
}

describe("StickyWindowController bounds & localStorage persistence", () => {
  const primaryDisplay: DisplayWorkArea = { x: 0, y: 0, width: 1440, height: 900 };
  const secondaryDisplay: DisplayWorkArea = { x: 1440, y: 0, width: 1920, height: 1080 };

  it("places a brand-new sticky window near the top-right of the primary display", () => {
    const bounds = clampStickyBounds(DEFAULT_STICKY_STATE, [primaryDisplay]);
    expect(bounds).toEqual({
      x: 1440 - 340 - 36,
      y: 48,
      width: 340,
      height: 420
    });
  });

  it("clamps an off-screen position back onto the primary display when an external monitor is disconnected", () => {
    const state: StickyWindowState = {
      ...DEFAULT_STICKY_STATE,
      x: 2400, // Previously on secondary display
      y: 120
    };
    // Secondary display is still connected -> stays on secondary display
    expect(clampStickyBounds(state, [primaryDisplay, secondaryDisplay])).toEqual({
      x: 2400,
      y: 120,
      width: 340,
      height: 420
    });
    // Secondary display disconnected -> clamped cleanly inside primary display
    const recovered = clampStickyBounds(state, [primaryDisplay]);
    expect(recovered).toEqual({
      x: 1440 - 340,
      y: 120,
      width: 340,
      height: 420
    });
  });

  it("preserves 36px roll-up height when collapsed and round-trips state via localStorage", () => {
    const storage = new MemoryStorage();
    const state: StickyWindowState = {
      x: 200,
      y: 80,
      width: 360,
      height: STICKY_COLLAPSED_HEIGHT,
      expandedHeight: 460,
      collapsed: true,
      pinned: true,
      autoDim: false,
      themeId: "sage"
    };
    saveStickyWindowState(state, storage);
    const loaded = loadStickyWindowState(storage);
    expect(loaded).toEqual(state);

    const bounds = clampStickyBounds(loaded, [primaryDisplay]);
    expect(bounds?.height).toBe(STICKY_COLLAPSED_HEIGHT);
  });
});
