import type { TaskRecord } from "../core/types";
import type { EntitySummary } from "../ui/controller";
import { isClosedProjectStatus } from "./project-status";
import { projectReviewCandidates } from "./project-review";
import { taskTitle } from "./task-presentation";
import { isWaitingTask } from "./widget-data";

export type NextActionTier = "urgent" | "planned" | "important" | "resume" | "proactive" | "review";

export interface NextActionCandidate {
  id: string;
  tier: NextActionTier;
  tierCode: string;
  tierLabel: string;
  title: string;
  reason: string;
  meta: string;
  kind: "task" | "project" | "review" | "memo";
  path?: string;
  task?: TaskRecord;
}

export interface NextActionInput {
  tasks: readonly TaskRecord[];
  projects: readonly EntitySummary[];
  today: string;
  nowMs?: number;
  memoPath?: string;
}

const PRIORITY_RANK: Record<string, number> = {
  highest: 0,
  high: 1,
  normal: 2,
  low: 3
};

function priorityLabel(priority?: TaskRecord["priority"]): string {
  if (priority === "highest") return "最高优先级";
  if (priority === "high") return "高优先级";
  if (priority === "low") return "低优先级";
  return "";
}

function daysBetween(olderDate: string, newerDate: string): number {
  const [y1, m1, d1] = olderDate.split("-").map(Number);
  const [y2, m2, d2] = newerDate.split("-").map(Number);
  if (!y1 || !y2) return 0;
  const t1 = Date.UTC(y1, (m1 ?? 1) - 1, d1 ?? 1);
  const t2 = Date.UTC(y2, (m2 ?? 1) - 1, d2 ?? 1);
  return Math.round((t2 - t1) / 86_400_000);
}

function isActionableOpenTask(task: TaskRecord, today: string): boolean {
  if (task.completed || task.cancelled || task.migrated) return false;
  if (task.start && task.start > today) return false;
  if (/(?:^|\s)#(?:someday|以后|暂缓)(?=\s|$)/iu.test(task.text)) return false;
  return true;
}

function compareByPriorityAndDate(a: TaskRecord, b: TaskRecord): number {
  const pa = PRIORITY_RANK[a.priority ?? "normal"] ?? 2;
  const pb = PRIORITY_RANK[b.priority ?? "normal"] ?? 2;
  if (pa !== pb) return pa - pb;
  const da = a.due ?? a.scheduled ?? "9999-99-99";
  const db = b.due ?? b.scheduled ?? "9999-99-99";
  if (da !== db) return da.localeCompare(db);
  return a.text.localeCompare(b.text, "zh-CN");
}

function taskMeta(task: TaskRecord): string {
  const parts = [task.sourceName];
  const prio = priorityLabel(task.priority);
  if (prio) parts.push(prio);
  return parts.filter(Boolean).join(" · ");
}

/**
 * Deterministic 6-tier "What should I do next?" recommendation engine:
 * 01 紧迫事项 -> 02 今日计划 -> 03 重要事项 -> 04 恢复工作 -> 05 主动推进 -> 06 整理与审阅
 */
export function buildNextActionRecommendations(input: NextActionInput, limit = 6): NextActionCandidate[] {
  const { tasks, projects, today, memoPath } = input;
  const nowMs = input.nowMs ?? Date.now();
  const seen = new Set<string>();
  const results: NextActionCandidate[] = [];

  const push = (candidate: NextActionCandidate): void => {
    if (seen.has(candidate.id) || results.length >= limit) return;
    seen.add(candidate.id);
    results.push(candidate);
  };

  const openTasks = tasks.filter((task) => isActionableOpenTask(task, today));

  // 01 紧迫事项：已逾期或今天截止的任务
  const urgentTasks = openTasks
    .filter((task) => Boolean(task.due && task.due <= today))
    .sort((a, b) => {
      const da = a.due ?? "9999-99-99";
      const db = b.due ?? "9999-99-99";
      if (da !== db) return da.localeCompare(db);
      return compareByPriorityAndDate(a, b);
    });
  for (const task of urgentTasks.slice(0, 3)) {
    const overdueDays = task.due && task.due < today ? daysBetween(task.due, today) : 0;
    push({
      id: `task:${task.id}`,
      tier: "urgent",
      tierCode: "01",
      tierLabel: "紧迫事项",
      title: taskTitle(task),
      reason: overdueDays > 0 ? `已逾期 ${overdueDays} 天，建议优先收拢` : "今天截止，优先完成避免延期",
      meta: taskMeta(task),
      kind: "task",
      path: task.path,
      task
    });
  }

  // 02 今日计划：明确安排在今天执行的任务
  const plannedTasks = openTasks
    .filter((task) => task.scheduled === today)
    .sort(compareByPriorityAndDate);
  for (const task of plannedTasks.slice(0, 3)) {
    push({
      id: `task:${task.id}`,
      tier: "planned",
      tierCode: "02",
      tierLabel: "今日计划",
      title: taskTitle(task),
      reason: task.due && task.due > today ? `计划今天推进（截止 ${task.due}）` : "已明确安排在今天执行",
      meta: taskMeta(task),
      kind: "task",
      path: task.path,
      task
    });
  }

  // 03 重要事项：高/最高优先级且当前可执行的任务（排除等待项）
  const importantTasks = openTasks
    .filter((task) => (task.priority === "highest" || task.priority === "high") && !isWaitingTask(task))
    .sort(compareByPriorityAndDate);
  for (const task of importantTasks.slice(0, 2)) {
    push({
      id: `task:${task.id}`,
      tier: "important",
      tierCode: "03",
      tierLabel: "重要事项",
      title: taskTitle(task),
      reason: "高优先级且无前置阻塞，可直接推进",
      meta: taskMeta(task),
      kind: "task",
      path: task.path,
      task
    });
  }

  // 04 恢复工作：最近 3 天内活跃且仍有未完成任务的项目
  const activeProjects = projects.filter((project) => !isClosedProjectStatus(project.status));
  const openCountByPath = new Map<string, number>();
  for (const task of openTasks) {
    openCountByPath.set(task.path, (openCountByPath.get(task.path) ?? 0) + 1);
  }
  const threeDaysMs = 3 * 86_400_000;
  const recentProjects = activeProjects
    .filter((project) => Boolean(project.updatedAt && nowMs - project.updatedAt <= threeDaysMs && (openCountByPath.get(project.path) ?? 0) > 0))
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  for (const project of recentProjects.slice(0, 2)) {
    const count = openCountByPath.get(project.path) ?? 0;
    push({
      id: `project:${project.path}`,
      tier: "resume",
      tierCode: "04",
      tierLabel: "恢复工作",
      title: project.name,
      reason: `近期正在推进，还有 ${count} 项未完成任务`,
      meta: [project.projectType || "项目", project.phase || project.status].filter(Boolean).join(" · "),
      kind: "project",
      path: project.path
    });
  }

  // 05 主动推进：长期停滞（> 7 天未更新）或缺少下一步行动的在途项目
  const sevenDaysMs = 7 * 86_400_000;
  const stalledProjects = activeProjects
    .filter((project) => {
      const missingNext = !project.nextAction?.trim() && (openCountByPath.get(project.path) ?? 0) === 0;
      const stale = Boolean(project.updatedAt && nowMs - project.updatedAt > sevenDaysMs);
      return missingNext || stale;
    })
    .sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0));
  for (const project of stalledProjects.slice(0, 2)) {
    const staleDays = project.updatedAt ? Math.floor((nowMs - project.updatedAt) / 86_400_000) : 0;
    const missingNext = !project.nextAction?.trim() && (openCountByPath.get(project.path) ?? 0) === 0;
    const reason = missingNext && staleDays > 7
      ? `已 ${staleDays} 天未更新且缺少下一步行动`
      : missingNext
        ? "尚未明确下一步行动，建议补一条可执行任务"
        : `已连续 ${staleDays} 天未推进，检查是否需要跟进`;
    push({
      id: `project:${project.path}`,
      tier: "proactive",
      tierCode: "05",
      tierLabel: "主动推进",
      title: project.name,
      reason,
      meta: [project.projectType || "项目", project.phase || project.status].filter(Boolean).join(" · "),
      kind: "project",
      path: project.path
    });
  }

  // 06 整理与审阅：兜底入口
  const reviewQueue = projectReviewCandidates(activeProjects, today, tasks);
  if (reviewQueue.length > 0) {
    push({
      id: "review:queue",
      tier: "review",
      tierCode: "06",
      tierLabel: "整理与审阅",
      title: `审阅 ${reviewQueue.length} 个待确认项目`,
      reason: "当前没有更紧迫的任务，适合过一遍在途项目状态",
      meta: "项目审阅队列",
      kind: "review"
    });
  } else if (memoPath) {
    push({
      id: "memo:triage",
      tier: "review",
      tierCode: "06",
      tierLabel: "整理与审阅",
      title: "整理最近速记",
      reason: "当前任务清空，可以把速记里的零散想法归档到项目",
      meta: "Asterism 速记",
      kind: "memo",
      path: memoPath
    });
  }

  return results;
}
