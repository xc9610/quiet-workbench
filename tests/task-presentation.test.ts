import { describe, expect, it } from "vitest";
import type { TaskRecord } from "../src/core/types";
import {
  compareTaskRows, deadlineOverdue, groupTasks, matchesTaskList, missedPlan, quickPlanDate, searchTask, taskDateText, taskTitle
} from "../src/domain/task-presentation";

function task(patch: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: "a",
    scope: "project",
    path: "projects/alpha.md",
    line: 1,
    text: "写方案",
    completed: false,
    sourceName: "Alpha",
    revision: "r1",
    ...patch
  };
}

describe("task presentation", () => {
  const today = "2026-10-11";

  it("distinguishes a missed plan from an overdue deadline", () => {
    const missed = task({ scheduled: "2026-10-10", due: "2026-10-15" });
    expect(missedPlan(missed, today)).toBe(true);
    expect(deadlineOverdue(missed, today)).toBe(false);
    expect(matchesTaskList(missed, "review", today)).toBe(true);
    expect(matchesTaskList(missed, "overdue", today)).toBe(false);
    expect(taskDateText(missed, today)).toBe("待重新安排 · 截止 2026-10-15");
  });

  it("surfaces overdue deadlines separately and keeps completed work out", () => {
    const overdue = task({ due: "2026-10-10" });
    expect(matchesTaskList(overdue, "overdue", today)).toBe(true);
    expect(taskDateText(overdue, today)).toBe("截止逾期 2026-10-10");
    expect(matchesTaskList(task({ due: "2026-10-10", completed: true }), "overdue", today)).toBe(false);
  });

  it("keeps future planned work out of Anytime while including the due-today view", () => {
    expect(matchesTaskList(task(), "anytime", today)).toBe(true);
    expect(matchesTaskList(task({ scheduled: "2026-10-12" }), "anytime", today)).toBe(false);
    expect(matchesTaskList(task({ due: today }), "today", today)).toBe(true);
    expect(matchesTaskList(task({ scheduled: today }), "anytime", today)).toBe(false);
  });

  it("searches normalized title, source and subsection", () => {
    const row = task({ text: "[[projects/alpha|Alpha]] 写方案 #todo", heading: "本季度" });
    expect(searchTask(row, "写方案")).toBe(true);
    expect(searchTask(row, "本季度")).toBe(true);
    expect(searchTask(row, "不存在")).toBe(false);
    expect(searchTask(row, "#todo")).toBe(true);
    expect(taskTitle(row)).toBe("写方案");
    expect(taskTitle(task({ text: "推进加热器选型 [[Asterism 速记]]" }))).toBe("推进加热器选型");
    expect(taskTitle(task({ text: "梳理投产清单 [[Hermes 速记]]" }))).toBe("梳理投产清单");
    expect(taskTitle(task({ text: "天网 9 月贴 OSR [[Workbench速记]]" }))).toBe("天网 9 月贴 OSR");
    expect(taskTitle(task({ text: "核对交付清单 [[00_工作台/Asterism 速记|速记]]" }))).toBe("核对交付清单");
  });

  it("separates cancellation from completed work in every list", () => {
    const cancelled = task({ cancelled: true, completed: true, scheduled: "2026-10-10", due: "2026-10-09" });
    expect(matchesTaskList(cancelled, "cancelled", today)).toBe(true);
    for (const view of ["today", "upcoming", "anytime", "waiting", "review", "overdue", "done", "all"] as const) {
      expect(matchesTaskList(cancelled, view, today)).toBe(false);
    }
    expect(taskDateText(cancelled, today)).toBe("已取消");
    expect(matchesTaskList(task({ migrated: true }), "all", today)).toBe(false);
  });

  it("does not expose waiting, deferred or future-start actions as actionable", () => {
    expect(matchesTaskList(task({ text: "等客户 #waiting" }), "waiting", today)).toBe(true);
    expect(matchesTaskList(task({ text: "等客户 #waiting" }), "anytime", today)).toBe(false);
    expect(matchesTaskList(task({ text: "下阶段 #someday" }), "anytime", today)).toBe(false);
    expect(matchesTaskList(task({ start: "2026-10-20" }), "anytime", today)).toBe(false);
    expect(matchesTaskList(task({ scope: "meeting-draft" }), "anytime", today)).toBe(false);
  });

  it("calculates quick planning across month and year boundaries", () => {
    expect(quickPlanDate("today", today)).toBe(today);
    expect(quickPlanDate("tomorrow", "2026-12-31")).toBe("2027-01-01");
    expect(quickPlanDate("week", "2026-10-29")).toBe("2026-11-05");
  });

  it("groups by source and subsection without changing task references", () => {
    const first = task({ heading: "本季度" });
    const second = task({ id: "b", heading: "本季度", line: 2 });
    const other = task({ id: "c", path: "projects/beta.md", sourceName: "Beta", line: 3 });
    expect(groupTasks([first, second, other], "section").map((group) => [group.title, group.tasks.length]))
      .toEqual([["Alpha · 本季度", 2], ["Beta · 其他任务", 1]]);
    expect(groupTasks([first, other], "project").map((group) => group.path))
      .toEqual(["projects/alpha.md", "projects/beta.md"]);
    expect(groupTasks([first, other], "none")[0]?.tasks).toEqual([first, other]);
    expect(compareTaskRows(task(), task({ scheduled: "2026-10-15" }), today)).toBeGreaterThan(0);
  });
});
