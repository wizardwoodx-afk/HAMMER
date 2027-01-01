"use client";

/* ============================================================================
   AGENT KNOWLEDGE — what an agent knows before you say a word
   ----------------------------------------------------------------------------
   Two parts, kept apart on purpose:

   · The standing brief — text stored on the coworker as its `instructions`,
     so every session with that agent starts with it (main-process prompt).
   · The attachments — files, links and notes the owner picked. The files
     stay where they are; their paths ride along in the brief, and the agent
     is told to open them when relevant and to say so when it cannot.

   A local copy per agent (this computer, like faces and the matrix) keeps
   the attachments editable even where no coworker record backs the agent,
   and rides chats started from the agent's own page.

   Research is a draft, never an auto-apply: a research chat digs the web,
   the owner reads it against its sources, and only then does it become the
   brief. Deeper digging is capped and must quote its evidence — more
   searches do not make a brief more true.
   ========================================================================= */

import { create } from "zustand";

export type KnowledgeItemKind = "file" | "link" | "note";

export interface KnowledgeItem {
  id: string;
  kind: KnowledgeItemKind;
  label: string;
  ref: string;
}

export interface AgentKnowledge {
  brief: string;
  items: KnowledgeItem[];
  sources: string[];
  researchTaskId?: string;
  updatedAt?: string;
}

export const EMPTY_KNOWLEDGE: AgentKnowledge = { brief: "", items: [], sources: [] };

const KNOWLEDGE_KEY = "selfimpulse:agent-knowledge:v1";
/** The bridge schema's bound for standing instructions. */
export const INSTRUCTIONS_LIMIT = 12000;

const ITEMS_HEADER =
  "Standing knowledge attached by the owner — open or read these when they are relevant; if one cannot be opened, say so instead of guessing:";

function itemsBlock(items: readonly KnowledgeItem[]): string {
  if (items.length === 0) return "";
  const lines = items.map((item) => {
    const what = item.kind === "file" ? "File" : item.kind === "link" ? "Link" : "Note";
    return `- ${what}: ${item.label}${item.ref && item.ref !== item.label ? ` (${item.ref})` : ""}`;
  });
  return `${ITEMS_HEADER}\n${lines.join("\n")}`;
}

/** The brief plus its attachments, exactly as stored as standing instructions. */
export function composeInstructions(brief: string, items: readonly KnowledgeItem[]): string {
  const head = brief.trim();
  const block = itemsBlock(items);
  const joined = [head, block].filter(Boolean).join("\n\n");
  return joined.length > INSTRUCTIONS_LIMIT ? joined.slice(0, INSTRUCTIONS_LIMIT) : joined;
}

/** The brief inside stored instructions (the attachments block cut away). */
export function briefFromInstructions(instructions: string | undefined | null): string {
  if (!instructions) return "";
  const at = instructions.indexOf(ITEMS_HEADER);
  return (at === -1 ? instructions : instructions.slice(0, at)).trim();
}

/** Attachments ride a chat started from the agent's page for agents whose
 *  brief is not (only) stored on a coworker record. */
export function framingForChat(
  agentName: string,
  knowledge: AgentKnowledge | undefined,
  draft: string,
  attachedInstructions?: string | null,
): string {
  if (!knowledge) return draft;
  const standing = composeInstructions(knowledge.brief, knowledge.items);
  if (!standing) return draft;
  /* already attached to the coworker record: it travels as the standing
     system instructions, so prepending it again would duplicate it */
  if (attachedInstructions && attachedInstructions.trim().startsWith(standing.trim())) {
    return draft;
  }
  return `Standing brief for ${agentName}, from its Knowledge tab:\n${standing}\n\n---\n${draft}`;
}

/** Every distinct http(s) URL in a piece of text, in order of appearance. */
export function extractSources(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s<>"')\]]+/g) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of found) {
    const url = raw.replace(/[.,;:]+$/, "");
    if (seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

export type ResearchDepth = "quick" | "deep";

export interface ResearchBriefInput {
  agentName: string;
  job: string;
  description?: string;
  audience: string;
  mainJobs: string;
  avoid: string;
  depth: ResearchDepth;
}

/**
 * The research chat's commission. The accuracy rules are the point: capped
 * digging, quoted evidence behind load-bearing claims, and "Not verified"
 * instead of smoothing over — the owner checks the quotes before anything
 * becomes the brief.
 */
export function buildResearchPrompt(input: ResearchBriefInput): string {
  const sources = input.depth === "quick" ? "about 6" : "about 12";
  const role = input.job.trim() || "specialist";
  return [
    `Research the role of a ${role}${input.agentName ? ` for an agent called ${input.agentName}` : ""}, and write its standing brief.`,
    input.description?.trim() ? `What the owner already says it is for: ${input.description.trim()}` : "",
    input.audience.trim() ? `Who it serves: ${input.audience.trim()}` : "",
    input.mainJobs.trim() ? `Its main jobs: ${input.mainJobs.trim()}` : "",
    input.avoid.trim() ? `It must never: ${input.avoid.trim()}` : "",
    "",
    `Use web search and check ${sources} sources (${input.depth === "deep" ? "deep: slower, broader — the cap still stands" : "quick: fewer sources, faster"}).`,
    "Accuracy rules — these matter more than covering everything:",
    "- A link that opens proves nothing. For each load-bearing claim, quote the exact supporting line from the page in your notes and cite it like [1].",
    "- Where sources disagree, or a claim cannot be checked against the page it cites, write \"Not verified\" beside it instead of smoothing it over.",
    "- Prefer primary or reputable sources over summaries of summaries, and say which kind each source is.",
    "- Do not invent the owner’s facts: their audience, tools and limits above are the only private facts you may use.",
    "",
    "Return exactly these headings, in this order:",
    "## Purpose — what good looks like, in 2–3 sentences",
    "## Day-to-day work — recurring jobs, most important first",
    "## Decisions — what it may decide alone, and what it must ask the owner about",
    "## Tone — how it writes and speaks",
    "## Guardrails — limits and never-dos",
    "## Sources — numbered list: URL — one line on what it supports",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The last assistant text in a task record, whatever shape its parts take. */
export function lastAssistantText(task: unknown): string {
  if (!task || typeof task !== "object") return "";
  const messages = (task as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) return "";
  const textOf = (content: unknown): string => {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content
        .map((part) => {
          if (typeof part === "string") return part;
          if (part && typeof part === "object") {
            const p = part as { text?: unknown; content?: unknown };
            if (typeof p.text === "string") return p.text;
            if (typeof p.content === "string") return p.content;
          }
          return "";
        })
        .join("");
    }
    return "";
  };
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i] as { role?: unknown; content?: unknown };
    if (message?.role !== "assistant") continue;
    const text = textOf(message.content).trim();
    if (text) return text;
  }
  return "";
}

/* ——— the per-agent record, kept on this computer ——— */

function isItem(value: unknown): value is KnowledgeItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<KnowledgeItem>;
  return (
    typeof item.id === "string" &&
    (item.kind === "file" || item.kind === "link" || item.kind === "note") &&
    typeof item.label === "string" &&
    typeof item.ref === "string"
  );
}

function readAll(): Record<string, AgentKnowledge> {
  try {
    const raw = localStorage.getItem(KNOWLEDGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, AgentKnowledge> = {};
    for (const [id, value] of Object.entries(parsed)) {
      const record = value as Partial<AgentKnowledge> | null;
      if (!record || typeof record !== "object") continue;
      out[id] = {
        brief: typeof record.brief === "string" ? record.brief : "",
        items: Array.isArray(record.items) ? record.items.filter(isItem) : [],
        sources: Array.isArray(record.sources)
          ? record.sources.filter((s): s is string => typeof s === "string")
          : [],
        researchTaskId: typeof record.researchTaskId === "string" ? record.researchTaskId : undefined,
        updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : undefined,
      };
    }
    return out;
  } catch {
    return {};
  }
}

function writeAll(byAgent: Record<string, AgentKnowledge>): void {
  try {
    localStorage.setItem(KNOWLEDGE_KEY, JSON.stringify(byAgent));
  } catch {
    /* storage unavailable — the knowledge still applies for this session */
  }
}

interface AgentKnowledgeState {
  byAgent: Record<string, AgentKnowledge>;
  setKnowledge: (agentId: string, patch: Partial<AgentKnowledge>) => void;
}

export const useAgentKnowledge = create<AgentKnowledgeState>((set, get) => ({
  byAgent: readAll(),
  setKnowledge: (agentId, patch) => {
    const current = get().byAgent[agentId] ?? EMPTY_KNOWLEDGE;
    const next: AgentKnowledge = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    const byAgent = { ...get().byAgent, [agentId]: next };
    writeAll(byAgent);
    set({ byAgent });
  },
}));

/** A fresh knowledge item with a collision-free id. */
let itemCounter = 0;
export function newKnowledgeItem(kind: KnowledgeItemKind, label: string, ref: string): KnowledgeItem {
  itemCounter += 1;
  return {
    id: `${kind}-${Date.now().toString(36)}-${itemCounter}`,
    kind,
    label: label.trim(),
    ref: ref.trim(),
  };
}
