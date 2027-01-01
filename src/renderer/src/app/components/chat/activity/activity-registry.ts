/* ============================================================================
   SELFIMPULSE — CHAT ACTIVITY · activity registry
   ----------------------------------------------------------------------------
   The semantic mapping layer: the ActivityKind vocabulary, per-kind metadata
   (label, verb, glyph component), and the resolvers that turn a ToolName —
   or free-form progress note text — into one of the twelve activity kinds.
   Pure data + logic, no React rendering: safe on the server and the client.
   ========================================================================= */

import type { ComponentType } from "react";
import {
  BrowserGlyph,
  CodeEditGlyph,
  ConnectingGlyph,
  FileReadGlyph,
  FileWriteGlyph,
  MemoryGlyph,
  PlanningGlyph,
  QuestionGlyph,
  SubAgentsGlyph,
  TerminalGlyph,
  ThinkingGlyph,
  UploadGlyph,
  WebSearchGlyph,
  WritingGlyph,
  type GlyphProps,
} from "./activity-glyphs";

/* ——— the vocabulary ——— */

export type ActivityKind =
  | "thinking"
  | "web-search"
  | "file-read"
  | "file-write"
  | "code-edit"
  | "terminal"
  | "memory"
  | "browser"
  | "sub-agents"
  | "planning"
  | "question"
  | "upload"
  | "connecting"
  | "writing";

export interface ActivityMeta {
  /** full status label while the activity is live, e.g. "Searching the web" */
  label: string;
  /** the same activity once it settled, e.g. "Searched the web" */
  pastLabel: string;
  /** short progressive verb, e.g. "searching" — for inline copy */
  verb: string;
  /** the animated glyph component for this kind */
  Glyph: ComponentType<GlyphProps>;
}

export const ACTIVITY_META: Record<ActivityKind, ActivityMeta> = {
  thinking: {
    label: "Thinking",
    pastLabel: "Thought",
    verb: "thinking",
    Glyph: ThinkingGlyph,
  },
  "web-search": {
    label: "Searching the web",
    pastLabel: "Searched the web",
    verb: "searching",
    Glyph: WebSearchGlyph,
  },
  "file-read": {
    label: "Reading files",
    pastLabel: "Read file",
    verb: "reading",
    Glyph: FileReadGlyph,
  },
  "file-write": {
    label: "Editing files",
    pastLabel: "Edited file",
    verb: "writing",
    Glyph: FileWriteGlyph,
  },
  "code-edit": {
    label: "Editing code",
    pastLabel: "Edited code",
    verb: "editing",
    Glyph: CodeEditGlyph,
  },
  terminal: {
    label: "Running command",
    pastLabel: "Ran command",
    verb: "executing",
    Glyph: TerminalGlyph,
  },
  memory: {
    label: "Recalling memory",
    pastLabel: "Recalled memory",
    verb: "recalling",
    Glyph: MemoryGlyph,
  },
  browser: {
    label: "Browsing",
    pastLabel: "Browsed",
    verb: "browsing",
    Glyph: BrowserGlyph,
  },
  "sub-agents": {
    label: "Dispatching sub-agents",
    pastLabel: "Dispatched sub-agents",
    verb: "delegating",
    Glyph: SubAgentsGlyph,
  },
  planning: {
    label: "Planning",
    pastLabel: "Planned",
    verb: "planning",
    Glyph: PlanningGlyph,
  },
  question: {
    label: "Awaiting your answer",
    pastLabel: "Asked you",
    verb: "asking",
    Glyph: QuestionGlyph,
  },
  upload: {
    label: "Reading uploads",
    pastLabel: "Read your uploads",
    verb: "ingesting",
    Glyph: UploadGlyph,
  },
  connecting: {
    label: "Connecting",
    pastLabel: "Connected",
    verb: "connecting",
    Glyph: ConnectingGlyph,
  },
  writing: {
    label: "Writing the answer",
    pastLabel: "Wrote the answer",
    verb: "composing",
    Glyph: WritingGlyph,
  },
};

/* ——— tool name → kind ——— */

/** One key shape for every spelling: `web_search`, `Web Fetch`, `web-fetch`
    all become `web.fetch` before lookup. */
export function normalizeToolName(tool: string): string {
  return tool
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.+|\.+$/g, "");
}

/** exact ToolName keys + the documented aliases (normalized at load) */
const TOOL_KINDS: Record<string, ActivityKind> = {
  "file.read": "file-read",
  "file.write": "file-write",
  "code.edit": "code-edit",
  "terminal.exec": "terminal",
  "web.search": "web-search",
  browser: "browser",
  "memory.store": "memory",
  think: "thinking",
  "subagents.dispatch": "sub-agents",
  subagent: "sub-agents",
  agent: "sub-agents",
  "ask.question": "question",
  question: "question",
  "todo.write": "planning",
  todo: "planning",
  "upload.read": "upload",
  upload: "upload",
  /* the real tool names this app ships (snake_case normalizes onto these) */
  read_file: "file-read",
  read_file_chunk: "file-read",
  list_directory: "file-read",
  outline_symbols: "file-read",
  docs_read: "file-read",
  write_file: "file-write",
  edit_file: "code-edit",
  apply_patch: "code-edit",
  apply_changes: "code-edit",
  apply_code_patch: "code-edit",
  run_command: "terminal",
  shell: "terminal",
  shell_start: "terminal",
  run_tests: "terminal",
  memory_search: "memory",
  memory_recall: "memory",
  remember: "memory",
  subagent_spawn: "sub-agents",
  subagent_call: "sub-agents",
  delegate_to_subagent: "sub-agents",
  ask_user: "question",
  proceeder_browser_search: "web-search",
  proceeder_browser_open: "browser",
  proceeder_browser_act: "browser",
  proceeder_observe: "browser",
  browser_open: "browser",
  browser_search: "web-search",
  browser_extract: "browser",
  browser_screenshot: "browser",
  web_fetch: "web-search",
  web_open: "web-search",
  webfetch: "web-search",
  fetch: "web-search"
};

const NORMALIZED_TOOL_KINDS = new Map(
  Object.entries(TOOL_KINDS).map(([key, kind]) => [normalizeToolName(key), kind]),
);

/** Whether the registry actually knows this tool (rather than the fallback). */
export function isKnownActivity(tool: string): boolean {
  return NORMALIZED_TOOL_KINDS.has(normalizeToolName(tool));
}

/** Maps a ToolName (or alias) to its activity kind; unknown → planning. */
export function resolveActivity(tool: string): ActivityKind {
  return NORMALIZED_TOOL_KINDS.get(normalizeToolName(tool)) ?? "planning";
}

/** A readable name for a tool the registry does not know:
    `mcp__fs__read_file` → "Read file", `custom.thing` → "Custom thing". */
export function humanizeToolName(tool: string): string {
  const bare = tool.split("__").filter(Boolean).pop() ?? tool;
  const words = bare
    .replace(/[._-]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "Tool";
  const [first, ...rest] = words;
  return [first.charAt(0).toUpperCase() + first.slice(1), ...rest].join(" ");
}

/* ——— progress note → kind ——— */

/** keyword rules on lowercase note text; first match wins */
const NOTE_RULES: ReadonlyArray<readonly [RegExp, ActivityKind]> = [
  [/search|research|scout|find sources/, "web-search"],
  /* "Composing the answer now…" is answer-writing, not code-editing —
     this specific rule must outrank the broad /compos/ code-edit match */
  [/compos.*answer|composing the answer/, "writing"],
  [/edit|write|compos|draft/, "code-edit"],
  [/read|scan|inspect|cross-ref/, "file-read"],
  [/run|exec|command|lint|build|deploy/, "terminal"],
  [/agent|delegate|dispatch|swarm|team/, "sub-agents"],
  [/memory|recall|remember|prefer/, "memory"],
  [/plan|decid|strateg/, "planning"],
  [/think|reason|analy/, "thinking"],
];

/** Guesses the activity kind from a free-form progress note; fallback → writing. */
export function resolveNoteActivity(note: string): ActivityKind {
  const text = note.toLowerCase();
  for (const [pattern, kind] of NOTE_RULES) {
    if (pattern.test(text)) return kind;
  }
  return "writing";
}

/** The display label for a kind (delegates to ACTIVITY_META). */
export function activityLabel(kind: ActivityKind): string {
  return ACTIVITY_META[kind].label;
}

/* ——— live / settled phase words for a tool call ——— */

/** Tools that fetch one page rather than search the web: `web_fetch`,
    `fetch`, `open url` … (normalized first, so any spelling works). */
export function isFetchTool(tool: string): boolean {
  const name = normalizeToolName(tool);
  return name.includes("fetch") || /open\.?url/.test(name);
}

/** Kinds that change files on disk — the ones that earn a diff badge. */
export function isEditActivity(kind: ActivityKind): boolean {
  return kind === "file-write" || kind === "code-edit";
}

export interface ActivityPhaseLabels {
  /** what the tool is doing right now, e.g. "Searching the web" */
  live: string;
  /** what it did once settled, e.g. "Searched the web" */
  past: string;
}

/** The live and settled words for one tool call. A fetch is its own phase
    ("Fetching the page"), a known tool speaks through ACTIVITY_META, and an
    unknown one is named honestly instead of being called planning. */
export function activityPhaseLabels(tool: string): ActivityPhaseLabels {
  if (!isKnownActivity(tool)) {
    const name = humanizeToolName(tool);
    return { live: name, past: name };
  }
  if (isFetchTool(tool)) {
    return { live: "Fetching the page", past: "Fetched the page" };
  }
  const meta = ACTIVITY_META[resolveActivity(tool)];
  return { live: meta.label, past: meta.pastLabel };
}
