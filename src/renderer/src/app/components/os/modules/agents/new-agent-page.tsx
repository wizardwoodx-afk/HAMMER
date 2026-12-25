"use client";

/* ============================================================================
   AGENTS module - the create-agent page
   ----------------------------------------------------------------------------
   You meet the agent first and fill in its papers after. The portrait stands
   at the top on its own light, the colours and the bodies are right under it,
   and every body in the row is the same creature you are making, so a choice
   is seen before it is taken.

   The face is name-driven: the avatar grows from the normalized name, so every
   keystroke repaints it. A picked colour or body overrides exactly that
   dimension, and "Use name only" clears both. A pick that resolves to what the
   name already grows is never kept, and the create payload carries
   avatarHue/avatarGlyph only for explicit overrides.

   A suggestion fills the draft (name, purpose, colour, body) and nothing else:
   the workspace, the model and the Create button stay the person's own.

   The draft lives in this component's memory only and creation is exactly one
   `teammate.create` call. A submit in flight is guarded by a ref as well as
   state, so a double click can never create two coworkers.
   ========================================================================= */

import { FacePicker } from "./faces/face-picker";
import { rememberFaces } from "./faces/face-store";
import { DYES, faceForName, followsName, readFace, writeFace } from "./faces/spec";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent } from "react";
import { toast } from "@/lib/orbit-toast";
import { engineDisplayName, engineIds, engineSummary } from "@shared/engines";
import type { EngineId, EngineSummaryView } from "@shared/engines";
import { Check, ChevronRight, FileText, Link2, Moon, X, Zap } from "@/components/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useBootData } from "@/lib/stores/os-boot-store";
import { useEnginePolicy } from "@/lib/engines";
import type { OsModel, OsProvider } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { isFreeModel } from "../home/model-picker-panel";
import { AgentAvatar } from "./agent-avatar";
import { ModelPickerPopover } from "./model-picker-popover";
import { teammateBridge, toTeammate, type TeammateView } from "./teammates";
import {
  composeInstructions,
  newKnowledgeItem,
  type KnowledgeItem,
} from "./agent-knowledge";

/** Engine cards straight from the shared definitions the backend enforces. */
function engineCards(): EngineSummaryView[] {
  return engineIds().map((id) => engineSummary(id));
}

/** One model the draft offers at a glance, with the honest reason it is there. */
interface ModelQuickPick {
  model: OsModel;
  reason: "Workspace default" | "Free" | "Reasoning";
}

/**
 * The quick-pick rail's content, derived only from real catalog facts:
 * the workspace route first, then free (local-endpoint) models, then
 * reasoning-capable models, deduped and capped at three so the rail stays a
 * shortcut and never a second list.
 */
export function modelQuickPicks(
  models: readonly OsModel[],
  defaultRouteModel: OsModel | undefined,
  providers: readonly OsProvider[],
): ModelQuickPick[] {
  const picks: ModelQuickPick[] = [];
  const seen = new Set<string>();
  const push = (model: OsModel, reason: ModelQuickPick["reason"]) => {
    if (seen.has(model.id) || picks.length >= 3) return;
    seen.add(model.id);
    picks.push({ model, reason });
  };
  if (defaultRouteModel) push(defaultRouteModel, "Workspace default");
  for (const model of models) {
    const provider = providers.find((entry) => entry.id === model.providerId);
    if (isFreeModel(model, provider)) push(model, "Free");
  }
  for (const model of models) {
    if (model.capabilities.includes("reasoning")) push(model, "Reasoning");
  }
  return picks;
}

export interface NewAgentPageProps {
  /** Return to the roster (the quiet Cancel, or after a creation lands). */
  onCancel: () => void;
  /** Called after a confirmed creation with the normalized view (null when
   *  the bridge answered off-shape). */
  onCreated?: (created: TeammateView | null) => void;
}

export function NewAgentPage({ onCancel, onCreated }: NewAgentPageProps) {
  const { models, providers, defaultProviderId, defaultModel } = useBootData();
  const { checkModel } = useEnginePolicy();
  const cards = useMemo(() => engineCards(), []);

  const [engineId, setEngineId] = useState<EngineId | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [model, setModel] = useState<OsModel | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const [leavesDevice, setLeavesDevice] = useState(false);
  const [nameTouched, setNameTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /* standing brief + attachments, attached at creation as the agent's
     instructions (optional; files stay where they are) */
  const [briefText, setBriefText] = useState("");
  const [knowledgeItems, setKnowledgeItems] = useState<KnowledgeItem[]>([]);
  const [linkUrl, setLinkUrl] = useState("");
  /* a face picked by hand; until then the name grows it */
  const [facePick, setFacePick] = useState<string | null>(null);
  /* a ref, not state: two clicks inside one render both see busy === false */
  const creatingRef = useRef(false);

  const card = engineId ? cards.find((entry) => entry.id === engineId) ?? null : null;
  const policy = card?.modelPolicy;

  /* the workspace default is the model a fresh agent starts on */
  const defaultRouteModel = useMemo(() => {
    if (!defaultModel) return undefined;
    return (
      models.find(
        (entry) =>
          entry.name === defaultModel &&
          (!defaultProviderId || entry.providerId === defaultProviderId),
      ) ?? models.find((entry) => entry.name === defaultModel)
    );
  }, [models, defaultModel, defaultProviderId]);
  const effectiveModel = model ?? defaultRouteModel ?? undefined;
  const effectiveProvider = effectiveModel
    ? providers.find((entry) => entry.id === effectiveModel.providerId)
    : undefined;

  const quickPicks = useMemo(
    () => modelQuickPicks(models, defaultRouteModel, providers),
    [models, defaultRouteModel, providers],
  );

  const trimmedName = name.trim();
  const nameError = nameTouched && !trimmedName ? "A name is required." : null;
  const liveName = trimmedName || "Unnamed agent";
  const face = facePick ?? writeFace(faceForName(liveName), true);
  const worn = readFace(face)!;

  const nameRef = useRef<HTMLInputElement>(null);

  const pickEngine = (id: EngineId) => {
    setEngineId(id);
    setError(null);
  };

  const pickModel = (picked: OsModel) => {
    setModel(picked);
    setError(null);
  };

  /* the engine's own "data leaves this device" answer for whatever model is
     effective right now (the picked one or the workspace default) */
  useEffect(() => {
    if (!engineId || !effectiveModel) {
      setLeavesDevice(false);
      return;
    }
    let live = true;
    const free = isFreeModel(effectiveModel, effectiveProvider);
    void checkModel(engineId, effectiveModel.name, {
      id: effectiveModel.id,
      freeTier: free,
      cloud: !free,
    }).then((result) => {
      if (!live) return;
      setLeavesDevice(result.ok ? result.dataLeavesDevice ?? false : false);
    });
    return () => {
      live = false;
    };
  }, [engineId, effectiveModel, effectiveProvider, checkModel]);

  const pickKnowledgeFiles = async () => {
    const api = window.selfimpulse as
      | { pickFiles?: () => Promise<Array<{ name: string; path: string }>> }
      | undefined;
    if (typeof api?.pickFiles !== "function") {
      setError("File picking is not available in this window, so no files were added.");
      return;
    }
    try {
      const refs = await api.pickFiles();
      if (refs.length > 0) {
        setKnowledgeItems((items) => [
          ...items,
          ...refs.map((ref) => newKnowledgeItem("file", ref.name, ref.path)),
        ]);
        setError(null);
      }
    } catch (caught) {
      setError(
        caught instanceof Error
          ? `Those files could not be added: ${caught.message}`
          : "Those files could not be added.",
      );
    }
  };

  const create = async () => {
    /* one in-flight create, whatever the click timing */
    if (creatingRef.current) return;
    if (!engineId) {
      setError("Choose the engine this agent runs in.");
      return;
    }
    if (!trimmedName) {
      setNameTouched(true);
      setError("Give this agent a name.");
      return;
    }
    creatingRef.current = true;
    setBusy(true);
    setError(null);
    try {
      if (effectiveModel) {
        const free = isFreeModel(effectiveModel, effectiveProvider);
        const check = await checkModel(engineId, effectiveModel.name, {
          id: effectiveModel.id,
          freeTier: free,
          cloud: !free,
        });
        if (!check.ok) {
          setError(check.message);
          return;
        }
      }

      const instructions = composeInstructions(briefText, knowledgeItems);
      const createCoworker = teammateBridge()?.create;
      if (!createCoworker) {
        setError("The coworker bridge is unavailable in this window, so nothing was created.");
        return;
      }

      const summary = engineSummary(engineId);
      const created = await createCoworker({
        name: trimmedName,
        job: summary.defaultTitle,
        description: description.trim() || summary.defaultDescription,
        ...(instructions ? { instructions } : {}),
        engineId,
        ...(effectiveModel
          ? {
              model: {
                providerId: effectiveModel.providerId,
                modelId: effectiveModel.name,
              },
            }
          : {}),
        /* what was on the page is what is stored; the hue tints its room */
        avatarFace: face,
        avatarHue: DYES[worn.dye].hue,
      });
      const view = toTeammate(created);
      if (view) rememberFaces([view]);
      toast.success(`Coworker "${trimmedName}" created`, {
        description: `Added to ${engineDisplayName(engineId)}${
          effectiveModel ? ` on ${effectiveModel.name}` : ""
        }.`,
      });
      onCreated?.(view);
      onCancel();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "The agent could not be created.",
      );
    } finally {
      creatingRef.current = false;
      setBusy(false);
    }
  };

  /* Escape goes back to the roster from anywhere the draft is not being
     typed into (a text field keeps its Escape for itself). */
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || busy) return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      target.closest("input, textarea, [contenteditable='true']")
    ) {
      return;
    }
    event.stopPropagation();
    onCancel();
  };

  const requiresModel = policy?.requireExplicitModelChoice ?? false;
  const createBlocked = !engineId || !trimmedName || (requiresModel && !effectiveModel) || busy;

  return (
    <section
      aria-labelledby="new-agent-title"
      className="mx-auto w-full max-w-[560px] min-w-0 pb-10"
      onKeyDown={onKeyDown}
      style={{ "--agent": DYES[worn.dye].hex } as CSSProperties}
    >
      <header className="flex items-center justify-between gap-3">
        <h1
          id="new-agent-title"
          className="font-serif text-[1.625rem] leading-tight text-foreground"
        >
          Create an agent
        </h1>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className={cn(
            "h-8 rounded-[var(--shape-control)] px-3 text-[length:var(--t-13)] font-medium text-muted-foreground",
            "transition-[background-color,color,transform] duration-150 ease-out",
            "hover:bg-accent/60 hover:text-foreground active:scale-[0.97] disabled:opacity-50",
            FOCUS,
          )}
        >
          Cancel
        </button>
      </header>

      <fieldset disabled={busy} className="m-0 min-w-0 border-0 p-0">
        {/* — the portrait — */}
        <div className="si-stage relative flex justify-center pb-7 pt-6">
          <span key={face} className="si-hop inline-flex">
            <AgentAvatar
              size="3xl"
              gaze="ahead"
              face={face}
              label={`Avatar preview for ${liveName}`}
            />
          </span>
        </div>

        <FacePicker
          value={face}
          name={liveName}
          disabled={busy}
          onChange={(next) => setFacePick(followsName(next) ? null : next)}
        />

        {/* — its papers — */}
        <div className="si-sheet mt-4">
          <div className="si-sheet-row">
            <label
              htmlFor="new-agent-name"
              className="flex items-baseline justify-between gap-2 text-[length:var(--t-12)] text-muted-foreground"
            >
              Name <span>Required</span>
            </label>
            <input
              ref={nameRef}
              id="new-agent-name"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              value={name}
              maxLength={64}
              placeholder="Atlas"
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? "new-agent-name-error" : undefined}
              onChange={(event) => setName(event.target.value)}
              onFocus={(event) => event.currentTarget.select()}
              onBlur={() => setNameTouched(true)}
              className="composer-quiet mt-0.5 h-8 w-full bg-transparent text-[length:var(--t-18)] font-semibold tracking-tight text-foreground outline-none placeholder:text-muted-foreground"
            />
            {nameError && (
              <p id="new-agent-name-error" className="text-[length:var(--t-12)] text-destructive">
                {nameError}
              </p>
            )}
          </div>
          <div className="si-sheet-row">
            <label
              htmlFor="new-agent-description"
              className="text-[length:var(--t-12)] text-muted-foreground"
            >
              What should this agent help with?
            </label>
            <textarea
              id="new-agent-description"
              value={description}
              rows={2}
              placeholder="Plan the week and keep it honest."
              onChange={(event) => setDescription(event.target.value)}
              className="composer-quiet mt-1 block field-sizing-content max-h-40 min-h-11 w-full resize-none bg-transparent text-[length:var(--t-14)] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground"
            />
          </div>
          <Popover open={modelOpen} onOpenChange={setModelOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                className={cn(
                  "si-sheet-row group/model flex w-full items-center justify-between gap-3 text-left transition-colors duration-150 hover:bg-accent/40",
                  FOCUS,
                )}
              >
                <span className="text-[length:var(--t-14)] text-foreground">Model</span>
                <span className="flex min-w-0 items-center gap-1.5 text-[length:var(--t-13)] text-muted-foreground">
                  <span className="truncate">
                    {effectiveModel
                      ? effectiveProvider
                        ? `${effectiveProvider.name} / ${effectiveModel.name}`
                        : effectiveModel.name
                      : "Workspace default"}
                  </span>
                  <ChevronRight
                    className="size-3.5 shrink-0 transition-transform duration-150 group-hover/model:translate-x-0.5"
                    strokeWidth={1.7}
                    aria-hidden
                  />
                </span>
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-[min(380px,calc(100vw-2rem))] p-0">
              <ModelPickerPopover
                models={models}
                providers={providers}
                effective={effectiveModel}
                defaultModelId={defaultRouteModel?.id}
                onSelect={(picked) => {
                  pickModel(picked);
                  setModelOpen(false);
                }}
                onClose={() => setModelOpen(false)}
              />
            </PopoverContent>
          </Popover>
          {/* shortcuts to real models; one alone would only repeat the row */}
          {quickPicks.length > 1 && (
            <div className="si-sheet-row flex flex-wrap gap-1.5">
              {quickPicks.map(({ model: entry, reason }) => {
                const on = effectiveModel?.id === entry.id;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    aria-pressed={on}
                    aria-label={`Use ${entry.name} (${reason})`}
                    onClick={() => pickModel(entry)}
                    className={cn(
                      "inline-flex max-w-full items-center gap-1.5 rounded-[var(--shape-chip)] px-2.5 py-1 text-[length:var(--t-12)] transition-colors duration-150",
                      on
                        ? "bg-foreground text-background"
                        : "bg-foreground/[0.05] text-foreground hover:bg-foreground/[0.09]",
                      FOCUS,
                    )}
                  >
                    <span className="truncate">{entry.name}</span>
                    <span className="shrink-0 opacity-65">{reason}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* — what it knows: the standing brief and its attachments — */}
        <fieldset className="m-0 mt-6 min-w-0 border-0 p-0">
          <legend className="px-1 text-[length:var(--t-13)] font-medium text-foreground">
            What it knows <span className="font-normal text-muted-foreground">— optional</span>
          </legend>
          <p className="mt-1 px-1 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            A standing brief every chat with this agent starts with, plus files and links it can
            open when they are relevant. Files stay where they are; only their paths ride along.
            You can research and change all of this later on its Knowledge tab.
          </p>
          <textarea
            value={briefText}
            onChange={(event) => setBriefText(event.target.value)}
            rows={3}
            maxLength={12000}
            placeholder="Always keep in mind…"
            aria-label="Standing brief for the new agent"
            className="composer-quiet mt-2 block field-sizing-content max-h-56 min-h-16 w-full resize-y rounded-[var(--shape-card)] border border-border bg-secondary/30 px-3.5 py-3 text-[length:var(--t-14)] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground focus:bg-secondary/50"
          />
          {knowledgeItems.length > 0 && (
            <ul className="mt-2 divide-y divide-border/60 rounded-[var(--shape-card)] border border-border">
              {knowledgeItems.map((item) => (
                <li key={item.id} className="flex items-center gap-2.5 px-3.5 py-2">
                  {item.kind === "file" ? (
                    <FileText className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
                  ) : (
                    <Link2 className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[length:var(--t-13)] font-medium text-foreground">{item.label}</span>
                    {item.ref !== item.label && (
                      <span className="block truncate text-[length:var(--t-11)] text-muted-foreground" title={item.ref}>{item.ref}</span>
                    )}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${item.label}`}
                    onClick={() => setKnowledgeItems((items) => items.filter((entry) => entry.id !== item.id))}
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
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void pickKnowledgeFiles()}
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
                    setKnowledgeItems((items) => [
                      ...items,
                      newKnowledgeItem("link", linkUrl.trim(), linkUrl.trim()),
                    ]);
                    setLinkUrl("");
                  }
                }}
                placeholder="Paste a link it should know"
                aria-label="Link for the new agent to know"
                className="h-8 w-full rounded-[var(--shape-control)] bg-foreground/[0.06] pl-8 pr-2 text-[length:var(--t-12)] text-foreground outline-none placeholder:text-muted-foreground"
              />
            </label>
            <button
              type="button"
              disabled={!linkUrl.trim()}
              onClick={() => {
                setKnowledgeItems((items) => [
                  ...items,
                  newKnowledgeItem("link", linkUrl.trim(), linkUrl.trim()),
                ]);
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
        </fieldset>

        {leavesDevice && (
          <p className="mt-3 px-1 text-[length:var(--t-12)] leading-relaxed text-warning">
            This model sends data off this device.
          </p>
        )}

        {/* — where it lives: chosen once, straight from the shared definitions — */}
        <fieldset className="m-0 mt-6 min-w-0 border-0 p-0">
          <legend className="px-1 text-[length:var(--t-13)] font-medium text-foreground">
            Where it works
          </legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {cards.map((entry) => {
              const on = entry.id === engineId;
              const Icon = entry.id === "work" ? Zap : Moon;
              return (
                <label key={entry.id} data-on={on || undefined} className="si-door">
                  <input
                    type="radio"
                    name="new-agent-engine"
                    value={entry.id}
                    checked={on}
                    onChange={() => pickEngine(entry.id)}
                    className="sr-only"
                  />
                  <span className="flex items-center gap-2 text-[length:var(--t-14)] font-semibold text-foreground">
                    <Icon className="size-4 text-muted-foreground" strokeWidth={1.8} aria-hidden />
                    {entry.displayName}
                    <span aria-hidden data-on={on || undefined} className="si-door-mark ml-auto">
                      <Check className="size-3" strokeWidth={3} />
                    </span>
                  </span>
                  <span className="mt-1 block text-[length:var(--t-12)] leading-snug text-muted-foreground">
                    {entry.newCoworkerCard.summary}
                  </span>
                  {on && (
                    <span className="si-drill-in mt-2.5 block space-y-1">
                      {entry.newCoworkerCard.bullets.map((bullet) => (
                        <span
                          key={bullet}
                          className="block text-[length:var(--t-12)] leading-snug text-foreground/80"
                        >
                          {bullet}
                        </span>
                      ))}
                    </span>
                  )}
                </label>
              );
            })}
          </div>
          <p className="mt-2 px-1 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            This choice is one-time. It decides the tools, models and data the agent can reach.
          </p>
        </fieldset>

        {requiresModel && !effectiveModel && card && (
          <p className="mt-3 px-1 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            {card.displayName} needs a model before this agent can run.
          </p>
        )}
        {error && (
          <p
            role="alert"
            className="mt-3 rounded-lg bg-destructive/10 px-3 py-2 text-[length:var(--t-12)] leading-relaxed text-destructive"
          >
            {error}
          </p>
        )}

        <button
          type="button"
          onClick={() => void create()}
          disabled={createBlocked}
          className={cn(
            "si-key-primary mt-5 flex h-11 w-full items-center justify-center rounded-[var(--shape-card)] bg-primary text-[length:var(--t-14)] font-semibold text-primary-foreground",
            "transition-[opacity,transform,box-shadow] duration-150 ease-out active:scale-[0.985] disabled:opacity-35",
            FOCUS,
          )}
        >
          {busy ? (
            <span className="inline-flex items-center gap-2">
              <span className="agent-presence-glow size-1.5 rounded-full bg-background" aria-hidden />
              Creating
            </span>
          ) : (
            "Create agent"
          )}
        </button>

      </fieldset>
    </section>
  );
}

const FOCUS =
  "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";
