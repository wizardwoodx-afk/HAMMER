"use client";

/* ============================================================================
   AGENTS module — one agent's knowledge
   ----------------------------------------------------------------------------
   The standing brief (stored as the coworker's instructions, so every chat
   with this agent starts with it), the files and links the owner attached,
   and the research flow that drafts a brief from the web. Research never
   applies itself: the owner reads the answer against its sources, ticks
   that the load-bearing quotes check out, and only then does it become the
   brief — and even then it is the Save button that attaches it.
   ========================================================================= */

import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { Check, FileText, Link2, NotebookText, Telescope, X } from "@/components/ui/icons";
import type { OsAgent } from "@/lib/types/selfimpulse";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { cn } from "@/lib/utils";
import { MicroLabel } from "./shared";
import { teammateBridge, useTeammates } from "./teammates";
import {
  briefFromInstructions,
  buildResearchPrompt,
  composeInstructions,
  EMPTY_KNOWLEDGE,
  extractSources,
  lastAssistantText,
  newKnowledgeItem,
  useAgentKnowledge,
  type KnowledgeItemKind,
  type ResearchDepth,
} from "./agent-knowledge";

const FOCUS =
  "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";

const KIND_LABEL: Record<KnowledgeItemKind, string> = {
  file: "File",
  link: "Link",
  note: "Note",
};

/** Stable comparison key for the attachment list (order, kind, label, ref). */
function itemSignature(items: readonly { kind: string; label: string; ref: string }[]): string {
  return items.map((i) => `${i.kind}\u0000${i.label}\u0000${i.ref}`).join("\u0001");
}

function KindIcon({ kind }: { kind: KnowledgeItemKind }) {
  const Icon = kind === "file" ? FileText : kind === "link" ? Link2 : NotebookText;
  return <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />;
}

export function DetailKnowledge({ agent }: { agent: OsAgent }) {
  const { teammates } = useTeammates();
  const coworker = teammates.find((entry) => entry.id === agent.id);
  const local = useAgentKnowledge((state) => state.byAgent[agent.id]) ?? EMPTY_KNOWLEDGE;
  const setKnowledge = useAgentKnowledge((state) => state.setKnowledge);
  const openSession = useSelfImpulse((state) => state.openSession);

  const storedBrief = briefFromInstructions(coworker?.instructions);
  const [brief, setBrief] = useState(() => local.brief || storedBrief);
  const briefTouched = useRef(false);
  /* the saved baseline: brief text plus the attachment list as last saved.
     Comparing against it makes attachment-only edits dirty too. */
  const baseline = useRef<{ brief: string; items: string }>({
    brief: (local.brief || storedBrief).trim(),
    items: itemSignature(local.items),
  });
  /* the coworker snapshot lands after first paint: seed the brief from it
     until the owner starts typing */
  useEffect(() => {
    if (!briefTouched.current && storedBrief && !brief) {
      setBrief(storedBrief);
      if (!baseline.current.brief) baseline.current.brief = storedBrief.trim();
    }
  }, [storedBrief, brief]);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<string | null>(null);

  /* a different agent: start from its own brief, never the last one's */
  const shownAgent = useRef(agent.id);
  useEffect(() => {
    if (shownAgent.current === agent.id) return;
    shownAgent.current = agent.id;
    const mine = useAgentKnowledge.getState().byAgent[agent.id];
    const seeded = mine?.brief || briefFromInstructions(coworker?.instructions);
    briefTouched.current = false;
    baseline.current = { brief: seeded.trim(), items: itemSignature(mine?.items ?? []) };
    setBrief(seeded);
    setSaveNote(null);
    setSavedAt(null);
    setResearchOpen(false);
    setDraft("");
    setDraftSources([]);
    setChecked(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.id]);

  const composed = useMemo(() => composeInstructions(brief, local.items), [brief, local.items]);
  const dirty =
    brief.trim() !== baseline.current.brief ||
    itemSignature(local.items) !== baseline.current.items;

  const currentItems = () =>
    useAgentKnowledge.getState().byAgent[agent.id]?.items ?? [];

  const addItems = (kind: KnowledgeItemKind, label: string, ref: string) => {
    const item = newKnowledgeItem(kind, label, ref);
    if (!item.label) return;
    setKnowledge(agent.id, { items: [...currentItems(), item] });
  };

  const pickAndAddFiles = async () => {
    const api = window.selfimpulse as
      | { pickFiles?: () => Promise<Array<{ name: string; path: string }>> }
      | undefined;
    if (typeof api?.pickFiles !== "function") {
      setSaveNote("File picking is not available in this window. Add links or notes instead.");
      return;
    }
    try {
      const refs = await api.pickFiles();
      if (refs.length === 0) return;
      setKnowledge(agent.id, {
        items: [
          ...currentItems(),
          ...refs.map((ref) => newKnowledgeItem("file", ref.name, ref.path)),
        ],
      });
    } catch (error) {
      setSaveNote(
        `Those files could not be added: ${error instanceof Error ? error.message : "the picker failed"}.`,
      );
    }
  };

  const saveBrief = async () => {
    if (saving) return;
    setSaving(true);
    setSaveNote(null);
    const instructions = composed;
    /* kept on this computer either way, so the attachments stay editable */
    setKnowledge(agent.id, { brief: brief.trim(), sources: local.sources });
    baseline.current = { brief: brief.trim(), items: itemSignature(local.items) };
    let attached = false;
    let attachNote: string | null = null;
    const update = teammateBridge()?.update;
    if (coworker && update) {
      try {
        await update({ id: agent.id, instructions });
        attached = true;
      } catch (error) {
        attachNote =
          error instanceof Error
            ? `Kept on this computer, but not attached to ${agent.name} yet: ${error.message}`
            : `Kept on this computer, but not attached to ${agent.name} yet.`;
      }
    }
    setSavedAt(new Date().toISOString());
    setSaving(false);
    if (attached) {
      const note = `Saved. Every new chat with ${agent.name} now starts with this brief.`;
      setSaveNote(note);
      toast.success(note);
    } else {
      setSaveNote(
        attachNote ??
          `Saved on this computer. ${agent.name} has no coworker record to attach it to, so it rides chats started from this page.`,
      );
    }
  };

  /* ——— research ——— */
  const [researchOpen, setResearchOpen] = useState(false);
  const [audience, setAudience] = useState("");
  const [mainJobs, setMainJobs] = useState("");
  const [avoid, setAvoid] = useState("");
  const [depth, setDepth] = useState<ResearchDepth>("quick");
  const [researchBusy, setResearchBusy] = useState(false);
  const [researchNote, setResearchNote] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [draftSources, setDraftSources] = useState<string[]>([]);
  const [checked, setChecked] = useState(false);
  const [loadingAnswer, setLoadingAnswer] = useState(false);

  const startResearch = async () => {
    if (researchBusy) return;
    const api = window.selfimpulse as
      | {
          createTask?: (input: {
            title: string;
            objective: string;
            mode: string;
            permissionMode: string;
            agentId?: string;
          }) => Promise<{ id: string }>;
          getTask?: (id: string) => Promise<unknown>;
        }
      | undefined;
    if (typeof api?.createTask !== "function") {
      setResearchNote("Research needs the desktop runner, which is not available in this window.");
      return;
    }
    setResearchBusy(true);
    setResearchNote(null);
    try {
      const prompt = buildResearchPrompt({
        agentName: agent.name,
        job: agent.title || agent.role,
        description: agent.description,
        audience,
        mainJobs,
        avoid,
        depth,
      });
      const task = await api.createTask({
        title: `Research the role of ${agent.name}`,
        objective: prompt,
        mode: "chat",
        permissionMode: "plan",
        agentId: agent.id,
      });
      setKnowledge(agent.id, { researchTaskId: task.id });
      setResearchNote(
        "The research chat is running with web search, read-only. When it settles, come back here and load its answer — nothing becomes the brief until you check it.",
      );
      openSession(task.id);
    } catch (error) {
      setResearchNote(
        `The research chat could not start: ${error instanceof Error ? error.message : "the runner refused it"}.`,
      );
    } finally {
      setResearchBusy(false);
    }
  };

  const loadAnswer = async () => {
    const taskId = local.researchTaskId;
    const api = window.selfimpulse as { getTask?: (id: string) => Promise<unknown> } | undefined;
    if (!taskId || typeof api?.getTask !== "function") {
      setResearchNote("No research chat to load from yet — start one above, or paste an answer instead.");
      return;
    }
    setLoadingAnswer(true);
    try {
      const task = await api.getTask(taskId);
      const text = lastAssistantText(task);
      if (!text) {
        setResearchNote("That chat has no answer yet. Wait for it to settle, then load again.");
        return;
      }
      setDraft(text);
      setDraftSources(extractSources(text));
      setChecked(false);
      setResearchNote(null);
    } catch (error) {
      setResearchNote(
        `The research answer could not be read: ${error instanceof Error ? error.message : "the chat store refused"}.`,
      );
    } finally {
      setLoadingAnswer(false);
    }
  };

  const useDraftAsBrief = () => {
    const text = draft.trim();
    if (!text) return;
    setBrief(text);
    setKnowledge(agent.id, { sources: draftSources });
    setSaveNote(
      "Draft loaded into the brief above. Read it once more, then press Save brief — that is what attaches it.",
    );
  };

  const [linkUrl, setLinkUrl] = useState("");
  const [noteLabel, setNoteLabel] = useState("");
  const [noteText, setNoteText] = useState("");

  return (
    <div className="space-y-6">
      <p className="max-w-2xl text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
        What {agent.name} knows before you say a word: a standing brief every chat starts with,
        plus the files and links you attach. Files stay where they are — {agent.name} opens them
        when they are relevant, and says so when it cannot.
      </p>

      {/* ——— the brief ——— */}
      <section aria-label="Standing brief" className="space-y-2.5">
        <div className="flex items-baseline justify-between gap-3">
          <MicroLabel>Standing brief</MicroLabel>
          <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            {composed.length.toLocaleString()} / 12,000
            {savedAt && !dirty ? " · saved" : ""}
          </span>
        </div>
        <textarea
          value={brief}
          onChange={(event) => {
            briefTouched.current = true;
            setBrief(event.target.value);
          }}
          rows={7}
          maxLength={12000}
          placeholder={`What ${agent.name} should always keep in mind: its purpose, how it should work, what it must never do…`}
          aria-label={`Standing brief for ${agent.name}`}
          className="composer-quiet block field-sizing-content max-h-96 min-h-32 w-full resize-y rounded-[var(--shape-card)] border border-border bg-secondary/30 px-3.5 py-3 text-[length:var(--t-14)] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground focus:bg-secondary/50"
        />
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void saveBrief()}
            disabled={saving || !dirty}
            className={cn(
              "inline-flex h-9 items-center gap-1.5 rounded-[var(--shape-control)] bg-primary px-4 text-[length:var(--t-13)] font-medium text-primary-foreground transition-[opacity,transform] duration-150 active:scale-[0.97] disabled:opacity-40",
              FOCUS,
            )}
          >
            {saving ? "Saving…" : "Save brief"}
          </button>
          <span className="text-[length:var(--t-12)] text-muted-foreground">
            Attachments you add below join the brief when you save.
          </span>
        </div>
        {saveNote && (
          <p role="status" className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            {saveNote}
          </p>
        )}
      </section>

      {/* ——— attached knowledge ——— */}
      <section aria-label="Attached knowledge" className="space-y-2.5">
        <MicroLabel count={local.items.length}>Attached files, links and notes</MicroLabel>
        {local.items.length === 0 ? (
          <p className="text-[length:var(--t-12)] text-muted-foreground">
            Nothing attached yet. Add the documents {agent.name} should know cold — price lists,
            policies, past work.
          </p>
        ) : (
          <ul className="divide-y divide-border/60 rounded-[var(--shape-card)] border border-border">
            {local.items.map((item) => (
              <li key={item.id} className="flex items-center gap-2.5 px-3.5 py-2.5">
                <KindIcon kind={item.kind} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[length:var(--t-13)] font-medium text-foreground">
                    {item.label}
                  </span>
                  {item.ref !== item.label && (
                    <span className="block truncate text-[length:var(--t-11)] text-muted-foreground" title={item.ref}>
                      {item.ref}
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-[length:var(--t-11)] text-muted-foreground">
                  {KIND_LABEL[item.kind]}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${item.label}`}
                  onClick={() =>
                    setKnowledge(agent.id, {
                      items: currentItems().filter((entry) => entry.id !== item.id),
                    })
                  }
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground",
                    FOCUS,
                  )}
                >
                  <X className="size-3.5" strokeWidth={1.9} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void pickAndAddFiles()}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-[var(--shape-control)] bg-foreground/[0.06] px-3 text-[length:var(--t-12)] font-medium text-foreground transition-colors hover:bg-foreground/[0.1]",
              FOCUS,
            )}
          >
            <FileText className="size-3.5" strokeWidth={1.8} aria-hidden />
            Add files
          </button>
          <label className="relative min-w-52 flex-1">
            <Link2 className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" strokeWidth={1.8} aria-hidden />
            <input
              value={linkUrl}
              onChange={(event) => setLinkUrl(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && linkUrl.trim()) {
                  addItems("link", linkUrl.trim(), linkUrl.trim());
                  setLinkUrl("");
                }
              }}
              placeholder="Paste a link it should know"
              aria-label="Link to attach"
              className="h-8 w-full rounded-[var(--shape-control)] bg-foreground/[0.06] pl-8 pr-2 text-[length:var(--t-12)] text-foreground outline-none placeholder:text-muted-foreground"
            />
          </label>
          <button
            type="button"
            disabled={!linkUrl.trim()}
            onClick={() => {
              addItems("link", linkUrl.trim(), linkUrl.trim());
              setLinkUrl("");
            }}
            className={cn(
              "h-8 rounded-[var(--shape-control)] px-3 text-[length:var(--t-12)] font-medium bg-foreground/[0.06] text-foreground transition-opacity disabled:opacity-40",
              FOCUS,
            )}
          >
            Add link
          </button>
        </div>

        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]">
          <input
            value={noteLabel}
            onChange={(event) => setNoteLabel(event.target.value)}
            placeholder="Note title"
            aria-label="Note title"
            className="h-8 rounded-[var(--shape-control)] bg-foreground/[0.06] px-2.5 text-[length:var(--t-12)] text-foreground outline-none placeholder:text-muted-foreground"
          />
          <input
            value={noteText}
            onChange={(event) => setNoteText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && noteLabel.trim() && noteText.trim()) {
                addItems("note", noteLabel, noteText);
                setNoteLabel("");
                setNoteText("");
              }
            }}
            placeholder="The note to keep, in one or two lines"
            aria-label="Note text"
            className="h-8 rounded-[var(--shape-control)] bg-foreground/[0.06] px-2.5 text-[length:var(--t-12)] text-foreground outline-none placeholder:text-muted-foreground"
          />
          <button
            type="button"
            disabled={!noteLabel.trim() || !noteText.trim()}
            onClick={() => {
              addItems("note", noteLabel, noteText);
              setNoteLabel("");
              setNoteText("");
            }}
            className={cn(
              "h-8 rounded-[var(--shape-control)] px-3 text-[length:var(--t-12)] font-medium bg-foreground/[0.06] text-foreground transition-opacity disabled:opacity-40",
              FOCUS,
            )}
          >
            Add note
          </button>
        </div>
      </section>

      {/* ——— research ——— */}
      <section aria-label="Research this role" className="space-y-2.5 rounded-[var(--shape-card)] border border-border bg-secondary/25 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <MicroLabel>
            <Telescope className="mr-1 inline size-3.5 -translate-y-px" strokeWidth={1.8} aria-hidden />
            Research the role on the web
          </MicroLabel>
          <button
            type="button"
            aria-expanded={researchOpen}
            onClick={() => setResearchOpen((open) => !open)}
            className={cn("text-[length:var(--t-12)] font-medium text-foreground underline decoration-border underline-offset-4", FOCUS)}
          >
            {researchOpen ? "Close" : "Set it up"}
          </button>
        </div>
        <p className="max-w-2xl text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          A research chat reads the web and drafts the brief with quoted evidence. You check its
          main sources before anything becomes the standing brief — a working link is not proof
          a page says what the draft claims.
        </p>

        {researchOpen && (
          <div className="space-y-3 pt-1">
            <div className="grid gap-2 sm:grid-cols-3">
              <label className="block">
                <span className="mb-1 block text-[length:var(--t-11)] font-medium text-muted-foreground">Who it serves</span>
                <input
                  value={audience}
                  onChange={(event) => setAudience(event.target.value)}
                  placeholder="Shop owners in Tamil Nadu"
                  className="h-8 w-full rounded-[var(--shape-control)] bg-foreground/[0.06] px-2.5 text-[length:var(--t-12)] text-foreground outline-none placeholder:text-muted-foreground"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-[length:var(--t-11)] font-medium text-muted-foreground">Its main jobs</span>
                <input
                  value={mainJobs}
                  onChange={(event) => setMainJobs(event.target.value)}
                  placeholder="Stock levels, supplier prices"
                  className="h-8 w-full rounded-[var(--shape-control)] bg-foreground/[0.06] px-2.5 text-[length:var(--t-12)] text-foreground outline-none placeholder:text-muted-foreground"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-[length:var(--t-11)] font-medium text-muted-foreground">It must never</span>
                <input
                  value={avoid}
                  onChange={(event) => setAvoid(event.target.value)}
                  placeholder="Promise a delivery date"
                  className="h-8 w-full rounded-[var(--shape-control)] bg-foreground/[0.06] px-2.5 text-[length:var(--t-12)] text-foreground outline-none placeholder:text-muted-foreground"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span role="group" aria-label="Research depth" className="inline-flex rounded-full bg-foreground/[0.06] p-0.5">
                {(["quick", "deep"] as ResearchDepth[]).map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={depth === option}
                    onClick={() => setDepth(option)}
                    className={cn(
                      "h-6 rounded-full px-3 text-[length:var(--t-11)] font-medium capitalize transition-colors",
                      depth === option ? "bg-foreground text-background" : "text-muted-foreground",
                      FOCUS,
                    )}
                  >
                    {option}
                  </button>
                ))}
              </span>
              <span className="text-[length:var(--t-11)] text-muted-foreground">
                {depth === "quick"
                  ? "About 6 sources. Faster; enough for a working brief."
                  : "About 12 sources. Slower and broader — not truer, so the quotes still need checking."}
              </span>
              <button
                type="button"
                onClick={() => void startResearch()}
                disabled={researchBusy}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-[var(--shape-control)] bg-primary px-3.5 text-[length:var(--t-12)] font-medium text-primary-foreground transition-[opacity,transform] duration-150 active:scale-[0.97] disabled:opacity-40",
                  FOCUS,
                )}
              >
                <Telescope className="size-3.5" strokeWidth={1.8} aria-hidden />
                {researchBusy ? "Starting…" : "Start research chat"}
              </button>
            </div>
            {researchNote && (
              <p role="status" className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                {researchNote}
              </p>
            )}

            <div className="space-y-2 border-t border-border/60 pt-3">
              <div className="flex flex-wrap items-center gap-2">
                <MicroLabel>Bring in the answer</MicroLabel>
                <button
                  type="button"
                  onClick={() => void loadAnswer()}
                  disabled={loadingAnswer}
                  className={cn(
                    "h-7 rounded-full bg-foreground/[0.06] px-2.5 text-[length:var(--t-11)] font-medium text-foreground transition-opacity disabled:opacity-40",
                    FOCUS,
                  )}
                >
                  {loadingAnswer ? "Loading…" : "Load the research chat's last answer"}
                </button>
                <span className="text-[length:var(--t-11)] text-muted-foreground">…or paste one below.</span>
              </div>
              <textarea
                value={draft}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setDraftSources(extractSources(event.target.value));
                  setChecked(false);
                }}
                rows={6}
                placeholder="The research answer lands here — read it against its sources below before using it."
                aria-label="Research answer draft"
                className="composer-quiet block field-sizing-content max-h-80 min-h-24 w-full resize-y rounded-[var(--shape-control)] border border-border bg-background/60 px-3 py-2.5 text-[length:var(--t-13)] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground"
              />
              {draftSources.length > 0 && (
                <div>
                  <MicroLabel count={draftSources.length}>Sources it cites — open the main ones</MicroLabel>
                  <ul className="mt-1.5 space-y-1">
                    {draftSources.map((url) => (
                      <li key={url} className="truncate text-[length:var(--t-12)]">
                        <a
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-foreground/85 underline decoration-border underline-offset-3 transition-colors hover:text-foreground"
                        >
                          {url}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <label className="flex cursor-pointer items-start gap-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(event) => setChecked(event.target.checked)}
                  className="mt-0.5 size-4 shrink-0 accent-[var(--foreground)]"
                />
                <span>
                  I opened the main sources and the quoted lines support the claims this brief
                  rests on. (Unverified claims stay marked “Not verified”.)
                </span>
              </label>
              <button
                type="button"
                disabled={!draft.trim() || !checked}
                onClick={useDraftAsBrief}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-[var(--shape-control)] bg-foreground px-3.5 text-[length:var(--t-12)] font-medium text-background transition-[opacity,transform] duration-150 active:scale-[0.97] disabled:opacity-35",
                  FOCUS,
                )}
              >
                <Check className="size-3.5" strokeWidth={2} aria-hidden />
                Use as the standing brief draft
              </button>
            </div>
          </div>
        )}
      </section>

      {local.sources.length > 0 && (
        <section aria-label="Brief sources">
          <MicroLabel count={local.sources.length}>Sources behind the current brief</MicroLabel>
          <ul className="mt-1.5 space-y-1">
            {local.sources.map((url) => (
              <li key={url} className="truncate text-[length:var(--t-12)]">
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-muted-foreground underline decoration-border underline-offset-3 transition-colors hover:text-foreground"
                >
                  {url}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
