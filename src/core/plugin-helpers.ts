import { normalizePath } from "obsidian";
import type { EntityRecord } from "./types";
import { setFrontmatterFields } from "../domain/frontmatter-writer";
import { normalizeVaultPath } from "../services";
import { DEFAULT_SETTINGS, type QuietWorkbenchSettings } from "../settings";
import type { CreateEntityInput, EntitySummary } from "../ui/controller";

/** Only known settings keys are taken from data.json; obsolete keys are dropped on the next save. */
export function knownSettings(data: Record<string, unknown> | null): Partial<QuietWorkbenchSettings> {
  if (!data) return {};
  const source: Record<string, unknown> = { ...data };
  const known: Record<string, unknown> = {};
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (Object.prototype.hasOwnProperty.call(source, key)) known[key] = source[key];
  }
  return known;
}

export function entitySummary(entity: EntityRecord): EntitySummary {
  return {
    kind: entity.kind,
    name: entity.name,
    path: entity.path,
    aliases: entity.aliases,
    status: entity.kind === "knowledge"
      ? fieldString(entity.fields, ["triage_status", "status"])
      : fieldString(entity.fields, ["status", "project_status", "relationship_status"]),
    related: fieldString(entity.fields, ["project", "projects", "client", "customer", "organization"]),
    detail: fieldString(entity.fields, ["next_action", "main_requirement", "topic", "profile_summary"]),
    due: fieldString(entity.fields, ["due", "target_date", "followup_date", "meeting_date"]),
    startTime: fieldString(entity.fields, ["startTime", "start_time"]),
    endTime: fieldString(entity.fields, ["endTime", "end_time"]),
    phase: fieldString(entity.fields, ["phase", "project_phase"]),
    projectType: fieldString(entity.fields, ["project_type"]),
    client: fieldString(entity.fields, ["client", "customer", "organization"]),
    project: fieldString(entity.fields, ["project", "projects"]),
    organizationType: fieldString(entity.fields, ["organization_type", "company_type"]),
    businessDomains: fieldString(entity.fields, ["business_domains", "business_type"]),
    relationshipStatus: fieldString(entity.fields, ["relationship_status", "stage", "status"]),
    followupDate: fieldString(entity.fields, ["followup_date", "next_followup"]),
    owner: fieldString(entity.fields, ["owner", "project_owner"]),
    businessType: fieldString(entity.fields, ["business_type", "business_domain"]),
    nextAction: fieldString(entity.fields, ["next_action"]),
    waitingOn: fieldString(entity.fields, ["waiting_on", "waiting_for", "waiting_review"]),
    reviewStatus: fieldString(entity.fields, ["review_status"]),
    reviewDue: fieldString(entity.fields, ["review_due"]),
    reviewNote: fieldString(entity.fields, ["review_note"]),
    reviewTrigger: fieldString(entity.fields, ["review_trigger"]),
    externalUid: fieldString(entity.fields, ["external_uid", "calendar_uid", "uid"]),
    updatedAt: entity.mtime
  };
}

export function fieldString(fields: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = fields[key];
    if (Array.isArray(value) && value.length) {
      const text = value.map(safeScalarString).filter(Boolean).join("、");
      if (text) return text;
    }
    const text = safeScalarString(value);
    if (text) return text;
  }
  return undefined;
}

function safeScalarString(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return `${value}`;
  return "";
}

export function entityReferences(candidate: EntityRecord, active: EntityRecord | undefined, activePath: string): boolean {
  const haystack = JSON.stringify(candidate.fields).toLowerCase();
  const pathName = activePath.split("/").pop()?.replace(/\.md$/i, "").toLowerCase() ?? "";
  const activeName = active?.name.toLowerCase() ?? pathName;
  return Boolean(activeName && (haystack.includes(activeName) || haystack.includes(activePath.toLowerCase())));
}

export function isClosedStatus(status?: string): boolean {
  return ["closed", "done", "completed", "archived", "cancelled", "canceled", "归档", "停止", "完成", "已完成", "已关闭", "已归档", "取消", "已取消", "作废"].includes((status ?? "").trim().toLowerCase());
}

export function sanitizeTitle(value: string): string {
  const title = value.trim().replace(/[\\/:*?"<>|]/g, "-").replace(/\s{2,}/g, " ");
  if (!title || title === "." || title === "..") throw new Error("名称不能为空。");
  return title;
}

export function parseDate(value?: string): Date | undefined {
  if (!value) return undefined;
  const date = new Date(`${value}T12:00:00`);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function localDateKey(value: number | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function applyEntityContext(content: string, input: CreateEntityInput): string {
  let result = content;
  if (input.kind === "project" && input.projectType) result = setFrontmatterField(result, "project_type", input.projectType);
  if (input.relatedClient) result = setFrontmatterField(result, "client", toWikiLink(input.relatedClient));
  if (input.relatedProject) result = setFrontmatterField(result, "project", toWikiLink(input.relatedProject));
  if (input.date) {
    result = setFrontmatterField(result, "date", input.date);
    result = setFrontmatterField(result, "meeting_date", input.date);
    result = result.replaceAll("{{date}}", input.date).replaceAll("{{ date }}", input.date);
  }
  if (input.startTime) result = setFrontmatterField(result, "startTime", input.startTime);
  if (input.endTime) result = setFrontmatterField(result, "endTime", input.endTime);
  if (input.startTime || input.endTime) result = setFrontmatterField(result, "allDay", "false", false);
  else if (input.allDay !== undefined) result = setFrontmatterField(result, "allDay", input.allDay ? "true" : "false", false);
  if (input.location) result = setFrontmatterField(result, "location", input.location);
  if (input.description) result = setFrontmatterField(result, "description", input.description);
  if (input.calendarName) result = setFrontmatterField(result, "calendar", input.calendarName);
  if (input.externalUid) result = setFrontmatterField(result, "external_uid", input.externalUid);
  return result;
}

export function toWikiLink(path: string): string {
  const target = normalizeVaultPath(path).replace(/\.md$/iu, "");
  return `[[${target}]]`;
}

export function setFrontmatterField(content: string, key: string, value: string, encode = true): string {
  return setFrontmatterFields(content, { [key]: encode ? value : { raw: value } }, {
    missing: { error: "目标模板或知识笔记缺少 YAML frontmatter。" }
  });
}

export function sceneName(sceneId: string): string {
  return { workbench: "工作台", today: "今日执行", projects: "项目管理", knowledge: "知识整理" }[sceneId] ?? sceneId;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function scheduleReadRange(): { start: Date; end: Date } {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - 6, 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 13, 0, 23, 59, 59, 999);
  return { start, end };
}

export function comparableVaultPath(path: string): string {
  return normalizeVaultPath(normalizePath(path)).normalize("NFC").toLowerCase();
}

export function normalizeTemplatePaths(
  templates: QuietWorkbenchSettings["templates"]
): QuietWorkbenchSettings["templates"] {
  return Object.fromEntries(
    Object.entries(templates).map(([kind, path]) => [kind, normalizePath(path.trim())])
  ) as QuietWorkbenchSettings["templates"];
}
