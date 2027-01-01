"use client";

/* ============================================================================
   AGENTS module — detail pane: Settings
   ----------------------------------------------------------------------------
   The operator's settings file for one coworker. Panel header with the locked
   engine badge, then the reference structure wired to this build's real
   bridges: identity (manifest), brain (model), voice, knows (instructions,
   memory behavior, live counts), does (proactive switch, routines, usage,
   apps), rules (permissions, folders, engine policy) and the notify footer.
   Every row either calls a real bridge or says honestly why it is disabled;
   nothing is faked. The engine is chosen once at creation and is never a
   control on this panel.
   ========================================================================= */

import { FacePicker } from "./faces/face-picker";
import { rememberFaces } from "./faces/face-store";
import { DYES, faceForName, followsName, readFace, writeFace } from "./faces/spec";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlignLeft,
  AppWindow,
  BarChart3,
  Bell,
  Brain,
  Clock,
  Cpu,
  Database,
  Folder,
  Info,
  Lock,
  SquarePen,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wrench,
} from '@/components/ui/icons';
import type { ModuleId, OsAgent, OsModel } from "@/lib/types/selfimpulse";
import { useEngines } from "@/lib/engines";
import { engineForAgent, useAgentSettings } from "@/lib/agent-settings";
import { useOsBoot } from "@/lib/stores/os-boot-store";
import { useSelfImpulse, type SettingsTab } from "@/lib/stores/os-store";
import { Switch } from "@/components/ui/switch";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { engineDisplayName } from "@shared/engines";
import type { DetailTab } from "./shared";
import { ModeBadge, MonoChip } from "./shared";
import { ModelPickerPopover } from "./model-picker-popover";
import { EngineRuntimePanel } from "./studio/engine-runtime-panel";
import {
  SettingsSubpage,
  captureSubpageScroll,
  restoreSubpageScroll,
  type SubpageScrollMemory,
} from "./settings-subpage";
import { AgentAvatar } from "./agent-avatar";
import { colourAtIndex, colourForRegistryHue, shapeForGlyph, shapeForSeed } from "./agent-avatar-data";
import {
  EMPTY_AGENT_SETTINGS_DATA,
  agentSettingsSignature,
  compactNumber,
  driveTotals,
  formatBytes,
  memoryBehavior,
  readAgentSettingsData,
  reconcileTextDraft,
  usageLine,
  withMemoryFlag,
  type AgentSettingsData,
  type MemoryFlagKey,
} from "./settings-data";
import {
  LockedPill,
  RowLink,
  SettingsField,
  SettingsGroup,
  SettingsRow,
  ValueText,
} from "./settings-rows";
import { FieldSaveQueue } from "./field-save-queue";
import {
  rankSettingsSearch,
  rowAnchor,
  sectionAnchor,
  type SettingsInlineEditor,
  type SettingsSearchEntry,
  type SettingsSectionId,
} from "./settings-search";
import {
  SettingsDock,
  SettingsSearchField,
  SettingsSearchResults,
} from "./settings-navigation";
import {
  approvalPosture,
  findTeammate,
  teammateBridge,
  teammatesFrom,
  toTeammate,
  useEngineTools,
  type TeammateUpdateInput,
  type TeammateView,
} from "./teammates";

function bridge(): Window["selfimpulse"] | undefined {
  return typeof window !== "undefined" ? window.selfimpulse : undefined;
}

/** The registry's delete door, when this build exposes it. */
function teammateDelete():
  | ((input: { id: string }) => Promise<unknown>)
  | undefined {
  const teammate = bridge()?.teammate as
    | { delete?: (input: { id: string }) => Promise<unknown> }
    | undefined;
  return teammate?.delete;
}

/** Quiet period before a text field saves on its own. */
const TEXT_SAVE_DELAY_MS = 600;
/** How long a jumped-to row stays highlighted. */
const REVEAL_FLASH_MS = 1600;
type RevealTarget =
  | { kind: "row"; id: string }
  | { kind: "section"; id: SettingsSectionId };

/* — one read pass, refreshable; every count stays live from the bridge.
     A later read that carries the same values is dropped by its composed
     signature, so external events cannot churn the view (or a draft). — */
function useAgentSettingsData(): {
  data: AgentSettingsData;
  setData: (update: (previous: AgentSettingsData) => AgentSettingsData) => void;
  loading: boolean;
  error: string | null;
  refresh: () => void;
} {
  const [data, setDataState] = useState<AgentSettingsData>(EMPTY_AGENT_SETTINGS_DATA);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const signatureRef = useRef<string | null>(null);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    void readAgentSettingsData()
      .then((next) => {
        if (!live) return;
        const signature = agentSettingsSignature(next);
        if (signatureRef.current === signature) return;
        signatureRef.current = signature;
        setDataState(next);
      })
      .catch((caught: unknown) => {
        if (!live) return;
        signatureRef.current = null;
        setDataState(EMPTY_AGENT_SETTINGS_DATA);
        setError(
          caught instanceof Error && caught.message
            ? caught.message
            : "The settings read failed.",
        );
      })
      .finally(() => {
        if (!live) return;
        setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [generation]);

  const setData = useCallback(
    (update: (previous: AgentSettingsData) => AgentSettingsData) => setDataState(update),
    [],
  );
  const refresh = useCallback(() => setGeneration((value) => value + 1), []);

  return { data, setData, loading, error, refresh };
}

export function DetailSettings({
  agent,
  onOpenTab,
  saveDebounceMs = TEXT_SAVE_DELAY_MS,
}: {
  agent: OsAgent;
  /** switch the detail's local tab (skills, sessions, stats…) from a row */
  onOpenTab?: (tab: DetailTab) => void;
  /** quiet period before a text field saves on its own (tests use a short one) */
  saveDebounceMs?: number;
}) {
  const setModule = useSelfImpulse((state) => state.setModule);
  const setSettingsTab = useSelfImpulse((state) => state.setSettingsTab);
  const setActiveAgentId = useSelfImpulse((state) => state.setActiveAgentId);
  const { engines } = useEngines();
  const agentSettings = useAgentSettings();

  const bootApps = useOsBoot((state) => state.data.apps);
  const bootSkills = useOsBoot((state) => state.data.skills);
  const bootMemories = useOsBoot((state) => state.data.memoryDocs);
  const bootDrive = useOsBoot((state) => state.data.driveRoots);
  const bootModels = useOsBoot((state) => state.data.models);
  const bootProviders = useOsBoot((state) => state.data.providers);

  const { data, setData, loading, error: readError, refresh } = useAgentSettingsData();

  /* The settings read is the panel's spine: when it did not answer, the rows
     below would otherwise render defaults as if they were stored values. */
  const settingsError =
    readError ??
    (!loading && data.settings === null
      ? bridge()?.getSettings
        ? "Could not read this agent's settings from the desktop bridge."
        : "The desktop bridge is unavailable in this window, so this agent's settings cannot be read."
      : null);

  const [expanded, setExpanded] = useState({
    instructions: false,
    memory: false,
    tools: false,
  });
  const [instructionsDraft, setInstructionsDraft] = useState<string | null>(null);
  const [instructionsNote, setInstructionsNote] = useState<string | null>(null);
  const [savingInstructions, setSavingInstructions] = useState(false);
  const [memoryBusy, setMemoryBusy] = useState<string | null>(null);
  const [memoryError, setMemoryError] = useState<string | null>(null);
  const [proactiveBusy, setProactiveBusy] = useState(false);
  const [proactiveError, setProactiveError] = useState<string | null>(null);
  const [openIdentityField, setOpenIdentityField] = useState<
    "name" | "title" | "description" | null
  >(null);

  /* The settings subpage: a chevron row slides deeper instead of leaving the
     panel. The scroll/focus memory is what the way back restores. */
  const [subpage, setSubpage] = useState<"permissions" | null>(null);
  const [returningFromSubpage, setReturningFromSubpage] = useState(false);
  const subpageScrollRef = useRef<SubpageScrollMemory | null>(null);
  const subpageOpenerRef = useRef<HTMLElement | null>(null);
  const settingsRootRef = useRef<HTMLDivElement>(null);
  const subpageReturnTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (subpageReturnTimer.current) clearTimeout(subpageReturnTimer.current);
    },
    [],
  );

  /* Danger zone: nothing destructive happens before the name is typed. */
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);

  /* one room at a time: the dock under the title names the one that is open.
     The others stay mounted (hidden), so search anchors always exist and a
     jump can open the room it lands in. */
  const [room, setRoom] = useState<SettingsSectionId>("identity");
  const openSection = setRoom;

  /* search + deep-link reveal: a query replaces the section rail with ranked
     results, and opening one expands, scrolls, flashes and focuses */
  const [query, setQuery] = useState("");
  const searching = query.trim().length > 0;
  const hits = useMemo(() => rankSettingsSearch(query), [query]);
  const [revealed, setRevealed] = useState<RevealTarget | null>(null);

  /* text saves: the draft is optimistic, the queue serializes the writes,
     and a refused write restores the last accepted value */
  const savedInstructions = data.settings?.customInstructions ?? "";
  const savedInstructionsRef = useRef(savedInstructions);
  const instructionsDraftRef = useRef<string | null>(instructionsDraft);
  instructionsDraftRef.current = instructionsDraft;
  const instructionsQueueRef = useRef<FieldSaveQueue<string> | null>(null);
  const liveRef = useRef(true);

  useEffect(() => {
    liveRef.current = true;
    return () => {
      liveRef.current = false;
    };
  }, []);

  /* dirty-field protection: an external settings update is adopted only
     while the draft is clean; typing over it is never clobbered */
  useEffect(() => {
    const previous = savedInstructionsRef.current;
    savedInstructionsRef.current = savedInstructions;
    if (previous === savedInstructions) return;
    setInstructionsDraft((current) => reconcileTextDraft(current, previous));
  }, [savedInstructions]);

  /* the last unsaved keystrokes still reach the host when the panel closes */
  useEffect(() => {
    return () => {
      void instructionsQueueRef.current?.flush();
    };
  }, []);

  /* a different coworker starts from its own record, never the last one's edits */
  useEffect(() => {
    setCoworkerEdits({});
    setFieldErrors({});
    setOpenIdentityField(null);
  }, [agent.id]);

  /* reveal: the section/editor is already open by the time this runs, so the
     anchor is visible; scroll it in, focus its control, clear the flash after */
  useEffect(() => {
    if (!revealed) return;
    const element = document.getElementById(
      revealed.kind === "row" ? rowAnchor(revealed.id) : sectionAnchor(revealed.id),
    );
    element?.scrollIntoView?.({
      block: revealed.kind === "row" ? "center" : "start",
      behavior: "smooth",
    });
    focusFirstControl(element);
    const timer = setTimeout(() => setRevealed(null), REVEAL_FLASH_MS);
    return () => clearTimeout(timer);
  }, [revealed]);

  /* back from a subpage: the list is mounted again, so its scroll position
     can be restored exactly, and focus returns to the row that opened it */
  useEffect(() => {
    if (subpage !== null) return;
    const memory = subpageScrollRef.current;
    if (!memory) return;
    subpageScrollRef.current = null;
    restoreSubpageScroll(memory);
    subpageOpenerRef.current?.focus?.();
    subpageOpenerRef.current = null;
  }, [subpage]);

  /* the coworker record behind this agent id, when the registry has one;
     edits are optimistic local overlays rolled back on a refused write */
  const registryTeammates = useMemo(() => teammatesFrom(data.systems), [data.systems]);
  const registryCoworker = useMemo(
    () => findTeammate(registryTeammates, agent.id),
    [registryTeammates, agent.id],
  );
  const [coworkerEdits, setCoworkerEdits] = useState<Partial<TeammateView>>({});
  const coworker: TeammateView | null = registryCoworker
    ? { ...registryCoworker, ...coworkerEdits }
    : null;
  const updateCoworker = teammateBridge()?.update;
  const deleteCoworker = teammateDelete();
  const [busyField, setBusyField] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  /* the engine is a fact of this coworker, not a choice on this panel:
     the registry's engine wins over the local roster preference; when the
     registry did not report one, the fallback is used for policy but the
     panel says the engine is unreported instead of presenting a guess */
  const engineReported = coworker?.engineId ?? null;
  const engineKnown = !coworker || engineReported !== null;
  const engineId = engineReported ?? engineForAgent(agentSettings, agent.id, "work");
  const engineSummary = engines.find((engine) => engine.id === engineId) ?? null;
  const spaceLabel = engineDisplayName(engineId);
  const engineTools = useEngineTools(engineKnown ? engineId : null);

  const goModule = useCallback((module: ModuleId) => setModule(module), [setModule]);
  const goSettings = useCallback(
    (tab: SettingsTab) => {
      setModule("settings");
      setSettingsTab(tab);
    },
    [setModule, setSettingsTab],
  );
  const openTab = useCallback(
    (tab: DetailTab) => {
      onOpenTab?.(tab);
    },
    [onOpenTab],
  );

  /* Subpage open/back with the scroll and focus memory the design asks for */
  const openSubpage = (id: "permissions") => {
    subpageOpenerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    subpageScrollRef.current = captureSubpageScroll(settingsRootRef.current);
    setSubpage(id);
  };
  const closeSubpage = () => {
    setSubpage(null);
    setReturningFromSubpage(true);
    if (subpageReturnTimer.current) clearTimeout(subpageReturnTimer.current);
    subpageReturnTimer.current = setTimeout(() => setReturningFromSubpage(false), 220);
  };

  const toggleExpanded = (key: keyof typeof expanded) =>
    setExpanded((previous) => ({ ...previous, [key]: !previous[key] }));
  const openInline = (key: SettingsInlineEditor) =>
    setExpanded((previous) => (previous[key] ? previous : { ...previous, [key]: true }));

  const jumpToEntry = (entry: SettingsSearchEntry) => {
    openSection(entry.sectionId);
    if (entry.reveals) openInline(entry.reveals);
    setQuery("");
    setRevealed({ kind: "row", id: entry.id });
  };

  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && hits.length > 0) {
      event.preventDefault();
      jumpToEntry(hits[0].entry);
    } else if (event.key === "Escape" && query) {
      event.preventDefault();
      setQuery("");
    }
  };

  /* the section registry drives the rail, the disclosure state and search */
  const sectionProps = (id: SettingsSectionId) => ({
    id: sectionAnchor(id),
    expanded: room === id,
    highlighted: revealed?.kind === "section" && revealed.id === id,
  });
  const rowState = (id: string) => ({
    anchor: rowAnchor(id),
    highlighted: revealed?.kind === "row" && revealed.id === id,
  });

  /* — identity: the coworker record when the registry has one, else the
       manifest, with engine defaults for empty fields — */
  const coworkerName = coworker?.name ?? agent.name;
  const titleValue =
    (coworker?.job ?? agent.title).trim() || engineSummary?.defaultTitle || "";
  const descriptionValue =
    (coworker?.description ?? agent.description).trim() ||
    engineSummary?.defaultDescription ||
    "";
  const titleFromEngine = !(coworker?.job ?? agent.title).trim() && Boolean(engineSummary);
  const descriptionFromEngine =
    !(coworker?.description ?? agent.description).trim() && Boolean(engineSummary);
  const manifestReason = "Read-only here; the roster manifest changes by change request.";

  /* — brain: the coworker's model, else the manifest's real route — */
  const coworkerModel = coworker?.model ?? null;
  const manifestModel = bootModels.find((model) => model.name === agent.modelId);
  const modelId = coworkerModel?.modelId ?? agent.modelId;
  const providerName =
    bootProviders.find(
      (provider) => provider.id === (coworkerModel?.providerId ?? manifestModel?.providerId),
    )?.name ?? null;
  const effectiveModelEntry = useMemo(() => {
    if (!modelId) return undefined;
    const byProvider = coworkerModel
      ? bootModels.find(
          (model) =>
            model.name === modelId && model.providerId === coworkerModel.providerId,
        )
      : undefined;
    return byProvider ?? bootModels.find((model) => model.name === modelId);
  }, [bootModels, modelId, coworkerModel]);
  const defaultModelEntry = bootModels.find(
    (model) => model.name === data.settings?.defaultModel,
  );

  /* — knows: live counts from the bridges (boot data is the fallback) — */
  const behavior = memoryBehavior(data.settings);
  const memoryCount = data.memories?.length ?? bootMemories.length;
  const allSkillCount = data.skills?.length ?? bootSkills.length;
  const bootFiles = driveTotals(bootDrive);
  const files = data.files ?? bootFiles;
  const hasFileReport = data.files != null || bootDrive.length > 0;
  const filesReason = data.filesReason;

  /* — does: real values, no placeholders — */
  const proactiveConfig = data.proactive?.status.config ?? null;
  const proactiveAvailable =
    typeof window !== "undefined" &&
    typeof window.selfimpulse?.proactiveList === "function" &&
    typeof window.selfimpulse?.proactiveSetLevel === "function";
  const watchedFolders = data.proactive?.status.watching.length ?? 0;
  const routineCount = data.systems?.routines ?? data.routines;
  const routineText =
    [
      routineCount != null ? `${routineCount} routines` : null,
      data.schedules != null ? `${data.schedules} scheduled` : null,
    ]
      .filter(Boolean)
      .join(" · ") || "Not reported";
  const agentUsage = usageLine(data.usage, agent.id);
  const usageText =
    agentUsage ??
    (agent.stats.totalTokens > 0
      ? `${compactNumber(agent.stats.totalTokens)} tokens recorded`
      : "Not recorded");
  const agentApps = bootApps.filter((app) => app.agentId === agent.id);

  /* — rules — */
  /* the boot payload may omit collection fields (a backend that drops empty
     arrays instead of sending []), so every count reads through a default */
  const agentPermissions = agent.permissions ?? [];
  const agentSkills = agent.skills ?? [];
  const ruleCount = data.permissionRules?.length ?? null;
  const rulesText =
    ruleCount != null
      ? `${ruleCount} rules · ${agentPermissions.length} tools`
      : `${agentPermissions.length} tools`;
  const pendingApprovals = data.systems?.pendingApprovals ?? 0;

  /* — writes: every one goes through a real bridge — */

  /* Identity edits go through teammate.update: the row shows the new value
     immediately, and a refused write rolls it back with the row's error. */
  const saveCoworkerField = async (
    field: "name" | "job" | "description",
    value: string,
  ) => {
    if (!coworker || !updateCoworker || busyField) return;
    const trimmed = value.trim();
    if (field === "name" && !trimmed) {
      setFieldErrors((previous) => ({ ...previous, name: "A coworker needs a name." }));
      return;
    }
    const before = coworkerEdits[field];
    setCoworkerEdits((previous) => ({ ...previous, [field]: trimmed }));
    setBusyField(field);
    setFieldErrors((previous) => {
      const next = { ...previous };
      delete next[field];
      return next;
    });
    try {
      const input: TeammateUpdateInput = { id: coworker.id };
      input[field] = trimmed;
      /* a face that follows the name moves with it */
      if (field === "name" && followsName(coworker.avatarFace)) {
        const grown = faceForName(trimmed);
        input.avatarFace = writeFace(grown, true);
        input.avatarHue = DYES[grown.dye].hue;
      }
      const updated = await updateCoworker(input);
      const view = toTeammate(updated);
      if (view) {
        rememberFaces([view]);
        setCoworkerEdits((previous) => ({
          ...previous,
          name: view.name,
          job: view.job,
          description: view.description,
        }));
      }
      refresh();
    } catch (caught) {
      setCoworkerEdits((previous) => {
        const next = { ...previous };
        if (before === undefined) delete next[field];
        else next[field] = before;
        return next;
      });
      setFieldErrors((previous) => ({
        ...previous,
        [field]:
          caught instanceof Error ? caught.message : "The change was not saved.",
      }));
    } finally {
      setBusyField(null);
    }
  };

  /* The face is two stored facts: a hue and a silhouette. */
  const faceColour = coworker
    ? colourForRegistryHue(coworker.avatarHue).id
    : colourAtIndex(agent.accentIndex).id;
  const faceShape = coworker ? shapeForGlyph(coworker.avatarGlyph) : shapeForSeed(agent.id);
  /* an agent made before whole faces existed starts from its name */
  const wornFace = coworker?.avatarFace ?? writeFace(faceForName(coworkerName));
  const saveFace = async (face: string) => {
    if (!coworker || !updateCoworker || busyField) return;
    setBusyField("face");
    setFieldErrors(({ face: _cleared, ...rest }) => rest);
    try {
      const view = toTeammate(
        await updateCoworker({
          id: coworker.id,
          avatarFace: face,
          avatarHue: DYES[readFace(face)!.dye].hue,
        }),
      );
      if (view) rememberFaces([view]);
      refresh();
    } catch (caught) {
      setFieldErrors((previous) => ({
        ...previous,
        face: caught instanceof Error ? caught.message : "The face was not saved.",
      }));
    } finally {
      setBusyField(null);
    }
  };

  /* The model row is a real write for registry coworkers: the picker saves
     through teammate.update, optimistic with rollback on refusal. */
  const saveModel = async (picked: OsModel) => {
    if (!coworker || !updateCoworker || busyField) return;
    const before = coworkerEdits.model;
    const next = { providerId: picked.providerId, modelId: picked.name };
    setCoworkerEdits((previous) => ({ ...previous, model: next }));
    setBusyField("model");
    setFieldErrors((previous) => {
      const cleared = { ...previous };
      delete cleared.model;
      return cleared;
    });
    try {
      const updated = await updateCoworker({ id: coworker.id, model: next });
      const view = toTeammate(updated);
      if (view) setCoworkerEdits((previous) => ({ ...previous, model: view.model }));
      refresh();
    } catch (caught) {
      setCoworkerEdits((previous) => {
        const rolled = { ...previous };
        if (before === undefined) delete rolled.model;
        else rolled.model = before;
        return rolled;
      });
      setFieldErrors((previous) => ({
        ...previous,
        model: caught instanceof Error ? caught.message : "The model was not saved.",
      }));
    } finally {
      setBusyField(null);
    }
  };

  /* Danger zone: only the registry's own delete door removes a coworker. */
  const confirmDelete = async () => {
    if (!coworker || !deleteCoworker || deleting) return;
    setDeleting(true);
    setFieldErrors((previous) => {
      const cleared = { ...previous };
      delete cleared.delete;
      return cleared;
    });
    try {
      await deleteCoworker({ id: coworker.id });
      setDeleteOpen(false);
      setDeleteConfirm("");
      setActiveAgentId(null);
      refresh();
    } catch (caught) {
      setFieldErrors((previous) => ({
        ...previous,
        delete: caught instanceof Error ? caught.message : "The agent was not deleted.",
      }));
    } finally {
      setDeleting(false);
    }
  };

  /* Instructions save on their own: keystrokes feed a debounced, serialized
     queue (latest wins), the textarea stays optimistic, and a refused write
     restores the last accepted text. Reset cancels what has not started. */
  const instructionsQueue = (): FieldSaveQueue<string> => {
    const existing = instructionsQueueRef.current;
    if (existing) return existing;
    const queue = new FieldSaveQueue<string>({
      delayMs: saveDebounceMs,
      save: async (value) => {
        const api = bridge();
        if (!api?.saveSettings) {
          throw new Error("The settings bridge is not available in this build.");
        }
        const next = await api.saveSettings({ customInstructions: value });
        if (!liveRef.current) return;
        setData((previous) => ({ ...previous, settings: next }));
      },
      onStart: () => {
        if (!liveRef.current) return;
        setSavingInstructions(true);
        setInstructionsNote(null);
      },
      onResult: (result) => {
        if (!liveRef.current) return;
        if (result.ok) {
          setInstructionsNote("Saved.");
          return;
        }
        setInstructionsNote(
          result.error instanceof Error
            ? result.error.message
            : "Could not save instructions.",
        );
        /* roll back only if the field still shows the refused value */
        if (instructionsDraftRef.current === result.value) {
          setInstructionsDraft(savedInstructionsRef.current || null);
        }
      },
      onIdle: () => {
        if (liveRef.current) setSavingInstructions(false);
      },
    });
    instructionsQueueRef.current = queue;
    return queue;
  };

  const changeInstructions = (value: string) => {
    setInstructionsDraft(value);
    instructionsQueue().schedule(value);
  };

  const saveInstructions = async () => {
    await instructionsQueue().flush();
  };

  const resetInstructions = () => {
    instructionsQueue().cancel();
    setInstructionsDraft(null);
    setInstructionsNote(null);
  };

  /* Memory flags switch optimistically; a refused write restores the whole
     previous settings view (the switches stay disabled while it is in flight,
     so one rollback can never clobber another flag). */
  const setMemoryFlag = async (key: MemoryFlagKey, next: boolean) => {
    const api = bridge();
    const before = data.settings;
    if (!api?.saveSettings || !before) return;
    setMemoryBusy(key);
    setMemoryError(null);
    setData((previous) => ({
      ...previous,
      settings: withMemoryFlag(previous.settings, key, next),
    }));
    try {
      const saved = await api.saveSettings({
        memoryBehavior: { ...(before.memoryBehavior ?? {}), [key]: next },
      });
      setData((previous) => ({ ...previous, settings: saved }));
    } catch (error) {
      setData((previous) => ({ ...previous, settings: before }));
      setMemoryError(
        error instanceof Error ? error.message : "The memory setting did not save.",
      );
    } finally {
      setMemoryBusy(null);
    }
  };

  /* The watcher switch answers immediately too; the bridge's config (or the
     previous one on refusal) is the truth that lands after the await. */
  const toggleProactive = async (next: boolean) => {
    const api = bridge();
    if (!api?.proactiveSetLevel) return;
    const before = proactiveConfig;
    setProactiveBusy(true);
    setProactiveError(null);
    if (before) {
      setData((previous) =>
        previous.proactive
          ? {
              ...previous,
              proactive: {
                ...previous.proactive,
                status: {
                  ...previous.proactive.status,
                  config: { ...previous.proactive.status.config, enabled: next },
                },
              },
            }
          : previous,
      );
    }
    try {
      const config = await api.proactiveSetLevel(next ? "balanced" : "off");
      setData((previous) =>
        previous.proactive
          ? {
              ...previous,
              proactive: {
                ...previous.proactive,
                status: { ...previous.proactive.status, config },
              },
            }
          : previous,
      );
    } catch (error) {
      if (before) {
        setData((previous) =>
          previous.proactive
            ? {
                ...previous,
                proactive: {
                  ...previous.proactive,
                  status: { ...previous.proactive.status, config: before },
                },
              }
            : previous,
        );
      }
      setProactiveError(
        error instanceof Error ? error.message : "The watcher did not answer.",
      );
    } finally {
      setProactiveBusy(false);
    }
  };

  const instructionsValue = instructionsDraft ?? data.settings?.customInstructions ?? "";
  const instructionsDirty =
    instructionsDraft !== null && instructionsDraft !== (data.settings?.customInstructions ?? "");

  return (
    <div ref={settingsRootRef} className="w-full space-y-5">
      {/* ——— the panel's name and its two actions ——— */}
      <header className="space-y-2">
        <div className="flex h-9 items-center justify-between gap-2 pl-1">
          <h2 className="truncate text-[length:var(--t-14)] font-semibold tracking-tight text-foreground">
            Agent settings
          </h2>
          <div className="flex shrink-0 items-center">
            <HeaderIconButton label="Refresh settings" onClick={refresh} disabled={loading}>
              <RefreshCw
                className={cn("size-4", loading && "animate-spin motion-reduce:animate-none")}
                strokeWidth={1.7}
                aria-hidden
              />
            </HeaderIconButton>
          </div>
        </div>
        {/* search replaces the section rail while it has a query; the rail
            doubles as the anchor list for the whole panel */}
        <div className="space-y-2 pt-1">
          <SettingsSearchField
            id={`agent-settings-search-${agent.id}`}
            value={query}
            onChange={setQuery}
            onKeyDown={onSearchKeyDown}
          />
          {!searching && subpage === null && <SettingsDock room={room} onRoom={setRoom} />}
          {searching ? (
            <SettingsSearchResults hits={hits} query={query} onOpen={jumpToEntry} />
          ) : null}
        </div>
      </header>

      {settingsError && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/25 bg-destructive/5 px-3.5 py-2.5"
        >
          <span className="min-w-0 flex-1 text-[length:var(--t-12)] leading-relaxed text-destructive">
            {settingsError} The rows below show defaults, not stored values.
          </span>
          <button
            type="button"
            onClick={refresh}
            className="inline-flex h-7 shrink-0 items-center rounded-[var(--shape-control)] border border-border bg-card px-2.5 text-[length:var(--t-12)] font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            Retry
          </button>
        </div>
      )}

      {/* ——— a subpage slides in over the groups; the way back restores the
             list's scroll position and the opener's focus exactly ——— */}
      {subpage && (
        <div key={subpage} className="agent-subpage-in">
          {subpage === "permissions" && (
            <SettingsSubpage title="Permissions" onBack={closeSubpage}>
              <div className="space-y-3">
                <SettingsGroup label="This agent's tool rules">
                  {agentPermissions.length === 0 ? (
                    <SettingsRow
                      icon={ShieldCheck}
                      title="No per-tool rules"
                      description="This agent carries no explicit permission entries; the engine's approval posture applies to every call."
                      control={<ValueText>{engineKnown ? spaceLabel : "Engine not reported"}</ValueText>}
                    />
                  ) : (
                    agentPermissions.map((permission) => (
                      <SettingsRow
                        key={permission.name}
                        icon={Wrench}
                        title={permission.name}
                        description={`Approver: ${permission.approver}`}
                        control={<ModeBadge mode={permission.mode} />}
                      />
                    ))
                  )}
                </SettingsGroup>
                <p className="flex items-start gap-2 px-1 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                  <Info className="mt-px size-3 shrink-0" strokeWidth={1.7} aria-hidden />
                  Workspace rules are pattern-matched and the most specific wins.{" "}
                  {engineKnown ? `${spaceLabel} posture: ${approvalPosture(engineId)}.` : ""}
                </p>
                <button
                  type="button"
                  onClick={() => goSettings("policies")}
                  className={cn(
                    "inline-flex h-7 items-center rounded-[var(--shape-control)] border border-border bg-card px-2.5 text-[length:var(--t-12)] font-medium text-muted-foreground",
                    "transition-[background-color,color,transform] duration-200 hover:bg-accent/60 hover:text-foreground active:scale-[0.97]",
                    "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 motion-reduce:transition-none",
                  )}
                >
                  Open workspace permission settings
                </button>
              </div>
            </SettingsSubpage>
          )}
        </div>
      )}
      {/* the groups stay mounted (hidden) behind a subpage: the way back
          keeps the row's DOM node for focus and its scroll memory */}
      <div
        hidden={subpage !== null}
        className={cn("space-y-5", returningFromSubpage && "agent-subpage-back")}
      >
      {/* ——— the face, and the pencil that changes it ——— */}
      <div hidden={room !== "identity"}>
      <SettingsField {...rowState("identity.avatar")} className="si-portrait">
        <div className="flex items-center gap-4">
          <AgentAvatar
            size={64}
            gaze="ahead"
            colour={faceColour}
            shape={faceShape}
            seed={agent.id}
            label={`Avatar for ${coworkerName}`}
          />
          {coworker && updateCoworker && (
            <Popover>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label="Edit the coworker avatar"
                  title="Change the face"
                  className="si-key flex h-9 items-center gap-2 px-3 text-[length:var(--t-13)] font-medium text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                >
                  <SquarePen className="size-3.5" strokeWidth={1.8} aria-hidden />
                  Change the look
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-[min(372px,calc(100vw-2rem))] p-3">
                <FacePicker
                  value={wornFace}
                  name={coworkerName}
                  disabled={busyField !== null}
                  onChange={(face) => void saveFace(face)}
                />
              </PopoverContent>
            </Popover>
          )}
        </div>
      </SettingsField>
      {fieldErrors.face && (
        <p role="alert" className="text-center text-[length:var(--t-12)] text-destructive">
          {fieldErrors.face}
        </p>
      )}
      </div>

      <SettingsGroup label="Identity" {...sectionProps("identity")}>
        <SettingsRow
            {...rowState("identity.name")}
            title="Name"
            description={
              coworker && updateCoworker
                ? "Shown in the rail, the header and every mention."
                : manifestReason
            }
            control={
              <>
                <ValueText tone="foreground">{coworkerName}</ValueText>
                {coworker && updateCoworker && (
                  <RowLink
                    label="Edit the coworker name"
                    expanded={openIdentityField === "name"}
                    onClick={() =>
                      setOpenIdentityField((current) =>
                        current === "name" ? null : "name",
                      )
                    }
                  />
                )}
              </>
            }
          >
            {coworker && updateCoworker && openIdentityField === "name" && (
              <EditableField
                id={`agent-name-edit-${agent.id}`}
                label="Name"
                value={coworkerName}
                busy={busyField === "name"}
                error={fieldErrors.name}
                onSave={(next) => void saveCoworkerField("name", next)}
              />
            )}
          </SettingsRow>
          <SettingsRow
            {...rowState("identity.title")}
            title="Title"
            description={
              coworker && updateCoworker
                ? "The one-line role under the name."
                : titleFromEngine
                  ? "Prefilled from the engine default."
                  : manifestReason
            }
            control={
              <>
                <ValueText tone="foreground">
                  {titleValue || "Describe what your agent does"}
                </ValueText>
                {coworker && updateCoworker && (
                  <RowLink
                    label="Edit the coworker title"
                    expanded={openIdentityField === "title"}
                    onClick={() =>
                      setOpenIdentityField((current) =>
                        current === "title" ? null : "title",
                      )
                    }
                  />
                )}
              </>
            }
          >
            {coworker && updateCoworker && openIdentityField === "title" && (
              <EditableField
                id={`agent-title-edit-${agent.id}`}
                label="Title"
                value={titleValue}
                placeholder="Describe what your agent does"
                busy={busyField === "job"}
                error={fieldErrors.job}
                onSave={(next) => void saveCoworkerField("job", next)}
              />
            )}
          </SettingsRow>
          <SettingsRow
            {...rowState("identity.description")}
            title="Description"
            description={
              coworker && updateCoworker
                ? "The long-form summary of this coworker."
                : descriptionFromEngine
                  ? "Prefilled from the engine default."
                  : manifestReason
            }
            control={
              <>
                <ValueText tone="foreground" className="max-w-[200px]">
                  {descriptionValue || "No description yet"}
                </ValueText>
                {coworker && updateCoworker && (
                  <RowLink
                    label="Edit the coworker description"
                    expanded={openIdentityField === "description"}
                    onClick={() =>
                      setOpenIdentityField((current) =>
                        current === "description" ? null : "description",
                      )
                    }
                  />
                )}
              </>
            }
          >
            {coworker && updateCoworker && openIdentityField === "description" && (
              <EditableField
                id={`agent-description-edit-${agent.id}`}
                label="Description"
                multiline
                value={descriptionValue}
                placeholder={engineSummary?.defaultDescription}
                busy={busyField === "description"}
                error={fieldErrors.description}
                onSave={(next) => void saveCoworkerField("description", next)}
              />
            )}
          </SettingsRow>
      </SettingsGroup>

      {/* ——— brain: the real model route, then what is not exposed ——— */}
      <SettingsGroup label="Brain" {...sectionProps("brain")}>
        <SettingsRow
          {...rowState("brain.model")}
          icon={Cpu}
          title="Model"
          loud={Boolean(fieldErrors.model)}
          description={
            fieldErrors.model ??
            (providerName
              ? `Served by ${providerName}.`
              : coworkerModel
                ? "The model the coworker registry reports."
                : "The model declared on the manifest.")
          }
          control={
            <>
              <ValueText mono={Boolean(modelId) && modelId !== "default"}>
                {!modelId || modelId === "default" ? "The workspace's usual model" : modelId}
              </ValueText>
              {coworker && updateCoworker ? (
                <Popover open={modelPickerOpen} onOpenChange={setModelPickerOpen}>
                  <PopoverTrigger asChild>
                    <RowLink label="Open model settings" />
                  </PopoverTrigger>
                  <PopoverContent
                    align="end"
                    className="w-[min(360px,calc(100vw-2rem))] p-0"
                  >
                    <ModelPickerPopover
                      models={bootModels}
                      providers={bootProviders}
                      effective={effectiveModelEntry}
                      defaultModelId={defaultModelEntry?.id}
                      onSelect={(picked) => {
                        void saveModel(picked);
                        setModelPickerOpen(false);
                      }}
                      onClose={() => setModelPickerOpen(false)}
                    />
                  </PopoverContent>
                </Popover>
              ) : (
                <RowLink label="Open model settings" onClick={() => goSettings("models")} />
              )}
            </>
          }
        />
        {/* Engine section: backend-bound policy, isolated memory layer, & durable execution */}
        {engineKnown && (
          <SettingsRow
            icon={Lock}
            title="Engine"
            description="Bound permanently at creation so PersonalSpace memories and WorkSpace execution stay strictly isolated."
            control={
              <>
                <ValueText>{spaceLabel}</ValueText>
                <LockedPill>Locked</LockedPill>
              </>
            }
          >
            <EngineRuntimePanel agentId={agent.id} engineId={engineId} />
          </SettingsRow>
        )}
      </SettingsGroup>

      {/* ——— knows: real editors and live counts; unavailable rows say why ——— */}
      <SettingsGroup label="Knows" {...sectionProps("knows")}>
        <SettingsRow
          {...rowState("knows.instructions")}
          icon={AlignLeft}
          title="Instructions"
          description={
            data.settings?.customInstructions
              ? `${data.settings.customInstructions.length} characters applied to every agent.`
              : "No workspace instructions set."
          }
          disabled={!data.settings}
          disabledReason={
            data.settings
              ? undefined
              : loading
                ? "Reading workspace settings…"
                : "The settings bridge did not answer."
          }
          control={
            <RowLink
              label="Edit workspace instructions"
              expanded={expanded.instructions}
              onClick={() => toggleExpanded("instructions")}
              disabled={!data.settings}
            />
          }
        >
          {expanded.instructions && data.settings && (
            <div className="space-y-2">
              <textarea
                value={instructionsValue}
                onChange={(event) => changeInstructions(event.target.value)}
                rows={4}
                aria-label="Workspace instructions"
                aria-busy={savingInstructions}
                data-reveal-focus
                placeholder="No workspace instructions yet."
                className={cn(
                  "w-full resize-none rounded-lg border border-border bg-secondary/50 px-3 py-2 text-[length:var(--t-13)] leading-relaxed text-foreground",
                  "placeholder:text-muted-foreground focus:border-ring/40 focus:outline-none",
                  "focus-visible:ring-[3px] focus-visible:ring-ring/20",
                )}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p
                  role={
                    instructionsNote
                      ? instructionsNote === "Saved."
                        ? "status"
                        : "alert"
                      : undefined
                  }
                  className={cn(
                    "text-[length:var(--t-11)] leading-relaxed",
                    instructionsNote === "Saved."
                      ? "text-success"
                      : instructionsNote
                        ? "text-destructive"
                        : "text-muted-foreground",
                  )}
                >
                  {instructionsNote ??
                    "Workspace-wide; the runtime adds it to every agent's prompt."}
                </p>
                <div className="flex gap-1.5">
                  <SmallButton
                    disabled={instructionsDraft === null || savingInstructions}
                    onClick={resetInstructions}
                  >
                    Reset
                  </SmallButton>
                  <SmallButton
                    tone="accent"
                    disabled={!instructionsDirty || savingInstructions}
                    onClick={() => void saveInstructions()}
                  >
                    {savingInstructions ? "Saving…" : "Save"}
                  </SmallButton>
                </div>
              </div>
            </div>
          )}
        </SettingsRow>

        <SettingsRow
          {...rowState("knows.memory")}
          icon={Database}
          title="Memory"
          description={`${behavior.autoGenerate ? "Auto-learn on" : "Auto-learn off"} · ${
            behavior.global ? "personal vault on" : "personal vault off"
          } · ${behavior.project ? "workspace bank on" : "workspace bank off"}`}
          disabled={!data.settings}
          disabledReason={
            data.settings
              ? undefined
              : loading
                ? "Reading workspace settings…"
                : "The settings bridge did not answer."
          }
          control={
            <RowLink
              label="Edit memory behavior"
              expanded={expanded.memory}
              onClick={() => toggleExpanded("memory")}
              disabled={!data.settings}
            />
          }
        >
          {expanded.memory && data.settings && (
            <div
              data-reveal-focus
              className="divide-y divide-border/40 overflow-hidden rounded-lg border border-border/50"
            >
              {(
                [
                  {
                    key: "autoGenerate",
                    label: "Learn from conversations",
                    hint: "Retain facts automatically; manual adds still work when off.",
                  },
                  {
                    key: "global",
                    label: "Personal vault",
                    hint: "Remember across every workspace.",
                  },
                  {
                    key: "project",
                    label: "Workspace bank",
                    hint: "Remember facts tied to the open workspace.",
                  },
                ] as const
              ).map((row) => (
                <div key={row.key} className="flex items-center gap-3 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-[length:var(--t-12)] font-medium text-foreground">
                      {row.label}
                    </p>
                    <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                      {row.hint}
                    </p>
                  </div>
                  <Switch
                    checked={behavior[row.key]}
                    disabled={memoryBusy !== null}
                    onCheckedChange={(next) => void setMemoryFlag(row.key, next)}
                    aria-label={row.label}
                  />
                </div>
              ))}
              {memoryError && (
                <p role="alert" className="px-3 py-2 text-[length:var(--t-11)] leading-relaxed text-destructive">
                  {memoryError}
                </p>
              )}
            </div>
          )}
        </SettingsRow>

        <SettingsRow
          {...rowState("knows.memories")}
          icon={Brain}
          title="Memories"
          description="Notes the agent keeps across sessions."
          control={
            <>
              <ValueText>{memoryCount} notes</ValueText>
              <RowLink label="Open the memory module" onClick={() => goModule("memory")} />
            </>
          }
        />
        <SettingsRow
          {...rowState("knows.skills")}
          icon={Sparkles}
          title="Skills"
          description={`${allSkillCount} installed in the workspace.`}
          control={
            <>
              <ValueText>{agentSkills.length} linked</ValueText>
              <RowLink
                label="Open this agent's skills"
                onClick={() => openTab("skills")}
                disabled={!onOpenTab}
              />
            </>
          }
        />
        <SettingsRow
          {...rowState("knows.files")}
          icon={Folder}
          title="Files"
          description={
            filesReason ??
            (hasFileReport
              ? "Files the work account shares with this machine."
              : "Nothing in the drive yet.")
          }
          control={
            <>
              <ValueText>
                {files ? `${files.count} files · ${formatBytes(files.bytes)}` : "No files reported"}
              </ValueText>
              <RowLink label="Open the drive" onClick={() => goModule("drive")} />
            </>
          }
        />
      </SettingsGroup>

      {/* ——— does: one real switch, real counts, one honest refusal ——— */}
      <SettingsGroup label="Does" {...sectionProps("does")}>
        <SettingsRow
          {...rowState("does.check-in")}
          icon={Activity}
          title="Check in on its own"
          loud={Boolean(proactiveError)}
          description={
            proactiveError ??
            (proactiveConfig
              ? `Workspace watcher ${proactiveConfig.enabled ? "on" : "off"} · looks every ${proactiveConfig.cadenceMinutes}m · ${watchedFolders} folders watched`
              : "The workspace watcher looks for work without being asked.")
          }
          disabled={!proactiveAvailable}
          disabledReason={
            proactiveError ??
            (proactiveAvailable
              ? undefined
              : "The proactive bridge is not available in this build.")
          }
          control={
            <Switch
              checked={proactiveConfig?.enabled ?? false}
              disabled={!proactiveAvailable || !proactiveConfig || proactiveBusy}
              onCheckedChange={(next) => void toggleProactive(next)}
              aria-label="Check in on its own"
            />
          }
        />
        <SettingsRow
          {...rowState("does.routines")}
          icon={Clock}
          title="Routines"
          description="Teammate routines and scheduled runs."
          control={
            <>
              <ValueText>{routineText}</ValueText>
              <RowLink label="Open schedules" onClick={() => goModule("schedule")} />
            </>
          }
        />
        <SettingsRow
          {...rowState("does.usage")}
          icon={BarChart3}
          title="Usage"
          description={
            data.usage
              ? `Workspace total ${compactNumber(data.usage.totals.total)} tokens.`
              : "The usage ledger did not answer."
          }
          control={
            <>
              <ValueText>{usageText}</ValueText>
              <RowLink
                label="Open this agent's stats"
                onClick={() => openTab("stats")}
                disabled={!onOpenTab}
              />
            </>
          }
        />
        <SettingsRow
          {...rowState("does.apps")}
          icon={AppWindow}
          title="Apps"
          description={`${bootApps.length} apps in the workspace.`}
          control={
            <>
              <ValueText>{agentApps.length} assigned</ValueText>
              <RowLink label="Open apps" onClick={() => goModule("apps")} />
            </>
          }
        />
      </SettingsGroup>

      {/* ——— rules: the real permission surface, folders' real home, engine policy ——— */}
      <SettingsGroup label="Rules" {...sectionProps("rules")}>
        <SettingsRow
          {...rowState("rules.tools")}
          icon={Wrench}
          title="Tools"
          description={
            !engineKnown
              ? "The registry did not report this coworker's engine, so its tool surface is unknown."
              : engineTools.loading
                ? `Reading what ${spaceLabel} allows…`
                : engineTools.error
                  ? engineTools.error
                  : `${engineTools.tools.length} tool${
                      engineTools.tools.length === 1 ? "" : "s"
                    } allowed by ${spaceLabel}${
                      engineTools.refused.length > 0
                        ? ` · ${engineTools.refused.length} refused`
                        : ""
                    }.`
          }
          disabled={
            !engineKnown ||
            engineTools.loading ||
            engineTools.error !== null ||
            engineTools.tools.length === 0
          }
          disabledReason={
            !engineKnown
              ? "The coworker registry did not report an engine for this record."
              : !engineTools.available
                ? "The engine tool surface is not available in this window."
                : engineTools.error
                  ? engineTools.error
                  : engineTools.loading
                    ? "Reading the engine's tool surface…"
                    : engineTools.tools.length === 0
                      ? "This engine allows no tools."
                      : undefined
          }
          control={
            <>
              <ValueText>
                {engineTools.tools.length > 0
                  ? `${engineTools.tools.length} tools`
                  : "None to show"}
              </ValueText>
              <RowLink
                label="Show the engine's tools"
                expanded={expanded.tools}
                onClick={() => toggleExpanded("tools")}
                disabled={engineTools.tools.length === 0}
              />
            </>
          }
        >
          {expanded.tools && engineTools.tools.length > 0 && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1">
                {engineTools.tools.map((tool) => (
                  <MonoChip key={tool.id} title={`${tool.pack} · ${tool.actionClass}`}>
                    {tool.id}
                  </MonoChip>
                ))}
              </div>
              {engineTools.refused.length > 0 && (
                <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                  Refused by {spaceLabel}:{" "}
                  {engineTools.refused
                    .map((entry) => `${entry.requested} (${entry.reason})`)
                    .join(", ")}
                </p>
              )}
            </div>
          )}
        </SettingsRow>
        <SettingsRow
          {...rowState("rules.permissions")}
          icon={ShieldCheck}
          title="Permissions"
          description={`Pattern-matched rules; the most specific wins. ${
            engineKnown
              ? `${spaceLabel} posture: ${approvalPosture(engineId)}.`
              : "The engine's approval posture is not reported for this coworker."
          }`}
          control={
            <>
              <ValueText>{rulesText}</ValueText>
              <RowLink
                label="Open permission settings"
                onClick={() => openSubpage("permissions")}
              />
            </>
          }
        />
        <SettingsRow
          {...rowState("rules.folders")}
          icon={Folder}
          title="Folders"
          description="Folder grants belong to each session, not the agent."
          control={
            <RowLink
              label="Open this agent's sessions"
              onClick={() => openTab("sessions")}
              disabled={!onOpenTab}
            />
          }
        />
        <SettingsRow
          {...rowState("rules.advanced")}
          icon={SlidersHorizontal}
          title="Advanced"
          description={
            engineSummary
              ? `${engineSummary.settingsSections.length} settings sections · ${engineSummary.hiddenSettings.length} hidden on this engine.`
              : "Engine policy, hidden settings and the effective tool surface."
          }
          control={
            <RowLink label="Open engine settings" onClick={() => goSettings("engines")} />
          }
        />
      </SettingsGroup>

      {/* ——— footer: how notifications actually reach the operator ——— */}
      <SettingsGroup label="Notifications" {...sectionProps("notifications")}>
        <SettingsRow
          {...rowState("notifications.inbox")}
          icon={Bell}
          title="Notify me"
          description={`Notifications land in the top-bar inbox.${
            pendingApprovals > 0 ? ` ${pendingApprovals} approvals are waiting.` : ""
          } No per-agent notification preference is exposed in this build.`}
          control={
            <>
              <ValueText>In-app inbox</ValueText>
              <RowLink label="Open the inbox" onClick={() => goModule("inbox")} />
            </>
          }
        />
      </SettingsGroup>

      {/* ——— danger zone: quiet, last, and gated by a typed name ——— */}
      <SettingsGroup label="Danger zone" {...sectionProps("danger")}>
        <SettingsRow
          {...rowState("danger.delete")}
          icon={Trash2}
          title={<span className="text-destructive">Delete agent</span>}
          description="Permanently remove this coworker from the registry. This cannot be undone."
          control={<RowLink label="Delete this agent" onClick={() => setDeleteOpen(true)} />}
        />
      </SettingsGroup>
      </div>

      <AlertDialog
        open={deleteOpen}
        onOpenChange={(open) => {
          setDeleteOpen(open);
          if (!open) setDeleteConfirm("");
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {coworkerName}?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the coworker from the registry. Type the agent name to
              confirm.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5">
            <label
              htmlFor={`agent-delete-confirm-${agent.id}`}
              className="text-[length:var(--t-12)] font-medium text-foreground"
            >
              Agent name
            </label>
            <input
              id={`agent-delete-confirm-${agent.id}`}
              value={deleteConfirm}
              onChange={(event) => setDeleteConfirm(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              placeholder={coworkerName}
              className="h-9 w-full rounded-[var(--shape-control)] border border-border bg-secondary/40 px-3 text-[length:var(--t-13)] text-foreground placeholder:text-muted-foreground focus:border-ring/40 focus:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/20"
            />
            {fieldErrors.delete && (
              <p role="alert" className="text-[length:var(--t-11)] leading-relaxed text-destructive">
                {fieldErrors.delete}
              </p>
            )}
            {!deleteCoworker && (
              <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                {coworker
                  ? "Deleting agents is not exposed in this build, so the registry cannot remove this coworker."
                  : "This agent has no registry record in this window, so there is nothing to delete here."}
              </p>
            )}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <button
              type="button"
              disabled={
                !deleteCoworker ||
                deleting ||
                deleteConfirm.trim() !== coworkerName.trim()
              }
              onClick={() => void confirmDelete()}
              className={cn(
                "inline-flex h-9 items-center justify-center rounded-[var(--shape-control)] bg-destructive px-4 text-[length:var(--t-12)] font-semibold text-destructive-foreground",
                "transition-[background-color,opacity,transform] duration-200 hover:bg-destructive/90 active:scale-[0.98]",
                "disabled:pointer-events-none disabled:opacity-50",
                "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
              )}
            >
              {deleting ? "Deleting…" : "Delete agent"}
            </button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/* — small local controls — */

function HeaderIconButton({
  label,
  onClick,
  disabled = false,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground",
        "transition-[background-color,color,transform] duration-200 ease-out motion-reduce:transition-none",
        "hover:bg-accent/60 hover:text-foreground active:scale-90 active:duration-100",
        "disabled:pointer-events-none disabled:opacity-50",
        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
      )}
    >
      {children}
    </button>
  );
}

function SmallButton({
  children,
  onClick,
  disabled = false,
  tone = "neutral",
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  tone?: "neutral" | "accent";
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "inline-flex h-7 items-center justify-center rounded-[var(--shape-control)] border px-2.5 text-[length:var(--t-12)] font-medium",
        "transition-[background-color,color,border-color,transform] duration-200 ease-out motion-reduce:transition-none active:scale-[0.97]",
        "disabled:pointer-events-none disabled:opacity-50",
        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
        tone === "accent"
          ? "si-key-primary bg-primary text-primary-foreground hover:bg-primary/90"
          : "border-border bg-card text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}


/* The inline editor for one coworker identity field. The row that owns it
   keeps the busy/error state, so a refused write shows under its own field. */
const EDIT_FIELD_CLASS =
  "w-full rounded-lg border border-border bg-secondary/50 px-3 text-[length:var(--t-13)] text-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60 focus:border-ring/40 focus:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/20";

function EditableField({
  id,
  label,
  value,
  multiline = false,
  placeholder,
  busy,
  error,
  onSave,
}: {
  id: string;
  label: string;
  value: string;
  multiline?: boolean;
  placeholder?: string;
  busy: boolean;
  error?: string;
  onSave: (next: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const lastExternal = useRef(value);
  /* A host update replaces the draft only when nothing was typed over the
     previous value; a refused save (error set) always rolls the field back. */
  useEffect(() => {
    setDraft((current) => (error || current === lastExternal.current ? value : current));
    lastExternal.current = value;
  }, [value, error]);
  const dirty = draft !== value;
  return (
    <div className="space-y-1.5">
      {multiline ? (
        <textarea
          id={id}
          aria-label={label}
          rows={3}
          value={draft}
          disabled={busy}
          placeholder={placeholder}
          onChange={(event) => setDraft(event.target.value)}
          className={cn(EDIT_FIELD_CLASS, "min-h-16 resize-none py-2 leading-relaxed")}
        />
      ) : (
        <input
          id={id}
          aria-label={label}
          value={draft}
          disabled={busy}
          placeholder={placeholder}
          onChange={(event) => setDraft(event.target.value)}
          className={cn(EDIT_FIELD_CLASS, "h-8")}
        />
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p
          role={error ? "alert" : undefined}
          className={cn(
            "text-[length:var(--t-11)] leading-relaxed",
            error ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {error ??
            (busy
              ? "Saving to the coworker registry…"
              : "Saved through the coworker registry; the engine is not part of this edit.")}
        </p>
        <div className="flex gap-1.5">
          <SmallButton disabled={!dirty || busy} onClick={() => setDraft(value)}>
            Reset
          </SmallButton>
          <SmallButton
            tone="accent"
            disabled={!dirty || busy}
            onClick={() => onSave(draft)}
          >
            {busy ? "Saving…" : "Save"}
          </SmallButton>
        </div>
      </div>
    </div>
  );
}

/* — deep-link focus — */

const FOCUSABLE_SELECTOR =
  'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

/**
 * Focus the first meaningful control inside a revealed anchor. A row may mark
 * its editor with `data-reveal-focus`; when nothing is focusable the anchor
 * itself takes focus (anchored rows carry tabIndex -1).
 */
function focusFirstControl(container: HTMLElement | null): void {
  if (!container) return;
  const preferred = container.querySelector<HTMLElement>("[data-reveal-focus]");
  const scope = preferred ?? container;
  const target = scope.matches(FOCUSABLE_SELECTOR)
    ? scope
    : scope.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
  if (target) {
    target.focus({ preventScroll: true });
    return;
  }
  container.focus({ preventScroll: true });
}
