<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { Notice, setIcon } from "obsidian";
  import type { WorkbenchController, WorkbenchSnapshot } from "../ui/controller";
  import {
    STICKY_THEMES,
    type StickyThemeId,
    type StickyWindowController,
    type StickyWindowState
  } from "./window-controller";

  export let controller: WorkbenchController;
  export let windowController: StickyWindowController;

  let snapshot: WorkbenchSnapshot = controller.getSnapshot();
  let unsubscribe: (() => void) | undefined;
  let winState: StickyWindowState = windowController.getState();

  let draft = "";
  let saving = false;
  let statusText = "";
  let isDesktopPopout = windowController.isDesktopPopout();

  onMount(() => {
    unsubscribe = controller.subscribe((next) => {
      snapshot = next;
    });
    isDesktopPopout = windowController.isDesktopPopout();
    winState = windowController.getState();
  });

  onDestroy(() => {
    unsubscribe?.();
  });

  function obsidianIcon(node: HTMLElement, name: string) {
    setIcon(node, name);
    return { update(next: string) { setIcon(node, next); } };
  }

  function togglePinned(): void {
    winState = windowController.setPinned(!winState.pinned);
  }

  function toggleAutoDim(): void {
    winState = windowController.setAutoDim(!winState.autoDim);
  }

  function toggleCollapsed(): void {
    winState = windowController.toggleCollapsed();
  }

  function cycleTheme(): void {
    const idx = STICKY_THEMES.findIndex((t) => t.id === winState.themeId);
    const next = STICKY_THEMES[(idx + 1) % STICKY_THEMES.length];
    winState = windowController.setTheme(next.id);
  }

  function selectTheme(id: StickyThemeId): void {
    winState = windowController.setTheme(id);
  }

  async function submitMemo(): Promise<void> {
    const text = draft.trim();
    if (!text || saving) return;
    saving = true;
    statusText = "";
    try {
      await controller.appendQuickMemo(text);
      draft = "";
      statusText = "已记入今日速记";
      window.setTimeout(() => {
        if (statusText === "已记入今日速记") statusText = "";
      }, 2200);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error));
    } finally {
      saving = false;
    }
  }

  function handleKeydown(event: KeyboardEvent): void {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void submitMemo();
    }
  }

  async function openMemoFile(): Promise<void> {
    const path = snapshot.memo.path || controller.settings.memoPath;
    if (!path) {
      new Notice("请先在 Asterism 设置中配置速记文件路径。");
      return;
    }
    try {
      await controller.openPath(path);
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error));
    }
  }

  $: todayKey = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  })();

  $: memoEntries = snapshot.memo.recent ?? [];
</script>

<div class="qwb-sticky-shell" data-theme={winState.themeId} class:is-collapsed={winState.collapsed}>
  <!-- Draggable 36px Header (double-click to roll up / expand) -->
  <header class="qwb-sticky-header">
    <div
      class="qwb-sticky-title-group"
      role="button"
      tabindex="0"
      aria-label="双击标题栏卷帘收起或展开"
      title="双击标题栏卷帘收起 / 展开"
      on:dblclick={toggleCollapsed}
      on:keydown={(e) => { if (e.key === "Enter") toggleCollapsed(); }}
    >
      <span class="qwb-sticky-mark" use:obsidianIcon={"sticky-note"} aria-hidden="true"></span>
      <strong class="qwb-sticky-title">Asterism 速记</strong>
      <small class="qwb-sticky-date">{todayKey.slice(5)}</small>
    </div>

    <div class="qwb-sticky-toolbar">
      {#if isDesktopPopout}
        <button
          type="button"
          class="qwb-sticky-icon-btn"
          class:is-active={winState.pinned}
          use:obsidianIcon={winState.pinned ? "pin" : "pin-off"}
          aria-label={winState.pinned ? "取消置顶" : "窗口置顶"}
          title={winState.pinned ? "已置顶（点击取消）" : "窗口置顶"}
          on:click|stopPropagation={togglePinned}
        ></button>
        <button
          type="button"
          class="qwb-sticky-icon-btn"
          class:is-active={winState.autoDim}
          use:obsidianIcon={"contrast"}
          aria-label={winState.autoDim ? "关闭失焦半透明" : "开启失焦半透明"}
          title={winState.autoDim ? "失焦半透明已开启" : "失焦半透明已关闭"}
          on:click|stopPropagation={toggleAutoDim}
        ></button>
      {/if}
      <button
        type="button"
        class="qwb-sticky-icon-btn"
        use:obsidianIcon={"palette"}
        aria-label="切换便签配色"
        title="切换柔和色板"
        on:click|stopPropagation={cycleTheme}
      ></button>
      <button
        type="button"
        class="qwb-sticky-icon-btn"
        use:obsidianIcon={"external-link"}
        aria-label="打开速记文件"
        title="打开 Asterism 速记.md"
        on:click|stopPropagation={openMemoFile}
      ></button>
      <button
        type="button"
        class="qwb-sticky-icon-btn"
        use:obsidianIcon={winState.collapsed ? "chevron-down" : "chevron-up"}
        aria-label={winState.collapsed ? "展开便签" : "卷帘收起"}
        title={winState.collapsed ? "展开便签" : "卷帘收起"}
        on:click|stopPropagation={toggleCollapsed}
      ></button>
    </div>
  </header>

  {#if !winState.collapsed}
    <div class="qwb-sticky-body">
      <div class="qwb-sticky-composer">
        <textarea
          class="qwb-sticky-textarea"
          rows="3"
          placeholder={controller.settings.writesEnabled ? "随时记一条想法、待办或事实…（⌘/Ctrl + Enter 写入今日速记）" : "当前为只读模式，请在 Asterism 设置中启用写入"}
          bind:value={draft}
          disabled={!controller.settings.writesEnabled || saving}
          on:keydown={handleKeydown}
        ></textarea>
        <div class="qwb-sticky-composer-foot">
          <div class="qwb-sticky-swatches" role="group" aria-label="色板快速切换">
            {#each STICKY_THEMES as theme (theme.id)}
              <button
                type="button"
                class="qwb-sticky-swatch"
                class:is-selected={winState.themeId === theme.id}
                style={`background: ${theme.swatch};`}
                aria-label={theme.label}
                title={theme.label}
                on:click={() => selectTheme(theme.id)}
              ></button>
            {/each}
          </div>
          {#if statusText}
            <span class="qwb-sticky-status">{statusText}</span>
          {/if}
          <button
            type="button"
            class="qwb-sticky-submit"
            disabled={!controller.settings.writesEnabled || !draft.trim() || saving}
            on:click={submitMemo}
          >
            记入今日
          </button>
        </div>
      </div>

      <section class="qwb-sticky-feed" aria-label="最近速记">
        {#if snapshot.memo.error}
          <p class="qwb-sticky-empty">{snapshot.memo.error}</p>
        {:else}
          {#each memoEntries as item, index (`${item.date}-${item.time}-${index}`)}
            <div class="qwb-sticky-item">
              <div class="qwb-sticky-item-meta">
                {#if item.time}<time>{item.time}</time>{/if}
                {#if item.date && item.date !== todayKey}<span>{item.date.slice(5)}</span>{/if}
              </div>
              <p class="qwb-sticky-item-text">{item.text}</p>
            </div>
          {:else}
            <p class="qwb-sticky-empty">今天还没有速记，写下第一条吧。</p>
          {/each}
        {/if}
      </section>
    </div>
  {/if}
</div>
