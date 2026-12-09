<script lang="ts">
  import { setIcon } from "obsidian";
  import {
    DEFAULT_CALENDAR_COLORS,
    type DiscoveredCalendarCollection,
    type RemoteCalendarKind,
    type RemoteCalendarSource
  } from "../model/event";
  import type { WorkbenchController } from "../../ui/controller";

  export let controller: WorkbenchController;
  export let onClose: () => void = () => {};

  let sources: RemoteCalendarSource[] = structuredClone(controller.settings.remoteCalendars ?? []);
  let mode: "list" | "wizard" = sources.length === 0 ? "wizard" : "list";
  let editingId: string | null = null;

  let kind: RemoteCalendarKind = "caldav";
  let name = "";
  let serverUrl = "";
  let collectionUrl = "";
  let username = "";
  let password = "";
  let color: string = DEFAULT_CALENDAR_COLORS[0];
  let readOnly = false;
  let manualUrlMode = false;

  let discovered: DiscoveredCalendarCollection[] = [];
  let busy = false;
  let statusMessage = "";
  let errorMessage = "";

  const KIND_CARDS: Array<{ id: RemoteCalendarKind; title: string; desc: string; icon: string }> = [
    { id: "caldav", title: "通用 CalDAV", desc: "飞书、Nextcloud、Fastmail、Radicale 等", icon: "calendar-sync" },
    { id: "icloud", title: "iCloud 日历", desc: "使用 Apple 专用密码自动发现", icon: "cloud" },
    { id: "ics", title: "只读 ICS 订阅", desc: "标准 .ics / webcal:// 公开或私有流", icon: "rss" },
    { id: "local", title: "仅本地日程", desc: "仅展示本地会议纪要与项目待办排期", icon: "folder-check" }
  ];

  function obsidianIcon(node: HTMLElement, iconName: string) {
    setIcon(node, iconName);
    return { update(next: string) { setIcon(node, next); } };
  }

  function startNew(): void {
    editingId = null;
    kind = "caldav";
    name = "";
    serverUrl = "";
    collectionUrl = "";
    username = "";
    password = "";
    color = DEFAULT_CALENDAR_COLORS[sources.length % DEFAULT_CALENDAR_COLORS.length];
    readOnly = false;
    manualUrlMode = false;
    discovered = [];
    statusMessage = "";
    errorMessage = "";
    mode = "wizard";
  }

  function startEdit(source: RemoteCalendarSource): void {
    editingId = source.id;
    kind = source.kind;
    name = source.name;
    serverUrl = source.serverUrl;
    collectionUrl = source.collectionUrl;
    username = source.username;
    password = "";
    color = source.color || DEFAULT_CALENDAR_COLORS[0];
    readOnly = source.readOnly;
    manualUrlMode = Boolean(source.collectionUrl);
    discovered = [];
    statusMessage = "";
    errorMessage = "";
    mode = "wizard";
  }

  function selectKind(next: RemoteCalendarKind): void {
    kind = next;
    errorMessage = "";
    statusMessage = "";
    discovered = [];
    if (next === "icloud" && !serverUrl) {
      serverUrl = "https://caldav.icloud.com";
      if (!name) name = "iCloud 日历";
    } else if (next === "caldav" && serverUrl === "https://caldav.icloud.com") {
      serverUrl = "";
    } else if (next === "ics") {
      readOnly = true;
    }
  }

  function applyFeishuPreset(): void {
    kind = "caldav";
    serverUrl = "https://caldav.feishu.cn";
    if (!name) name = "飞书日历";
    readOnly = true;
    errorMessage = "";
  }

  async function runDiscover(): Promise<void> {
    if (!serverUrl.trim()) {
      errorMessage = "请先填写 CalDAV 服务器地址。";
      return;
    }
    busy = true;
    errorMessage = "";
    statusMessage = "正在通过 /.well-known/caldav 自动发现日历集合…";
    try {
      discovered = await controller.discoverCalDav(serverUrl.trim(), username.trim(), password);
      if (discovered.length === 0) {
        statusMessage = "";
        errorMessage = "未发现 VEVENT 日历集合；可切换下方“手动填写集合 URL”。";
        manualUrlMode = true;
      } else {
        statusMessage = `已发现 ${discovered.length} 个日历集合，请选择一个加入：`;
        if (discovered.length === 1) {
          chooseCollection(discovered[0]);
        }
      }
    } catch (error) {
      statusMessage = "";
      errorMessage = error instanceof Error ? error.message : String(error);
    } finally {
      busy = false;
    }
  }

  function chooseCollection(item: DiscoveredCalendarCollection): void {
    collectionUrl = item.collectionUrl;
    if (!name.trim()) name = item.name;
    if (item.color) color = item.color;
    readOnly = item.readOnly;
  }

  async function saveSource(): Promise<void> {
    if (kind === "local") {
      statusMessage = "Asterism 默认已包含本地会议纪要与已排期任务，无需额外配置。";
      mode = "list";
      return;
    }
    if (!name.trim()) {
      errorMessage = "请填写日历名称。";
      return;
    }
    if (kind === "ics" && !collectionUrl.trim() && !serverUrl.trim()) {
      errorMessage = "请填写 ICS 订阅链接。";
      return;
    }
    if ((kind === "caldav" || kind === "icloud") && !collectionUrl.trim()) {
      errorMessage = "请先点击“自动发现日历”选择集合，或开启手动填写集合 URL。";
      return;
    }

    busy = true;
    errorMessage = "";
    try {
      const id = editingId ?? `cal-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const nextSource: RemoteCalendarSource = {
        id,
        name: name.trim(),
        kind,
        serverUrl: serverUrl.trim() || collectionUrl.trim(),
        collectionUrl: collectionUrl.trim() || serverUrl.trim(),
        username: username.trim(),
        color,
        readOnly: kind === "ics" ? true : readOnly,
        enabled: true
      };
      await controller.saveRemoteCalendar(nextSource, password.trim() || undefined);
      sources = structuredClone(controller.settings.remoteCalendars ?? []);
      statusMessage = "已保存并同步日历源。";
      mode = "list";
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : String(error);
    } finally {
      busy = false;
    }
  }

  async function toggleEnabled(source: RemoteCalendarSource): Promise<void> {
    busy = true;
    errorMessage = "";
    try {
      await controller.saveRemoteCalendar({ ...source, enabled: !source.enabled });
      sources = structuredClone(controller.settings.remoteCalendars ?? []);
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : String(error);
    } finally {
      busy = false;
    }
  }

  async function removeSource(source: RemoteCalendarSource): Promise<void> {
    busy = true;
    errorMessage = "";
    try {
      await controller.deleteRemoteCalendar(source.id);
      sources = structuredClone(controller.settings.remoteCalendars ?? []);
      if (sources.length === 0) mode = "wizard";
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : String(error);
    } finally {
      busy = false;
    }
  }

  async function syncAllNow(): Promise<void> {
    busy = true;
    errorMessage = "";
    statusMessage = "正在增量同步所有已启用日历…";
    try {
      await controller.syncCalendars();
      sources = structuredClone(controller.settings.remoteCalendars ?? []);
      statusMessage = "同步完成。";
    } catch (error) {
      statusMessage = "";
      errorMessage = error instanceof Error ? error.message : String(error);
    } finally {
      busy = false;
    }
  }
</script>

<div class="qwb-cal-config">
  <header class="qwb-cal-config-header">
    <div>
      <h2>日历源与同步配置</h2>
      <p>元数据随坚果云安全同步；CalDAV 密码仅存于本机钥匙串（<code>app.secretStorage</code>），绝不写入 <code>data.json</code>。</p>
    </div>
    <div class="qwb-cal-config-header-actions">
      {#if mode === "list"}
        <button type="button" class="qwb-button" disabled={busy || sources.length === 0} on:click={syncAllNow}>
          <span use:obsidianIcon={"refresh-cw"} aria-hidden="true"></span>
          <span>立即同步</span>
        </button>
        <button type="button" class="qwb-button qwb-button-primary" on:click={startNew}>
          <span use:obsidianIcon={"plus"} aria-hidden="true"></span>
          <span>添加日历源</span>
        </button>
      {:else if sources.length > 0}
        <button type="button" class="qwb-button" on:click={() => (mode = "list")}>返回列表</button>
      {/if}
    </div>
  </header>

  {#if errorMessage}
    <div class="qwb-cal-alert is-error" role="alert">
      <span use:obsidianIcon={"alert-circle"} aria-hidden="true"></span>
      <span>{errorMessage}</span>
    </div>
  {/if}
  {#if statusMessage}
    <div class="qwb-cal-alert is-info" role="status">
      <span use:obsidianIcon={"info"} aria-hidden="true"></span>
      <span>{statusMessage}</span>
    </div>
  {/if}

  {#if mode === "list"}
    <div class="qwb-cal-source-list">
      {#each sources as source (source.id)}
        <article class="qwb-cal-source-card" class:is-disabled={!source.enabled}>
          <span class="qwb-cal-source-swatch" style={`background: ${source.color};`} aria-hidden="true"></span>
          <div class="qwb-cal-source-info">
            <div class="qwb-cal-source-title-row">
              <strong>{source.name}</strong>
              <span class="qwb-cal-pill">{source.kind.toUpperCase()}</span>
              {#if source.readOnly}<span class="qwb-cal-pill is-muted">只读</span>{/if}
            </div>
            <small>{source.collectionUrl || source.serverUrl}</small>
          </div>
          <div class="qwb-cal-source-actions">
            <button
              type="button"
              class="qwb-cal-icon-btn"
              use:obsidianIcon={source.enabled ? "eye" : "eye-off"}
              aria-label={source.enabled ? "停用该日历" : "启用该日历"}
              title={source.enabled ? "停用该日历" : "启用该日历"}
              disabled={busy}
              on:click={() => toggleEnabled(source)}
            ></button>
            <button
              type="button"
              class="qwb-cal-icon-btn"
              use:obsidianIcon={"pencil"}
              aria-label="编辑日历"
              title="编辑"
              disabled={busy}
              on:click={() => startEdit(source)}
            ></button>
            <button
              type="button"
              class="qwb-cal-icon-btn is-danger"
              use:obsidianIcon={"trash-2"}
              aria-label="删除日历"
              title="删除"
              disabled={busy}
              on:click={() => removeSource(source)}
            ></button>
          </div>
        </article>
      {:else}
        <div class="qwb-cal-empty-state">
          <span use:obsidianIcon={"calendar-plus"} aria-hidden="true"></span>
          <strong>尚未添加远程日历源</strong>
          <p>Asterism 已内置本地会议纪要与项目待办排期；你可以随时接入飞书、iCloud、Nextcloud 等 CalDAV 或只读 ICS 订阅。</p>
        </div>
      {/each}
    </div>
  {:else}
    <div class="qwb-cal-wizard">
      <div class="qwb-cal-kind-grid" role="radiogroup" aria-label="选择日历类型">
        {#each KIND_CARDS as card (card.id)}
          <button
            type="button"
            class="qwb-cal-kind-card"
            class:is-active={kind === card.id}
            role="radio"
            aria-checked={kind === card.id}
            on:click={() => selectKind(card.id)}
          >
            <span class="qwb-cal-kind-icon" use:obsidianIcon={card.icon} aria-hidden="true"></span>
            <strong>{card.title}</strong>
            <small>{card.desc}</small>
          </button>
        {/each}
      </div>

      {#if kind === "local"}
        <div class="qwb-cal-local-note">
          <span use:obsidianIcon={"check-circle-2"} aria-hidden="true"></span>
          <div>
            <strong>无需额外外部插件</strong>
            <p>Asterism 会自动汇聚本地会议目录（<code>10_业务_Business/03_会议_Meetings</code>）与带计划日期的项目待办，支持直接排期。</p>
          </div>
        </div>
      {:else if kind === "ics"}
        <div class="qwb-cal-form">
          <label class="qwb-cal-field">
            <span>日历名称</span>
            <input type="text" placeholder="例如：法定节假日 / 团队共享日历" bind:value={name} />
          </label>
          <label class="qwb-cal-field">
            <span>ICS 订阅地址（支持 https:// 或 webcal://）</span>
            <input type="url" placeholder="https://example.com/calendar.ics" bind:value={collectionUrl} />
          </label>
          <div class="qwb-cal-field">
            <span>标识颜色</span>
            <div class="qwb-cal-swatches">
              {#each DEFAULT_CALENDAR_COLORS as swatch}
                <button
                  type="button"
                  class="qwb-cal-swatch"
                  class:is-selected={color === swatch}
                  style={`background: ${swatch};`}
                  aria-label={`选择颜色 ${swatch}`}
                  on:click={() => (color = swatch)}
                ></button>
              {/each}
            </div>
          </div>
        </div>
      {:else}
        <div class="qwb-cal-form">
          {#if kind === "caldav"}
            <div class="qwb-cal-preset-row">
              <span>快捷预设：</span>
              <button type="button" class="qwb-cal-chip-btn" on:click={applyFeishuPreset}>飞书 CalDAV（caldav.feishu.cn）</button>
            </div>
          {/if}
          <div class="qwb-cal-form-row">
            <label class="qwb-cal-field">
              <span>显示名称</span>
              <input type="text" placeholder={kind === "icloud" ? "iCloud 日历" : "飞书日历"} bind:value={name} />
            </label>
            <label class="qwb-cal-field">
              <span>服务器地址</span>
              <input type="url" placeholder={kind === "icloud" ? "https://caldav.icloud.com" : "https://caldav.feishu.cn"} bind:value={serverUrl} />
            </label>
          </div>
          <div class="qwb-cal-form-row">
            <label class="qwb-cal-field">
              <span>账号 / 用户名</span>
              <input type="text" autocomplete="username" placeholder="邮箱或 CalDAV 用户名" bind:value={username} />
            </label>
            <label class="qwb-cal-field">
              <span>专用密码（仅存本机钥匙串）</span>
              <input
                type="password"
                autocomplete="current-password"
                placeholder={editingId ? "留空则保留本机已有密码" : "输入 CalDAV 专用密码"}
                bind:value={password}
              />
            </label>
          </div>

          <div class="qwb-cal-discover-row">
            <button type="button" class="qwb-button" disabled={busy} on:click={runDiscover}>
              <span use:obsidianIcon={"search"} aria-hidden="true"></span>
              <span>自动发现日历</span>
            </button>
            <label class="qwb-cal-checkbox">
              <input type="checkbox" bind:checked={manualUrlMode} />
              <span>手动填写集合 URL（兼容禁用自动发现的内网服务器）</span>
            </label>
          </div>

          {#if discovered.length > 0}
            <div class="qwb-cal-discovered-list">
              {#each discovered as item (item.collectionUrl)}
                <button
                  type="button"
                  class="qwb-cal-discovered-item"
                  class:is-selected={collectionUrl === item.collectionUrl}
                  on:click={() => chooseCollection(item)}
                >
                  <span class="qwb-cal-source-swatch" style={`background: ${item.color || color};`} aria-hidden="true"></span>
                  <span>
                    <strong>{item.name}</strong>
                    <small>{item.collectionUrl}</small>
                  </span>
                  {#if item.readOnly}<em class="qwb-cal-pill is-muted">只读</em>{/if}
                </button>
              {/each}
            </div>
          {/if}

          {#if manualUrlMode || collectionUrl}
            <label class="qwb-cal-field">
              <span>日历集合 URL（Collection URL）</span>
              <input type="url" placeholder="https://caldav.feishu.cn/..." bind:value={collectionUrl} />
            </label>
          {/if}

          <div class="qwb-cal-field">
            <span>标识颜色</span>
            <div class="qwb-cal-swatches">
              {#each DEFAULT_CALENDAR_COLORS as swatch}
                <button
                  type="button"
                  class="qwb-cal-swatch"
                  class:is-selected={color === swatch}
                  style={`background: ${swatch};`}
                  aria-label={`选择颜色 ${swatch}`}
                  on:click={() => (color = swatch)}
                ></button>
              {/each}
            </div>
          </div>
        </div>
      {/if}

      <footer class="qwb-cal-wizard-footer">
        <button type="button" class="qwb-button qwb-button-subtle" on:click={onClose}>关闭</button>
        <button type="button" class="qwb-button qwb-button-primary" disabled={busy} on:click={saveSource}>
          {kind === "local" ? "完成" : editingId ? "保存更改" : "保存并同步"}
        </button>
      </footer>
    </div>
  {/if}
</div>
