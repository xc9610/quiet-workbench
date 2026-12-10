export type StickyThemeId = "cream" | "sage" | "mist" | "lavender" | "slate";

export interface StickyRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StickyWindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  expandedHeight: number;
  collapsed: boolean;
  pinned: boolean;
  autoDim: boolean;
  focusMode: boolean;
  themeId: StickyThemeId;
}

export interface DisplayWorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ElectronBrowserWindowLike {
  id?: number;
  getTitle?(): string;
  isFocused?(): boolean;
  setAlwaysOnTop?(flag: boolean, level?: string, relativeLevel?: number): void;
  setVisibleOnAllWorkspaces?(
    visible: boolean,
    options?: { visibleOnFullScreen?: boolean; skipTransformProcessType?: boolean }
  ): void;
  setOpacity?(opacity: number): void;
  setSkipTaskbar?(skip: boolean): void;
  getBounds?(): StickyRect;
  setBounds?(bounds: Partial<StickyRect>, animate?: boolean): void;
  setMinimumSize?(width: number, height: number): void;
  isDestroyed?(): boolean;
}

interface ElectronRemoteLike {
  getCurrentWindow?(): ElectronBrowserWindowLike;
  BrowserWindow?: {
    getAllWindows?(): ElectronBrowserWindowLike[];
  };
  screen?: {
    getAllDisplays?(): Array<{ workArea: DisplayWorkArea }>;
  };
}

export const STICKY_STORAGE_KEY = "asterism-sticky-note-window-v1";
export const STICKY_COLLAPSED_HEIGHT = 36;
export const STICKY_DEFAULT_WIDTH = 340;
export const STICKY_DEFAULT_HEIGHT = 420;
export const STICKY_MIN_WIDTH = 260;
export const STICKY_MIN_EXPANDED_HEIGHT = 220;
export const STICKY_DIM_OPACITY = 0.78;

export const STICKY_THEMES: ReadonlyArray<{ id: StickyThemeId; label: string; swatch: string }> = [
  { id: "cream", label: "暖纸", swatch: "#FBF7EC" },
  { id: "sage", label: "雾青", swatch: "#EEF6F3" },
  { id: "mist", label: "淡蓝", swatch: "#EFF4FB" },
  { id: "lavender", label: "柔薰", swatch: "#F5F1FA" },
  { id: "slate", label: "素墨", swatch: "#F3F4F6" }
];

export const DEFAULT_STICKY_STATE: StickyWindowState = {
  width: STICKY_DEFAULT_WIDTH,
  height: STICKY_DEFAULT_HEIGHT,
  expandedHeight: STICKY_DEFAULT_HEIGHT,
  collapsed: false,
  pinned: true,
  autoDim: true,
  focusMode: true,
  themeId: "cream"
};

export function loadStickyWindowState(storage: Pick<Storage, "getItem"> | undefined = safeLocalStorage()): StickyWindowState {
  if (!storage) return { ...DEFAULT_STICKY_STATE };
  try {
    const raw = storage.getItem(STICKY_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STICKY_STATE };
    const parsed = JSON.parse(raw) as Partial<StickyWindowState>;
    const validTheme = STICKY_THEMES.some((t) => t.id === parsed.themeId)
      ? (parsed.themeId as StickyThemeId)
      : DEFAULT_STICKY_STATE.themeId;
    const width = clampNumber(parsed.width, STICKY_MIN_WIDTH, 800, STICKY_DEFAULT_WIDTH);
    const expandedHeight = clampNumber(parsed.expandedHeight ?? parsed.height, STICKY_MIN_EXPANDED_HEIGHT, 1000, STICKY_DEFAULT_HEIGHT);
    const collapsed = Boolean(parsed.collapsed);
    return {
      x: typeof parsed.x === "number" && Number.isFinite(parsed.x) ? Math.round(parsed.x) : undefined,
      y: typeof parsed.y === "number" && Number.isFinite(parsed.y) ? Math.round(parsed.y) : undefined,
      width,
      height: collapsed ? STICKY_COLLAPSED_HEIGHT : expandedHeight,
      expandedHeight,
      collapsed,
      pinned: parsed.pinned !== false,
      autoDim: parsed.autoDim !== false,
      focusMode: parsed.focusMode !== false,
      themeId: validTheme
    };
  } catch {
    return { ...DEFAULT_STICKY_STATE };
  }
}

export function saveStickyWindowState(
  state: StickyWindowState,
  storage: Pick<Storage, "setItem"> | undefined = safeLocalStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(STICKY_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

/**
 * Ensures restored window bounds intersect at least one active display workArea
 * (preventing multi-monitor drift when an external screen is disconnected).
 */
export function clampStickyBounds(
  state: StickyWindowState,
  displays: DisplayWorkArea[]
): StickyRect | undefined {
  if (!displays.length) return undefined;
  const width = Math.max(STICKY_MIN_WIDTH, Math.round(state.width));
  const height = state.collapsed
    ? STICKY_COLLAPSED_HEIGHT
    : Math.max(STICKY_MIN_EXPANDED_HEIGHT, Math.round(state.expandedHeight));

  if (state.x === undefined || state.y === undefined) {
    const primary = displays[0];
    return {
      x: Math.round(primary.x + Math.max(24, primary.width - width - 36)),
      y: Math.round(primary.y + 48),
      width: Math.min(width, primary.width),
      height: Math.min(height, primary.height)
    };
  }

  const candidate: StickyRect = { x: state.x, y: state.y, width, height };
  const matchingDisplay = displays.find((area) => hasVisibleOverlap(candidate, area, 60, 28));
  const target = matchingDisplay ?? displays[0];

  const clampedWidth = Math.min(width, target.width);
  const clampedHeight = Math.min(height, target.height);
  const maxX = target.x + Math.max(0, target.width - clampedWidth);
  const maxY = target.y + Math.max(0, target.height - clampedHeight);

  return {
    x: Math.round(Math.min(Math.max(candidate.x, target.x), maxX)),
    y: Math.round(Math.min(Math.max(candidate.y, target.y), maxY)),
    width: clampedWidth,
    height: clampedHeight
  };
}

function hasVisibleOverlap(rect: StickyRect, area: DisplayWorkArea, minW: number, minH: number): boolean {
  const overlapW = Math.min(rect.x + rect.width, area.x + area.width) - Math.max(rect.x, area.x);
  const overlapH = Math.min(rect.y + rect.height, area.y + area.height) - Math.max(rect.y, area.y);
  return overlapW >= minW && overlapH >= minH;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.round(Math.min(max, Math.max(min, value)));
}

function safeLocalStorage(): Storage | undefined {
  try {
    return typeof window !== "undefined" ? window.localStorage : undefined;
  } catch {
    return undefined;
  }
}

function resolveElectronRemoteFrom(req: ((id: string) => unknown) | undefined): ElectronRemoteLike | undefined {
  if (typeof req !== "function") return undefined;
  try {
    try {
      const remote = req("@electron/remote") as ElectronRemoteLike | undefined;
      if (remote) return remote;
    } catch {
      // Fall through to legacy electron.remote
    }
    const electron = req("electron") as { remote?: ElectronRemoteLike } | undefined;
    return electron?.remote;
  } catch {
    return undefined;
  }
}

function resolvePopoutBrowserWindow(targetWin: Window): ElectronBrowserWindowLike | undefined {
  try {
    // 1. Obsidian desktop attaches the actual Electron BrowserWindow instance onto popout windows.
    const direct = (targetWin as unknown as { electronWindow?: ElectronBrowserWindowLike }).electronWindow;
    if (direct && typeof direct.setAlwaysOnTop === "function") return direct;
    // 2. Try targetWin's own require first.
    const ownReq = (targetWin as unknown as { require?: (id: string) => unknown }).require;
    const ownCurrent = resolveElectronRemoteFrom(ownReq)?.getCurrentWindow?.();
    if (ownCurrent && typeof ownCurrent.setAlwaysOnTop === "function") return ownCurrent;
    // 3. Fallback via main window's @electron/remote: locate the popout among BrowserWindow.getAllWindows()
    // without ever returning the main Obsidian window.
    const mainRemote = resolveElectronScreenRemote(targetWin);
    const mainWin = mainRemote?.getCurrentWindow?.();
    const allWins = mainRemote?.BrowserWindow?.getAllWindows?.() ?? [];
    const popouts = allWins.filter((candidate) =>
      candidate && !candidate.isDestroyed?.() && candidate !== mainWin && candidate.id !== mainWin?.id
    );
    if (popouts.length === 1) return popouts[0];
    if (popouts.length > 1) {
      const title = targetWin.document?.title?.trim();
      const byTitle = title ? popouts.find((candidate) => candidate.getTitle?.().includes(title)) : undefined;
      return byTitle ?? popouts.find((candidate) => candidate.isFocused?.()) ?? popouts[popouts.length - 1];
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function resolveElectronScreenRemote(targetWin: Window): ElectronRemoteLike | undefined {
  try {
    const req = (targetWin as unknown as { require?: (id: string) => unknown }).require
      ?? (typeof window !== "undefined" ? (window as unknown as { require?: (id: string) => unknown }).require : undefined);
    return resolveElectronRemoteFrom(req);
  } catch {
    return undefined;
  }
}

function isWin32Runtime(targetWin: Window): boolean {
  try {
    const proc = (targetWin as unknown as { process?: { platform?: string } }).process;
    return proc?.platform === "win32";
  } catch {
    return false;
  }
}

/**
 * Manages the 6 native desktop sticky-window behaviors on an Obsidian popout window.
 * Automatically becomes a safe no-op on mobile or inside non-popout tabs.
 */
export class StickyWindowController {
  private browserWin?: ElectronBrowserWindowLike;
  private readonly remote?: ElectronRemoteLike;
  private state: StickyWindowState;
  private readonly isPopout: boolean;
  private resizeTimer?: number;
  private attachTimer?: number;
  private attachAttempts = 0;
  private attached = false;
  private disposed = false;

  private readonly handleFocus = (): void => {
    this.applyOpacity(true);
  };

  private readonly handleBlur = (): void => {
    this.applyOpacity(false);
    this.captureBounds();
  };

  private readonly handleResize = (): void => {
    if (this.resizeTimer !== undefined) this.win.clearTimeout(this.resizeTimer);
    if (this.attachTimer !== undefined) this.win.clearTimeout(this.attachTimer);
    this.resizeTimer = this.win.setTimeout(() => this.captureBounds(), 250);
  };

  constructor(private readonly win: Window, isPopoutWindow: boolean) {
    this.isPopout = isPopoutWindow;
    this.state = loadStickyWindowState();
    if (isPopoutWindow) {
      this.remote = resolveElectronScreenRemote(win);
      this.browserWin = resolvePopoutBrowserWindow(win);
    }
  }

  getState(): StickyWindowState {
    return { ...this.state };
  }

  isDesktopPopout(): boolean {
    if (this.isPopout && !this.browserWin) {
      this.browserWin = resolvePopoutBrowserWindow(this.win);
    }
    return this.isPopout;
  }

  attach(): void {
    if (!this.isPopout || this.disposed) return;
    if (!this.browserWin) {
      this.browserWin = resolvePopoutBrowserWindow(this.win);
    }
    if (!this.browserWin) {
      if (this.attachAttempts < 8) {
        this.attachAttempts += 1;
        this.attachTimer = this.win.setTimeout(() => {
          this.attachTimer = undefined;
          if (!this.disposed && !this.attached) this.attach();
        }, 60 * this.attachAttempts);
      }
      return;
    }
    if (this.attached || this.browserWin.isDestroyed?.()) return;
    this.attached = true;

    // 1. Always-on-top floating level (macOS + Windows)
    this.applyPinned();

    // 4. Windows-only taskbar skip guard
    if (isWin32Runtime(this.win)) {
      try {
        this.browserWin.setSkipTaskbar?.(true);
      } catch {
        // Ignore platform errors
      }
    }

    // 6. Restore validated bounds from localStorage
    const displays = this.getDisplayWorkAreas();
    const bounds = clampStickyBounds(this.state, displays);
    try {
      this.browserWin.setMinimumSize?.(STICKY_MIN_WIDTH, STICKY_COLLAPSED_HEIGHT);
      if (bounds) this.browserWin.setBounds?.(bounds, false);
    } catch {
      // Ignore Electron resize restrictions
    }

    // 3. Auto-dim on blur / restore on focus
    this.win.addEventListener("focus", this.handleFocus);
    this.win.addEventListener("blur", this.handleBlur);
    this.win.addEventListener("resize", this.handleResize);
    this.applyOpacity(this.win.document.hasFocus());
  }

  setPinned(pinned: boolean): StickyWindowState {
    this.state = { ...this.state, pinned };
    if (this.isPopout && !this.browserWin) this.browserWin = resolvePopoutBrowserWindow(this.win);
    this.applyPinned();
    saveStickyWindowState(this.state);
    return this.getState();
  }

  setAutoDim(autoDim: boolean): StickyWindowState {
    this.state = { ...this.state, autoDim };
    if (this.isPopout && !this.browserWin) this.browserWin = resolvePopoutBrowserWindow(this.win);
    this.applyOpacity(this.win.document.hasFocus());
    saveStickyWindowState(this.state);
    return this.getState();
  }

  setTheme(themeId: StickyThemeId): StickyWindowState {
    this.state = { ...this.state, themeId };
    saveStickyWindowState(this.state);
    return this.getState();
  }

  setFocusMode(focusMode: boolean): StickyWindowState {
    this.state = { ...this.state, focusMode };
    saveStickyWindowState(this.state);
    return this.getState();
  }

  toggleCollapsed(): StickyWindowState {
    const nextCollapsed = !this.state.collapsed;
    if (nextCollapsed) {
      const current = this.readCurrentBounds();
      const expandedHeight = Math.max(
        STICKY_MIN_EXPANDED_HEIGHT,
        current?.height ?? this.state.expandedHeight
      );
      this.state = {
        ...this.state,
        x: current?.x ?? this.state.x,
        y: current?.y ?? this.state.y,
        width: current?.width ?? this.state.width,
        expandedHeight,
        height: STICKY_COLLAPSED_HEIGHT,
        collapsed: true
      };
      this.applyWindowHeight(STICKY_COLLAPSED_HEIGHT);
    } else {
      const targetHeight = Math.max(STICKY_MIN_EXPANDED_HEIGHT, this.state.expandedHeight);
      this.state = {
        ...this.state,
        height: targetHeight,
        collapsed: false
      };
      this.applyWindowHeight(targetHeight);
    }
    saveStickyWindowState(this.state);
    return this.getState();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.resizeTimer !== undefined) this.win.clearTimeout(this.resizeTimer);
    if (this.attachTimer !== undefined) this.win.clearTimeout(this.attachTimer);
    this.win.removeEventListener("focus", this.handleFocus);
    this.win.removeEventListener("blur", this.handleBlur);
    this.win.removeEventListener("resize", this.handleResize);
    this.captureBounds();
    try {
      if (this.browserWin && !this.browserWin.isDestroyed?.()) {
        this.browserWin.setOpacity?.(1);
        this.browserWin.setAlwaysOnTop?.(false);
        this.browserWin.setVisibleOnAllWorkspaces?.(false);
      }
    } catch {
      // Ignore cleanup errors on already-closed window
    }
  }

  private applyPinned(): void {
    try {
      if (!this.browserWin || this.browserWin.isDestroyed?.()) return;
      if (this.state.pinned) {
        this.browserWin.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
        this.browserWin.setAlwaysOnTop?.(true, "floating", 1);
      } else {
        this.browserWin.setAlwaysOnTop?.(false);
        this.browserWin.setVisibleOnAllWorkspaces?.(false);
      }
    } catch {
      // Ignore
    }
  }

  private applyOpacity(focused: boolean): void {
    try {
      if (!this.browserWin || this.browserWin.isDestroyed?.()) return;
      const opacity = !focused && this.state.autoDim ? STICKY_DIM_OPACITY : 1;
      this.browserWin.setOpacity?.(opacity);
    } catch {
      // Ignore
    }
  }

  private applyWindowHeight(height: number): void {
    try {
      if (!this.browserWin || this.browserWin.isDestroyed?.()) return;
      const current = this.browserWin.getBounds?.();
      if (current) {
        this.browserWin.setBounds?.({ x: current.x, y: current.y, width: current.width, height }, false);
      }
    } catch {
      // Ignore
    }
  }

  private readCurrentBounds(): StickyRect | undefined {
    try {
      if (!this.browserWin || this.browserWin.isDestroyed?.()) return undefined;
      return this.browserWin.getBounds?.();
    } catch {
      return undefined;
    }
  }

  private captureBounds(): void {
    const bounds = this.readCurrentBounds();
    if (!bounds) return;
    this.state = {
      ...this.state,
      x: bounds.x,
      y: bounds.y,
      width: Math.max(STICKY_MIN_WIDTH, bounds.width),
      height: bounds.height,
      expandedHeight: this.state.collapsed
        ? this.state.expandedHeight
        : Math.max(STICKY_MIN_EXPANDED_HEIGHT, bounds.height)
    };
    saveStickyWindowState(this.state);
  }

  private getDisplayWorkAreas(): DisplayWorkArea[] {
    try {
      const displays = this.remote?.screen?.getAllDisplays?.();
      if (displays?.length) return displays.map((d) => d.workArea);
    } catch {
      // Fallback to window.screen
    }
    if (this.win.screen) {
      return [{
        x: 0,
        y: 0,
        width: this.win.screen.availWidth || 1280,
        height: this.win.screen.availHeight || 800
      }];
    }
    return [];
  }
}
