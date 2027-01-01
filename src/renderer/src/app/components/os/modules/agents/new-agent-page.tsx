"use client";

/* ============================================================================
   AGENTS module - the create-agent studio page (ANODIZED-04 · Anodized Vellum)
   ----------------------------------------------------------------------------
   Machined two-column studio workbench:
   - Left rail: Live Avatar Preview Studio (gaze="track", live expressions,
     clean randomize, and FacePicker controls).
   - Right column:
       01 Identity & Model (name, purpose, model popover + catalog quick-picks)
       02 What it knows    (Role brief + templates, drag-drop files, URL chips,
                            optional honest web research directive)
       03 Where it works   (PersonalSpace vs WorkSpace machined engine cards +
                            live backend-bound EngineSpec policy matrix)
     Single Braun Signal Amber "Create agent" CTA.

   The draft lives in this component's memory only and creation is exactly one
   `teammate.create` call. A submit in flight is guarded by a ref as well as
   state, so a double click can never create two coworkers.
   ========================================================================= */

import { rememberFaces } from "./faces/face-store";
import { DYES, faceForName, followsName, readFace, uniqueRandomFace, writeFace } from "./faces/spec";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent } from "react";
import { toast } from "@/lib/orbit-toast";
import { engineDisplayName, engineSpec, engineSpecs } from "@shared/engines";
import type { EngineId, EngineSpec } from "@shared/engines";
import { ChevronRight } from "@/components/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useBootData } from "@/lib/stores/os-boot-store";
import { useEnginePolicy } from "@/lib/engines";
import type { OsModel, OsProvider } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { isFreeModel } from "../home/model-picker-panel";
import { ModelPickerPopover } from "./model-picker-popover";
import { teammateBridge, toTeammate, type TeammateView } from "./teammates";
import { newKnowledgeItem, type KnowledgeItem } from "./agent-knowledge";
import type { AvatarExpression } from "./agent-avatar";
import { AvatarPreviewStudio } from "./studio/avatar-preview-studio";
import { EngineSelector } from "./studio/engine-selector";
import {
  KnowledgeComposer,
  composeStudioInstructions,
} from "./studio/knowledge-composer";
import "./studio/studio.css";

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

export interface NewAgentDraft {
  engineId?: EngineId | null;
  name?: string;
  description?: string;
  briefText?: string;
  facePick?: string | null;
}

export interface NewAgentPageProps {
  /** Return to the roster (the quiet Cancel, or after a creation lands). */
  onCancel: () => void;
  /** Called after a confirmed creation with the normalized view (null when
   *  the bridge answered off-shape). */
  onCreated?: (created: TeammateView | null) => void;
  /** Optional blueprint pre-fill when customizing a ready-made coworker. */
  initialDraft?: NewAgentDraft | null;
}

export function NewAgentPage({ onCancel, onCreated, initialDraft }: NewAgentPageProps) {
  const { models, providers, defaultProviderId, defaultModel } = useBootData();
  const { checkModel } = useEnginePolicy();
  const specs = useMemo<EngineSpec[]>(() => engineSpecs(), []);

  const [engineId, setEngineId] = useState<EngineId | null>(initialDraft?.engineId ?? null);
  const [name, setName] = useState(initialDraft?.name ?? "");
  const [description, setDescription] = useState(initialDraft?.description ?? "");
  const [model, setModel] = useState<OsModel | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const [leavesDevice, setLeavesDevice] = useState(false);
  const [nameTouched, setNameTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /* standing brief + attachments + optional research directive */
  const [briefText, setBriefText] = useState(initialDraft?.briefText ?? "");
  const [knowledgeItems, setKnowledgeItems] = useState<KnowledgeItem[]>([]);
  const [backgroundResearch, setBackgroundResearch] = useState(false);
  /* a face picked by hand; until then the name grows it */
  const [facePick, setFacePick] = useState<string | null>(initialDraft?.facePick ?? null);
  const [previewExpression, setPreviewExpression] = useState<AvatarExpression>("idle");
  const seenRandomRef = useRef<Set<string>>(new Set());
  /* a ref, not state: two clicks inside one render both see busy === false */
  const creatingRef = useRef(false);

  const selectedSpec = engineId ? specs.find((entry) => entry.id === engineId) ?? null : null;
  const policy = selectedSpec?.modelPolicy;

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

  const randomizeFace = () => {
    const nextSpec = uniqueRandomFace(seenRandomRef.current);
    seenRandomRef.current.add(`${nextSpec.body}.${nextSpec.coat}.${nextSpec.dye}`);
    setFacePick(writeFace(nextSpec));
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

      const instructions = composeStudioInstructions(
        briefText,
        knowledgeItems,
        backgroundResearch,
      );
      const createCoworker = teammateBridge()?.create;
      if (!createCoworker) {
        setError("The coworker bridge is unavailable in this window, so nothing was created.");
        return;
      }

      const spec = engineSpec(engineId);
      const created = await createCoworker({
        name: trimmedName,
        job: spec.defaultTitle,
        description: description.trim() || spec.defaultDescription,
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
      className="si-studio-shell"
      onKeyDown={onKeyDown}
      style={{ "--agent": DYES[worn.dye].hex } as CSSProperties}
    >
      <header className="si-studio-header">
        <div className="min-w-0">
          <div className="si-studio-kicker">
            <span className="si-studio-kicker-dot" aria-hidden />
            <span>Studio · Agent Specification</span>
          </div>
          <h1
            id="new-agent-title"
            className="si-editorial-title si-studio-title"
          >
            Create an agent
          </h1>
          <p className="si-studio-subtitle">
            Shape its likeness, define what it knows, and bind it once to an isolated runtime engine.
          </p>
        </div>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className={cn("si-ghost-btn shrink-0", FOCUS)}
        >
          Cancel
        </button>
      </header>

      <fieldset disabled={busy} className="m-0 min-w-0 border-0 p-0">
        <div className="si-studio-grid">
          {/* Left rail: Live Avatar Preview Studio */}
          <AvatarPreviewStudio
            face={face}
            liveName={liveName}
            disabled={busy}
            expression={previewExpression}
            onExpressionChange={setPreviewExpression}
            onFaceChange={(next) => setFacePick(followsName(next) ? null : next)}
            onRandomize={randomizeFace}
          />

          {/* Right column: editorial specification plates */}
          <div className="min-w-0 space-y-7">
            {/* 01 Identity & Model */}
            <section className="si-section" aria-label="Identity and model">
              <div className="si-section-head">
                <div className="si-section-label">
                  <span className="si-section-index">01</span>
                  <span>Identity &amp; model</span>
                </div>
                <span className="si-section-note">Required name &amp; route</span>
              </div>

              <div className="si-plate">
                <div className="si-ledger-row">
                  <label
                    htmlFor="new-agent-name"
                    className="flex items-baseline justify-between gap-2 text-[11.5px] font-medium text-muted-foreground"
                  >
                    <span>Name</span>
                    <span className="si-telemetry text-[10px] uppercase tracking-[0.06em] text-[var(--accent-signal)]">
                      Required
                    </span>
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
                    className="composer-quiet mt-1 h-9 w-full bg-transparent text-[20px] font-medium tracking-[-0.02em] text-foreground outline-none placeholder:text-muted-foreground/55"
                  />
                  {nameError && (
                    <p
                      id="new-agent-name-error"
                      className="mt-1 text-[11.5px] text-destructive"
                    >
                      {nameError}
                    </p>
                  )}
                </div>

                <div className="si-ledger-row">
                  <label
                    htmlFor="new-agent-description"
                    className="text-[11.5px] font-medium text-muted-foreground"
                  >
                    What should this agent help with?
                  </label>
                  <textarea
                    id="new-agent-description"
                    value={description}
                    rows={2}
                    placeholder="Plan the week and keep it honest."
                    onChange={(event) => setDescription(event.target.value)}
                    className="composer-quiet mt-1.5 block field-sizing-content max-h-40 min-h-11 w-full resize-none bg-transparent text-[length:var(--t-14)] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/55"
                  />
                </div>

                <Popover open={modelOpen} onOpenChange={setModelOpen}>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className={cn(
                        "si-ledger-row group/model flex w-full items-center justify-between gap-3 text-left transition-colors duration-150 hover:bg-foreground/[0.03]",
                        FOCUS,
                      )}
                    >
                      <span className="text-[13px] font-medium text-foreground">Model</span>
                      <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-muted-foreground">
                        <span className="si-telemetry truncate">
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
                  <div className="si-ledger-row flex flex-wrap gap-1.5">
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
                            "inline-flex max-w-full items-center gap-1.5 rounded-[7px] border px-2.5 py-1 text-[11.5px] transition-colors duration-150",
                            on
                              ? "border-[var(--accent-signal)]/60 bg-[var(--accent-soft)] text-foreground"
                              : "border-[var(--hairline)] bg-transparent text-muted-foreground hover:border-[var(--hairline-strong)] hover:text-foreground",
                            FOCUS,
                          )}
                        >
                          <span className="si-telemetry truncate">{entry.name}</span>
                          <span className="shrink-0 text-[10.5px] opacity-70">{reason}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {leavesDevice && (
                <p className="mt-2 px-1 text-[11.5px] leading-relaxed text-warning">
                  This model sends data off this device.
                </p>
              )}
            </section>

            {/* 02 What it knows */}
            <KnowledgeComposer
              agentName={trimmedName}
              roleDescription={description}
              briefText={briefText}
              onBriefChange={setBriefText}
              items={knowledgeItems}
              onAddItems={(added) => setKnowledgeItems((items) => [...items, ...added])}
              onRemoveItem={(id) =>
                setKnowledgeItems((items) => items.filter((entry) => entry.id !== id))
              }
              backgroundResearch={backgroundResearch}
              onBackgroundResearchChange={setBackgroundResearch}
              onPickFiles={pickKnowledgeFiles}
              disabled={busy}
            />

            {/* 03 Where it works */}
            <EngineSelector value={engineId} onChange={pickEngine} />

            {/* Action footer */}
            <div className="space-y-3 pt-1">
              {requiresModel && !effectiveModel && selectedSpec && (
                <p className="px-1 text-[11.5px] leading-relaxed text-muted-foreground">
                  {selectedSpec.displayName} needs a model before this agent can run.
                </p>
              )}
              {error && (
                <p
                  role="alert"
                  className="rounded-[10px] border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-[12px] leading-relaxed text-destructive"
                >
                  {error}
                </p>
              )}

              <button
                type="button"
                onClick={() => void create()}
                disabled={createBlocked}
                className={cn("si-cta-amber", FOCUS)}
              >
                {busy ? (
                  <span className="inline-flex items-center gap-2">
                    <span
                      className="agent-presence-glow size-1.5 rounded-full bg-[var(--accent-ink)]"
                      aria-hidden
                    />
                    Creating
                  </span>
                ) : (
                  "Create agent"
                )}
              </button>
            </div>
          </div>
        </div>
      </fieldset>
    </section>
  );
}

const FOCUS =
  "focus-visible:outline-none focus-visible:ring-[2px] focus-visible:ring-[var(--accent-signal,var(--ring))] focus-visible:ring-offset-1 focus-visible:ring-offset-background";
