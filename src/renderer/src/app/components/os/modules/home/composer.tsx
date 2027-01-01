"use client";

import { firstSentence, peopleFirst } from "@/components/os/composer/mention-words";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatBytes } from "@/lib/format-bytes";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { toast } from "@/lib/orbit-toast";
import {
  AlertTriangle,
  ArrowUp,
  Attachment,
  Bot,
  Check,
  File,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  MessageSquare,
  BookOpen,
  X,
} from '@/components/ui/icons';
import type { LucideIcon } from '@/components/ui/icons';
import { useBootData } from "@/lib/stores/os-boot-store";
import { useWindowStore } from "@/lib/stores/window-store";
import {
  useSelfImpulse,
  OS_EVENTS,
  type ComposerPermission,
  type SettingsTab,
} from "@/lib/stores/os-store";
import type { ModuleId, OsAgent, OsModel } from "@/lib/types/selfimpulse";
import { DUR_BASE, DUR_FAST, EASE_SMOOTH, SPRING_SNAPPY } from "@/components/transitions";
import { EASE_ENTER, MOTION_TOKEN } from "@renderer/motion/timing";
import { launchMessage } from "@/lib/motion/send-flight";
import { cn } from "@/lib/utils";
import { engineForAgent, useAgentSettings } from "@/lib/agent-settings";
import { useAttachmentStaging } from "@/lib/use-attachment-staging";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";
import { onComposerSeed } from "@/lib/composer-seed";
import type { AttachmentRef, SkillSummary } from "@shared/types";
import { findTriggerToken, replaceTriggerToken, slashQueryMatches } from "@shared/composerTokens";
import { modeCapabilities } from "@shared/modes";
import { COMMAND_GROUPS, groupOfCommand, inPlainWords } from "../../composer/command-words";
import { chooseFiles, chooseWorkFolder, HowItWorks } from "../../composer/how-it-works";
import { PickMenu, type Pick } from "../../composer/pick-menu";
import { useAgentRoster } from "../session/local-agent";
import { ConfirmDialog } from "../../shared/vocab";
import { KeySpinner, ModelPicker, ModesMenu, PermissionKey, persistDefaultModel } from "./composer-controls";

/* ============================================================================
   HOME — The composer, docked at the bottom of the app
   ----------------------------------------------------------------------------
   The front door of the company: one quiet field, one solid send disc, zero
   clutter. No avatar parade — routing lives behind a few quiet keys that
   name who answers, what runs the turn and how much rope it gets.
   The field carries the house nano-details: a ghost placeholder layer that
   fades (never pops) the moment the first word lands, a caret in the field's
   own ink (the composer-quiet law), and an auto-grow that settles its height
   before the browser ever paints it. The attach clip stages real files as chips
   above the ask; the permission law sits behind one compact key (ask · auto ·
   read-only) instead of crowding the row. Enter hands off · ⌘⏎ always works ·
   Escape lets go of the field. The session module picks up the handoff
   through the workspace store (draftAgentId + composerDraft + the composer
   route).
   ========================================================================= */

/** textarea caps at roughly six rows before it scrolls */
const TEXTAREA_MAX_PX = 132;

/* ============================================================================
   ATTACHMENTS — files picked from disk, staged as file chips
   ========================================================================= */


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
  mode?: "chat" | "cowork" | "toggle";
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
  action?: "open-search" | "export" | "compact" | "plan";
};

const SLASH_COMMANDS: SlashCommand[] = [
  { cmd: "/init", blurb: "guided AGENTS.md setup — draft shown for approval first", insert: "Guided AGENTS.md setup: read this repo's structure and conventions first (list_files, search_files, read_file), draft AGENTS.md with build/test commands, architecture and house rules, and show me the draft for approval before writing anything — " },
  { cmd: "/review", blurb: "review changes [commit|branch|pr], defaults to uncommitted", requires: ["shell"], insert: "Review uncommitted changes and report findings: " },
  { cmd: "/goal", blurb: "create a goal, then keep working until its definition of done is met [pause|resume|clear]", requires: ["handsOff"], insert: "/goal " },
  { cmd: "/hands-off", blurb: "run unattended until done — prep protocol attached on send", requires: ["handsOff"], insert: "/hands-off " },
  { cmd: "/target", blurb: "state the outcome — research, build and verify until it is met", requires: ["handsOff"], insert: "/target " },
  { cmd: "/automation", blurb: "open Automations (Settings › Triggers)", requires: ["workspace"], module: "settings", settingsTab: "triggers" },
  { cmd: "/open", blurb: "Search files, commands, and sessions", shortcut: "Ctrl+K", action: "open-search" },
  { cmd: "/plan", blurb: "plan first — read-only permission", action: "plan", insert: "/plan " },
  { cmd: "/search", blurb: "scout the web", insert: "Search the web (web_search, with sources) for: " },
  { cmd: "/file", blurb: "read a workspace file", insert: "/file " },
  { cmd: "/crew", blurb: "dispatch sub-agents", insert: "Dispatch sub-agents (delegate_to_subagent) to: " },
  { cmd: "/ask", blurb: "ask me anything", insert: "/ask " },
  { cmd: "/think", blurb: "reason, research, write", mode: "chat" },
  { cmd: "/work", blurb: "files, shell, browser", mode: "cowork" },
  { cmd: "/cowork", blurb: "files, shell, browser", mode: "cowork" },
  { cmd: "/mode", blurb: "choose the Engine (Home or Work)", mode: "toggle" },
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
   "/hands-off <task>" first line — as a single line, so it lands as one
   parsed line instead of shifting the person's own checkpoint lines —
   and never before the command. `/goal <objective>` additionally creates
   a goal-graph record through the bridge before its hands-off send.
   ========================================================================= */

/** A command that needs a chat (rename, undo, copy…) is not offered here. */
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
   STAGED CHIPS — the honest theatre of a file landing on the dock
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
      className="size-3.5 shrink-0 text-muted-foreground/80"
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
  const sizeLabel = formatBytes(file.size ?? 0);
  /* the reference hover act: the glyph springs, the border lifts.
     Interruptible springs, static under reduced motion. */
  const [hovered, setHovered] = useState(false);
  const reduced = useAppReducedMotion();
  const glyphPose =
    hovered && !reduced
      ? { y: -1, rotate: -4, scale: 1.12 }
      : { y: 0, rotate: 0, scale: 1 };

  return (
    <motion.span
      role="listitem"
      layout
      initial={{ scale: 0.6, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={{ scale: 0.6, opacity: 0 }}
      transition={SPRING_SNAPPY}
      onHoverStart={() => setHovered(true)}
      onHoverEnd={() => setHovered(false)}
      className={cn(
        "group/chip relative inline-flex max-w-[280px] items-center gap-2 overflow-hidden rounded-[var(--shape-control)]",
        "border py-1 pl-1.5 pr-1 text-[length:var(--t-12)]",
        "transition-[border-color,background-color] duration-[var(--motion-base)] ease-out",
        scanning
          ? "border-foreground/25 bg-secondary/70"
          : "border-border bg-secondary/50",
        "hover:border-foreground/30 hover:bg-secondary/70",
      )}
    >
      {scanning && <span className="upload-scanline" aria-hidden />}
      <span
        aria-hidden
        className="flex size-6 shrink-0 items-center justify-center rounded-[6px] border border-border/70 bg-card"
      >
        <motion.span
          animate={glyphPose}
          transition={SPRING_SNAPPY}
          className="inline-flex items-center"
        >
          {renderFileGlyph(file.name)}
        </motion.span>
      </span>
      <span
        className="min-w-0 flex-1 truncate font-medium text-foreground"
        title={file.name}
      >
        {file.name}
      </span>
      <span className="shrink-0 tabular-nums text-[length:var(--t-11)] text-muted-foreground">
        {sizeLabel}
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
              transition={SPRING_SNAPPY}
              className="inline-flex items-center gap-1 text-[length:var(--t-11)] text-muted-foreground"
            >
              <Check className="size-3 text-success" strokeWidth={2.4} aria-hidden />
              Ready
            </motion.span>
          )}
        </AnimatePresence>
      </span>
      <ConfirmDialog
        trigger={
          <button
            type="button"
            aria-label={`Remove ${file.name}`}
            title={`Remove ${file.name}`}
            className={cn(
              "flex size-7 shrink-0 items-center justify-center rounded-full",
              "text-muted-foreground transition-[opacity,transform,background-color,color] duration-150",
              "opacity-80 hover:bg-accent hover:text-foreground hover:opacity-100",
              "focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
            )}
          >
            <X className="size-3.5" strokeWidth={2.2} aria-hidden />
          </button>
        }
        title={`Remove ${file.name}?`}
        description="It will not be attached to this message. The copy on your disk stays where it is."
        confirmLabel={`Remove ${file.name}`}
        onConfirm={() => onRemove(file.id)}
      />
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

/** the primary agent is the default listener; none when the roster is empty */
function primaryAgent(agents: OsAgent[]): OsAgent | undefined {
  return agents.find((a) => a.isPrimary) ?? agents[0];
}

/** who can answer from the routing menu: the primary agent first, then the
    active roster, freshest activity first — sleeping agents stay out. */
function routingPool(agents: OsAgent[]): OsAgent[] {
  return agents
    .filter((a) => a.isPrimary || a.status === "active")
    .sort((a, b) => {
      if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
      return Date.parse(b.stats.lastActiveAt) - Date.parse(a.stats.lastActiveAt);
    });
}

export function HomeComposer() {
  const setModule = useSelfImpulse((s) => s.setModule);
  const setComposerDraft = useSelfImpulse((s) => s.setComposerDraft);
  const setDraftAgentId = useSelfImpulse((s) => s.setDraftAgentId);
  const setDraftAttachments = useSelfImpulse((s) => s.setDraftAttachments);
  const reducedMotion = useAppReducedMotion();

  const { sessions, defaultProviderId, defaultModel } = useBootData();
  /* the same roster an open chat offers, agents you made included */
  const agents = useAgentRoster();
  const pool = useMemo(() => routingPool(agents), [agents]);
  const primary = useMemo(() => primaryAgent(agents), [agents]);

  /* the composer route: mode, model and permission live in the workspace
     store so the choice survives the handoff from Home into the session */
  const composerMode = useSelfImpulse((s) => s.composerMode);
  const setComposerMode = useSelfImpulse((s) => s.setComposerMode);
  const composerModel = useSelfImpulse((s) => s.composerModel);
  const setComposerModel = useSelfImpulse((s) => s.setComposerModel);
  const composerPermission = useSelfImpulse((s) => s.composerPermission);
  const setComposerPermission = useSelfImpulse((s) => s.setComposerPermission);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = agents.find((a) => a.id === selectedId) ?? primary ?? null;
  const selectedName = selected?.name ?? "no agent";
  /* The engine is a property of the agent, not a switch on this rail: the
     composer follows the chosen agent's engine. With no roster there is no
     agent to read, so the stored route stays the honest fallback. */
  const agentSettings = useAgentSettings();
  const selectedEngine = selected
    ? engineForAgent(agentSettings, selected.id, "personal")
    : null;
  const effectiveMode =
    selectedEngine === "work" ? "cowork" : selectedEngine === "personal" ? "chat" : composerMode;
  useEffect(() => {
    if (!selectedEngine) return;
    const next = selectedEngine === "work" ? "cowork" : "chat";
    if (useSelfImpulse.getState().composerMode !== next) setComposerMode(next);
  }, [selectedEngine, setComposerMode]);
  const defaultRoute = defaultModel
    ? { providerId: defaultProviderId ?? "", model: defaultModel }
    : null;
  const [text, setText] = useState("");
  const [dropping, setDropping] = useState(false);

  /* ——— slash commands — a leading "/" opens the vocabulary row;
         ArrowUp/Down walk it, Tab/Enter complete, Esc folds it away ——— */
  const [slashIndex, setSlashIndex] = useState(-1);
  const [slashDismissed, setSlashDismissed] = useState(false);
  /* ——— "@/ mentions" — an "@" at a word boundary opens the same kind of
     row: teammates (picked mentions also route this draft to them) and
     previous sessions, inserted as text tokens ——— */
  const [mentionIndex, setMentionIndex] = useState(-1);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [caretPos, setCaretPos] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const ready = text.trim().length > 0;

  /* ——— staged attachments, riding above the ask ——— */
  const {
    attachments,
    error: stagingError,
    stageFiles,
    pickFiles,
    removeAttachment,
    clear,
    dismissError,
  } = useAttachmentStaging();

  const taRef = useRef<HTMLTextAreaElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  /* ——— trigger tokens: a "/" or "@" at a word boundary, anywhere in the
         draft, ending at the caret. The first space after the token
         retires the row; completion replaces only the token span ——— */
  const triggerToken = useMemo(() => findTriggerToken(text, caretPos), [text, caretPos]);
  const slashHints = useMemo(() => {
    if (triggerToken?.kind !== "/") return [];
    const caps = modeCapabilities(effectiveMode);
    return COMMANDS.filter(
      (c) =>
        (c.requires ?? []).every((key) => caps[key]) &&
        slashQueryMatches(c.cmd, `${c.blurb} ${c.was}`, triggerToken.query),
    );
  }, [triggerToken, effectiveMode]);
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
        domId: `home-slash-${c.cmd.slice(1)}`,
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
          domId: `home-mention-${m.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`,
          group: m.icon === "skill" ? "Skills" : m.icon === "agent" ? "Agents" : "Chats",
          lead: m.label,
          detail: m.icon === "session" ? "" : firstSentence(m.detail),
          icon: <Glyph size={16} strokeWidth={1.7} aria-hidden />,
        };
      }),
    [mentionHints],
  );

  /* ——— completing a command rewrites the field with the word plus the
         space that closes the row, and hands the caret straight back ——— */
  const setSettingsTab = useSelfImpulse((s) => s.setSettingsTab);
  const setSearchOpen = useSelfImpulse((s) => s.setSearchOpen);
  const requestNewSession = useSelfImpulse((s) => s.requestNewSession);

  const applySlash = (cmd: string) => {
    const entry = SLASH_COMMANDS.find((c) => c.cmd === cmd);
    const token = triggerToken;
    /* Action commands run now instead of being sent as prompt text; only
       the token span leaves the field — surrounding draft text survives. */
    if (entry?.mode || entry?.module || entry?.fresh) {
      if (entry.mode) {
        setComposerMode(entry.mode === "toggle" ? (composerMode === "chat" ? "cowork" : "chat") : entry.mode);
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
      const next = token ? replaceTriggerToken(text, token, "") : "";
      setText(next);
      setCaretPos(token?.start ?? 0);
      setSlashIndex(-1);
      setSlashDismissed(false);
      requestAnimationFrame(() => taRef.current?.focus());
      return;
    }
    /* Host actions run here; on Home there is no session yet, so the
       session-bound ones say so instead of pretending. */
    if (entry?.action === "open-search") {
      setText(token ? replaceTriggerToken(text, token, "") : "");
      setCaretPos(token?.start ?? 0);
      setSlashIndex(-1);
      setSlashDismissed(false);
      setSearchOpen(true);
      return;
    }
    if (entry?.action === "export" || entry?.action === "compact") {
      setText(token ? replaceTriggerToken(text, token, "") : "");
      setCaretPos(token?.start ?? 0);
      setSlashIndex(-1);
      setSlashDismissed(false);
      toast.message(entry.action === "export" ? "Export needs a session" : "Compact needs a session", {
        description:
          entry.action === "export"
            ? "Open a session first. /export there saves its full transcript as JSON."
            : "Open a session first. /compact there folds its history to free tokens.",
      });
      requestAnimationFrame(() => taRef.current?.focus());
      return;
    }
    /* /plan is the read-only law, applied now; the "/plan " insert stays so
       the typed task is stripped back off at submit (see submit) */
    if (entry?.action === "plan" && composerPermission !== "read") {
      setComposerPermission("read");
      toast.message("Plan mode on", {
        description: "Read-only — the agent plans first. Pick a different permission to allow edits.",
      });
    }
    const insert = entry?.insert ?? `${cmd} `;
    const next = token ? replaceTriggerToken(text, token, insert) : insert;
    const caret = (token?.start ?? 0) + insert.length;
    setText(next);
    setCaretPos(caret);
    setSlashIndex(-1);
    setSlashDismissed(false);
    requestAnimationFrame(() => {
      const el = taRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };

  /* ——— completing a mention swaps the "@…" token for the picked name and
         parks the caret right after it; an agent mention also routes this
         draft to that teammate ——— */
  const applyMention = (mention: Mention) => {
    const token = triggerToken;
    const insert = mention.insert;
    const next = token ? replaceTriggerToken(text, token, insert) : insert;
    const caret = (token?.start ?? 0) + insert.length;
    setText(next);
    setCaretPos(caret);
    setMentionIndex(-1);
    setMentionDismissed(false);
    if (mention.agentId) setSelectedId(mention.agentId);
    requestAnimationFrame(() => {
      const el = taRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };

  /* ——— a starter prompt writes one complete first line into the field and
         hands the caret straight back, so the operator edits instead of
         facing a blank composer ——— */
  useEffect(
    () =>
      onComposerSeed((seed) => {
        setText(seed);
        setSlashIndex(-1);
        setSlashDismissed(false);
        requestAnimationFrame(() => {
          const el = taRef.current;
          if (!el) return;
          el.focus();
          const end = el.value.length;
          el.setSelectionRange(end, end);
        });
      }),
    [],
  );

  /* ——— auto-grow: settled before paint (layout effect — the height is
       correct in the same frame it changes, never a flash of the stale
       one), never more than ~6 rows, then it scrolls. Growth lands
       instantly — typing must never feel rubber-banded — but a shrink
       (submit, cut, select-all-delete) eases the height back over one
       breath instead of snapping the dock ——— */
  const lastHeightRef = useRef(0);
  const heightAnimRef = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const el = taRef.current;
    if (!el) return;
    /* any in-flight ease is superseded by this measurement */
    heightAnimRef.current?.cancel();
    heightAnimRef.current = null;
    el.style.height = "0px";
    const next = Math.min(el.scrollHeight, TEXTAREA_MAX_PX);
    const prev = lastHeightRef.current;
    if (next < prev) {
      /* hold the old height for this frame (no flash of the short one),
         then ease to the new one — the dock settles instead of jumping */
      el.style.height = `${prev}px`;
      const ease = el.animate(
        { height: [`${prev}px`, `${next}px`] },
        { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
      heightAnimRef.current = ease;
      ease.onfinish = () => {
        heightAnimRef.current = null;
        el.style.height = `${next}px`;
      };
    } else {
      el.style.height = `${next}px`;
    }
    lastHeightRef.current = next;
  }, [text, selectedId]);

  /* ——— the shell's "/" key (and anything else) focuses this composer ——— */
  useEffect(() => {
    const focus = () => {
      const el = taRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    };
    window.addEventListener(OS_EVENTS.focusComposer, focus);
    return () => window.removeEventListener(OS_EVENTS.focusComposer, focus);
  }, []);

  /* ——— drop: files falling onto the dock stage themselves as chips; a
         quiet counter-drop tint tells the operator the dock caught it ——— */
  const dragDepth = useRef(0);
  const onDragEnter = (e: React.DragEvent) => {
    if (!Array.from(e.dataTransfer.types).includes("Files")) return;
    dragDepth.current += 1;
    setDropping(true);
  };
  const onDragLeave = () => {
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDropping(false);
  };
  const onDragOver = (e: React.DragEvent) => {
    if (Array.from(e.dataTransfer.types).includes("Files")) e.preventDefault();
  };
  const onDrop = (e: React.DragEvent) => {
    if (!Array.from(e.dataTransfer.types).includes("Files")) return;
    e.preventDefault();
    dragDepth.current = 0;
    setDropping(false);
    const dropped = Array.from(e.dataTransfer.files ?? []);
    if (dropped.length > 0) void stageFiles(dropped);
  };

  /* ——— paste: clipboard files stage through the same bridge path — */
  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = Array.from(e.clipboardData.files ?? []);
    if (pasted.length === 0) return;
    e.preventDefault();
    void stageFiles(pasted);
  };

  /* ——— the handoff: write the draft, name the agent, open the session ——— */
  const submit = async () => {
    if (submitting || submittingRef.current) return;
    let draft = text.trim();
    if (!draft) {
      toast(`Write the first line for ${selectedName}`, {
        description:
          "A session starts with your message. The agent takes it from there.",
      });
      taRef.current?.focus();
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    try {
      /* /goal, /hands-off and /target are hands-off runs; only the Work
         engine allows them. Say so here instead of sending the runtime a
         command it must reject in Home. */
      if (!modeCapabilities(effectiveMode).handsOff && /^\/(goal|hands-off|target)\b/i.test(draft)) {
        toast.message("Goal runs need Work", {
          description: "Switch this chat to Work to run a goal hands-off.",
        });
        return;
      }
      /* bare "/goal" has no objective yet — prime the hands-off starter in the
         field instead of sending a dead literal into a new session */
      if (/^\/goal\s*$/i.test(draft)) {
        setText("/hands-off ");
        setCaretPos("/hands-off ".length);
        requestAnimationFrame(() => {
          const el = taRef.current;
          if (!el) return;
          el.focus();
          el.setSelectionRange("/hands-off ".length, "/hands-off ".length);
        });
        return;
      }
      /* /goal + /hands-off: the send carries the runtime's parsed form —
         "/hands-off <objective>" first line, prep protocol one line under it.
         A lone pause|resume|clear word stays the bare hands-off control text. */
      const goal = goalDirective(draft);
      if (goal?.kind === "control") {
        draft = `/hands-off ${goal.word}`;
      } else if (goal?.kind === "objective") {
        await createGoalRecord(goal.title, goal.definitionOfDone);
        draft = withHandsOffProtocol(`/hands-off ${goal.objective}`);
      } else {
        draft = withHandsOffProtocol(draft);
      }
      /* typed "/plan <task>" (menu flow pre-applies read in applySlash):
         read-only law on, token stripped, task sent plain */
      const plan = /^\/plan(?:\s+([\s\S]+))?$/i.exec(draft);
      if (plan) {
        if (composerPermission !== "read") {
          setComposerPermission("read");
          toast.message("Plan mode on", {
            description: "Read-only. The agent plans first. Pick a different permission to allow edits.",
          });
        }
        draft = (plan[1] ?? "").trim();
        if (!draft) {
          setText("");
          setCaretPos(0);
          taRef.current?.focus();
          return;
        }
      }
      const search = /^\/search\s+([\s\S]+)$/i.exec(draft);
      if (search) draft = `Search the web (web_search, with sources) for: ${search[1]!.trim()}`;
      const crew = /^\/crew\s+([\s\S]+)$/i.exec(draft);
      if (crew) draft = `Dispatch sub-agents (delegate_to_subagent) to: ${crew[1]!.trim()}`;
      const ask = /^\/ask(?:\s+([\s\S]+))?$/i.exec(draft);
      if (ask) {
        draft = (ask[1] ?? "").trim();
        if (!draft) {
          toast.message("Ask what?", { description: "Type your question after /ask." });
          taRef.current?.focus();
          return;
        }
      }
      /* staged files ride the draft into the session as their real refs — they
         land on the first user turn and the agent reads them before anything else */
      setDraftAttachments(attachments.length > 0 ? attachments : null);
      clear();
      if (selected) setDraftAgentId(selected.id);
      setComposerDraft(draft);
      launchMessage(draft, taRef.current);
      /* Home stays mounted behind the chat, so what was sent has to leave it */
      setText("");
      setModule("session");
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    /* while the slash row is open it owns the navigation keys */
    if (slashOpen) {
      if (e.key === "Escape") {
        e.preventDefault();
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
      if (e.key === "Enter" && !e.shiftKey) {
        /* Enter completes the walked (or first) hint — sending the raw
           "/th" query as a session message was the alternative, and it
           read as the slash menu ignoring the key it advertises. */
        e.preventDefault();
        const hint = slashHints[Math.max(slashIndex, 0)];
        if (hint) applySlash(hint.cmd);
        return;
      }
    }
    /* while the mention row is open it owns the same navigation keys */
    if (mentionOpen) {
      if (e.key === "Escape") {
        e.preventDefault();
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
    if (e.key === "Escape") {
      e.preventDefault();
      taRef.current?.blur();
      return;
    }
    if (e.key !== "Enter") return;
    if (e.metaKey || e.ctrlKey) {
      e.preventDefault(); // ⌘⏎ — the button's hint, honored in the field
      void submit();
      return;
    }
    if (!e.shiftKey) {
      e.preventDefault(); // Enter submits — Shift+Enter keeps the newline
      /* the marked row completes instead of sending; the first is marked
         until the arrows say otherwise */
      if (slashOpen) {
        const hint = slashHints[Math.max(slashIndex, 0)];
        if (hint) applySlash(hint.cmd);
        return;
      }
      if (ready) void submit();
    }
  };

  /* ——— the model route: picking one here is the next task's route, and the
         footer of the menu can also make it the workspace default (the one
         saveSettings write boot data is refreshed from) ——— */
  const chooseModel = (model: OsModel) => {
    setComposerModel({ providerId: model.providerId, model: model.name });
  };

  const makeDefaultModel = (model: OsModel) => {
    void persistDefaultModel(model);
  };

  const choosePermission = (permission: ComposerPermission) => {
    setComposerPermission(permission);
  };

  /* — the modes flyout writes into the field the same way a completed token
     does: appended at the end, caret parked right after it ——— */
  const insertTextAtEnd = (insert: string) => {
    const next = text + insert;
    setText(next);
    setCaretPos(next.length);
    requestAnimationFrame(() => {
      const el = taRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.length, next.length);
    });
  };

  /* — Plan is the read-only law: on while read, back to manual approval off ——— */
  const togglePlan = () => {
    choosePermission(composerPermission === "read" ? "ask" : "read");
  };

  const placeholder = pool.length > 0 ? `What should ${selectedName} do?` : "What do you need done?";

  return (
    <MotionConfig reducedMotion={reducedMotion ? "always" : "never"}>
    <section
      aria-label="New session composer"
      className="relative"
      onKeyDown={(e) => {
        /* ⌘⏎ works even when the caret is not in the field but the dock has
           focus. If the field already handled it, the event merely bubbled:
           submitting again would double-fire. */
        if (e.defaultPrevented) return;
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault();
          void submit();
        }
      }}
    >
      <PickMenu
        open={slashOpen}
        anchor={boxRef}
        listId="home-slash-hints"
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
        listId="home-mention-hints"
        label="Mentions"
        items={mentionPicks}
        index={mentionIndex}
        onPick={(at) => {
          const hint = mentionHints[at];
          if (hint) applyMention(hint);
        }}
      />
      <div
        ref={boxRef}
        onDragEnter={onDragEnter}
        onDragLeave={onDragLeave}
        onDragOver={onDragOver}
        onDrop={onDrop}
        onPointerMove={(e) => {
          if (reducedMotion || e.pointerType !== "mouse") return;
          const rect = e.currentTarget.getBoundingClientRect();
          e.currentTarget.style.setProperty("--cx", `${Math.round(e.clientX - rect.left)}px`);
          e.currentTarget.style.setProperty("--cy", `${Math.round(e.clientY - rect.top)}px`);
        }}
        data-dropping={dropping || undefined}
        className="si-write"
      >
        {/* a file that could not be added says so, and stays until dismissed */}
        {stagingError && (
          <div
            role="status"
            className="mx-1.5 mb-1 mt-1.5 flex items-start gap-2 px-1 text-[length:var(--t-12)] text-foreground"
          >
            <AlertTriangle className="mt-1.5 size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
            <p className="min-w-0 flex-1 py-1 leading-snug">{stagingError}</p>
            <button
              type="button"
              onClick={dismissError}
              aria-label="Dismiss attachment error"
              title="Dismiss"
              className="flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <X className="size-3.5" strokeWidth={2.2} aria-hidden />
            </button>
          </div>
        )}
        {/* ——— staged files — chips docked above the ask ——— */}
        <AnimatePresence initial={false}>
          {attachments.length > 0 && (
            <motion.div
              key="attachment-chips"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: MOTION_TOKEN.fast.ms / 1000, ease: EASE_ENTER }}
              className="overflow-hidden"
            >
              <div
                role="list"
                aria-label="Attached files"
                className="flex flex-wrap gap-1.5 px-1.5 pb-2 pt-1"
              >
                {attachments.map((file) => (
                  <StagedChip key={file.id} file={file} onRemove={removeAttachment} />
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Round eleven: the field is a card, not a line — the ask owns the
            top row and every key lives in the bar under it (attach, the
            permission law, the model), so the composer reads at a glance:
            write, then choose how. */}
        <div className="si-write-field">
          <textarea
            ref={taRef}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setCaretPos(e.target.selectionStart ?? e.target.value.length);
              setSlashIndex(-1); // every keystroke resets the walk
              setSlashDismissed(false); // typing again re-opens the row
              setMentionIndex(-1);
              setMentionDismissed(false);
            }}
            onSelect={(e) => setCaretPos(e.currentTarget.selectionStart ?? text.length)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            placeholder={placeholder}
            rows={1}
            role="combobox"
            aria-expanded={slashOpen || mentionOpen}
            aria-haspopup="listbox"
            aria-controls={mentionOpen ? "home-mention-hints" : "home-slash-hints"}
            aria-activedescendant={
              slashOpen
                ? `home-slash-${slashHints[Math.max(slashIndex, 0)]?.cmd.slice(1)}`
                : mentionOpen
                  ? `home-mention-${mentionHints[Math.max(mentionIndex, 0)]?.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`
                  : undefined
            }
            aria-label={`Message for ${selectedName}`}
            className="scrollbar-minimal composer-quiet"
          />
        </div>
        <div className="si-write-bar">
          <ModesMenu
            permissionPlanActive={composerPermission === "read"}
            onTogglePlan={togglePlan}
            onInsertText={insertTextAtEnd}
            onAddFile={() => chooseFiles(pickFiles)}
            onAddFolder={chooseWorkFolder}
            goalAllowed={modeCapabilities(effectiveMode).handsOff}
          />
          <button
            type="button"
            onClick={() => chooseFiles(pickFiles)}
            aria-label="Attach files"
            title="Attach files"
            className="si-write-key focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            <Attachment className="size-4" strokeWidth={1.8} aria-hidden />
          </button>
          <PermissionKey value={composerPermission} onChange={choosePermission} bare />
          <span className="min-w-2 flex-1" aria-hidden />
          <ModelPicker
            selected={composerModel}
            defaultRoute={defaultRoute}
            onSelect={chooseModel}
            onMakeDefault={makeDefaultModel}
            bare
          />
          <button
            type="button"
            onClick={() => void submit()}
            disabled={!ready || submitting}
            aria-busy={submitting || undefined}
            data-ready={ready || undefined}
            aria-label={ready ? `Start session with ${selectedName}` : "Write a message first"}
            className="si-send focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            <ArrowUp aria-hidden data-off={submitting || undefined} className="size-4" strokeWidth={2.2} />
            {submitting && <KeySpinner visible />}
          </button>
        </div>
        {dropping && (
          <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-[inherit] bg-card/95 text-[length:var(--t-14)] font-medium text-foreground">
            Drop to add
          </div>
        )}
      </div>

      <HowItWorks
        agents={pool}
        agentId={selected?.id ?? null}
        onAgent={setSelectedId}
        permission={composerPermission}
        compact
        aside={text.length > 2000 ? `${text.length.toLocaleString()} letters` : undefined}
      />
    </section>
    </MotionConfig>
  );
}
