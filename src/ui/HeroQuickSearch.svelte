<script lang="ts">
  import { setIcon } from "obsidian";
  import type { WorkbenchSnapshot } from "./controller";

  export let snapshot: WorkbenchSnapshot;
  export let onOpenPath: (path: string) => void;
  export let onOpenGlobalSearch: () => void;

  interface SearchHit {
    kind: "project" | "client" | "meeting" | "task" | "note";
    badge: string;
    title: string;
    meta: string;
    path: string;
  }

  let query = "";
  let open = false;
  let cursor = 0;
  let rootEl: HTMLElement;
  let inputEl: HTMLInputElement;

  export function focus(): void {
    inputEl?.focus();
    inputEl?.select();
    open = true;
  }

  function obsidianIcon(node: HTMLElement, name: string) {
    setIcon(node, name);
    return {
      update(next: string) {
        setIcon(node, next);
      }
    };
  }

  function buildHits(raw: string, current: WorkbenchSnapshot): SearchHit[] {
    const q = raw.trim().toLocaleLowerCase("zh-CN");
    if (!q) return [];
    const results: SearchHit[] = [];
    const seen = new Set<string>();
    const push = (hit: SearchHit, dedupeKey = `${hit.kind}:${hit.path}:${hit.title}`) => {
      if (results.length >= 12 || seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      results.push(hit);
    };

    for (const p of current.projects) {
      if (`${p.name} ${p.client ?? ""} ${p.projectType ?? ""} ${p.path}`.toLocaleLowerCase("zh-CN").includes(q)) {
        push({ kind: "project", badge: "项目", title: p.name, meta: [p.client, p.status].filter(Boolean).join(" · ") || p.path, path: p.path });
      }
    }
    for (const c of current.clients) {
      if (`${c.name} ${(c.aliases ?? []).join(" ")} ${c.organizationType ?? ""} ${c.path}`.toLocaleLowerCase("zh-CN").includes(q)) {
        push({ kind: "client", badge: "客户", title: c.name, meta: [c.organizationType, c.relationshipStatus].filter(Boolean).join(" · ") || c.path, path: c.path });
      }
    }
    for (const m of current.meetings) {
      if (`${m.name} ${m.project ?? ""} ${m.client ?? ""} ${m.due ?? ""}`.toLocaleLowerCase("zh-CN").includes(q)) {
        push({ kind: "meeting", badge: "会议", title: m.name, meta: [m.due, m.project || m.client].filter(Boolean).join(" · ") || m.path, path: m.path });
      }
    }
    for (const t of current.tasks) {
      if (t.completed || t.migrated) continue;
      if (`${t.text} ${t.sourceName}`.toLocaleLowerCase("zh-CN").includes(q)) {
        push({ kind: "task", badge: "任务", title: t.text, meta: [t.sourceName, t.due || t.scheduled].filter(Boolean).join(" · "), path: t.path });
      }
    }
    for (const n of current.recentNotes ?? []) {
      if (`${n.name} ${n.folder}`.toLocaleLowerCase("zh-CN").includes(q)) {
        push({ kind: "note", badge: "笔记", title: n.name, meta: n.folder || "根目录", path: n.path }, `note:${n.path}`);
      }
    }
    return results;
  }

  $: hits = buildHits(query, snapshot);
  $: if (cursor >= hits.length) cursor = Math.max(0, hits.length - 1);

  function selectHit(hit: SearchHit): void {
    open = false;
    query = "";
    onOpenPath(hit.path);
  }

  function handleKeydown(event: KeyboardEvent): void {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      open = false;
      onOpenGlobalSearch();
      return;
    }
    if (event.key === "ArrowDown") {
      if (!hits.length) return;
      event.preventDefault();
      open = true;
      cursor = (cursor + 1) % hits.length;
      return;
    }
    if (event.key === "ArrowUp") {
      if (!hits.length) return;
      event.preventDefault();
      open = true;
      cursor = (cursor - 1 + hits.length) % hits.length;
      return;
    }
    if (event.key === "Enter") {
      if (hits[cursor]) {
        event.preventDefault();
        selectHit(hits[cursor]);
      } else if (query.trim()) {
        event.preventDefault();
        open = false;
        onOpenGlobalSearch();
      }
      return;
    }
    if (event.key === "Escape") {
      if (open || query) {
        event.stopPropagation();
        open = false;
        query = "";
      }
    }
  }

  function handleFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget;
    if (next instanceof Node && rootEl?.contains(next)) return;
    open = false;
  }
</script>

<div bind:this={rootEl} class="qwb-hero-search-region" role="search" aria-label="快速检索笔记、项目、客户与任务" on:focusout={handleFocusOut}>
  <div class="qwb-hero-search qwb-hero-search-live" class:is-open={open && query.trim().length > 0}>
    <i use:obsidianIcon={"search"} aria-hidden="true"></i>
    <input
      bind:this={inputEl}
      type="search"
      bind:value={query}
      placeholder="按 / 快速检索项目、客户、会议、任务或近期笔记……"
      aria-label="快速检索"
      on:focus={() => (open = true)}
      on:input={() => { open = true; cursor = 0; }}
      on:keydown={handleKeydown}
    />
    <button
      type="button"
      class="qwb-hero-search-omni"
      title="打开 Omnisearch 全库全文搜索 (Cmd/Ctrl+Enter)"
      on:click={onOpenGlobalSearch}
    >
      Omnisearch
    </button>
  </div>

  {#if open && query.trim()}
    <div class="qwb-hero-search-dropdown" role="listbox" aria-label="检索结果">
      {#each hits as hit, idx (`${hit.kind}:${hit.path}:${hit.title}`)}
        <button
          type="button"
          role="option"
          aria-selected={idx === cursor}
          class="qwb-hero-search-hit"
          class:is-active={idx === cursor}
          on:mouseenter={() => (cursor = idx)}
          on:click={() => selectHit(hit)}
        >
          <span class={`qwb-search-badge is-${hit.kind}`}>{hit.badge}</span>
          <span class="qwb-hero-search-hit-body">
            <strong>{hit.title}</strong>
            <small>{hit.meta}</small>
          </span>
        </button>
      {:else}
        <div class="qwb-hero-search-empty">
          <span>本地索引未找到「{query.trim()}」</span>
          <button type="button" on:click={onOpenGlobalSearch}>用 Omnisearch 全文搜索 →</button>
        </div>
      {/each}
    </div>
  {/if}
</div>
