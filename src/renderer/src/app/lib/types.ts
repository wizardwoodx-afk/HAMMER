/* ============================================================================
   SELFIMPULSE — Shared type contracts
   Every module in the foundry speaks this language. Treat it as law.
   ========================================================================= */

/* ——— Themes ———
   Sixteen surfaces, one design law: Graphite and Paper are the canonical
   pair; the collectors' editions (obsidian, sepia, ember, evergreen,
   noir-rose, porcelain) re-glaze the same geometry; the four rarities
   (oxblood, kyoto, glacier, gilt) go further afield — the wine cellar,
   hanami at dusk, the nordic morning, the vault; and the four curiosities
   (abyssal, mimosa, midnight-orchard, dragonfruit) go further still — the
   sea floor, the champagne salon, the orchard at midnight, the juice bar. */

export type ThemeId =
  | "graphite"
  | "paper"
  | "amoled"
  | "signature"
  | "lagoon"
  | "dune"
  | "black-satin"
  | "riptide"
  | "blue-crossing"
  | "venom"
  | "ultra-silk"
  | "rose-flare"
  | "pearl"
  | "light-river";

export interface ThemeInfo {
  id: ThemeId;
  name: string;
  label: string;
  description: string;
  /** Preview swatches — exact-ish hex for the switcher UI */
  swatches: {
    bg: string;
    surface: string;
    accent: string;
    fg: string;
  };
  /** true for light themes (affects .dark class sync + imagery) */
  light: boolean;
}

/* ——— Agents ——— */

export type AgentStatus =
  | "idle"
  | "thinking"
  | "running"
  | "blocked"
  | "error"
  | "offline";

export interface AgentStats {
  tasksCompleted: number;
  successRate: number; // 0–1
  tokens: number;
  avgLatencyMs: number;
}

export interface Agent {
  id: string;
  codename: string;
  name: string;
  role: string;
  model: string;
  status: AgentStatus;
  tagline: string;
  capabilities: string[];
  stats: AgentStats;
  /** deterministic pick for placeholder visuals */
  glyph: string;
}

/* ——— Tools ——— */

export type ToolName =
  | "file.read"
  | "file.write"
  | "code.edit"
  | "terminal.exec"
  | "web.search"
  | "browser"
  | "memory.store"
  | "think"
  | "subagents.dispatch"
  | "ask.question"
  | "todo.write"
  | "upload.read";

export type ToolStatus = "pending" | "running" | "done" | "error";

export interface ToolCall {
  id: string;
  tool: ToolName;
  title: string;
  /** compact input summary, e.g. command or path */
  input: string;
  /** full output text (terminal, search results, diff…) */
  output?: string;
  status: ToolStatus;
  durationMs?: number;
  startedAt: number;
}

/* ——— Conversation ——— */

export type MessageKind = "text" | "thinking" | "tool" | "note" | "system";

export type MessageRole = "user" | "agent" | "system";

export interface AgentNote {
  id: string;
  text: string;
  at: number;
}

export interface MessageUsage {
  tokens: number;
  latencyMs: number;
  model: string;
}

export interface Message {
  id: string;
  role: MessageRole;
  agentId?: string;
  kind: MessageKind;
  content: string;
  /** streamed chain-of-thought for agent messages */
  thinking?: string;
  /** tool invocations attached to an agent turn */
  tools?: ToolCall[];
  /** short progress notes streamed while the agent works */
  notes?: AgentNote[];
  streaming?: boolean;
  createdAt: number;
  usage?: MessageUsage;
}

/* ——— SSE stream protocol (/api/chat) ——— */

export type ChatStreamEvent =
  | { type: "note"; text: string }
  | { type: "thinking_start" }
  | { type: "thinking_delta"; text: string }
  | { type: "thinking_end" }
  | {
      type: "tool_start";
      id: string;
      tool: ToolName;
      title: string;
      input: string;
    }
  | {
      type: "tool_end";
      id: string;
      status: "done" | "error";
      output: string;
      durationMs: number;
    }
  | { type: "delta"; text: string }
  | {
      type: "done";
      usage: { tokens: number; latencyMs: number; model: string };
    }
  | { type: "error"; message: string };

/* ——— Artifacts (workspace files) ——— */

export interface ArtifactFile {
  path: string;
  language: string;
  content: string;
  status: "stable" | "modified" | "new";
}

/* ——— Activity timeline ——— */

export type TimelineKind =
  | "plan"
  | "tool"
  | "milestone"
  | "note"
  | "error";

export type TimelineStatus = "pending" | "running" | "done" | "error";

export interface TimelineEvent {
  id: string;
  ts: number;
  kind: TimelineKind;
  title: string;
  detail?: string;
  agentId?: string;
  status: TimelineStatus;
}

/* ——— System telemetry (status bar) ——— */

export interface SystemStatus {
  version: string;
  uptimeSec: number;
  coreTemp: number; // °C, theatrical
  memoryUsed: number; // 0–1
  contextUsed: number; // 0–1
  tokensPerSec: number;
  latencyMs: number;
  queueDepth: number;
}
