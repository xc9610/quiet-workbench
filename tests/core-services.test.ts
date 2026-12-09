import { describe, expect, it } from "vitest";
import type { TaskRecord } from "../src/core/types";
import { EntityIndex } from "../src/services/entity-index";
import { MeetingMigrationService } from "../src/services/meeting-migration-service";
import { ProjectTaskService } from "../src/services/task-service";
import { TasksApiAdapter } from "../src/services/tasks-api-adapter";
import { formatDate, TemplateService, UnsupportedTemplateExpressionError } from "../src/services/template-service";
import { TransactionJournal, WriteTransactionExecutor } from "../src/services/transaction-service";
import type { VaultFileInfo, VaultPort } from "../src/services/vault-port";
import { canonicalizeFields, type EntityIndexConfig } from "../src/domain/entities";
import { contentRevision, parseMarkdown, type ParsedTask } from "../src/domain/markdown";
import { RevisionConflictError } from "../src/domain/transactions";

class MemoryVault implements VaultPort {
  readonly files = new Map<string, { content: string; mtime: number }>();
  readonly trashed: string[] = [];
  failWrite = new Set<string>();
  afterWrite?: (path: string, vault: MemoryVault) => void;
  private clock = 1;

  seed(path: string, content: string): void {
    this.files.set(path, { content, mtime: this.clock++ });
  }

  async listMarkdownFiles(folder: string): Promise<VaultFileInfo[]> {
    return [...this.files.entries()]
      .filter(([path]) => path.startsWith(`${folder}/`) && path.endsWith(".md"))
      .map(([path, file]) => ({ path, mtime: file.mtime, size: file.content.length }));
  }

  async read(path: string): Promise<string> {
    const file = this.files.get(path);
    if (!file) throw new Error(`Missing: ${path}`);
    return file.content;
  }

  async write(path: string, content: string): Promise<void> {
    if (this.failWrite.has(path)) throw new Error(`Injected write failure: ${path}`);
    if (!this.files.has(path)) throw new Error(`Missing: ${path}`);
    this.files.set(path, { content, mtime: this.clock++ });
    this.afterWrite?.(path, this);
  }

  async create(path: string, content: string): Promise<void> {
    if (this.files.has(path)) throw new Error(`Exists: ${path}`);
    this.files.set(path, { content, mtime: this.clock++ });
  }

  async trash(path: string): Promise<void> {
    if (!this.files.delete(path)) throw new Error(`Missing: ${path}`);
    this.trashed.push(path);
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  async stat(path: string): Promise<VaultFileInfo | undefined> {
    const file = this.files.get(path);
    return file ? { path, mtime: file.mtime, size: file.content.length } : undefined;
  }
}

describe("Markdown domain", () => {
  it("parses frontmatter aliases and scoped task metadata without reading code fences", () => {
    const source = [
      "---",
      "name: 示例客户",
      "aliases: [示例, 'Example']",
      "company_type: 科研院所",
      "tags:",
      "  - 客户",
      "---",
      "## 待办",
      "- [ ] 准备方案 🔼 ⏳ 2026-08-10 📅 2026-08-12 ^action-1",
      "- [-] 已取消方案 ^action-cancelled",
      "```md",
      "- [ ] 这不是任务",
      "```"
    ].join("\n");
    const parsed = parseMarkdown(source, { path: "clients/a.md", sourceName: "示例客户", scope: "client" });
    const canonical = canonicalizeFields(parsed.frontmatter?.fields ?? {}, {
      organization_type: ["company_type"]
    });
    expect(canonical.organization_type).toBe("科研院所");
    expect(parsed.frontmatter?.fields.aliases).toEqual(["示例", "Example"]);
    expect(parsed.tasks).toHaveLength(2);
    expect(parsed.tasks[0]).toMatchObject({
      scope: "client",
      text: "准备方案",
      priority: "high",
      scheduled: "2026-08-10",
      due: "2026-08-12",
      blockId: "action-1"
    });
    expect(parsed.tasks[1]).toMatchObject({
      text: "已取消方案",
      completed: true,
      cancelled: true,
      marker: "-",
      blockId: "action-cancelled"
    });
  });

  it("limits tasks to configured level-two sections and clears on a new top-level heading", () => {
    const source = "## 待办\n### 子步骤\n- [ ] 应索引\n# 附录\n- [ ] 不应索引";
    const parsed = parseMarkdown(source, {
      path: "projects/a.md",
      sourceName: "项目甲",
      scope: "project",
      taskHeadings: ["待办"]
    });
    expect(parsed.tasks.map((task) => task.text)).toEqual(["应索引"]);
  });
});

describe("TemplateService", () => {
  it("formats calendar dates from local time at midnight instead of UTC", () => {
    const localAfterMidnight = new Date(2026, 7, 11, 0, 23, 0);

    expect(formatDate(localAfterMidnight, "YYYY-MM-DD")).toBe("2026-08-11");
  });

  it("renders only title and deterministic date expressions", () => {
    const service = new TemplateService();
    const result = service.render(
      "# <% tp.file.title %>\n<% tp.date.now(\"YYYY-MM-DD HH:mm\") %>",
      { title: "项目甲", now: new Date(2026, 7, 10, 9, 5, 4) }
    );
    expect(result).toBe("# 项目甲\n2026-08-10 09:05");
    expect(() => service.render("<% tp.system.prompt() %>", { title: "x" })).toThrow(
      UnsupportedTemplateExpressionError
    );
  });

  it("preserves template fields, sections, and DataviewJS while rendering supported placeholders", () => {
    const service = new TemplateService();
    const template = [
      "---",
      "type: 客户",
      "custom_field: keep-me",
      "created: <% tp.date.now(\"YYYY-MM-DD\") %>",
      "---",
      "# <% tp.file.title %>",
      "## 自定义章节",
      "```dataviewjs",
      "const current = dv.current();",
      "dv.paragraph(current.custom_field);",
      "```"
    ].join("\n");

    const rendered = service.render(template, { title: "客户甲", now: new Date(2026, 7, 11, 12) });
    expect(rendered).toContain("custom_field: keep-me");
    expect(rendered).toContain("## 自定义章节");
    expect(rendered).toContain("const current = dv.current();");
    expect(rendered).toContain("dv.paragraph(current.custom_field);");
    expect(rendered).toContain("# 客户甲");
    expect(rendered).toContain("created: 2026-08-11");
  });
});

describe("EntityIndex", () => {
  const config: EntityIndexConfig = {
    definitions: [
      { kind: "project", folder: "projects", typeValues: ["项目"] },
      {
        kind: "client",
        folder: "clients",
        typeValues: ["客户"],
        aliases: { organization_type: ["company_type"] }
      },
      { kind: "supplier", folder: "suppliers", typeValues: ["供应商"] },
      { kind: "meeting", folder: "meetings", typeValues: ["会议", "会议纪要"] },
      { kind: "knowledge", folder: "knowledge", typeValues: ["知识"] }
    ]
  };

  it("indexes all entity kinds and incrementally refreshes changed and deleted files", async () => {
    const vault = new MemoryVault();
    vault.seed("projects/a.md", "---\nname: 项目甲\ntype: 项目\n---\n## 待办\n- [ ] 推进项目");
    vault.seed("clients/a.md", "---\nname: 客户甲\ntype: 客户\ncompany_type: 企业\n---\n- [ ] 回访客户");
    vault.seed("suppliers/a.md", "---\nname: 供应商甲\ntype: 供应商\n---");
    vault.seed("meetings/a.md", "---\ntitle: 周会\ntype: 会议纪要\n---\n## 技术检查\n- [ ] 不应迁移\n## 后续动作\n- [ ] 会议动作");
    vault.seed("knowledge/a.md", "---\ntitle: 知识甲\ntype: 知识\nstatus: 待沉淀\n---");
    const index = new EntityIndex(vault, config);
    const first = await index.scan();
    expect(first.added).toHaveLength(5);
    expect(index.listEntities()).toHaveLength(5);
    expect(index.listTasks("meeting-draft")).toHaveLength(1);
    expect(index.getEntity("clients/a.md")?.fields.organization_type).toBe("企业");
    expect(index.getEntity("knowledge/a.md")?.fields.triage_status).toBe("待沉淀");

    vault.seed("projects/a.md", "---\nname: 项目甲\ntype: 项目\nstatus: 进行中\n---\n- [ ] 新任务");
    const changed = await index.refreshPath("projects/a.md");
    expect(changed.changed).toEqual(["projects/a.md"]);
    vault.files.delete("projects/a.md");
    const removed = await index.refreshPath("projects/a.md");
    expect(removed.removed).toEqual(["projects/a.md"]);
  });

  it("excludes wrong-type, history, and explanatory notes from business entities", async () => {
    const vault = new MemoryVault();
    vault.seed("projects/项目管理说明.md", "---\ntype: 说明\n---\n- [ ] 不应写入");
    vault.seed("projects/历史项目_History/旧项目.md", "---\ntype: 项目\n---\n## 待办\n- [ ] 历史任务");
    vault.seed("projects/客户误放.md", "---\ntype: 客户\n---\n## 待办\n- [ ] 错域任务");
    const index = new EntityIndex(vault, config);
    await index.scan();
    expect(index.listEntities()).toHaveLength(0);
    expect(index.listTasks()).toHaveLength(0);
  });
});

describe("WriteTransactionExecutor", () => {
  it("keeps configured template files read-only during writes and undo", async () => {
    const vault = new MemoryVault();
    vault.seed("templates/project.md", "template-v1");
    vault.seed("projects/a.md", "before");
    const protectedPaths = new Set(["templates/project.md"]);
    const executor = new WriteTransactionExecutor(vault, new TransactionJournal(), {
      isPathProtected: (path) => protectedPaths.has(path),
      idFactory: (() => {
        let id = 0;
        return () => `protected-${++id}`;
      })()
    });

    const blocked = await executor.execute({
      label: "must not touch template",
      operations: [
        { kind: "write", path: "projects/a.md", content: "after" },
        { kind: "write", path: "templates/project.md", content: "template-v2" }
      ]
    });
    expect(blocked.status).toBe("failed");
    expect(blocked.messages.join(" ")).toContain("Protected file is read-only");
    expect(await vault.read("projects/a.md")).toBe("before");
    expect(await vault.read("templates/project.md")).toBe("template-v1");

    protectedPaths.clear();
    const committed = await executor.execute({
      label: "ordinary business write",
      operations: [{ kind: "write", path: "projects/a.md", content: "after" }]
    });
    protectedPaths.add("projects/a.md");
    const blockedUndo = await executor.undo(committed.id);
    expect(blockedUndo.status).toBe("failed");
    expect(await vault.read("projects/a.md")).toBe("after");
  });

  it("does not trash a created file that later becomes a protected template", async () => {
    const vault = new MemoryVault();
    const protectedPaths = new Set<string>();
    const executor = new WriteTransactionExecutor(vault, new TransactionJournal(), {
      isPathProtected: (path) => protectedPaths.has(path),
      idFactory: () => "protected-create"
    });

    const committed = await executor.execute({
      label: "create ordinary file",
      operations: [{ kind: "create", path: "projects/new.md", content: "new" }]
    });
    protectedPaths.add("projects/new.md");

    const blockedUndo = await executor.undo(committed.id);
    expect(blockedUndo.status).toBe("failed");
    expect(await vault.read("projects/new.md")).toBe("new");
  });

  it("commits, records, and safely undoes a write", async () => {
    const vault = new MemoryVault();
    vault.seed("a.md", "before");
    const journal = new TransactionJournal(50);
    const executor = new WriteTransactionExecutor(vault, journal, {
      now: () => new Date("2026-08-10T00:00:00.000Z"),
      idFactory: () => "tx-1"
    });
    const receipt = await executor.execute({
      label: "change",
      operations: [{ kind: "write", path: "a.md", content: "after", expectedRevision: contentRevision("before") }]
    });
    expect(receipt.status).toBe("committed");
    expect(await vault.read("a.md")).toBe("after");
    expect(journal.list()).toHaveLength(1);
    const undo = await executor.undo(receipt.id);
    expect(undo.status).toBe("committed");
    expect(await vault.read("a.md")).toBe("before");
  });

  it("blocks a stale synchronized write during preflight", async () => {
    const vault = new MemoryVault();
    vault.seed("a.md", "before");
    const executor = new WriteTransactionExecutor(vault);
    const staleRevision = contentRevision("before");
    vault.seed("a.md", "changed on another device");

    const receipt = await executor.execute({
      label: "stale sync write",
      operations: [{ kind: "write", path: "a.md", content: "local update", expectedRevision: staleRevision }]
    });

    expect(receipt.status).toBe("failed");
    expect(receipt.messages.join(" ")).toContain("Revision conflict");
    expect(await vault.read("a.md")).toBe("changed on another device");
  });

  it("refuses undo after a synchronized external edit", async () => {
    const vault = new MemoryVault();
    vault.seed("a.md", "before");
    const journal = new TransactionJournal();
    const executor = new WriteTransactionExecutor(vault, journal, { idFactory: () => "sync-tx" });
    const committed = await executor.execute({
      label: "local update",
      operations: [{ kind: "write", path: "a.md", content: "local" }]
    });
    expect(committed.status).toBe("committed");

    vault.seed("a.md", "changed on another device");
    const undo = await executor.undo(committed.id);

    expect(undo.status).toBe("failed");
    expect(undo.messages.join(" ")).toContain("changed after the transaction");
    expect(await vault.read("a.md")).toBe("changed on another device");
  });

  it("hydrates the transaction journal for restart recovery and preserves the newest entries", async () => {
    const vault = new MemoryVault();
    vault.seed("a.md", "before");
    const original = new TransactionJournal(2);
    const executor = new WriteTransactionExecutor(vault, original, {
      idFactory: (() => {
        let index = 0;
        return () => `journal-${++index}`;
      })()
    });
    await executor.execute({ label: "one", operations: [{ kind: "write", path: "a.md", content: "one" }] });
    await executor.execute({ label: "two", operations: [{ kind: "write", path: "a.md", content: "two" }] });
    await executor.execute({ label: "three", operations: [{ kind: "write", path: "a.md", content: "three" }] });

    const restored = new TransactionJournal(2);
    restored.hydrate(original.serialize());
    expect(restored.list().map((receipt) => receipt.id)).toEqual(["journal-3", "journal-2"]);
    expect(restored.latestCommitted()?.receipt.label).toBe("three");
    expect(restored.get("journal-1")).toBeUndefined();
  });

  it("stores compact undo patches instead of full note copies and still undoes exactly", async () => {
    const vault = new MemoryVault();
    const longMemo = `# 速记\n\n${"历史条目，包含较长的中文内容。\n".repeat(400)}`;
    vault.seed("memo.md", longMemo);
    const journal = new TransactionJournal();
    const executor = new WriteTransactionExecutor(vault, journal, { idFactory: () => "memo-1" });
    const receipt = await executor.execute({
      label: "Append quick memo",
      operations: [{ kind: "write", path: "memo.md", content: `${longMemo}- 10:30 新的速记\n` }]
    });
    expect(receipt.status).toBe("committed");
    const serialized = JSON.stringify(journal.serialize());
    expect(serialized.length).toBeLessThan(1_000);
    expect(serialized).not.toContain("历史条目");

    const undo = await executor.undo("memo-1");
    expect(undo.status).toBe("committed");
    expect(await vault.read("memo.md")).toBe(longMemo);
  });

  it("converts a version 1 journal with full snapshots and can undo from it", async () => {
    const vault = new MemoryVault();
    vault.seed("a.md", "---\nstatus: new\n---\n正文");
    const legacy = {
      version: 1 as const,
      entries: [{
        receipt: {
          id: "legacy-1", label: "legacy", status: "committed" as const, startedAt: "2026-10-01T00:00:00.000Z",
          affectedPaths: ["a.md"], messages: [], operationCount: 1, restoredPaths: [], unresolvedPaths: []
        },
        snapshots: [{ kind: "write" as const, path: "a.md", before: "---\nstatus: old\n---\n正文", after: "---\nstatus: new\n---\n正文" }]
      }]
    };
    const journal = new TransactionJournal();
    journal.hydrate(legacy);
    expect(journal.serialize().version).toBe(2);
    expect(JSON.stringify(journal.serialize())).not.toContain("正文");
    const executor = new WriteTransactionExecutor(vault, journal);
    const undo = await executor.undo("legacy-1");
    expect(undo.status).toBe("committed");
    expect(await vault.read("a.md")).toBe("---\nstatus: old\n---\n正文");
  });

  it("keeps CRLF line endings when a service writes LF content", async () => {
    const vault = new MemoryVault();
    vault.seed("a.md", "## 待办\r\n- [ ] 一\r\n");
    const executor = new WriteTransactionExecutor(vault);
    const receipt = await executor.execute({
      label: "append",
      operations: [{ kind: "write", path: "a.md", content: "## 待办\n- [ ] 一\n- [ ] 二\n", expectedRevision: contentRevision("## 待办\r\n- [ ] 一\r\n") }]
    });
    expect(receipt.status).toBe("committed");
    expect(await vault.read("a.md")).toBe("## 待办\r\n- [ ] 一\r\n- [ ] 二\r\n");
    const undo = await executor.undo(receipt.id);
    expect(undo.status).toBe("committed");
    expect(await vault.read("a.md")).toBe("## 待办\r\n- [ ] 一\r\n");
  });

  it("reports partial when compensation would overwrite an external edit", async () => {
    const vault = new MemoryVault();
    vault.seed("a.md", "A0");
    vault.seed("b.md", "B0");
    vault.failWrite.add("b.md");
    vault.afterWrite = (path, target) => {
      if (path === "a.md") target.seed("a.md", "external edit");
    };
    const executor = new WriteTransactionExecutor(vault);
    const receipt = await executor.execute({
      label: "two files",
      operations: [
        { kind: "write", path: "a.md", content: "A1" },
        { kind: "write", path: "b.md", content: "B1" }
      ]
    });
    expect(receipt.status).toBe("partial");
    expect(receipt.unresolvedPaths).toEqual(["a.md"]);
    expect(await vault.read("a.md")).toBe("external edit");
  });
});

describe("project tasks and meeting migration", () => {
  it("cancels and restores tasks with reversible transactions while preserving source metadata", async () => {
    const vault = new MemoryVault();
    const original = "---\ntype: 项目\n---\n## 待办\n  - [ ] Review 🔁 every week ⏳ 2026-10-11 📅 2026-10-15 🔼 ^cancel-1\n- [ ] Other ^other-1";
    vault.seed("projects/a.md", original);
    const executor = new WriteTransactionExecutor(vault);
    const tasks = new ProjectTaskService(vault, executor);
    let current = parseSingleTask(original, "projects/a.md", "project");
    const cancelled = await tasks.update(current, { cancelled: true });
    expect(cancelled.status).toBe("committed");
    let content = await vault.read("projects/a.md");
    expect(content).toBe(original.replace("- [ ] Review", "- [-] Review"));
    current = parseSingleTask(content, "projects/a.md", "project");
    expect(current).toMatchObject({ completed: true, cancelled: true });
    const restored = await tasks.update(current, { cancelled: false, completed: false });
    expect(await vault.read("projects/a.md")).toBe(original);
    await executor.undo(restored.id);
    expect(await vault.read("projects/a.md")).toBe(original.replace("- [ ] Review", "- [-] Review"));
    await executor.undo(cancelled.id);
    expect(await vault.read("projects/a.md")).toBe(original);
  });

  it("removes completion dates on cancellation and distinguishes completing an already cancelled task", async () => {
    const vault = new MemoryVault();
    vault.seed("projects/a.md", "## 待办\n- [x] Done 📅 2026-10-15 ✅ 2026-10-10 ^done-1");
    const tasks = new ProjectTaskService(vault, new WriteTransactionExecutor(vault));
    let current = parseSingleTask(await vault.read("projects/a.md"), "projects/a.md", "project");
    await tasks.update(current, { cancelled: true });
    let content = await vault.read("projects/a.md");
    expect(content).toContain("- [-] Done 📅 2026-10-15 ^done-1");
    expect(content).not.toContain("✅");
    current = parseSingleTask(content, "projects/a.md", "project");
    await tasks.complete(current, true, new Date(2026, 9, 11));
    content = await vault.read("projects/a.md");
    expect(content).toContain("- [x] Done 📅 2026-10-15 ✅ 2026-10-11 ^done-1");
    expect(parseSingleTask(content, "projects/a.md", "project").cancelled).toBe(false);
  });

  it("does not cycle the Tasks API through custom statuses when cancelling or restoring", async () => {
    const vault = new MemoryVault();
    vault.seed("projects/a.md", "## 待办\n- [ ] Review ^task-1");
    let toggles = 0;
    const adapter = new TasksApiAdapter(() => ({
      createTaskLineModal: async () => "",
      editTaskLineModal: async () => "",
      executeToggleTaskDoneCommand: (line) => { toggles++; return line.replace("[ ]", "[-]"); }
    }));
    const tasks = new ProjectTaskService(vault, new WriteTransactionExecutor(vault), adapter);
    let current = parseSingleTask(await vault.read("projects/a.md"), "projects/a.md", "project");
    await tasks.update(current, { cancelled: true });
    current = parseSingleTask(await vault.read("projects/a.md"), "projects/a.md", "project");
    await tasks.update(current, { cancelled: false });
    expect(toggles).toBe(0);
    expect(await vault.read("projects/a.md")).toContain("- [ ] Review ^task-1");
    current = parseSingleTask(await vault.read("projects/a.md"), "projects/a.md", "project");
    await tasks.update(current, { completed: true }, new Date(2026, 9, 11));
    expect(toggles).toBe(1);
    expect(await vault.read("projects/a.md")).toContain("- [x] Review ✅ 2026-10-11 ^task-1");
  });

  it("refuses stale cancellation and protects external edits during undo", async () => {
    const vault = new MemoryVault();
    vault.seed("projects/a.md", "## 待办\n- [ ] Review ^task-1");
    const executor = new WriteTransactionExecutor(vault);
    const tasks = new ProjectTaskService(vault, executor);
    const current = parseSingleTask(await vault.read("projects/a.md"), "projects/a.md", "project");
    const receipt = await tasks.update(current, { cancelled: true });
    await expect(tasks.update(current, { cancelled: true })).rejects.toBeInstanceOf(RevisionConflictError);
    const external = (await vault.read("projects/a.md")).replace("Review", "External edit");
    vault.seed("projects/a.md", external);
    const undo = await executor.undo(receipt.id);
    expect(undo.status).not.toBe("committed");
    expect(await vault.read("projects/a.md")).toBe(external);
    const refreshed = parseSingleTask(external, "projects/a.md", "project");
    await expect(tasks.update(refreshed, { cancelled: true, completed: true })).rejects.toThrow("cannot be completed and cancelled");
  });

  it("moves a task block and preserves dates, notes, children, old anchors and undo", async () => {
    const vault = new MemoryVault();
    const source = "## 待办\n### 交付\n- [ ] 写方案 ⏳ 2026-10-11 📅 2026-10-20 ^parent\n  备注：保留正文\n  - [ ] 核对材料 ^child\n\n- [ ] 另一个行动 ^other\n";
    const target = "## 任务\n- [ ] 原有行动 ^existing\n";
    vault.seed("projects/a.md", source);
    vault.seed("projects/b.md", target);
    const executor = new WriteTransactionExecutor(vault);
    const tasks = new ProjectTaskService(vault, executor);
    const current = parseSingleTask(source, "projects/a.md", "project");
    expect(current.heading).toBe("交付");
    const receipt = await tasks.moveTask(current, "projects/b.md");
    expect(receipt.status).toBe("committed");
    const moved = await vault.read("projects/b.md");
    expect(moved).toContain("写方案 ⏳ 2026-10-11 📅 2026-10-20");
    expect(moved).toMatch(/ {2}备注：保留正文\n {2}- \[ \] 核对材料 \^qwb-move-/u);
    expect(moved).toContain("原有行动 ^existing");
    expect(moved).not.toContain("## 待办");
    const left = await vault.read("projects/a.md");
    expect(left).toMatch(/已调整归属：\[\[projects\/b#\^qwb-move-[^|]+\|查看任务\]\] \^parent/u);
    expect(left).not.toContain("核对材料");
    expect(left).toMatch(/查看子项\]\] \^child/u);
    expect(parseMarkdown(left).tasks).toHaveLength(1);
    expect((await executor.undo(receipt.id)).status).toBe("committed");
    expect(await vault.read("projects/a.md")).toBe(source);
    expect(await vault.read("projects/b.md")).toBe(target);
  });

  it("rolls back the target when moving cannot replace the source", async () => {
    const vault = new MemoryVault();
    const source = "## 待办\n- [ ] 行动 ^move\n";
    const target = "## 待办\n";
    vault.seed("projects/a.md", source);
    vault.seed("projects/b.md", target);
    vault.failWrite.add("projects/a.md");
    const tasks = new ProjectTaskService(vault, new WriteTransactionExecutor(vault));
    const receipt = await tasks.moveTask(parseSingleTask(source, "projects/a.md", "project"), "projects/b.md");
    expect(receipt.status).toBe("rolled-back");
    expect(await vault.read("projects/a.md")).toBe(source);
    expect(await vault.read("projects/b.md")).toBe(target);
  });

  it("refuses stale moves, previously moved copies and unconfirmed meeting actions", async () => {
    const vault = new MemoryVault();
    const source = "## 待办\n- [ ] 行动 ^move\n  - [ ] 子任务 ^child\n";
    vault.seed("projects/a.md", source);
    vault.seed("projects/b.md", "## 待办\n");
    const executor = new WriteTransactionExecutor(vault);
    const tasks = new ProjectTaskService(vault, executor);
    const current = parseSingleTask(source, "projects/a.md", "project");
    await tasks.moveTask(current, "projects/b.md");
    vault.seed("projects/a.md", source);
    await expect(tasks.moveTask(current, "projects/b.md")).rejects.toThrow("已有同名任务块");
    expect(await vault.read("projects/a.md")).toBe(source);
    await expect(tasks.moveTask({ ...current, scope: "meeting-draft" }, "projects/b.md")).rejects.toThrow("需先确认归属");
    vault.seed("projects/a.md", source.replace("行动", "已修改"));
    await expect(tasks.moveTask(current, "projects/b.md")).rejects.toBeInstanceOf(RevisionConflictError);
  });

  it("keeps Tasks start dates separate from scheduled dates", async () => {
    const vault = new MemoryVault();
    vault.seed("projects/a.md", "## 待办\n- [ ] 写方案 🛫 2026-10-01 📅 2026-10-20 ^start-1");
    const tasks = new ProjectTaskService(vault, new WriteTransactionExecutor(vault));
    const current = parseSingleTask(await vault.read("projects/a.md"), "projects/a.md", "project");
    expect(current.start).toBe("2026-10-01");
    expect(current.scheduled).toBeUndefined();
    expect(current.text).toBe("写方案");
    // The review dialog round-trips an empty scheduled date together with a new deadline.
    await tasks.update(current, { due: "2026-10-25", scheduled: null });
    const content = await vault.read("projects/a.md");
    expect(content).toBe("## 待办\n- [ ] 写方案 🛫 2026-10-01 📅 2026-10-25 ^start-1");
    expect(content).not.toContain("⏳");
  });

  it("updates and clears scheduled dates without changing deadlines or block IDs", async () => {
    const vault = new MemoryVault();
    vault.seed("projects/a.md", "## 待办\n- [ ] 检查 ⏳ 2026-08-18 📅 2026-08-20 ^schedule-1");
    const tasks = new ProjectTaskService(vault, new WriteTransactionExecutor(vault));
    let current = parseSingleTask(await vault.read("projects/a.md"), "projects/a.md", "project");
    await tasks.update(current, { scheduled: "2026-08-19" });
    let content = await vault.read("projects/a.md");
    expect(content).toContain("⏳ 2026-08-19");
    expect(content).not.toContain("2026-08-18");
    expect(content).toContain("📅 2026-08-20");
    expect(content).toMatch(/\^schedule-1$/);
    current = parseSingleTask(content, "projects/a.md", "project");
    await tasks.update(current, { scheduled: null });
    content = await vault.read("projects/a.md");
    expect(content).not.toContain("⏳");
    expect(content).toContain("📅 2026-08-20");
    expect(content).toMatch(/\^schedule-1$/);
  });

  it("adds, completes, reschedules and protects task revisions", async () => {
    const vault = new MemoryVault();
    vault.seed("projects/a.md", "---\ntype: 项目\n---\n\n## 待办\n");
    const executor = new WriteTransactionExecutor(vault);
    const tasks = new ProjectTaskService(vault, executor);
    expect((await tasks.addTask("projects/a.md", { text: "提交方案", due: "2026-08-20", priority: "high" })).status)
      .toBe("committed");
    let current = parseSingleTask(await vault.read("projects/a.md"), "projects/a.md", "project");
    await tasks.complete(current, true, new Date(2026, 7, 10));
    current = parseSingleTask(await vault.read("projects/a.md"), "projects/a.md", "project");
    await tasks.reschedule(current, "2026-08-25");
    const finalText = await vault.read("projects/a.md");
    expect(finalText).toContain("[x] 提交方案");
    expect(finalText).toContain("📅 2026-08-25");
    expect(finalText).toMatch(/\^qwb-[a-z0-9]+$/m);
    await expect(tasks.complete(current)).rejects.toBeInstanceOf(RevisionConflictError);
  });

  it("updates due date and priority in one transaction", async () => {
    const vault = new MemoryVault();
    vault.seed("projects/a.md", "---\ntype: 项目\n---\n## 待办\n- [ ] 联合更新 📅 2026-08-20 ^joint-1");
    const executor = new WriteTransactionExecutor(vault);
    const tasks = new ProjectTaskService(vault, executor);
    const current = parseSingleTask(await vault.read("projects/a.md"), "projects/a.md", "project");
    const receipt = await tasks.update(current, { due: "2026-08-28", priority: "high" });
    expect(receipt.status).toBe("committed");
    expect(receipt.operationCount).toBe(1);
    const updated = await vault.read("projects/a.md");
    expect(updated).toContain("📅 2026-08-28");
    expect(updated).toContain("🔼 ^joint-1");
    const refreshed = parseSingleTask(updated, "projects/a.md", "project");
    await tasks.update(refreshed, { due: null });
    expect(await vault.read("projects/a.md")).not.toContain("📅");
  });

  it("uses the public Tasks API for completion while keeping Asterism transactions", async () => {
    const vault = new MemoryVault();
    vault.seed("projects/a.md", "---\ntype: 项目\n---\n## 待办\n- [ ] 重复检查 🔁 every week 📅 2026-08-20 ^repeat-1");
    const toggled: Array<{ line: string; path: string }> = [];
    const adapter = new TasksApiAdapter(() => ({
      createTaskLineModal: async () => "",
      editTaskLineModal: async () => "",
      executeToggleTaskDoneCommand: (line, path) => {
        toggled.push({ line, path });
        return line.replace("- [ ]", "- [x]").replace(" ^repeat-1", " ✅ 2026-08-10 ^repeat-1");
      }
    }));
    const tasks = new ProjectTaskService(vault, new WriteTransactionExecutor(vault), adapter);
    const current = parseSingleTask(await vault.read("projects/a.md"), "projects/a.md", "project");
    const receipt = await tasks.update(current, { completed: true }, new Date(2026, 7, 10));
    expect(receipt.status).toBe("committed");
    expect(toggled).toEqual([{ line: current.raw, path: "projects/a.md" }]);
    expect(await vault.read("projects/a.md")).toContain("- [x] 重复检查 🔁 every week 📅 2026-08-20 ✅ 2026-08-10 ^repeat-1");
  });

  it("creates and edits advanced Tasks lines without bypassing stable block IDs", async () => {
    const vault = new MemoryVault();
    vault.seed("projects/a.md", "---\ntype: 项目\n---\n\n## 待办\n");
    const adapter = new TasksApiAdapter(() => ({
      createTaskLineModal: async () => "- [ ] 高级任务 🔁 every month 📅 2026-09-01",
      editTaskLineModal: async (line) => line.replace("- [ ]", "- [-]").replace("高级任务", "高级任务（已编辑）"),
      executeToggleTaskDoneCommand: (line) => line
    }));
    const tasks = new ProjectTaskService(vault, new WriteTransactionExecutor(vault), adapter);
    const created = await tasks.addTaskWithTasks("projects/a.md");
    expect(created.status).toBe("committed");
    const afterCreate = await vault.read("projects/a.md");
    expect(afterCreate).toContain("高级任务 🔁 every month 📅 2026-09-01 ^qwb-");
    const current = parseSingleTask(afterCreate, "projects/a.md", "project");
    const edited = await tasks.editTaskWithTasks(current);
    expect(edited.status).toBe("committed");
    const afterEdit = await vault.read("projects/a.md");
    expect(afterEdit).toContain("高级任务（已编辑）");
    expect(afterEdit).toContain("- [-]");
    expect(afterEdit).toContain(`^${current.blockId}`);
    expect(parseSingleTask(afterEdit, "projects/a.md", "project")).toMatchObject({ completed: true, cancelled: true });
  });

  it("migrates a meeting action once and records a stable source receipt", async () => {
    const vault = new MemoryVault();
    vault.seed("meetings/m.md", "---\ntype: 会议纪要\n---\n## 后续动作\n- [ ] 确认接口 📅 2026-08-20 ^meeting-1");
    vault.seed("projects/p.md", "---\ntype: 项目\n---\n## 待办\n");
    const executor = new WriteTransactionExecutor(vault);
    const service = new MeetingMigrationService(vault, executor);
    const source = parseSingleTask(await vault.read("meetings/m.md"), "meetings/m.md", "meeting-draft");
    const first = await service.migrate({ sourceTask: source, targetPath: "projects/p.md", targetScope: "project" });
    expect(first.outcome).toBe("migrated");
    expect(await vault.read("projects/p.md")).toContain("quiet-workbench:source");
    vault.seed("meetings/m.md", (await vault.read("meetings/m.md")).replace("- [x]", "- [ ]"));
    const refreshed = parseSingleTask(await vault.read("meetings/m.md"), "meetings/m.md", "meeting-draft");
    expect(refreshed.migrated).toBe(true);
    const second = await service.migrate({ sourceTask: refreshed, targetPath: "projects/p.md", targetScope: "project" });
    expect(second.outcome).toBe("already-migrated");
    expect((await vault.read("projects/p.md")).match(/确认接口/g)).toHaveLength(1);
  });
});

function parseSingleTask(content: string, path: string, scope: TaskRecord["scope"]): ParsedTask {
  const task = parseMarkdown(content, { path, sourceName: path, scope }).tasks[0];
  if (!task) throw new Error("Expected a task fixture.");
  return task;
}
