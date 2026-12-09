import type { TaskRecord, TaskUpdatePatch } from "../core/types";
import { dateAfter, isWaitingTask } from "./widget-data";

export type TaskListView = "today" | "upcoming" | "anytime" | "waiting" | "review" | "overdue" | "done" | "cancelled" | "all";
export type TaskGrouping = "project" | "section" | "none";
export type TaskPatch = TaskUpdatePatch;
export interface TaskGroup {
  key: string;
  title: string;
  path: string;
  tasks: TaskRecord[];
}

export const TASK_LIST_VIEWS: { id: TaskListView; title: string; hint: string }[] = [
  { id: "today", title: "今天", hint: "安排今天与今天截止的行动" },
  { id: "upcoming", title: "接下来", hint: "按日期查看未来安排" },
  { id: "anytime", title: "可推进", hint: "当前可以着手的行动" },
  { id: "waiting", title: "等待", hint: "等待反馈或前置条件" },
  { id: "review", title: "待重新安排", hint: "错过计划日期的行动，不等于截止逾期" },
  { id: "overdue", title: "截止逾期", hint: "超过截止日期的行动" },
  { id: "done", title: "已完成", hint: "已完成的行动记录" },
  { id: "cancelled", title: "已取消", hint: "保留记录，可以恢复" },
  { id: "all", title: "全部", hint: "所有尚未结束的行动" }
];

/** Returns true for capture-source memo backlinks such as [[Asterism 速记]] or [[Hermes 速记]]. */
export function isMemoBacklink(target: string, label?: string): boolean {
  const base = target.split("#")[0]?.split("/").pop()?.replace(/\.md$/iu, "").trim() ?? "";
  const alias = label?.trim() ?? "";
  return /速记$/u.test(base) || (Boolean(alias) && /速记$/u.test(alias));
}

export function taskTitle(task: Pick<TaskRecord, "text" | "sourceName">): string {
  const title = task.text
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/gu, (_match, target: string, label?: string) => {
      if (isMemoBacklink(target, label)) return "";
      const name = label || target.split("/").pop()?.replace(/\.md$/iu, "") || target;
      return name === task.sourceName ? "" : name;
    })
    .replace(/[（(]\s*(?:来自\s*)?[）)]/gu, "")
    .replace(/(?:^|\s)#[^\s#]+/gu, " ")
    .replace(/\s*(?:🆔|❌)\s*[A-Za-z0-9-]+/gu, "")
    .replace(/\s{2,}/gu, " ").trim();
  return title || task.text;
}

export function deadlineOverdue(task: TaskRecord, today: string): boolean {
  return !task.completed && !task.cancelled && Boolean(task.due && task.due < today);
}

export function missedPlan(task: TaskRecord, today: string): boolean {
  return !task.completed && !task.cancelled && Boolean(task.scheduled && task.scheduled < today);
}

export function taskDateText(task: TaskRecord, today: string): string {
  if (task.cancelled) return "已取消";
  const parts: string[] = [];
  if (task.scheduled) {
    parts.push(missedPlan(task, today) ? "待重新安排" : `计划 ${task.scheduled === today ? "今天" : task.scheduled}`);
  }
  if (task.due) parts.push(`${deadlineOverdue(task, today) ? "截止逾期" : "截止"} ${task.due === today ? "今天" : task.due}`);
  return parts.join(" · ") || (task.start ? `可开始 ${task.start}` : "未安排");
}

export function matchesTaskList(task: TaskRecord, view: TaskListView, today: string): boolean {
  if (task.migrated) return false;
  if (view === "cancelled") return Boolean(task.cancelled);
  if (view === "done") return task.completed && !task.cancelled;
  if (task.completed || task.cancelled) return false;
  if (view === "all") return true;
  if (view === "waiting") return isWaitingTask(task);
  if (view === "review") return missedPlan(task, today);
  if (view === "overdue") return deadlineOverdue(task, today);
  if (view === "today") return task.scheduled === today || task.due === today;
  if (view === "upcoming") return Boolean((task.scheduled && task.scheduled > today) || (task.due && task.due > today));
  return task.scope !== "meeting-draft"
    && !isWaitingTask(task)
    && !missedPlan(task, today)
    && !deadlineOverdue(task, today)
    && (!task.start || task.start <= today)
    && task.scheduled !== today
    && task.due !== today
    && !task.scheduled
    && !/(?:^|\s)#(?:someday|以后|暂缓)(?=\s|$)/iu.test(task.text);
}

export function searchTask(task: TaskRecord, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase("zh-CN");
  return !needle || `${task.text} ${taskTitle(task)} ${task.sourceName} ${task.path} ${task.heading ?? ""}`
    .toLocaleLowerCase("zh-CN").includes(needle);
}

export function groupTasks(tasks: readonly TaskRecord[], grouping: TaskGrouping): TaskGroup[] {
  if (grouping === "none") return [{ key: "all", title: "任务", path: "", tasks: [...tasks] }];
  const sources = new Map<string, TaskRecord[]>();
  for (const task of tasks) {
    const key = task.path;
    const rows = sources.get(key) ?? [];
    rows.push(task);
    sources.set(key, rows);
  }

  const groups: TaskGroup[] = [];
  for (const [path, rows] of sources) {
    const sourceName = rows[0]?.sourceName ?? path;
    if (grouping === "project") {
      groups.push({ key: path, title: sourceName, path, tasks: rows });
      continue;
    }
    const headings = new Map<string, TaskRecord[]>();
    for (const task of rows) {
      const title = task.heading || "其他任务";
      const items = headings.get(title) ?? [];
      items.push(task);
      headings.set(title, items);
    }
    for (const [heading, items] of headings) {
      groups.push({ key: `${path}#${heading}`, title: `${sourceName} · ${heading}`, path, tasks: items });
    }
  }
  return groups;
}

export function taskAgendaDate(task: TaskRecord, today: string): string {
  const future = [task.scheduled, task.due].filter((date): date is string => Boolean(date && date > today));
  return future.sort()[0] ?? task.scheduled ?? task.due ?? "";
}

export function compareTaskRows(left: TaskRecord, right: TaskRecord, today: string): number {
  const rank = { highest: 0, high: 1, normal: 2, low: 3, lowest: 4 };
  return (taskAgendaDate(left, today) || "9999-12-31").localeCompare(taskAgendaDate(right, today) || "9999-12-31")
    || rank[left.priority ?? "normal"] - rank[right.priority ?? "normal"]
    || left.path.localeCompare(right.path, "zh-CN") || left.line - right.line;
}

export function quickPlanDate(choice: "today" | "tomorrow" | "week", today: string): string {
  return choice === "today" ? today : dateAfter(today, choice === "tomorrow" ? 1 : 7);
}
