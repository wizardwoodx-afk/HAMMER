"use client";

import { firstSentence, peopleFirst } from "@/components/os/composer/mention-words";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { formatBytes } from "@/lib/format-bytes";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { toast } from "@/lib/orbit-toast";
import {
  ArrowUp,
  Bot,
  Check,
  CornerDownLeft,
  File,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  BookOpen,
  MessageSquare,
  Pencil,
  Reply,
  Square,
  Trash2,
  X,
} from '@/components/ui/icons';
import type { LucideIcon } from '@/components/ui/icons';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { useAgentRoster, useSessionAgent } from "./local-agent";
import { useBootData } from "@/lib/stores/os-boot-store";
import { useWindowStore } from "@/lib/stores/window-store";
import {
  useSelfImpulse,
  OS_EVENTS,
  type ComposerPermission,
  type SettingsTab,
} from "@/lib/stores/os-store";
import {
  DUR_BASE,
  DUR_FAST,
  EASE_SMOOTH,
  SPRING_BOUNCY,
  SPRING_SNAPPY,
  SPRING_SOFT,
} from "@/components/transitions";
import { cn } from "@/lib/utils";
import { TargetModeStrip } from "./target-card";
import { QueuedPromptDock } from "./queued-prompt-dock";
import { isQueueChord, mergeTakenPrompt } from "./queued-prompts";
import { useInterruptArm } from "./use-interrupt-arm";
import { usePromptQueue } from "./use-prompt-queue";
import { findTriggerToken, replaceTriggerToken, slashQueryMatches } from "@shared/composerTokens";
import { modeCapabilities } from "@shared/modes";
import { useAttachmentStaging } from "@/lib/use-attachment-staging";
import { launchMessage } from "@/lib/motion/send-flight";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";
import { replyQuoteBlock, useSessionReplyStore } from "@/lib/stores/session-reply-store";
import type {
  AttachmentRef,
  PermissionMode as SharedPermissionMode,
  SkillSummary,
  TaskMode,
} from "@shared/types";
import type { ModuleId, OsModel } from "@/lib/types/selfimpulse";
import { KeySpinner, ModesMenu, persistDefaultModel, usePendingVisible } from "../home/composer-controls";
import { COMMAND_GROUPS, groupOfCommand, inPlainWords } from "../../composer/command-words";
import { chooseFiles, chooseWorkFolder, HowItWorks } from "../../composer/how-it-works";
import { PickMenu, type Pick } from "../../composer/pick-menu";

/* ============================================================================
   SESSION MODULE — the composer
   ----------------------------------------------------------------------------
   The tasking surface at the bottom of a session: an auto-growing field in
   a calm monolith whose only focus feedback is a single hairline step and the
   mirror seam along the top curve. The agent key switches the responder
   mid-thread and hands the caret straight back; the model key shows the
   task's real route and writes it too; the permission law sits behind one
   compact key (ask · auto · read-only). The attach clip stages real files as
   chips above the field. The send button is a plain solid disc — quiet,
   honest, always the same button: the plain arrow at rest, widening into an
   "↑ Steer" key while the agent streams (a compact stop square beside it
   keeps the pointer interrupt), so the key's meaning never hides.
   Ctrl/Cmd+Enter while busy holds the draft
   in the queue dock above the field instead (visible, cancelable, editable),
   and the queue sends one prompt per settled turn.
   Enter sends · Shift+Enter breaks a line · Esc twice interrupts the stream
   (the first press arms it, the second confirms and can take the queued prompt
   back into the field) — the promise the Stop button makes is enforced
   globally, so it holds even when the caret is not in the field (but never
   inside an open dialog or menu).
   ========================================================================= */

/* ============================================================================
   ATTACHMENTS — files picked from disk, staged as file chips
   ========================================================================= */

/** the UI's permission vocabulary mapped onto the backend's task law */
const BACKEND_PERMISSION: Record<ComposerPermission, SharedPermissionMode> = {
  ask: "manual",
  auto: "auto",
  read: "plan",
  full: "skip",
};


/** the glyph a chip wears, read off the file's extension */
function fileGlyph(name: string): LucideIcon {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico"].includes(ext)) {
    return ImageIcon;
  }
  if (["csv", "xlsx", "xls", "tsv", "numbers"].includes(ext)) return FileSpreadsheet;
  if (
    [
      "ts", "tsx", "js", "jsx", "json", "py", "rs", "go", "css", "scss",
      "html", "yml", "yaml", "toml", "sh", "sql", "rb", "java", "c", "cpp",
      "h", "swift", "kt", "php",
    ].includes(ext)
  ) {
    return FileCode2;
  }
  if (["pdf", "txt", "md", "mdx", "doc", "docx", "rtf", "log"].includes(ext)) {
    return FileText;
  }
  return File;
}

/* ============================================================================
   SLASH COMMANDS — the vocabulary a leading "/" whispers back
   ========================================================================= */

/** the command set the field offers once the first glyph is a slash; the
    blurb rides the hint as its second, quieter voice. Entries may carry a
    MODE switch, a module/settings jump, or the new-session action — those
    run immediately instead of being sent as prompt text. */
type SlashCommand = {
  cmd: string;
  blurb: string;
  mode?: TaskMode | "toggle";
  module?: ModuleId;
  settingsTab?: SettingsTab;
  fresh?: boolean;
  /** Capabilities the current mode must carry for the row to be offered. */
  requires?: readonly ("handsOff" | "shell" | "workspace" | "browser" | "coding")[];
  /** Prompt text written in place of the token (instead of the bare command). */
  insert?: string;
  /** A real keyboard shortcut, shown right-aligned on the row. */
  shortcut?: string;
  /** A host action the composer runs itself instead of inserting text. */
  action?: "open-search" | "export" | "compact" | "plan" | "undo";
};

const SLASH_COMMANDS: SlashCommand[] = [
  { cmd: "/init", blurb: "guided AGENTS.md setup — draft shown for approval first", insert: "Guided AGENTS.md setup: read this repo's structure and conventions first (list_files, search_files, read_file), draft AGENTS.md with build/test commands, architecture and house rules, and show me the draft for approval before writing anything — " },
  { cmd: "/review", blurb: "review changes [commit|branch|pr], defaults to uncommitted", requires: ["shell"], insert: "Review uncommitted changes and report findings: " },
  { cmd: "/goal", blurb: "create a goal, then keep working until its definition of done is met [pause|resume|clear]", requires: ["handsOff"], insert: "/goal " },
  { cmd: "/hands-off", blurb: "run unattended until done — prep protocol attached on send", requires: ["handsOff"], insert: "/hands-off " },
  { cmd: "/target", blurb: "state the outcome — research, build and verify until it is met", requires: ["handsOff"], insert: "/target " },
  { cmd: "/automation", blurb: "open Automations (Settings › Triggers)", requires: ["workspace"], module: "settings", settingsTab: "triggers" },
  { cmd: "/rename", blurb: "rename this session — /rename <name>", insert: "/rename " },
  { cmd: "/new", blurb: "new session", fresh: true },
  { cmd: "/undo", blurb: "undo the last message (loads it for editing)", action: "undo" },
  { cmd: "/compact", blurb: "Summarize the session to reduce context size", action: "compact" },
  { cmd: "/fork", blurb: "continue the work from a fork point — agent-planned", insert: "Fork this session and continue the work there — " },
  { cmd: "/export", blurb: "Export the full session transcript as JSON", action: "export" },
  { cmd: "/open", blurb: "Search files, commands, and sessions", shortcut: "Ctrl+K", action: "open-search" },
  { cmd: "/plan", blurb: "plan first — read-only permission", action: "plan", insert: "/plan " },
  { cmd: "/search", blurb: "scout the web", insert: "Search the web (web_search, with sources) for: " },
  { cmd: "/file", blurb: "open a workspace file in the explorer", insert: "/file " },
  { cmd: "/crew", blurb: "dispatch sub-agents", insert: "Dispatch sub-agents (delegate_to_subagent) to: " },
  { cmd: "/ask", blurb: "ask me anything", insert: "/ask " },
  { cmd: "/think", blurb: "reason, research, write", mode: "chat" },
  { cmd: "/work", blurb: "files, shell, browser", mode: "cowork" },
  { cmd: "/cowork", blurb: "files, shell, browser", mode: "cowork" },
  { cmd: "/mode", blurb: "choose the Engine (PersonalSpace or WorkSpace)", mode: "toggle" },
  { cmd: "/skills", blurb: "open Skills", module: "settings", settingsTab: "skills" },
  { cmd: "/models", blurb: "open Models", module: "settings", settingsTab: "models" },
  { cmd: "/profile", blurb: "your profile", module: "profile" },
];

/* ============================================================================
   GOAL + HANDS-OFF SEND REWRITES — run at submit, before the draft leaves
   ----------------------------------------------------------------------------
   The runtime opens a hands-off run by parsing the sent text itself
   (`parseHandsOffDirective` in src/main/agent/handsOff.ts: /^\/hands-off/
   anchored at the start of the trimmed message; the first line after the
   command is the objective and every later line becomes a checkpoint
   criterion). So the prep protocol must ride AFTER the one-line
   "/hands-off <task>" first line as a single line, so it lands as one
   parsed line instead of shifting the person's own checkpoint lines,
   and never before the command. `/goal <objective>` additionally creates
   a goal-graph record through the bridge before its hands-off send.
   ========================================================================= */

const COMMANDS = inPlainWords(SLASH_COMMANDS);

/** marker that keeps the protocol to exactly one attachment per send */
const HANDS_OFF_PROTOCOL_MARKER = "Hands-off prep protocol:";
/** ≤120 words, one line; tools named are the real agent tools (web_search,
    list_skills/read_skill, list_files/search_files/read_file, run_command) */
const HANDS_OFF_PROTOCOL = `${HANDS_OFF_PROTOCOL_MARKER} 1) Research first — web_search current docs and patterns for this stack. 2) Select skills — list_skills, then read_skill anything relevant and follow it. 3) Read existing code (list_files, search_files, read_file) before writing. 4) Build step by step. 5) Verify with run_command checks/tests and report evidence. 6) Keep going until the definition of done is met — the hands-off loop continues you; if no checkpoints exist, propose HANDS_OFF_CRITERIA: and mark only verified checkpoints HANDS_OFF_MET:.`;

function withHandsOffProtocol(text: string): string {
  const trimmed = text.trim();
  if (!/^\/hands-off\b/i.test(trimmed)) return text;
  /* bare "/hands-off" reopens an existing run; a lone control word is not a task */
  if (/^\/hands-off\s*$/.test(trimmed)) return text;
  if (/^\/hands-off\s+(pause|resume|clear)\s*$/i.test(trimmed)) return text;
  if (trimmed.includes(HANDS_OFF_PROTOCOL_MARKER)) return text;
  const nl = trimmed.indexOf("\n");
  if (nl === -1) return `${trimmed}\n${HANDS_OFF_PROTOCOL}`;
  const firstLine = trimmed.slice(0, nl).trimEnd();
  const rest = trimmed.slice(nl + 1);
  return rest.trim() ? `${firstLine}\n${HANDS_OFF_PROTOCOL}\n${rest}` : `${firstLine}\n${HANDS_OFF_PROTOCOL}`;
}

/* ============================================================================
   TARGET SEND REWRITE — the same shape as hands-off
   ----------------------------------------------------------------------------
   The main process parses the directive back out of the sent text
   (parseTargetDirective in src/main/services/targetMode.ts: /^\/target/
   anchored at the start; the first line is the target and every later line a
   criterion, and any line carrying the protocol marker is dropped from the
   criteria). The prep protocol therefore rides as one line directly under
   "/target <what you want>" and never before the command.
   ========================================================================= */

/** marker that keeps the protocol to exactly one attachment per send */
const TARGET_PROTOCOL_MARKER = "Target prep protocol:";
/** one line, ≤120 words; tools named are the real agent tools
    (web_search, list_files/search_files/read_file, delegate_to_subagent,
    run_command). Keep in sync with renderTargetProtocol() in
    src/main/services/targetMode.ts. */
const TARGET_PROTOCOL = `${TARGET_PROTOCOL_MARKER} 1) Research first — web_search current docs and patterns, and read the existing code (list_files, search_files, read_file) before deciding anything. 2) Dispatch sub-agents (delegate_to_subagent) for research (role research) and code reading (role analyze); they are read-only leaves, so you do the writes yourself. 3) Build it fully, in small verified steps. 4) Verify — delegate_to_subagent (role verify) plus run_command checks/tests — and fix what fails. 5) Keep going until the target is met, then answer with TARGET_DONE: <evidence>; if it cannot be met, say TARGET_FAILED: <reason>. Never claim a stage you did not reach.`;

function withTargetProtocol(text: string): string {
  const trimmed = text.trim();
  if (!/^\/target\b/i.test(trimmed)) return text;
  /* bare "/target" re-reads the open record; a lone control word is not a task */
  if (/^\/target\s*$/.test(trimmed)) return text;
  if (/^\/target\s+(pause|resume|clear)\s*$/i.test(trimmed)) return text;
  if (trimmed.includes(TARGET_PROTOCOL_MARKER)) return text;
  const nl = trimmed.indexOf("\n");
  if (nl === -1) return `${trimmed}\n${TARGET_PROTOCOL}`;
  const firstLine = trimmed.slice(0, nl).trimEnd();
  const rest = trimmed.slice(nl + 1);
  return rest.trim() ? `${firstLine}\n${TARGET_PROTOCOL}\n${rest}` : `${firstLine}\n${TARGET_PROTOCOL}`;
}

type GoalDirective =
  | { kind: "control"; word: string }
  | { kind: "objective"; objective: string; title: string; definitionOfDone?: string };

/** "/goal pause|resume|clear" (lone word) is the hands-off control text;
    any other "/goal <objective>" creates a goal record (title = first line,
    definitionOfDone = the lines after it). */
function goalDirective(text: string): GoalDirective | null {
  const trimmed = text.trim();
  const control = /^\/goal\s+(pause|resume|clear)\s*$/i.exec(trimmed);
  if (control) return { kind: "control", word: control[1]!.toLowerCase() };
  const match = /^\/goal\s+([\s\S]+)$/i.exec(trimmed);
  if (!match) return null;
  const objective = match[1]!.trim();
  if (!objective) return null;
  const lines = objective.split(/\r?\n/);
  const firstLine = (lines[0] ?? "").trim();
  const title = (firstLine.length > 200 ? firstLine.slice(0, 200) : firstLine).trim() || "Untitled goal";
  const rest = lines.slice(1).join("\n").trim();
  return { kind: "objective", objective, title, ...(rest ? { definitionOfDone: rest } : {}) };
}

/** Create the goal-graph record for a /goal send. Failure is reported
    honestly but never blocks the hands-off message that follows it. */
async function createGoalRecord(title: string, definitionOfDone?: string): Promise<boolean> {
  const create = window.selfimpulse?.agentSystems?.goalsCreate;
  if (!create) {
    toast.error("Goal not created", {
      description: "The goals bridge is unavailable in this window. The hands-off message still sends.",
    });
    return false;
  }
  try {
    await create({ title, ...(definitionOfDone ? { definitionOfDone } : {}) });
    toast.success("Goal created. Checking against its definition of done.");
    return true;
  } catch (err) {
    toast.error("Goal not created", {
      description: err instanceof Error ? err.message : "The goal could not be created. The hands-off message still sends.",
    });
    return false;
  }
}

/* ============================================================================
   STAGED CHIPS — the honest theatre of a file landing on the field
   ========================================================================= */

/** how long a chip scans: the file's honest weight sets the pace — small
    files flash through in 600ms, heavy ones take up to a 1.4s breath */
function scanDuration(size: number): number {
  const light = 10_240;     // 10 KB — instant
  const heavy = 4_000_000;   // 4 MB — the full sweep
  const t = Math.min(1, Math.max(0, (size - light) / (heavy - light)));
  return 600 + t * 800;
}

/** the glyph a chip wears, rendered straight off the file's extension — a
    plain top-level call, so no component is ever created mid-render */
function renderFileGlyph(name: string) {
  const Glyph = fileGlyph(name);
  return (
    <Glyph
      className="size-3.5 shrink-0 text-muted-foreground"
      strokeWidth={1.7}
      aria-hidden
    />
  );
}

/** one staged file, living its two-act life: "scanning" — a scanline sweeps
    the chip, a 2px track fills along the bottom edge, a mono counter
    breathes — then "staged": the scanline retires, the track fades, a tiny
    check settles in beside the size. The stage is theatre, never a gate —
    a send mid-scan rides along like any staged file. */
function StagedChip({
  file,
  onRemove,
}: {
  file: AttachmentRef;
  onRemove: (id: string) => void;
}) {
  const [phase, setPhase] = useState<"scanning" | "staged">("scanning");

  useEffect(() => {
    const settle = setTimeout(() => setPhase("staged"), scanDuration(file.size ?? 0));
    return () => clearTimeout(settle);
  }, [file.size]);

  const scanning = phase === "scanning";
  /* the reference hover act: the glyph lifts 1px, the X fades in, the border
     lifts. One idea per interaction (spec 03) — no rotate or scale stack.
     Static under reduced motion. */
  const [hovered, setHovered] = useState(false);
  const reduced = useAppReducedMotion();
  const glyphPose = hovered && !reduced ? { y: -1 } : { y: 0 };

  return (
    <motion.span
      layout
      initial={{ scale: 0.96, opacity: 0, y: 4 }}
      animate={{ scale: 1, opacity: 1, y: 0 }}
      exit={{ scale: 0.96, opacity: 0 }}
      transition={SPRING_SOFT}
      onHoverStart={() => setHovered(true)}
      onHoverEnd={() => setHovered(false)}
      className={cn(
        "group/chip animate-fade-in relative inline-flex max-w-[260px] items-center gap-1.5 overflow-hidden rounded-[var(--shape-control)]",
        "border py-1 pl-2 pr-1 text-[length:var(--t-11)]",
        "transition-[border-color,background-color] duration-[var(--motion-fast)] ease-out",
        "group-hover/chip:border-ring/50",
        scanning
          ? "border-ring/40 bg-[color-mix(in_oklch,var(--ring)_9%,var(--secondary))]"
          : "border-border/70 bg-secondary/60",
      )}
    >
      {scanning && <span className="upload-scanline" aria-hidden />}
      <motion.span
        aria-hidden
        animate={glyphPose}
        transition={SPRING_SNAPPY}
        className="inline-flex shrink-0 items-center"
      >
        {renderFileGlyph(file.name)}
      </motion.span>
      <span className="min-w-0 max-w-[160px] truncate font-medium text-foreground/85" title={file.name}>
        {file.name}
      </span>
      <span className="shrink-0 tabular-nums text-muted-foreground">
        {formatBytes(file.size ?? 0)}
      </span>
      {/* the counter seat — a fixed berth so the swap never shuffles the row */}
      <span className="flex w-14 shrink-0 items-center justify-end">
        <AnimatePresence mode="wait" initial={false}>
          {scanning ? (
            <motion.span
              key="scanning"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: DUR_FAST, ease: EASE_SMOOTH }}
              className="os-breathe font-mono text-[length:var(--t-11)] text-muted-foreground"
            >
              scanning…
            </motion.span>
          ) : (
            <motion.span
              key="staged"
              initial={{ opacity: 0, scale: 0.5 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.5 }}
              transition={SPRING_BOUNCY}
              className="inline-flex"
            >
              <Check className="size-2.5 text-success" strokeWidth={2.4} aria-hidden />
            </motion.span>
          )}
        </AnimatePresence>
      </span>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <button
            type="button"
            aria-label={`Remove ${file.name}`}
            title="Remove file"
            className={cn(
              "flex size-7 shrink-0 items-center justify-center rounded-[var(--shape-control)]",
              "text-muted-foreground transition-[opacity,transform,background-color,color] duration-150",
              "active:scale-[0.97]",
              "pointer-events-none opacity-0 group-hover/chip:pointer-events-auto group-hover/chip:opacity-100",
              "focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              "hover:bg-accent hover:text-foreground max-md:pointer-events-auto max-md:opacity-100",
              "motion-reduce:transition-none motion-reduce:active:scale-100",
            )}
          >
            <X className="size-3.5" strokeWidth={2.2} aria-hidden />
          </button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this file?</AlertDialogTitle>
            <AlertDialogDescription>
              "{file.name}" will not be sent with this message. You can attach it again from the clip.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep file</AlertDialogCancel>
            <AlertDialogAction
              className={cn(buttonVariants({ variant: "destructive", size: "sm" }))}
              onClick={() => onRemove(file.id)}
            >
              Remove file
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* the honest track — fills along the bottom edge for exactly as long
          as the scan takes, then empties itself out */}
      <motion.span
        aria-hidden
        initial={{ scaleX: 0, opacity: 1 }}
        animate={{ scaleX: 1, opacity: scanning ? 1 : 0 }}
        transition={{
          scaleX: { duration: scanDuration(file.size ?? 0) / 1000, ease: "linear" },
          opacity: { duration: DUR_BASE, ease: EASE_SMOOTH },
        }}
        className="absolute inset-x-0 bottom-0 h-[2px] origin-left rounded-full bg-ring/60"
      />
    </motion.span>
  );
}

/** one steer waiting in the running turn's queue, oldest first: editable
    (its text is pulled back into the draft) until the engine commits it */
export interface QueuedSteer {
  id: string;
  content: string;
  attachments?: AttachmentRef[];
}

export interface SessionComposerProps {
  /** the agent that will answer the next send */
  agentId: string;
  onSetAgent: (id: string) => void;
  isStreaming: boolean;
  /** sends the message — staged files and the permission law ride along */
  onSend: (text: string, attachments?: AttachmentRef[], permissionMode?: SharedPermissionMode) => void;
  onStop: () => void;
  /** an edit-and-resend handoff: the text of a truncated user turn, with
      a fresh id per handoff (null — nothing pending) */
  editDraft?: { id: number; text: string } | null;
  /** called once the composer has taken the edit draft in */
  onEditConsumed?: () => void;
  /** "/rename <name>" on submit: renames this session directly (no agent turn) */
  onRenameSession?: (title: string) => void;
  /** "/undo": loads the last user message for editing (truncate-at-point) */
  onUndoLastTurn?: () => void;
  /** "/file [path]" on submit: opens the file-explorer dock, on path when given */
  onOpenFiles?: (path?: string) => void;
  /** steers waiting in the running turn's queue, oldest first */
  pendingSteers?: QueuedSteer[];
  /** withdraws one queued steer by its backend message id */
  onCancelSteer?: (messageId: string) => void;
  /** steers a queued message now: pulls it from the queue and sends it straight away */
  onSteerNow?: (messageId: string) => void;
  /** an overlay owns Escape right now (the right drawer is open): the
      double-Escape interrupt stays unarmed while it does */
  escapeBlocked?: boolean;
}

export function SessionComposer({
  agentId,
  onSetAgent,
  isStreaming,
  onSend,
  onStop,
  editDraft,
  onEditConsumed,
  onRenameSession,
  onUndoLastTurn,
  onOpenFiles,
  pendingSteers,
  onCancelSteer,
  onSteerNow,
  escapeBlocked,
}: SessionComposerProps) {
  const reducedMotion = useAppReducedMotion();
  const [value, setValue] = useState("");
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  /* the top-centre handle: null follows the content; a drag pins a height
     inside the safe bounds so the composer can grow without covering the thread */
  const [manualHeight, setManualHeight] = useState<number | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const startResize = useCallback((event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const box = boxRef.current;
    if (!box) return;
    const startY = event.clientY;
    const startH = box.getBoundingClientRect().height;
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(48, Math.min(520, startH - (ev.clientY - startY)));
      setManualHeight(Math.round(next));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, []);
  /* the resize handle is also a keyboard control: Up/Down grow and shrink,
     Home/End jump to the floor and ceiling */
  const nudgeHeight = useCallback((delta: number) => {
    const box = boxRef.current;
    const current = box ? box.getBoundingClientRect().height : 160;
    const next = Math.max(116, Math.min(520, Math.round(current + delta)));
    setManualHeight(next);
  }, []);
  const rootRef = useRef<HTMLDivElement | null>(null);

  /* Publish the composer's height so the bottom-center toast stack can
     clear it instead of landing on the mode row and the workspace chip. */
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const publish = () => {
      document.documentElement.style.setProperty(
        "--composer-height",
        `${Math.ceil(el.getBoundingClientRect().height)}px`,
      );
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    return () => {
      observer.disconnect();
      document.documentElement.style.removeProperty("--composer-height");
    };
  }, []);

  /* - drag over the monolith: a veil answers files hovering above it - */
  const [dropping, setDropping] = useState(false)

  /* ——— slash commands — a leading "/" opens the vocabulary row;
         ArrowUp/Down walk it, Tab/Enter complete, Esc folds it away ——— */
  const [slashIndex, setSlashIndex] = useState(-1);
  const [slashDismissed, setSlashDismissed] = useState(false);
  /* ——— "@" mentions: teammates and previous sessions, inserted as text
     tokens at a word boundary ——— */
  const [mentionIndex, setMentionIndex] = useState(-1);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [caretPos, setCaretPos] = useState(0);
  /* — pending @teammate delegation: recorded when a teammate is picked,
        handed off only when the draft is actually sent (with the final
        sent text), and dropped if the mention leaves the draft — */
  const [pendingTeammateDelegation, setPendingTeammateDelegation] = useState<{
    teammateId: string;
    teammateName: string;
    mentionText: string;
  } | null>(null);

  /* — staged attachments, riding above the field — */
  const { attachments, stageFiles, pickFiles, removeAttachment, clear } = useAttachmentStaging();

  /* — the message this draft answers (the thread menu's Reply): shown as a
       chip above the field, quoted into the sent text, and cleared with the
       send. This composer's lifetime bounds it: a reply never leaks into
       another session's composer. — */
  const reply = useSessionReplyStore((s) => s.reply);
  const clearReply = useSessionReplyStore((s) => s.clearReply);
  useEffect(() => {
    clearReply();
    return clearReply;
  }, [clearReply]);

  /* — the composer route: the open task's real mode/model when it has one,
       the pending choice otherwise. The store is the single truth both the
       transport and this composer read, so what is shown is what is sent. — */
  const composerMode = useSelfImpulse((s) => s.composerMode);
  const setComposerMode = useSelfImpulse((s) => s.setComposerMode);
  const composerModel = useSelfImpulse((s) => s.composerModel);
  const setComposerModel = useSelfImpulse((s) => s.setComposerModel);
  const activeTask = useSelfImpulse((s) => s.activeTask);
  const setActiveTask = useSelfImpulse((s) => s.setActiveTask);
  const setComposerPermission = useSelfImpulse((s) => s.setComposerPermission);
  const setModule = useSelfImpulse((s) => s.setModule);
  const setSettingsTab = useSelfImpulse((s) => s.setSettingsTab);
  const setSearchOpen = useSelfImpulse((s) => s.setSearchOpen);
  const requestNewSession = useSelfImpulse((s) => s.requestNewSession);

  /* the permission law starts from what Home chose; every change is written
     back so the two composers never disagree about the session's law */
  const [permission, setPermission] = useState<ComposerPermission>(
    () => useSelfImpulse.getState().composerPermission,
  );
  /* one route write at a time: a second pick waits for the first to land */
  const [routePending, setRoutePending] = useState(false);

  /* the same identity the session header wears: the real registry agent,
     never a hardcoded primary. The roster carries the teammates so the pill
     can list and switch to them even though the boot roster is empty. */
  const identity = useSessionAgent(agentId);
  const agent = identity.agent;
  const roster = useAgentRoster();
  const agents = useMemo(
    () =>
      roster.some((entry) => entry.id === identity.agent.id)
        ? roster
        : [identity.agent, ...roster],
    [roster, identity.agent],
  );
  const { sessions, defaultProviderId, defaultModel } = useBootData();
  const defaultRoute = defaultModel
    ? { providerId: defaultProviderId ?? "", model: defaultModel }
    : null;
  const selectedRoute = activeTask
    ? activeTask.model
      ? { providerId: activeTask.providerId ?? "", model: activeTask.model }
      : null
    : composerModel;
  const mode: TaskMode = activeTask?.mode ?? composerMode;
  const ready = value.trim().length > 0;
  /* The one primary action, honest about the run: idle sends; a live turn
     with an empty field stops (there is nothing to steer yet); a live turn
     with a draft steers. Never two primaries on stage. */
  const primary: "send" | "steer" | "stop" = !isStreaming
    ? "send"
    : ready
      ? "steer"
      : "stop";
  const [steering, setSteering] = useState(false);
  /* the pending ring is gated: 200ms delay, 400ms min display (spec 04) */
  const steerPending = usePendingVisible(steering);

  /* — prompts held while the turn runs: the dock above the field lists them
       and the queue hands out one per settled turn (an interrupted turn
       hands none out) — */
  const queue = usePromptQueue({
    isStreaming,
    onDeliver: (prompt) => {
      onSend(prompt.content, prompt.attachments, prompt.permissionMode);
    },
  });

  /* the field after a prompt is pulled back into it: an empty draft takes the
     text outright, a live draft keeps its own lines above it */
  const restoreDraft = useCallback(
    (text: string) => {
      const next = mergeTakenPrompt(value, text);
      setValue(next);
      setCaretPos(next.length);
      requestAnimationFrame(() => taRef.current?.focus());
    },
    [value],
  );

  /* a manual stop parks the queue too: nothing starts behind the person's
     back after they asked the run to stop (the interrupt's take-back below
     pulls the next prompt into the field instead) */
  const stopRun = useCallback(() => {
    queue.markInterrupted();
    onStop();
  }, [queue, onStop]);

  /* one Escape arms the interrupt, the second confirms it. On confirm the
     running turn stops AND the next queued prompt comes back into the field
     (a held one first, then a steer already waiting in the running turn's
     queue) so nothing the person wrote is lost to the stop. */
  const interrupt = useInterruptArm(() => {
    stopRun();
    const held = queue.takeFirst();
    if (held) {
      restoreDraft(held.content);
      return;
    }
    const steer = pendingSteers?.[0];
    if (steer) {
      onCancelSteer?.(steer.id);
      restoreDraft(steer.content);
    }
  });
  const requestInterrupt = interrupt.request;

  /* an arm belongs to a running turn only: a turn that settles on its own
     retires it, so the hint never outlives the stream */
  const disarmInterrupt = interrupt.disarm;
  useEffect(() => {
    if (!isStreaming) disarmInterrupt();
  }, [isStreaming, disarmInterrupt]);

  /* ——— the slash vocabulary: only while the value is a lone "/" plus
         letters — the first space retires the row ——— */
  const triggerToken = useMemo(() => findTriggerToken(value, caretPos), [value, caretPos]);
  const slashHints = useMemo(() => {
    if (triggerToken?.kind !== "/") return [];
    const caps = modeCapabilities(mode);
    return COMMANDS.filter(
      (c) =>
        (c.requires ?? []).every((key) => caps[key]) &&
        slashQueryMatches(c.cmd, `${c.blurb} ${c.was}`, triggerToken.query),
    );
  }, [triggerToken, mode]);
  const slashOpen = slashHints.length > 0 && !slashDismissed && triggerToken?.kind === "/";

  type Mention = {
    id: string;
    label: string;
    detail: string;
    insert: string;
    icon: "skill" | "agent" | "session";
    agentId?: string;
  };
  /* installed skills, read through the same bridge the catalog uses */
  const [skillList, setSkillList] = useState<SkillSummary[]>([]);
  useEffect(() => {
    let active = true;
    void window.selfimpulse
      ?.listSkills?.()
      .then(
        (list) => {
          if (active) setSkillList(Array.isArray(list) ? list : []);
        },
        () => undefined,
      );
    return () => {
      active = false;
    };
  }, []);
  /* teammates for @mentions come from the agent-systems status snapshot —
     the boot roster is empty by design (the backend does not own it) */
  const [mentionAgents, setMentionAgents] = useState<{ id: string; name: string; description?: string }[]>([]);
  useEffect(() => {
    let active = true;
    void window.selfimpulse
      ?.agentSystems?.status?.()
      .then(
        (status) => {
          if (!active) return;
          const teammates = (status as { teammates?: { id: string; name: string; job?: string }[] } | null)?.teammates;
          setMentionAgents(
            Array.isArray(teammates)
              ? teammates.map((t) => ({ id: t.id, name: t.name, description: t.job }))
              : [],
          );
        },
        () => undefined,
      );
    return () => {
      active = false;
    };
  }, []);
  const allMentions = useMemo<Mention[]>(
    () => [
      ...skillList.map((s) => ({
        id: `skill:${s.id}`,
        label: s.name,
        detail: s.description || "installed skill",
        insert: `Use skill "${s.name}" — load it first with read_skill("${s.name}"): `,
        icon: "skill" as const,
      })),
      ...mentionAgents.map((a) => ({
        id: `agent:${a.id}`,
        label: a.name,
        detail: a.description || "teammate",
        insert: `@${a.name} `,
        icon: "agent" as const,
        agentId: a.id,
      })),
      ...sessions.slice(0, 20).map((s) => ({
        id: `session:${s.id}`,
        label: s.title,
        detail: "previous session",
        insert: `@session:${s.title} `,
        icon: "session" as const,
      })),
    ],
    [skillList, mentionAgents, sessions],
  );
  const mentionHints = useMemo(() => {
    if (triggerToken?.kind !== "@") return [];
    const q = triggerToken.query.trim().toLowerCase();
    if (!q) {
      /* a fair mix per source — skills must not crowd teammates out */
      const taken = { skill: 0, agent: 0, session: 0 };
      return peopleFirst(allMentions.filter((m) => taken[m.icon]++ < 4));
    }
    return peopleFirst(
      allMentions.filter((m) => m.label.toLowerCase().includes(q) || m.detail.toLowerCase().includes(q)),
    );
  }, [triggerToken, allMentions]);
  const mentionOpen = mentionHints.length > 0 && !mentionDismissed && triggerToken?.kind === "@";

  const slashPicks = useMemo<Pick[]>(
    () =>
      slashHints.map((c) => ({
        id: c.cmd,
        domId: `session-slash-${c.cmd.slice(1)}`,
        group: COMMAND_GROUPS.find((group) => group.id === groupOfCommand(c.cmd))!.label,
        lead: c.cmd,
        detail: c.blurb,
        keys: c.shortcut,
      })),
    [slashHints],
  );
  const mentionPicks = useMemo<Pick[]>(
    () =>
      mentionHints.map((m) => {
        const Glyph = m.icon === "skill" ? BookOpen : m.icon === "agent" ? Bot : MessageSquare;
        return {
          id: m.id,
          domId: `session-mention-${m.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`,
          group: m.icon === "skill" ? "Skills" : m.icon === "agent" ? "Agents" : "Chats",
          lead: m.label,
          detail: m.icon === "session" ? "" : firstSentence(m.detail),
          icon: <Glyph size={16} strokeWidth={1.7} aria-hidden />,
        };
      }),
    [mentionHints],
  );

  /* — removing the mention text from the draft (typing, clearing, an edit
        handoff, a slash rewrite) drops the pending delegation with it — */
  useEffect(() => {
    if (
      pendingTeammateDelegation &&
      !value.includes(pendingTeammateDelegation.mentionText)
    ) {
      setPendingTeammateDelegation(null);
    }
  }, [value, pendingTeammateDelegation]);

  /* — switching the mode on an open task writes the real task (the backend
       accepts mode on updateTask); with no task yet it only sets the route
       the next task will be born with. A failed write reverts, never lies. — */
  const chooseMode = useCallback(
    (next: TaskMode) => {
      if (next === mode) return;
      if (isStreaming) {
        toast.message("Mode unchanged", {
          description: "Stop the run first, then switch.",
        });
        return;
      }
      const task = activeTask;
      if (!task?.id) {
        setComposerMode(next);
        return;
      }
      setActiveTask({ ...task, mode: next });
      setComposerMode(next);
      setRoutePending(true);
      void (async () => {
        try {
          const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
          if (!api?.updateTask) {
            throw new Error("This build cannot change a task's mode.");
          }
          await api.updateTask({ taskId: task.id, mode: next });
          toast.message("Mode switched", {
            id: "composer-mode",
            description: "Applies from the next message in this session.",
          });
        } catch (err) {
          setActiveTask(task);
          toast.error("Could not switch mode", {
            description: err instanceof Error ? err.message : undefined,
          });
        } finally {
          setRoutePending(false);
        }
      })();
    },
    [activeTask, isStreaming, mode, setActiveTask, setComposerMode],
  );


  /* ——— completing a command rewrites the field with the word plus the
         space that closes the row, and hands the caret straight back ——— */
  const applySlash = useCallback((cmd: string) => {
    const entry = SLASH_COMMANDS.find((c) => c.cmd === cmd);
    /* Action commands run now instead of being sent as prompt text. */
    if (entry?.mode || entry?.module || entry?.fresh) {
      if (entry.mode) {
        /* Route through chooseMode. Setting composerMode alone lied on an
           open task: the displayed and sent mode read from activeTask, so
           /think changed nothing the turn would ever see (and ignored the
           streaming guard). */
        chooseMode(entry.mode === "toggle" ? (mode === "chat" ? "cowork" : "chat") : entry.mode);
      }
      if (entry.fresh) {
        useWindowStore.getState().setWindowsMode(false);
        requestNewSession();
      }
      if (entry.module) {
        useWindowStore.getState().setWindowsMode(false);
        setModule(entry.module);
        if (entry.settingsTab) setSettingsTab(entry.settingsTab);
      }
      const token = findTriggerToken(value, caretPos);
      setValue(token ? replaceTriggerToken(value, token, "") : "");
      setCaretPos(token?.start ?? 0);
      setSlashIndex(-1);
      setSlashDismissed(false);
      requestAnimationFrame(() => taRef.current?.focus());
      return;
    }
    /* Host actions with real bridges behind them. */
    if (entry?.action === "open-search" || entry?.action === "export" || entry?.action === "compact") {
      const token = findTriggerToken(value, caretPos);
      setValue(token ? replaceTriggerToken(value, token, "") : "");
      setCaretPos(token?.start ?? 0);
      setSlashIndex(-1);
      setSlashDismissed(false);
      if (entry.action === "open-search") {
        setSearchOpen(true);
        return;
      }
      const taskId = activeTask?.id;
      const api = window.selfimpulse;
      if (!taskId || !api) {
        toast.message("No session to act on", {
          description: "This command needs an open, saved session.",
        });
        requestAnimationFrame(() => taRef.current?.focus());
        return;
      }
      if (entry.action === "export") {
        void api
          .exportTask(taskId)
          .then((res) => {
            if (res) {
              toast.success("Transcript exported", {
                description: `${res.messages} message(s) saved to ${res.path}`,
              });
            } else {
              toast.message("Nothing to export", { description: "This session has no saved transcript yet." });
            }
          })
          .catch((err: unknown) =>
            toast.error("Export failed", {
              description: err instanceof Error ? err.message : undefined,
            }),
          );
        requestAnimationFrame(() => taRef.current?.focus());
        return;
      }
      void api
        .compactTask({ taskId, force: true })
        .then((res) => {
          if (res.success) {
            toast.success("Context compacted", {
              description: `${res.foldedCount} message(s) folded · about ${res.savedTokens.toLocaleString()} tokens freed.`,
            });
          } else {
            toast.message("Nothing to compact", {
              description: res.message ?? "This session is already lean.",
            });
          }
        })
        .catch((err: unknown) =>
          toast.error("Compact failed", {
            description: err instanceof Error ? err.message : undefined,
          }),
        );
      requestAnimationFrame(() => taRef.current?.focus());
      return;
    }
    /* /undo is the truncate-at-point edit: the session view loads the last
       user message back into this field (its editTurn handoff) */
    if (entry?.action === "undo") {
      const token = findTriggerToken(value, caretPos);
      setValue(token ? replaceTriggerToken(value, token, "") : "");
      setCaretPos(token?.start ?? 0);
      setSlashIndex(-1);
      setSlashDismissed(false);
      if (onUndoLastTurn) {
        onUndoLastTurn();
      } else {
        toast.message("Nothing to undo", {
          description: "Undo needs an open session with a message to edit.",
        });
      }
      requestAnimationFrame(() => taRef.current?.focus());
      return;
    }
    /* /plan is the read-only law, applied now; the "/plan " insert stays so
       the typed task is stripped back off at submit (see submit) */
    if (entry?.action === "plan" && permission !== "read") {
      setPermission("read");
      setComposerPermission("read");
      toast.message("Plan mode on", {
        description: "Read-only. The agent plans first; pick a different permission to allow edits.",
      });
    }
    const token = findTriggerToken(value, caretPos);
    const insert = entry?.insert ?? `${cmd} `;
    const caret = (token?.start ?? 0) + insert.length;
    setValue(token ? replaceTriggerToken(value, token, insert) : insert);
    setCaretPos(caret);
    setSlashIndex(-1);
    setSlashDismissed(false);
    requestAnimationFrame(() => {
      const ta = taRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(caret, caret);
    });
  }, [mode, chooseMode, setModule, setSettingsTab, setSearchOpen, requestNewSession, value, caretPos, activeTask, permission, setPermission, setComposerPermission, onUndoLastTurn]);

  /* ——— completing a mention swaps the "@…" token for the picked name and
         parks the caret right after it ——— */
  const applyMention = useCallback(
    (mention: Mention) => {
      const token = findTriggerToken(value, caretPos);
      const caret = (token?.start ?? 0) + mention.insert.length;
      const next = token ? replaceTriggerToken(value, token, mention.insert) : mention.insert;
      setValue(next);
      setCaretPos(caret);
      setMentionIndex(-1);
      setMentionDismissed(false);
      requestAnimationFrame(() => {
        const ta = taRef.current;
        if (!ta) return;
        ta.focus();
        ta.setSelectionRange(caret, caret);
      });
      /* Picking a teammate only records a pending delegation — no handoff
         yet. The handoff is created at send time (see submit) with the
         final sent text, so the task the teammate receives is the message
         actually sent, not whatever followed the mention at pick time.
         The mention text stays in the field either way. */
      if (mention.agentId && mention.agentId !== agentId) {
        setPendingTeammateDelegation({
          teammateId: mention.agentId,
          teammateName: mention.label,
          mentionText: mention.insert.trim(),
        });
      }
    },
    [value, caretPos, agentId],
  );

  /* — auto-grow: fit the content, cap at ~7 lines. Growth lands instantly
       (typing must never feel rubber-banded); a shrink (send, cut, clear)
       eases the height back over one breath instead of snapping the dock — */
  const lastHeightRef = useRef(0);
  const heightAnimRef = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    /* any in-flight ease is superseded by this measurement */
    heightAnimRef.current?.cancel();
    heightAnimRef.current = null;
    if (manualHeight !== null) {
      ta.style.height = "100%";
      return;
    }
    ta.style.height = "0px";
    const next = Math.min(ta.scrollHeight, 176);
    const prev = lastHeightRef.current;
    if (next < prev) {
      /* hold the old height for this frame, then ease to the new one */
      ta.style.height = `${prev}px`;
      const ease = ta.animate(
        { height: [`${prev}px`, `${next}px`] },
        { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
      heightAnimRef.current = ease;
      ease.onfinish = () => {
        heightAnimRef.current = null;
        ta.style.height = `${next}px`;
      };
    } else {
      ta.style.height = `${next}px`;
    }
    lastHeightRef.current = next;
  }, [value, manualHeight]);

  /* — auto-focus on mount, desktop pointers only (mobile keyboards would
       cover the thread on arrival) — */
  useEffect(() => {
    const coarse = window.matchMedia?.("(pointer: coarse)")?.matches ?? false;
    if (coarse || window.innerWidth < 640) return;
    taRef.current?.focus();
  }, []);

  /* — the global "/" focuses the field from anywhere in the session —
       the same doorbell the home composer answers — */
  useEffect(() => {
    const focus = () => taRef.current?.focus();
    window.addEventListener(OS_EVENTS.focusComposer, focus);
    return () => window.removeEventListener(OS_EVENTS.focusComposer, focus);
  }, []);

  /* — an edit handoff: the truncated turn's text lands in the field, ready
      to be re-worked and re-sent. The text is adopted during render (the
      one sanctioned way — and the id-gated check means the same text can
      be handed over twice); the effect places the caret and tells the
      parent the handoff landed — */
  const [seenEditId, setSeenEditId] = useState(-1);
  if (editDraft && editDraft.id !== seenEditId) {
    setSeenEditId(editDraft.id);
    setValue(editDraft.text);
  }

  useEffect(() => {
    if (editDraft == null) return;
    const ta = taRef.current;
    if (ta) {
      requestAnimationFrame(() => {
        ta.focus();
        const end = ta.value.length;
        ta.setSelectionRange(end, end);
      });
    }
    onEditConsumed?.();
  }, [editDraft, onEditConsumed]);

  /* — Esc is the interrupt's first half, globally, as the Stop button
       promises: one press arms it (the rail says so), the second interrupts.
       Radix overlays (command palette, dialogs, dropdown menus) keep
       ownership: if the key lands inside one, the composer stands down.
       A composition owns the key until it commits. */
  useEffect(() => {
    if (!isStreaming) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (e.isComposing || e.keyCode === 229) return;
      /* the drawer owns the key while it is open */
      if (escapeBlocked) return;
      const target = e.target as HTMLElement | null;
      if (
        target?.closest?.(
          '[role="dialog"], [role="listbox"], [role="menu"], [data-radix-popper-content-wrapper]',
        )
      ) {
        return;
      }
      e.preventDefault();
      requestInterrupt();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isStreaming, requestInterrupt, escapeBlocked]);

  /* ——— drop: files falling onto the dock stage themselves as chips; the
         depth counter keeps the veil honest across child drag boundaries — */
  const dragDepth = useRef(0);
  const onDragEnter = useCallback((e: React.DragEvent) => {
    if (!Array.from(e.dataTransfer.types).includes("Files")) return;
    dragDepth.current += 1;
    setDropping(true);
  }, []);
  const onDragLeave = useCallback(() => {
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDropping(false);
  }, []);
  const onDragOver = useCallback((e: React.DragEvent) => {
    if (Array.from(e.dataTransfer.types).includes("Files")) e.preventDefault();
  }, []);
  const onDrop = useCallback((e: React.DragEvent) => {
    if (!Array.from(e.dataTransfer.types).includes("Files")) return;
    e.preventDefault();
    dragDepth.current = 0;
    setDropping(false);
    const dropped = Array.from(e.dataTransfer.files ?? []);
    if (dropped.length > 0) void stageFiles(dropped);
  }, [stageFiles]);

  /* ——— paste: clipboard files stage through the same bridge path; an
         image has no real path, so its bytes are written instead — */
  const onPaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const pasted = Array.from(e.clipboardData.files ?? []);
      if (pasted.length === 0) return;
      e.preventDefault();
      void stageFiles(pasted);
    },
    [stageFiles],
  );

  /* — send-time delegation: create the handoff for a pending @teammate
        pick with the FINAL sent text. The mention token itself is stripped
        (the teammate is the recipient, not part of the task); if nothing
        remains — the whole text was just the mention — the final sent text
        itself is the task. Fires the same "Handed to X" toast the pick
        used to fire, now at the moment the message is actually sent. — */
  const createPendingTeammateHandoff = useCallback(
    (sentText: string) => {
      const pending = pendingTeammateDelegation;
      if (!pending || !sentText.includes(pending.mentionText)) return;
      const afterMention = sentText.replace(pending.mentionText, "").trim();
      const taskText = afterMention || sentText;
      const createHandoff = window.selfimpulse?.agentSystems?.teammateHandoffCreate;
      if (!createHandoff) return;
      void createHandoff({ fromTeammateId: agentId, toTeammateId: pending.teammateId, task: taskText })
        .then(() =>
          toast.success(`Handed to ${pending.teammateName}`, {
            description: taskText.slice(0, 120),
          }),
        )
        .catch((err: unknown) =>
          toast.error("Handoff failed", {
            description: err instanceof Error ? err.message : undefined,
          }),
        );
    },
    [pendingTeammateDelegation, agentId],
  );

  /* — Ctrl/Cmd+Enter while the agent replies: the draft waits in the dock
        instead of steering. Its attachments and permission law ride with it,
        and a pending @teammate pick lands its handoff now (the queued text is
        final — nothing will edit it on the way out). — */
  const queueDraft = useCallback(() => {
    const held = queue.enqueue(
      value,
      attachments.length > 0 ? attachments : undefined,
      BACKEND_PERMISSION[permission],
    );
    if (!held) return;
    createPendingTeammateHandoff(held.content);
    setPendingTeammateDelegation(null);
    clear();
    setValue("");
    setCaretPos(0);
    requestAnimationFrame(() => taRef.current?.focus());
  }, [queue, value, attachments, permission, createPendingTeammateHandoff, clear]);

  const submit = useCallback(async () => {
    const raw = value.trim();
    if (!raw) return;
    const focusField = () => requestAnimationFrame(() => taRef.current?.focus());
    /* direct session actions — these never become an agent turn */
    if (onRenameSession) {
      const rename = /^\/rename\s+([\s\S]+)$/i.exec(raw);
      if (rename) {
        const title = rename[1]!.trim().split(/\r?\n/)[0]?.trim();
        if (title) {
          onRenameSession(title);
          setValue("");
          setCaretPos(0);
          focusField();
          return;
        }
      }
      if (/^\/rename\s*$/i.test(raw)) {
        toast.message("Rename needs a name", {
          description: "Type /rename <new title> and send.",
        });
        return;
      }
    }
    if (onOpenFiles) {
      const file = /^\/file(?:\s+([\s\S]+))?\s*$/i.exec(raw);
      if (file) {
        onOpenFiles(file[1]?.trim() || undefined);
        setValue("");
        setCaretPos(0);
        focusField();
        return;
      }
    }
    if (onUndoLastTurn && /^\/undo\s*$/i.test(raw)) {
      setValue("");
      setCaretPos(0);
      onUndoLastTurn();
      focusField();
      return;
    }
    /* /goal, /hands-off and /target are hands-off runs; only the Work
       engine allows them. Say so here instead of sending the runtime a
       command it must reject in Home. */
    if (!modeCapabilities(mode).handsOff && /^\/(goal|hands-off|target)\b/i.test(raw)) {
      toast.message("Goal runs need Work", {
        description: "Switch this chat to Work to run a goal hands-off.",
      });
      return;
    }
    /* bare "/goal" has no objective yet — prime the hands-off starter in the
       field instead of sending a dead literal */
    if (/^\/goal\s*$/i.test(raw)) {
      setValue("/hands-off ");
      setCaretPos("/hands-off ".length);
      requestAnimationFrame(() => {
        const ta = taRef.current;
        if (!ta) return;
        ta.focus();
        ta.setSelectionRange("/hands-off ".length, "/hands-off ".length);
      });
      return;
    }
    /* bare "/target" has no outcome yet — prime the starter in the field
       instead of sending a dead literal (bare /goal does the same) */
    if (/^\/target\s*$/i.test(raw)) {
      setValue("/target ");
      setCaretPos("/target ".length);
      requestAnimationFrame(() => {
        const ta = taRef.current;
        if (!ta) return;
        ta.focus();
        ta.setSelectionRange("/target ".length, "/target ".length);
      });
      return;
    }
    let text = raw;
    /* /goal + /hands-off: the send carries the runtime's parsed form —
       "/hands-off <objective>" first line, prep protocol one line under it.
       A lone pause|resume|clear word stays the bare hands-off control text. */
    const goal = goalDirective(text);
    if (goal?.kind === "control") {
      text = `/hands-off ${goal.word}`;
    } else if (goal?.kind === "objective") {
      await createGoalRecord(goal.title, goal.definitionOfDone);
      text = withHandsOffProtocol(`/hands-off ${goal.objective}`);
    } else {
      text = withHandsOffProtocol(text);
    }
    /* /target: the prep protocol rides one line under the directive, never
       before it, so the main-side parser reads the target off the first line
       and drops the protocol from the criteria */
    text = withTargetProtocol(text);
    /* typed "/plan <task>" (menu flow pre-applies read in applySlash):
       read-only law on, token stripped, task sent plain */
    const plan = /^\/plan(?:\s+([\s\S]+))?$/i.exec(text);
    if (plan) {
      if (permission !== "read") {
        setPermission("read");
        setComposerPermission("read");
        toast.message("Plan mode on", {
          description: "Read-only. The agent plans first; pick a different permission to allow edits.",
        });
      }
      text = (plan[1] ?? "").trim();
      if (!text) {
        setValue("");
        setCaretPos(0);
        focusField();
        return;
      }
    }
    const search = /^\/search\s+([\s\S]+)$/i.exec(text);
    if (search) text = `Search the web (web_search, with sources) for: ${search[1]!.trim()}`;
    const crew = /^\/crew\s+([\s\S]+)$/i.exec(text);
    if (crew) text = `Dispatch sub-agents (delegate_to_subagent) to: ${crew[1]!.trim()}`;
    const ask = /^\/ask(?:\s+([\s\S]+))?$/i.exec(text);
    if (ask) {
      text = (ask[1] ?? "").trim();
      if (!text) {
        toast.message("Ask what?", { description: "Type your question after /ask." });
        return;
      }
    }
    if (isStreaming) {
      /* steer, don't stop: the running turn takes this text (and any staged
         files) through the bridge's steerTask — the same SendMessageInput a
         send carries. The draft and its attachments are cleared only once
         the steer lands; a failed steer leaves both intact for a retry. */
      if (steering) return;
      const taskId = activeTask?.id;
      const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
      if (!taskId || !api?.steerTask) {
        toast.error("Could not steer the run", {
          description: !taskId
            ? "This session has no active task to steer yet."
            : "Steering is unavailable in this build.",
        });
        return;
      }
      setSteering(true);
      void (async () => {
        try {
          /* the reply chip's quote rides the steered text too - a steer is
             still a message - unless the text opens a directive whose first
             line must stay anchored (/hands-off, /target) */
          const answering = useSessionReplyStore.getState().reply;
          const quoted =
            answering && !/^\/(hands-off|target)\b/i.test(text)
              ? `${replyQuoteBlock(answering)}\n\n`
              : "";
          await api.steerTask({
            taskId,
            text: `${quoted}${text}`,
            ...(attachments.length > 0 ? { attachments } : {}),
          });
          if (quoted) useSessionReplyStore.getState().clearReply();
          /* the steered text is sent: land any pending delegation with it,
             and only clear the draft/pending once the steer has landed */
          createPendingTeammateHandoff(text);
          setPendingTeammateDelegation(null);
          clear();
          setValue("");
          requestAnimationFrame(() => taRef.current?.focus());
        } catch (err) {
          toast.error("Steer didn't reach the agent", {
            description: err instanceof Error ? err.message : undefined,
          });
        } finally {
          setSteering(false);
        }
      })();
      return;
    }
    /* staged files ride along with the message as their real refs, and the
       permission law becomes the task's law. The reply chip's quote rides the
       sent text (the thread has no reply metadata): a directive send keeps
       its anchored first line and keeps the chip instead. */
    const answering = useSessionReplyStore.getState().reply;
    const quoted =
      answering && !/^\/(hands-off|target)\b/i.test(text)
        ? `${replyQuoteBlock(answering)}\n\n`
        : "";
    launchMessage(`${quoted}${text}`, taRef.current);
    onSend(
      `${quoted}${text}`,
      attachments.length > 0 ? attachments : undefined,
      BACKEND_PERMISSION[permission],
    );
    if (quoted) useSessionReplyStore.getState().clearReply();
    /* the message is sent: land any pending @teammate delegation with the
       final sent text, then clear it with the draft */
    createPendingTeammateHandoff(text);
    setPendingTeammateDelegation(null);
    clear();
    setValue("");
    /* keep the caret in the field for the follow-up */
    requestAnimationFrame(() => taRef.current?.focus());
  }, [value, isStreaming, attachments, permission, mode, onSend, clear, activeTask, steering, createPendingTeammateHandoff, onRenameSession, onOpenFiles, onUndoLastTurn, setPermission, setComposerPermission]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      /* IME composition owns Enter — never hijack it mid-composition */
      if (e.nativeEvent.isComposing) return;
      /* while the slash row is open it owns the navigation keys */
      if (slashOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setSlashDismissed(true); // Esc folds the row first — the field keeps focus
          return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault(); // the row walks before the caret does
          const dir = e.key === "ArrowDown" ? 1 : -1;
          setSlashIndex((i) =>
            i === -1
              ? dir === 1
                ? 0
                : slashHints.length - 1
              : (i + dir + slashHints.length) % slashHints.length,
          );
          return;
        }
        if (e.key === "Tab") {
          e.preventDefault(); // Tab completes — focus stays in the field
          const hint = slashHints[Math.max(slashIndex, 0)];
          if (hint) applySlash(hint.cmd);
          return;
        }
        /* Enter completes the walked (or first) hint instead of sending
           the raw "/th" query as a steer/message */
        if (e.key === "Enter" && !e.shiftKey) {
          const hint = slashHints[Math.max(slashIndex, 0)];
          if (hint) {
            e.preventDefault();
            applySlash(hint.cmd);
            return;
          }
        }
      }
      /* while the mention row is open it owns the same navigation keys */
      if (mentionOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setMentionDismissed(true);
          return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const dir = e.key === "ArrowDown" ? 1 : -1;
          setMentionIndex((i) =>
            i === -1
              ? dir === 1
                ? 0
                : mentionHints.length - 1
              : (i + dir + mentionHints.length) % mentionHints.length,
          );
          return;
        }
        if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
          e.preventDefault();
          const hint = mentionHints[Math.max(mentionIndex, 0)];
          if (hint) applyMention(hint);
          return;
        }
      }
      /* Enter sends (steers mid-stream) · Ctrl/Cmd+Enter queues while busy ·
         Shift+Enter inserts a newline */
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        if (isQueueChord(e, isStreaming)) {
          queueDraft();
          return;
        }
        void submit();
        return;
      }
      /* Esc owns the run while it streams: the first press arms the
         interrupt, the second confirms it (and keeps the key from reaching
         the window-level listeners). Idle, Esc just lets the field go. */
      if (e.key === "Escape") {
        e.preventDefault();
        if (isStreaming) {
          e.stopPropagation();
          requestInterrupt();
        } else {
          taRef.current?.blur();
        }
      }
    },
    [submit, queueDraft, isStreaming, requestInterrupt, slashOpen, slashHints, slashIndex, applySlash, mentionOpen, mentionHints, mentionIndex, applyMention],
  );

  /* — switching the responder hands the caret straight back — */
  const switchAgent = useCallback(
    (id: string) => {
      onSetAgent(id);
      requestAnimationFrame(() => taRef.current?.focus());
    },
    [onSetAgent],
  );

  /* — switching the law is one store write: Home and Session share it, and
       the next send carries it to the backend task — */
  const choosePermission = useCallback(
    (id: ComposerPermission) => {
      setPermission(id);
      setComposerPermission(id);
    },
    [setComposerPermission],
  );

  /* — the modes flyout writes into the field the same way a completed token
     does: appended at the end, caret parked right after it ——— */
  const insertTextAtEnd = useCallback(
    (insert: string) => {
      const next = value + insert;
      setValue(next);
      setCaretPos(next.length);
      requestAnimationFrame(() => {
        const ta = taRef.current;
        if (!ta) return;
        ta.focus();
        ta.setSelectionRange(next.length, next.length);
      });
    },
    [value],
  );

  /* — Plan is the read-only law: on while read, back to manual approval off ——— */
  const togglePlan = useCallback(() => {
    choosePermission(permission === "read" ? "ask" : "read");
  }, [permission, choosePermission]);

  /* — the model route: on an open task it is written to the task itself
       (providerId/model are real updateTask fields); before a task exists it
       is the route the next one is created with. Reverts on a failed write. — */
  const chooseModel = useCallback(
    (model: OsModel) => {
      const route = { providerId: model.providerId, model: model.name };
      const task = activeTask;
      if (!task?.id) {
        setComposerModel(route);
        return;
      }
      setActiveTask({ ...task, ...route });
      setRoutePending(true);
      void (async () => {
        try {
          const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
          if (!api?.updateTask) {
            throw new Error("This build cannot change a task's model.");
          }
          await api.updateTask({ taskId: task.id, ...route });
          toast.message(`Model: ${model.name}`, {
            id: "composer-model",
            description: "Applies from the next message in this session.",
          });
        } catch (err) {
          setActiveTask(task);
          toast.error("Could not switch model", {
            description: err instanceof Error ? err.message : undefined,
          });
        } finally {
          setRoutePending(false);
        }
      })();
    },
    [activeTask, setActiveTask, setComposerModel],
  );

  /* — clicking a queued steer pulls it back into the field: the queue entry
       is withdrawn, its text becomes the draft again, and the caret lands at
       the end ready to rework it. Nothing is sent. The staging hook exposes
       no way to re-adopt pre-made AttachmentRefs, so only the text returns. — */
  const editQueuedSteer = useCallback(
    (steer: QueuedSteer) => {
      onCancelSteer?.(steer.id);
      setValue(steer.content);
      setCaretPos(steer.content.length);
      requestAnimationFrame(() => taRef.current?.focus());
    },
    [onCancelSteer],
  );

  /* — Send now from the dock: steer the running turn with the held prompt
       (it keeps its place when the steer fails), or send it outright when no
       turn runs. The prompt leaves the dock only once it is on its way. — */
  const sendQueuedNow = useCallback(
    (id: string) => {
      const held = queue.take(id);
      if (!held) return;
      if (!isStreaming) {
        onSend(held.content, held.attachments, held.permissionMode);
        return;
      }
      const taskId = activeTask?.id;
      const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
      if (!taskId || !api?.steerTask) {
        queue.restore(held);
        toast.error("Could not steer the run", {
          description: !taskId
            ? "This session has no active task to steer yet."
            : "Steering is unavailable in this build.",
        });
        return;
      }
      void api
        .steerTask({
          taskId,
          text: held.content,
          ...(held.attachments?.length ? { attachments: held.attachments } : {}),
        })
        .catch((err: unknown) => {
          queue.restore(held);
          toast.error("Steer didn't reach the agent", {
            description: err instanceof Error ? err.message : undefined,
          });
        });
    },
    [queue, isStreaming, onSend, activeTask],
  );

  /* — Edit from the dock: the held prompt leaves the queue and returns to
       the field, caret at its end, ready to be reworked. Attachments cannot
       be re-adopted by the staging hook, so only the text returns (the same
       rule the running steer rows follow). — */
  const editQueuedPrompt = useCallback(
    (id: string) => {
      const held = queue.take(id);
      if (!held) return;
      restoreDraft(held.content);
    },
    [queue, restoreDraft],
  );

  return (
    <MotionConfig reducedMotion={reducedMotion ? "always" : "never"}>
      <div ref={rootRef} className="flex flex-col">
        {/* the /target run this session follows: target, stage ladder and the
            real sub-agent runs, read from the task record and the registry */}
        {activeTask?.id && (
          <div className="px-1 pb-1.5">
            <TargetModeStrip taskId={activeTask.id} />
          </div>
        )}
        {/* — steers queued in the running turn wait directly above the
            composer box; each row carries its own three verbs: Steer now
            (send it into the reply), Edit (pull the text back into the
            field) and Delete (withdraw it). The workspace chip lives below
            the box instead. — */}
        {pendingSteers && pendingSteers.length > 0 && (
          <div className="px-1 pb-1.5">
            <section
              aria-label="Queued for this reply"
              className="overflow-hidden rounded-[14px] border border-border/80 bg-card/90 shadow-[0_1px_2px_-1px_var(--elev-shade)]"
            >
              <div className="flex items-center gap-1.5 border-b border-border/60 bg-secondary/30 px-2.5 py-1.5 text-[length:var(--t-11)] text-muted-foreground">
                <Reply className="size-3 shrink-0" strokeWidth={1.8} aria-hidden />
                <span className="font-medium tabular-nums text-foreground">
                  {pendingSteers.length} queued for this reply
                </span>
                <span className="truncate">· joins the reply in progress</span>
              </div>
              <ul className="flex flex-col gap-1 p-1">
                {pendingSteers.map((steer) => (
                  <li
                    key={steer.id}
                    className={cn(
                      "flex min-h-9 w-full items-center gap-1.5 rounded-[var(--shape-control)] border border-border/60 bg-background/50 pl-2.5 pr-1",
                      "transition-[border-color,background-color] duration-150 ease-out",
                      "hover:border-border hover:bg-secondary/30 focus-within:border-border focus-within:bg-secondary/30",
                      "motion-reduce:transition-none",
                    )}
                  >
                    <span
                      title={steer.content}
                      className="min-w-0 flex-1 truncate text-[length:var(--t-12)] text-foreground"
                    >
                      {steer.content}
                    </span>
                    {steer.attachments?.length ? (
                      <span
                        className="shrink-0 rounded-[var(--shape-chip)] border border-border/70 bg-secondary/60 px-1.5 py-0.5 text-[length:var(--t-11)] tabular-nums text-muted-foreground"
                        title={`${steer.attachments.length} attached file${steer.attachments.length === 1 ? "" : "s"}`}
                      >
                        +{steer.attachments.length} file{steer.attachments.length === 1 ? "" : "s"}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => onSteerNow?.(steer.id)}
                      disabled={!onSteerNow}
                      aria-label={`Steer now: ${steer.content}`}
                      title="Send into the reply now"
                      className={cn(
                        "inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--shape-control)] border border-border bg-card px-2",
                        "text-[length:var(--t-11)] font-medium text-foreground",
                        "transition-[background-color,border-color] duration-150 ease-out",
                        "hover:border-foreground/25 hover:bg-secondary/70",
                        "disabled:pointer-events-none disabled:opacity-50",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                        "motion-reduce:transition-none",
                      )}
                    >
                      <CornerDownLeft className="size-3" strokeWidth={1.8} aria-hidden />
                      Steer now
                    </button>
                    <button
                      type="button"
                      onClick={() => editQueuedSteer(steer)}
                      aria-label={`Edit queued steer: ${steer.content}`}
                      title="Edit in the message field"
                      className="flex size-7 shrink-0 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-colors duration-150 ease-out hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none"
                    >
                      <Pencil className="size-3" strokeWidth={1.8} aria-hidden />
                    </button>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <button
                          type="button"
                          disabled={!onCancelSteer}
                          aria-label={`Delete queued steer: ${steer.content}`}
                          title="Delete queued steer"
                          className="flex size-7 shrink-0 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-colors duration-150 ease-out hover:bg-accent hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none"
                        >
                          <Trash2 className="size-3" strokeWidth={1.8} aria-hidden />
                        </button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Delete this queued steer?</AlertDialogTitle>
                          <AlertDialogDescription>
                            "{steer.content.trim()}" will not be sent with this reply.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Keep it</AlertDialogCancel>
                          <AlertDialogAction
                            className={cn(buttonVariants({ variant: "destructive", size: "sm" }))}
                            onClick={() => onCancelSteer?.(steer.id)}
                          >
                            Delete steer
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        )}
        {/* — prompts held while the turn runs: oldest first, each row able to
            send now, return to the field, or be withdrawn. Rendered right
            above the composer box, under any steer already in the run. — */}
        {queue.items.length > 0 && (
          <div className="px-1 pb-1.5">
            <QueuedPromptDock
              items={queue.items}
              onSendNow={sendQueuedNow}
              onEdit={editQueuedPrompt}
              onDelete={queue.remove}
              busy={isStreaming}
            />
          </div>
        )}
            <div
        ref={boxRef}
        aria-busy={isStreaming}
        data-state={isStreaming ? "streaming" : "idle"}
        onDragEnter={onDragEnter}
        onDragLeave={onDragLeave}
        onDragOver={onDragOver}
        onDrop={onDrop}
        style={manualHeight !== null ? { height: manualHeight } : undefined}
        data-dropping={dropping || undefined}
        className="si-write flex flex-col"
      >
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize composer"
          aria-valuemin={116}
          aria-valuemax={520}
          title="Pull, or use the arrow keys, to make more room"
          tabIndex={0}
          onPointerDown={startResize}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp") nudgeHeight(24);
            else if (e.key === "ArrowDown") nudgeHeight(-24);
            else if (e.key === "Home") setManualHeight(116);
            else if (e.key === "End") setManualHeight(520);
            else return;
            e.preventDefault();
          }}
          onDoubleClick={() => setManualHeight(null)}
          className="si-write-pull"
        />
        {/* —— staged files —— chips docked above the field —— */}
        <AnimatePresence initial={false}>
          {attachments.length > 0 && (
            <motion.div
              key="attachment-chips"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: DUR_FAST, ease: EASE_SMOOTH }}
              className="overflow-hidden"
            >
              <div className="flex flex-wrap gap-1.5 px-2 pb-2 pt-2">
                {attachments.map((file) => (
                  <StagedChip key={file.id} file={file} onRemove={removeAttachment} />
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* —— replying to a message: the quoted context rides above the field,
             dismissible, and leaves with the send it belongs to —— */}
        {reply && (
          <div
            role="group"
            aria-label={`Replying to ${reply.author}`}
            className="mx-1.5 mb-1.5 mt-1.5 flex items-stretch gap-2 rounded-[var(--shape-control)] border border-border/80 bg-secondary/40 py-1.5 pl-2 pr-1"
          >
            <span aria-hidden className="w-[2px] shrink-0 rounded-full bg-foreground/25" />
            <Reply
              className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
              strokeWidth={1.8}
              aria-hidden
            />
            <div className="min-w-0 flex-1">
              <p className="text-[length:var(--t-11)] font-medium text-foreground">
                Replying to {reply.author}
              </p>
              <p
                title={reply.content}
                className="truncate text-[length:var(--t-11)] text-muted-foreground"
              >
                {reply.content}
              </p>
            </div>
            <button
              type="button"
              onClick={clearReply}
              aria-label="Cancel reply"
              title="Cancel reply"
              className="flex size-6 shrink-0 items-center justify-center self-center rounded-[var(--shape-control)] text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none"
            >
              <X className="size-3.5" strokeWidth={2} aria-hidden />
            </button>
          </div>
        )}

        <label htmlFor="session-composer-input" className="sr-only">
          Message the session
        </label>
        <div className="si-write-line flex-1">
          <ModesMenu
            disabled={routePending}
            permissionPlanActive={permission === "read"}
            onTogglePlan={togglePlan}
            onInsertText={insertTextAtEnd}
            onAddFile={() => chooseFiles(pickFiles)}
            onAddFolder={chooseWorkFolder}
            goalAllowed={modeCapabilities(mode).handsOff}
          />
        <textarea
          id="session-composer-input"
          ref={taRef}
          role="combobox"
          aria-expanded={slashOpen || mentionOpen}
          aria-haspopup="listbox"
          aria-controls={mentionOpen ? "session-mention-hints" : "session-slash-hints"}
          aria-activedescendant={
            slashOpen
              ? `session-slash-${slashHints[Math.max(slashIndex, 0)]?.cmd.slice(1)}`
              : mentionOpen
                ? `session-mention-${mentionHints[Math.max(mentionIndex, 0)]?.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`
                : undefined
          }
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setCaretPos(e.target.selectionStart ?? e.target.value.length);
            setSlashIndex(-1); // every keystroke resets the walk
            setSlashDismissed(false); // typing again re-opens the row
            setMentionIndex(-1);
            setMentionDismissed(false);
          }}
          onSelect={(e) => setCaretPos(e.currentTarget.selectionStart ?? value.length)}
          onKeyDown={handleKeyDown}
          onPaste={onPaste}
          rows={1}
          placeholder={isStreaming ? "Continue this task…" : `Message ${agent.name}…`}
          style={manualHeight !== null ? { height: "100%", maxHeight: "none" } : undefined}
          className={cn("scrollbar-minimal composer-quiet", manualHeight === null && "max-h-44")}
        />
          <button
            type="button"
            data-state={primary}
            data-ready={primary !== "send" || ready || undefined}
            aria-busy={steerPending || undefined}
            aria-keyshortcuts={primary === "stop" ? "Escape" : undefined}
            onClick={primary === "stop" ? stopRun : () => void submit()}
            disabled={steering || (primary !== "stop" && !ready)}
            aria-label={
              primary === "stop"
                ? "Stop the stream"
                : primary === "steer"
                  ? "Steer now"
                  : "Send"
            }
            title={primary === "stop" ? "Stop (Esc twice)" : primary === "steer" ? "Steer now (Enter)" : undefined}
            className="si-send focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            <span aria-hidden data-off={primary !== "steer" || steerPending || undefined} className="si-send-word">
              Steer now
            </span>
            <ArrowUp aria-hidden data-off={primary !== "send" || steerPending || undefined} className="size-4" strokeWidth={2.2} />
            <Square aria-hidden data-off={primary !== "stop" || undefined} className="size-3 fill-current" strokeWidth={0} />
            {steerPending && <KeySpinner visible />}
          </button>
        </div>
        {dropping && (
          <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-[inherit] bg-card/95 text-[length:var(--t-14)] font-medium text-foreground">
            Drop to add
          </div>
        )}
      </div>

      <HowItWorks
        agents={agents}
        agentId={agentId}
        onAgent={switchAgent}
        permission={permission}
        onPermission={choosePermission}
        model={{
          selected: selectedRoute,
          defaultRoute,
          onSelect: chooseModel,
          onMakeDefault: (model) => void persistDefaultModel(model),
          disabled: isStreaming || routePending,
          pending: routePending,
        }}
        aside={
          interrupt.armed ? (
            <span role="status" aria-live="polite" className="font-medium text-destructive">
              Press Esc again to stop
            </span>
          ) : isStreaming ? (
            <span data-composer-hint className="hidden lg:inline">
              {ready ? "Ctrl and Enter sends it afterwards" : "Esc twice stops it"}
            </span>
          ) : undefined
        }
      />
      </div>

      <PickMenu
        open={slashOpen}
        anchor={boxRef}
        listId="session-slash-hints"
        label="Slash commands"
        items={slashPicks}
        index={slashIndex}
        onPick={(at) => {
          const hint = slashHints[at];
          if (hint) applySlash(hint.cmd);
        }}
      />
      <PickMenu
        open={mentionOpen}
        anchor={boxRef}
        listId="session-mention-hints"
        label="Mentions"
        items={mentionPicks}
        index={mentionIndex}
        onPick={(at) => {
          const hint = mentionHints[at];
          if (hint) applyMention(hint);
        }}
      />
    </MotionConfig>
  );
}
