"use client";

/* ============================================================================
   MEMORY ENGINE — Retain · Recall · Reflect over four banks
   ----------------------------------------------------------------------------
   The agent's long-term memory, made visible: four isolated banks
   (personal / workspace / agent / organizational) inside the active vault,
   typed facts with provenance, consolidated observations with proof
   counts, and curated mental models. Everything here is live backend
   state — add a fact, search it back (recall), ask the bank a question
   (reflect), rebuild a mental model, or forget anything permanently.
   ========================================================================= */

import { useEffect, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { Bot, Brain, Building2, Check, FolderOpen, Pencil, Plus, RotateCcw, Search, Sparkles, Trash2, User, X } from "@/components/ui/icons";
import type { LucideIcon } from "@/components/ui/icons";
import { PageBody, PageScroll, timeAgo } from "@/components/os/primitives";

function PanelHeading({ label, description }: { label: string; description?: string }) {
  return (
    <div>
      <h3 className="text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">{label}</h3>
      {description && (
        <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">{description}</p>
      )}
    </div>
  );
}
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type {
  MemoryBankName,
  MemoryEngineFactView,
  MemoryEngineRecallHitView,
  MemoryEngineSnapshotView,
  SelfImpulseApi,
} from "@shared/types";
import { cn } from "@/lib/utils";

const BANK_CARDS: { id: MemoryBankName; label: string; hint: string; icon: LucideIcon }[] = [
  { id: "personal", label: "Personal memory", hint: "Preferences, goals, history", icon: User },
  { id: "workspace", label: "Workspace memory", hint: "Projects, decisions, files", icon: FolderOpen },
  { id: "agent", label: "Agent memory", hint: "Task outcomes, lessons", icon: Bot },
  { id: "organizational", label: "Organizational memory", hint: "Knowledge, policies, facts", icon: Building2 },
];

/* Fact add/edit bridge surface. memoryEngineAddFact / memoryEngineUpdateFact
 * ship with this UI; a window whose bridge lacks them degrades to disabled
 * controls — never a throw, never a dead click. */
type MemoryFactBridge = SelfImpulseApi & {
  memoryEngineAddFact?: (input: {
    bank?: MemoryBankName;
    vault?: string;
    type?: string;
    text: string;
  }) => Promise<unknown>;
  memoryEngineUpdateFact?: (input: { id: string; text: string }) => Promise<unknown>;
};

function factBridge(): MemoryFactBridge | undefined {
  return window.selfimpulse as MemoryFactBridge | undefined;
}

const TYPE_TONE: Record<string, string> = {
  world: "bg-primary/10 text-primary",
  experience: "bg-success/15 text-success",
  opinion: "bg-warning/15 text-warning",
  observation: "bg-ring/10 text-ring",
};

export function MemoryEnginePanel() {
  const [snapshot, setSnapshot] = useState<MemoryEngineSnapshotView | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<MemoryEngineRecallHitView[] | null>(null);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const [newText, setNewText] = useState("");
  const [newBank, setNewBank] = useState<MemoryBankName>("personal");
  /* ——— editable memory (Your memory) ——— */
  const [addText, setAddText] = useState("");
  const [addBank, setAddBank] = useState<MemoryBankName>("personal");
  const [addingFact, setAddingFact] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [busyFactId, setBusyFactId] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [wipeConfirmBank, setWipeConfirmBank] = useState<MemoryBankName | null>(null);
  const [wipingBank, setWipingBank] = useState<MemoryBankName | null>(null);

  const bridge = factBridge();
  const hasAddFact = typeof bridge?.memoryEngineAddFact === "function";
  const hasUpdateFact = typeof bridge?.memoryEngineUpdateFact === "function";

  const load = async () => {
    const api = window.selfimpulse;
    if (!api?.memoryEngineSnapshot) {
      setSnapshot(null);
      return;
    }
    try {
      setSnapshot(await api.memoryEngineSnapshot());
    } catch {
      setSnapshot(null);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const runRecall = async () => {
    const api = window.selfimpulse;
    if (!api?.memoryEngineRecall || !query.trim()) return;
    try {
      setHits(await api.memoryEngineRecall({ query: query.trim(), tokenBudget: 1200 }));
    } catch (err) {
      toast.error("Recall failed", { description: err instanceof Error ? err.message : "the memory engine did not answer" });
    }
  };

  const runReflect = async () => {
    const api = window.selfimpulse;
    if (!api?.memoryEngineReflect || !question.trim()) return;
    try {
      const result = await api.memoryEngineReflect({ question: question.trim() });
      setAnswer(result.answer);
    } catch (err) {
      toast.error("Reflect failed", { description: err instanceof Error ? err.message : "the memory engine did not answer" });
    }
  };

  const remember = async () => {
    const api = window.selfimpulse;
    if (!api?.memoryEngineRemember || !newText.trim()) return;
    try {
      const res = await api.memoryEngineRemember({ text: newText.trim(), bank: newBank });
      toast.success(res.added > 0 ? "Retained in memory" : "Already remembered");
      setNewText("");
      await load();
    } catch (err) {
      toast.error("Could not retain", { description: err instanceof Error ? err.message : "the memory engine did not answer" });
    }
  };

  const forget = async (id: string) => {
    const api = window.selfimpulse;
    if (!api?.memoryEngineForget) return;
    setBusyFactId(id);
    try {
      if (await api.memoryEngineForget({ id })) {
        toast.success("Forgotten");
        setHits((prev) => (prev ? prev.filter((h) => h.id !== id) : prev));
        if (deleteConfirmId === id) setDeleteConfirmId(null);
        if (editingId === id) setEditingId(null);
        await load();
      }
    } catch (err) {
      toast.error("Could not forget", { description: err instanceof Error ? err.message : "the memory engine did not answer" });
    } finally {
      setBusyFactId(null);
    }
  };

  const addFact = async () => {
    const api = factBridge();
    const add = api?.memoryEngineAddFact;
    if (!add || !addText.trim()) return;
    setAddingFact(true);
    try {
      await add({ bank: addBank, text: addText.trim() });
      toast.success("Memory added");
      setAddText("");
      await load();
    } catch (err) {
      toast.error("Could not add the memory", { description: err instanceof Error ? err.message : "the memory engine did not answer" });
    } finally {
      setAddingFact(false);
    }
  };

  const updateFact = async (id: string) => {
    const api = factBridge();
    const update = api?.memoryEngineUpdateFact;
    if (!update || !editDraft.trim()) return;
    setBusyFactId(id);
    try {
      await update({ id, text: editDraft.trim() });
      toast.success("Memory updated");
      setEditingId(null);
      setEditDraft("");
      await load();
    } catch (err) {
      toast.error("Could not update the memory", { description: err instanceof Error ? err.message : "the memory engine did not answer" });
    } finally {
      setBusyFactId(null);
    }
  };

  const wipeBank = async (bank: MemoryBankName) => {
    const api = window.selfimpulse;
    if (!api?.memoryEngineWipe) return;
    setWipingBank(bank);
    try {
      const res = await api.memoryEngineWipe({ bank });
      toast.success("Scope wiped", {
        description: `${res.facts} memories and ${res.observations} observations removed.`,
      });
      setWipeConfirmBank(null);
      await load();
    } catch (err) {
      toast.error("Could not wipe the scope", { description: err instanceof Error ? err.message : "the memory engine did not answer" });
    } finally {
      setWipingBank(null);
    }
  };

  const startEdit = (fact: MemoryEngineFactView) => {
    setEditingId(fact.id);
    setEditDraft(fact.text);
    setDeleteConfirmId(null);
  };

  const rebuildModel = async (bank: MemoryBankName) => {
    const api = window.selfimpulse;
    if (!api?.memoryEngineBuildModel) return;
    try {
      await api.memoryEngineBuildModel({ bank });
      toast.success("Mental model rebuilt");
      await load();
    } catch (err) {
      toast.error("Rebuild failed", { description: err instanceof Error ? err.message : "the memory engine did not answer" });
    }
  };

  const byBank = (bank: MemoryBankName) => snapshot?.banks.find((b) => b.bank === bank);

  /* ——— editable facts: the snapshot's recent facts, grouped by bank ——— */
  const factsByBank = BANK_CARDS.map((card) => ({
    card,
    facts: (snapshot?.recentFacts ?? []).filter((fact) => fact.bank === card.id),
  })).filter((group) => group.facts.length > 0);

  const bankOptions: MemoryBankName[] =
    snapshot?.banks && snapshot.banks.length > 0
      ? snapshot.banks.map((bank) => bank.bank)
      : BANK_CARDS.map((card) => card.id);

  const renderFact = (fact: MemoryEngineFactView) => {
    const busy = busyFactId === fact.id;

    if (editingId === fact.id) {
      return (
        <div className="rounded-lg border border-border/70 bg-background/60 px-3 py-2">
          <label htmlFor={`edit-memory-${fact.id}`} className="sr-only">
            Edit memory
          </label>
          <Textarea
            id={`edit-memory-${fact.id}`}
            autoFocus
            value={editDraft}
            onChange={(event) => setEditDraft(event.target.value)}
            rows={2}
          />
          <div className="mt-2 flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 text-[length:var(--t-11)]"
              disabled={busy}
              onClick={() => { setEditingId(null); setEditDraft(""); }}
            >
              <X className="size-3.5" aria-hidden />
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-7 text-[length:var(--t-11)]"
              disabled={busy || !editDraft.trim() || editDraft.trim() === fact.text}
              onClick={() => void updateFact(fact.id)}
            >
              <Check className="size-3.5" aria-hidden />
              {busy ? "Saving…" : "Save"}
            </Button>
          </div>
        </div>
      );
    }

    if (deleteConfirmId === fact.id) {
      return (
        <div className="flex items-center gap-2.5 rounded-lg border border-destructive/30 bg-background/60 px-3 py-2">
          <span className="min-w-0 flex-1 text-[length:var(--t-12)] leading-relaxed">
            Delete this memory?
            <span className="block truncate text-muted-foreground">{fact.text}</span>
          </span>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="h-7 shrink-0 text-[length:var(--t-11)]"
            disabled={busy}
            onClick={() => void forget(fact.id)}
          >
            {busy ? "Deleting…" : "Delete"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 shrink-0 text-[length:var(--t-11)]"
            disabled={busy}
            onClick={() => setDeleteConfirmId(null)}
          >
            Cancel
          </Button>
        </div>
      );
    }

    return (
      <div className="flex items-start gap-2.5 rounded-lg border border-border/70 bg-background/60 px-3 py-2">
        <span className={cn("mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[length:var(--t-11)] font-medium capitalize", TYPE_TONE[fact.type])}>
          {fact.type}
        </span>
        <span className="min-w-0 flex-1 text-[length:var(--t-12)] leading-relaxed">
          {fact.text}
          <span className="block truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
            “{fact.quote}” · {fact.bank}/{fact.sourceKind} · {timeAgo(fact.mentionedAt)}
          </span>
        </span>
        <button
          type="button"
          aria-label="Edit this memory"
          title={hasUpdateFact ? "Edit this memory" : "Editing arrives with the next desktop build"}
          disabled={!hasUpdateFact || busy}
          onClick={() => startEdit(fact)}
          className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Pencil className="size-3.5" aria-hidden />
        </button>
        <button
          type="button"
          aria-label="Delete this memory"
          disabled={busy}
          onClick={() => { setDeleteConfirmId(fact.id); }}
          className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:text-destructive disabled:opacity-40"
        >
          <Trash2 className="size-3.5" aria-hidden />
        </button>
      </div>
    );
  };

  return (
    <PageScroll>
      <PageBody className="space-y-6 pt-5 pb-10">
        <div className="flex items-start gap-3">
          <Brain className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
          <PanelHeading
            label="Memory engine"
            description="Retain · Recall · Reflect — typed facts with provenance, consolidated into observations, answered with citations. Isolated per vault: what is remembered here never crosses to the other vault."
          />
        </div>

        {/* ——— the four banks: scope summary cards ——— */}
        <div className="grid gap-3 sm:grid-cols-2">
          {BANK_CARDS.map((card) => {
            const status = byBank(card.id);
            const Icon = card.icon;
            const confirmingWipe = wipeConfirmBank === card.id;
            return (
              <div key={card.id} className="rounded-xl border border-border bg-card/45 p-4">
                <div className="flex items-start gap-3">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary/60 text-muted-foreground">
                    <Icon className="size-[18px]" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-[length:var(--t-13)] font-semibold">{card.label}</span>
                      <span className="font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                        v{status?.version ?? 0}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[length:var(--t-11)] text-muted-foreground">
                      {status?.facts ?? 0} memories · Updated {status?.updatedAt ? timeAgo(status.updatedAt) : "never"}
                    </p>
                    <p className="mt-0.5 text-[length:var(--t-11)] text-muted-foreground">
                      {card.hint} — {status?.observations ?? 0} observations · {status?.mentalModels ?? 0} models
                    </p>
                  </div>
                </div>
                <div className="mt-3 flex items-center justify-end gap-2">
                  {confirmingWipe ? (
                    <>
                      <span className="mr-auto text-[length:var(--t-11)] text-destructive">
                        Wipe this scope? Everything in it is removed.
                      </span>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        className="h-7 text-[length:var(--t-11)]"
                        disabled={wipingBank === card.id}
                        onClick={() => void wipeBank(card.id)}
                      >
                        {wipingBank === card.id ? "Wiping…" : "Wipe"}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 text-[length:var(--t-11)]"
                        disabled={wipingBank === card.id}
                        onClick={() => setWipeConfirmBank(null)}
                      >
                        Cancel
                      </Button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => void rebuildModel(card.id)}
                        className="inline-flex h-7 items-center gap-1.5 rounded-[var(--shape-control)] border border-border px-2.5 text-[length:var(--t-11)] font-medium text-muted-foreground transition-colors hover:text-foreground"
                      >
                        <RotateCcw className="size-3.5" aria-hidden />
                        Rebuild model
                      </button>
                      <button
                        type="button"
                        aria-label={`Wipe ${card.label}`}
                        title={`Wipe ${card.label}`}
                        onClick={() => { setWipeConfirmBank(card.id); }}
                        className="inline-flex h-7 items-center rounded-[var(--shape-control)] border border-border px-2 text-muted-foreground transition-colors hover:text-destructive"
                      >
                        <Trash2 className="size-3.5" aria-hidden />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* ——— remember / recall / reflect ——— */}
        <div className="grid gap-3 lg:grid-cols-2">
          <div className="rounded-xl border border-border bg-card/45 p-4">
            <PanelHeading label="Retain" description="Teach the engine something durable. It is typed and routed automatically when it matches a known pattern." />
            <div className="mt-3 flex gap-2">
              <Input
                aria-label="Memory to retain"
                value={newText}
                onChange={(event) => setNewText(event.target.value)}
                placeholder="e.g. I prefer concise answers"
                onKeyDown={(event) => {
                  if (event.key === "Enter") void remember();
                }}
              />
              <Select value={newBank} onValueChange={(value) => setNewBank(value as MemoryBankName)}>
                <SelectTrigger className="w-36 shrink-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {BANK_CARDS.map((card) => (
                    <SelectItem key={card.id} value={card.id}>
                      {card.label.replace(" memory", "")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button type="button" onClick={() => void remember()} disabled={!newText.trim()}>
                <Plus className="size-4" aria-hidden />
                Retain
              </Button>
            </div>
          </div>

          <div className="rounded-xl border border-border bg-card/45 p-4">
            <PanelHeading label="Reflect" description="Ask the bank a question — mental models first, then observations, then raw facts, always with evidence." />
            <div className="mt-3 flex gap-2">
              <Input
                aria-label="Question for memory"
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                placeholder="What do I prefer? What did we decide about storage?"
                onKeyDown={(event) => {
                  if (event.key === "Enter") void runReflect();
                }}
              />
              <Button type="button" onClick={() => void runReflect()} disabled={!question.trim()}>
                <Sparkles className="size-4" aria-hidden />
                Ask
              </Button>
            </div>
            {answer && (
              <p className="mt-3 whitespace-pre-line rounded-lg border border-border/70 bg-background/60 px-3 py-2 text-[length:var(--t-12)] leading-relaxed">
                {answer}
              </p>
            )}
          </div>
        </div>

        {/* ——— recall ——— */}
        <div className="rounded-xl border border-border bg-card/45 p-4">
          <PanelHeading label="Recall" description="Fused search over keyword, lexical similarity, entities, and recency — bounded by a token budget, not a count." />
          <div className="mt-3 flex gap-2">
            <Input
              aria-label="Search memory"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search memory…"
              onKeyDown={(event) => {
                if (event.key === "Enter") void runRecall();
              }}
            />
            <Button type="button" onClick={() => void runRecall()} disabled={!query.trim()}>
              <Search className="size-4" aria-hidden />
              Recall
            </Button>
          </div>
          {hits && (
            <ul className="mt-3 space-y-1.5">
              {hits.length === 0 ? (
                <li className="text-[length:var(--t-12)] text-muted-foreground">Nothing retained matches that yet.</li>
              ) : (
                hits.map((hit) => (
                  <li key={hit.id} className="flex items-start gap-2.5 rounded-lg border border-border/70 bg-background/60 px-3 py-2">
                    <span className={cn("mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[length:var(--t-11)] font-medium capitalize", TYPE_TONE[hit.type])}>
                      {hit.type}
                    </span>
                    <span className="min-w-0 flex-1 text-[length:var(--t-12)] leading-relaxed">
                      {hit.text}
                      <span className="block font-mono text-[length:var(--t-11)] text-muted-foreground">
                        {hit.bank} · score {hit.score.toFixed(2)}
                        {hit.proofCount ? ` · ${hit.proofCount} supporting memories` : ""}
                      </span>
                    </span>
                    <button
                      type="button"
                      aria-label="Forget this memory"
                      onClick={() => void forget(hit.id)}
                      className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:text-destructive"
                    >
                      <Trash2 className="size-3.5" aria-hidden />
                    </button>
                  </li>
                ))
              )}
            </ul>
          )}
        </div>

        {/* ——— self-improvement: directives + journal ——— */}
        <div className="grid gap-3 lg:grid-cols-2">
          <div className="rounded-xl border border-border bg-card/45 p-4">
            <PanelHeading
              label="Learned directives"
              description="Standing rules promoted from repeated evidence and carried into every prompt. Followed unless you override them in conversation."
            />
            {snapshot && snapshot.directives && snapshot.directives.length > 0 ? (
              <ul className="mt-3 space-y-1.5">
                {snapshot.directives.map((directive) => (
                  <li key={directive.id} className="rounded-lg border border-border/70 bg-background/60 px-3 py-2 text-[length:var(--t-12)] leading-relaxed">
                    {directive.text}
                    <span className="block font-mono text-[length:var(--t-11)] text-muted-foreground">
                      {directive.bank} · proof {directive.proofCount}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-[length:var(--t-12)] text-muted-foreground">
                No directives yet — when the same lesson is supported by enough evidence, it promotes here automatically.
              </p>
            )}
          </div>

          <div className="rounded-xl border border-border bg-card/45 p-4">
            <PanelHeading
              label="Improvement journal"
              description="How this memory got smarter: retentions, reinforcements, corrections, promotions, refreshes, forgetting."
            />
            {snapshot && snapshot.improvements && snapshot.improvements.length > 0 ? (
              <ul className="mt-3 space-y-1.5">
                {snapshot.improvements.slice(0, 10).map((event) => (
                  <li key={event.id} className="rounded-lg border border-border/70 bg-background/60 px-3 py-2 text-[length:var(--t-12)] leading-relaxed">
                    <span className="font-medium capitalize">{event.kind.replace(/-/g, " ")}</span>
                    <span className="text-muted-foreground"> — {event.detail}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-[length:var(--t-12)] text-muted-foreground">
                Nothing journaled yet — finished tasks, corrections, and successful recalls write entries here.
              </p>
            )}
          </div>
        </div>

        {/* ——— observations + mental models ——— */}
        <div className="grid gap-3 lg:grid-cols-2">
          <div className="rounded-xl border border-border bg-card/45 p-4">
            <PanelHeading label="Observations" description="Consolidated beliefs with proof counts and evidence trails." />
            {snapshot && snapshot.observations.length > 0 ? (
              <ul className="mt-3 space-y-1.5">
                {snapshot.observations.slice(0, 8).map((obs) => (
                  <li key={obs.id} className="rounded-lg border border-border/70 bg-background/60 px-3 py-2 text-[length:var(--t-12)] leading-relaxed">
                    {obs.text}
                    <span className="block font-mono text-[length:var(--t-11)] text-muted-foreground">
                      {obs.bank} · proof {obs.proofCount}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-[length:var(--t-12)] text-muted-foreground">
                No consolidated beliefs yet — retain a few related facts and they will consolidate here.
              </p>
            )}
          </div>

          <div className="rounded-xl border border-border bg-card/45 p-4">
            <PanelHeading label="Mental models" description="Standing answers, precomputed and kept current as each bank learns." />
            {snapshot && snapshot.mentalModels.length > 0 ? (
              <ul className="mt-3 space-y-1.5">
                {snapshot.mentalModels.map((model) => (
                  <li key={model.id} className="rounded-lg border border-border/70 bg-background/60 px-3 py-2 text-[length:var(--t-12)] leading-relaxed">
                    <span className="font-medium">{model.question}</span>
                    <span className="mt-1 block whitespace-pre-line">{model.answer}</span>
                    <span className="block font-mono text-[length:var(--t-11)] text-muted-foreground">
                      {model.bank} · built from bank v{model.bankVersion}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-[length:var(--t-12)] text-muted-foreground">
                No mental models yet — use “Rebuild model” on a bank after retaining something.
              </p>
            )}
          </div>
        </div>

        {/* ——— your memory: editable facts grouped by bank ——— */}
        <div className="rounded-xl border border-border bg-card/45 p-4">
          <PanelHeading
            label="Your memory"
            description="Everything retained in the active vault, grouped by bank, with the exact words each fact came from. Edit or delete any fact — the snapshot refreshes after every change."
          />
          {/* add a memory */}
          <div className="mt-3 flex gap-2">
            <Input
              aria-label="New memory fact"
              value={addText}
              onChange={(event) => setAddText(event.target.value)}
              placeholder="Add a memory — e.g. prefers concise answers"
              disabled={!hasAddFact || addingFact}
              onKeyDown={(event) => {
                if (event.key === "Enter") void addFact();
              }}
            />
            <Select
              value={addBank}
              disabled={!hasAddFact || addingFact}
              onValueChange={(value) => setAddBank(value as MemoryBankName)}
            >
              <SelectTrigger className="w-36 shrink-0" aria-label="Memory bank">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {bankOptions.map((bank) => (
                  <SelectItem key={bank} value={bank}>
                    {BANK_CARDS.find((card) => card.id === bank)?.label.replace(" memory", "") ?? bank}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              type="button"
              onClick={() => void addFact()}
              disabled={!hasAddFact || addingFact || !addText.trim()}
            >
              <Plus className="size-4" aria-hidden />
              {addingFact ? "Adding…" : "Add memory"}
            </Button>
          </div>
          {!hasAddFact && (
            <p className="mt-2 text-[length:var(--t-11)] text-muted-foreground">
              Adding facts directly arrives with the next desktop build — Retain above already works.
            </p>
          )}

          {snapshot && snapshot.recentFacts.length > 0 ? (
            <div className="mt-4 space-y-4">
              {factsByBank.map((group) => (
                <div key={group.card.id}>
                  <h4 className="text-[length:var(--t-12)] font-semibold text-foreground">
                    {group.card.label}
                    <span className="ml-2 font-mono text-[length:var(--t-11)] font-normal tabular-nums text-muted-foreground">
                      {group.facts.length} {group.facts.length === 1 ? "memory" : "memories"}
                    </span>
                  </h4>
                  <ul className="mt-2 space-y-1.5">
                    {group.facts.map((fact) => (
                      <li key={fact.id}>{renderFact(fact)}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-3 text-[length:var(--t-12)] text-muted-foreground">
              Nothing retained in the active vault yet. The agent also retains automatically from finished tasks.
            </p>
          )}
        </div>
      </PageBody>
    </PageScroll>
  );
}
