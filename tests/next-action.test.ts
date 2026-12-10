import { describe, expect, it } from "vitest";
import type { TaskRecord } from "../src/core/types";
import type { EntitySummary } from "../src/ui/controller";
import { buildNextActionRecommendations } from "../src/domain/next-action";

function makeTask(patch: Partial<TaskRecord>): TaskRecord {
  return {
    id: patch.id ?? "t1",
    scope: "project",
    path: patch.path ?? "projects/alpha.md",
    line: 10,
    text: patch.text ?? "完成方案 [[Asterism 速记]]",
    completed: false,
    cancelled: false,
    priority: "normal",
    sourceName: patch.sourceName ?? "Alpha 项目",
    revision: "1",
    migrated: false,
    ...patch
  };
}

function makeProject(patch: Partial<EntitySummary>): EntitySummary {
  return {
    kind: "project",
    path: patch.path ?? "projects/alpha.md",
    name: patch.name ?? "Alpha 项目",
    status: "进行中",
    projectType: "合同交付",
    phase: "方案定义",
    updatedAt: Date.UTC(2026, 11, 10, 8, 0, 0),
    ...patch
  };
}

describe("buildNextActionRecommendations", () => {
  const today = "2026-12-10";
  const nowMs = Date.UTC(2026, 11, 10, 12, 0, 0);

  it("ranks overdue/due-today tasks first (tier 01) ahead of planned and high priority", () => {
    const recs = buildNextActionRecommendations({
      today,
      nowMs,
      projects: [makeProject({})],
      tasks: [
        makeTask({ id: "high", text: "高优任务", priority: "high" }),
        makeTask({ id: "planned", text: "今日计划任务", scheduled: today }),
        makeTask({ id: "overdue", text: "逾期任务 [[Asterism 速记]]", due: "2026-12-08" })
      ]
    });
    expect(recs[0]?.tier).toBe("urgent");
    expect(recs[0]?.tierCode).toBe("01");
    expect(recs[0]?.title).toBe("逾期任务");
    expect(recs[0]?.reason).toContain("逾期 2 天");
    expect(recs[1]?.tier).toBe("planned");
    expect(recs[2]?.tier).toBe("important");
  });

  it("recommends stalled or missing-next-action projects (tier 05) when no urgent/planned/high tasks exist", () => {
    const recs = buildNextActionRecommendations({
      today,
      nowMs,
      tasks: [],
      projects: [
        makeProject({
          path: "projects/stalled.md",
          name: "太空算力热控",
          nextAction: "",
          updatedAt: nowMs - 10 * 86_400_000
        }),
        makeProject({
          path: "projects/cancelled.md",
          name: "已取消项目",
          status: "已取消",
          updatedAt: nowMs - 30 * 86_400_000
        })
      ]
    });
    expect(recs[0]?.tier).toBe("proactive");
    expect(recs[0]?.title).toBe("太空算力热控");
    expect(recs[0]?.reason).toContain("10 天未更新");
    expect(recs.some((item) => item.title === "已取消项目")).toBe(false);
  });

  it("falls back to memo triage (tier 06) when everything else is clear", () => {
    const recs = buildNextActionRecommendations({
      today,
      nowMs,
      tasks: [],
      projects: [],
      memoPath: "Asterism 速记.md"
    });
    expect(recs).toHaveLength(1);
    expect(recs[0]?.tier).toBe("review");
    expect(recs[0]?.kind).toBe("memo");
  });
});
