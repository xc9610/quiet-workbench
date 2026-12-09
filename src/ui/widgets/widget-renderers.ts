import type { Component } from "svelte";
import type { LayoutItem } from "../../core/types";
import TaskListWidget from "./TaskListWidget.svelte";
import MemoWidget from "./MemoWidget.svelte";
import ScheduleWidget from "./ScheduleWidget.svelte";
import ProjectSummaryWidget from "./ProjectSummaryWidget.svelte";
import RecentNotesWidget from "./RecentNotesWidget.svelte";
import HeatmapWidget from "./HeatmapWidget.svelte";
import {
  heatmapProps,
  memoProps,
  recentNotesProps,
  scheduleProps,
  summaryProps,
  taskListProps,
  widgetRenderKind,
  type WidgetRenderContext,
  type WidgetRenderKind
} from "./widget-props";

const WIDGET_COMPONENTS = {
  "task-list": TaskListWidget,
  memo: MemoWidget,
  schedule: ScheduleWidget,
  "project-summary": ProjectSummaryWidget,
  "recent-notes": RecentNotesWidget,
  heatmap: HeatmapWidget
} as const;

/** One lookup for every migrated widget: the host no longer branches per id. */
export function resolveWidgetRender(item: LayoutItem, ctx: WidgetRenderContext) {
  const kind: WidgetRenderKind | undefined = widgetRenderKind(item, ctx.source, ctx.variant);
  if (!kind) return undefined;
  const props = kind === "task-list" ? taskListProps(ctx)
    : kind === "memo" ? memoProps(ctx)
      : kind === "schedule" ? scheduleProps(ctx)
        : kind === "recent-notes" ? recentNotesProps(ctx)
          : kind === "heatmap" ? heatmapProps(ctx)
            : summaryProps(ctx);
  // kind, component and props always match; widen them so the host can spread props generically.
  return {
    kind,
    component: WIDGET_COMPONENTS[kind] as unknown as Component<Record<string, unknown>>,
    props: props as Record<string, unknown>
  };
}
