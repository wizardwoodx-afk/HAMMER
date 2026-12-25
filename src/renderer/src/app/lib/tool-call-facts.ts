/* ============================================================================
   SESSION MODULE — tool call facts
   ----------------------------------------------------------------------------
   The readable facts one tool row shows, kept pure so they are testable
   without a DOM:
     - the argument summary: a real one-liner derived from the call's own
       arguments (a sub-agent spawn reads "scout: scan the workspace", a crew
       spawn counts its tasks), never a bare "{}" for arguments that exist;
     - the step counter: "02/05" only when there is more than one call to
       count (a lone "01/01" is noise);
     - the duration: the measured span, and nothing at all when the record
       carries none (a hardcoded 0 read as "took no time" for a 22s call).
   ========================================================================= */

/** Text that carries nothing a person can read: "", "{}", "[]", "null", "undefined". */
export function isMeaninglessSummary(text: string | null | undefined): boolean {
  const trimmed = (text ?? "").trim();
  return (
    trimmed === "" ||
    trimmed === "{}" ||
    trimmed === "[]" ||
    trimmed === "null" ||
    trimmed === "undefined"
  );
}

/** One-line, whitespace-collapsed, bounded text. */
function oneLine(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** A short readable form of one argument value, or null when it says nothing. */
function describeValue(value: unknown): string | null {
  if (typeof value === "string") {
    return value.trim() ? oneLine(value, 80) : null;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.length > 0
      ? `${value.length} item${value.length === 1 ? "" : "s"}`
      : null;
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>);
    return keys.length > 0 ? `{${keys.slice(0, 3).join(", ")}${keys.length > 3 ? ", …" : ""}}` : null;
  }
  return null;
}

/** Parse a JSON string argument payload; anything else is returned as-is. */
function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The normalized lookup key: `Subagent Spawn`, `subagent-spawn` → `subagent.spawn`. */
function toolKey(tool: string): string {
  return tool
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.+|\.+$/g, "");
}

/** One task inside a crew spawn: its name and its own brief. */
function taskSummary(task: unknown): string | null {
  if (typeof task === "string") return task.trim() ? oneLine(task, 60) : null;
  const record = asRecord(task);
  if (!record) return null;
  const name =
    (typeof record.slotName === "string" && record.slotName) ||
    (typeof record.name === "string" && record.name) ||
    (typeof record.role === "string" && record.role) ||
    "";
  const mandate = asRecord(record.mandate);
  const brief =
    (mandate && typeof mandate.objective === "string" && mandate.objective) ||
    (typeof record.instruction === "string" && record.instruction) ||
    (typeof record.task === "string" && record.task) ||
    (typeof record.objective === "string" && record.objective) ||
    "";
  const text = [name, brief].filter(Boolean).join(": ");
  return text ? oneLine(text, 80) : null;
}

/** The argument summary for a sub-agent tool, from its real arguments. */
function subagentSummary(key: string, record: Record<string, unknown>): string {
  if (key === "subagent.spawn" || key === "delegate.to.subagent" || key === "subagents.dispatch") {
    const tasks = Array.isArray(record.tasks) ? record.tasks : null;
    if (tasks) {
      const named = tasks
        .map(taskSummary)
        .filter((entry): entry is string => entry !== null);
      const head = `${tasks.length} sub-agent${tasks.length === 1 ? "" : "s"}`;
      return named.length > 0 ? `${head} · ${named.slice(0, 3).join(" · ")}` : head;
    }
    const mandate = asRecord(record.mandate);
    const slot =
      (typeof record.slotName === "string" && record.slotName) ||
      (typeof record.role === "string" && record.role) ||
      "";
    const objective =
      mandate && typeof mandate.objective === "string" ? mandate.objective : "";
    const text = [slot, objective].filter(Boolean).join(": ");
    if (text) return oneLine(text);
    if (Array.isArray(record.roles)) {
      return `${record.roles.length} sub-agent${record.roles.length === 1 ? "" : "s"} · ${record.roles.join(", ")}`;
    }
    return "";
  }
  if (key === "subagent.call") {
    const callee = typeof record.calleeId === "string" ? record.calleeId : "";
    const brief = typeof record.brief === "string" ? record.brief : "";
    const text = [callee, brief].filter(Boolean).join(": ");
    return text ? oneLine(text) : "";
  }
  if (key === "subagent.settle") {
    const runId = typeof record.runId === "string" ? record.runId : "";
    const status = typeof record.status === "string" ? record.status : "";
    const text = [runId, status].filter(Boolean).join(" → ");
    return text ? oneLine(text) : "";
  }
  if (key === "subagent.answer") {
    const callId = typeof record.callId === "string" ? record.callId : "";
    return callId ? `answer ${callId}` : "";
  }
  return "";
}

/**
 * A meaningful one-line summary of a tool call's arguments.
 * Returns "" when the arguments genuinely carry nothing readable — the
 * caller then shows no summary rather than a bare "{}".
 */
export function summarizeToolArgs(tool: string, args: unknown): string {
  const key = toolKey(tool);
  const record = asRecord(args);
  if (!record) {
    if (typeof args === "string") {
      return isMeaninglessSummary(args) ? "" : oneLine(args);
    }
    if (typeof args === "number" || typeof args === "boolean") return String(args);
    return "";
  }
  const subagent = subagentSummary(key, record);
  if (subagent) return subagent;
  const parts: string[] = [];
  for (const [name, value] of Object.entries(record)) {
    const described = describeValue(value);
    if (described) parts.push(`${name}: ${described}`);
    if (parts.length === 3) break;
  }
  return parts.join(" · ");
}

/**
 * The input a tool row shows: the first meaningful candidate, or "".
 * `{}` from a snapshot never hides a real summary carried elsewhere.
 */
export function toolCallInput(
  ...candidates: Array<string | null | undefined>
): string {
  for (const candidate of candidates) {
    if (!isMeaninglessSummary(candidate)) return (candidate as string).trim();
  }
  return "";
}

/** "02/05" when a turn really has several calls; "" for a lone call. */
export function formatToolCounter(index?: number, total?: number): string {
  if (typeof index !== "number" || !Number.isFinite(index) || index <= 0) return "";
  const count = typeof total === "number" && total >= index ? total : index;
  if (count <= 1) return "";
  return `${String(index).padStart(2, "0")}/${String(count).padStart(2, "0")}`;
}

/** The measured span as text; "" when none was recorded (never "0ms"). */
export function formatToolDuration(ms?: number | null): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "";
  if (ms >= 60_000) return `${Math.round(ms / 60_000)}m`;
  if (ms >= 1_000) return `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)}s`;
  return `${Math.round(ms)}ms`;
}

/** The real span between two stamps, or undefined when either is missing/unreadable. */
export function durationFromStamps(
  startedAt?: string | null,
  endedAt?: string | null,
): number | undefined {
  if (!startedAt || !endedAt) return undefined;
  const start = Date.parse(startedAt);
  const end = Date.parse(endedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return undefined;
  return end - start;
}
