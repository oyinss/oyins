import { use } from "react";
import {
  Circle,
  CircleCheck,
  CircleStop,
  CircleX,
  Loader,
  Search,
  Pencil,
  Clock,
} from "lucide-react";
import { useMessages } from "gt-react";
import * as DateTime from "effect/DateTime";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { tickTextContent } from "~/lib/tickTextContent";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import {
  TimelineRowCtx,
  TimelineRowActivityCtx,
  type TimelineWorkEntry,
} from "./timelineRowContext";
import { formatWorkingTimerNow } from "./TimelineWorkGroupRows.logic";
import "./agentActivity.css";

export function useActivity(entry: TimelineWorkEntry, failed: boolean) {
  const { isWorking, latestRunId } = use(TimelineRowActivityCtx);
  const { pendingApprovals } = use(TimelineRowCtx);
  const item = entry.projectedItem?.item;
  if (
    !item ||
    ![
      "command_execution",
      "file_change",
      "file_search",
      "web_search",
      "dynamic_tool",
      "todo_list",
      "reasoning",
    ].includes(item.type)
  )
    return null;
  const status = entry.toolLifecycleStatus;
  if (failed || status === "failed") return "failed";
  if (status === "stopped" || status === "declined") return "stopped";
  if (status === "completed") return "done";
  if (status !== "inProgress" || !isWorking || entry.runId !== latestRunId) return null;
  if (pendingApprovals.size || item.status === "waiting") return "waiting";
  if (item.status === "pending") return "pending";
  if (item.type === "dynamic_tool" && item.toolName) {
    if (/^(read|read_file|grep|glob|search|list_directory)$/i.test(item.toolName)) return "read";
    if (/^(edit|write|apply_patch|edit_file|write_file)$/i.test(item.toolName)) return "edit";
  }
  if (item.type === "file_change") return "edit";
  if (
    item.type === "file_search" ||
    item.type === "web_search" ||
    (item.type === "command_execution" && /^\s*(cat|rg|ls|find|grep|head|tail)\s/.test(item.input))
  )
    return "read";
  return "running";
}
type State = NonNullable<ReturnType<typeof useActivity>>;
const icons = {
  running: Loader,
  done: CircleCheck,
  failed: CircleX,
  stopped: CircleStop,
  waiting: Clock,
  pending: Circle,
  read: Search,
  edit: Pencil,
};
export function ActivityIcon({ state }: { state: State }) {
  const Icon = icons[state];
  return (
    <span
      aria-hidden
      data-oy-activity=""
      data-state={state}
      ref={
        ["running", "waiting", "edit", "read"].includes(state) ? observeVisibleAnimation : undefined
      }
    >
      {state !== "done" && <Icon className="size-4" />}
      <CircleCheck className="absolute inset-0 size-4" data-check="" />
    </span>
  );
}

export function ActivityTime({ entry, state }: { entry: TimelineWorkEntry; state: State | null }) {
  const m = useMessages();
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  const item = entry.projectedItem?.item;
  if (!state || !item?.startedAt || item.type !== "command_execution") return null;
  const start = DateTime.formatIso(item.startedAt);
  const end = item.completedAt;
  if (!end && state !== "running" && state !== "read") return null;
  return (
    <span
      data-oy-duration=""
      className="shrink-0 text-right text-xs tabular-nums text-muted-foreground"
      ref={tickTextContent(
        () =>
          end
            ? formatDuration(DateTime.toEpochMillis(end) - Date.parse(start), m)
            : formatWorkingTimerNow(start, activeThreadEnvironmentId, m),
        !end,
      )}
    />
  );
}

export function ActivityTrack({ entry, state }: { entry: TimelineWorkEntry; state: State | null }) {
  const item = entry.projectedItem?.item;
  if (
    !item ||
    item.type === "reasoning" ||
    !(state === "running" || state === "edit" || state === "read")
  )
    return null;
  const steps = item.type === "todo_list" ? item.steps : undefined;
  const progress =
    item.type === "dynamic_tool"
      ? typeof item.output === "string"
        ? item.output.slice(-256)
        : undefined
      : item.type === "command_execution"
        ? item.output?.slice(-256)
        : undefined;
  const match = progress
    ?.trim()
    .match(/(?:^|\n)(?:tests?:?\s*)?(\d+)\s*\/\s*(\d+)\s*(?:tests?(?: passed| completed)?)$/i);
  const count = Number(match?.[1]),
    total = Number(match?.[2]);
  const fraction = steps?.length
    ? steps.filter((step) => step.status === "completed").length / steps.length
    : total > 0 && count <= total
      ? count / total
      : undefined;
  return (
    <>
      {match && fraction !== undefined && (
        <span className="text-xs tabular-nums text-muted-foreground">
          {count}/{total}
        </span>
      )}
      <span aria-hidden data-oy-track="" ref={observeVisibleAnimation}>
        <span
          data-oy-sweep={fraction === undefined ? "" : undefined}
          style={fraction === undefined ? undefined : { transform: "scaleX(" + fraction + ")" }}
        />
      </span>
    </>
  );
}
