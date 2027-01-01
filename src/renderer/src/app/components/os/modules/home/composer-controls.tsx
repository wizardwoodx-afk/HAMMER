"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Cpu,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  Globe,
  History,
  ListChecks,
  Moon,
  Plug,
  Presentation,
  Settings,
  BookOpen,
  Plus,
  ShieldCheck,
  Target,
  Zap,
} from '@/components/ui/icons';
import type { LucideIcon } from '@/components/ui/icons';
import { toast } from "@/lib/orbit-toast";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useBootData, useOsBoot } from "@/lib/stores/os-boot-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useSessionListStore } from "@/lib/stores/session-list-store";
import { useWindowStore } from "@/lib/stores/window-store";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";
import {
  DUR_BASE,
  DUR_FAST,
  EASE_SMOOTH,
  EASE_SNAPPY,
  LOADER_TIMING,
  SPRING_SNAPPY,
} from "@/components/transitions";
import type { ComposerModel, ComposerPermission } from "@/lib/stores/os-store";
import type { OsModel } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { timeAgo } from "@/components/os/primitives";
import { modeCapabilities, modePresentation } from "@shared/modes";
import type { SkillSummary, TaskMode } from "@shared/types";
import {
  effortFor,
  effortLevel,
  isThinkingOn,
  modelPrefKey,
  setModelEffort,
  useModelPreferences,
} from "@/lib/model-preferences";
import type { ThinkingEffortLevel } from "@shared/modelCatalog";
import { effortChoicesFor, effortLabel, ModelPickerPanel } from "./model-picker-panel";
import { ModelSettingsModal } from "./model-settings-modal";

/* ============================================================================
   ASYNC STATE GATE
   ----------------------------------------------------------------------------
   Spec 04/05 anti-flicker: a pending control shows its spinner only after
   200ms, and once shown it holds 400ms so a fast reply never flashes the
   spinner off within one frame. Local route writes usually land under the
   delay, so the key simply stays quiet.
   ========================================================================= */

export function usePendingVisible(
  pending: boolean,
  {
    delayMs = LOADER_TIMING.showDelayMs,
    minMs = LOADER_TIMING.minDisplayMs,
  }: { delayMs?: number; minMs?: number } = {},
): boolean {
  const [visible, setVisible] = useState(false);
  const shownAt = useRef(0);
  useEffect(() => {
    if (pending) {
      if (visible) return;
      const timer = window.setTimeout(() => {
        shownAt.current = Date.now();
        setVisible(true);
      }, delayMs);
      return () => window.clearTimeout(timer);
    }
    if (!visible) return;
    const rest = Math.max(0, minMs - (Date.now() - shownAt.current));
    const timer = window.setTimeout(() => setVisible(false), rest);
    return () => window.clearTimeout(timer);
  }, [pending, visible, delayMs, minMs]);
  return visible;
}

/** Pending cue for a composer key: a shimmering ellipsis in the same 16px
    slot. Decorative (the key's aria-label names the wait); it fades out when
    hidden so no invisible loop burns frames. */
export function KeySpinner({ visible, className }: { visible: boolean; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "pointer-events-none inline-flex size-4 shrink-0 items-center justify-center text-[length:var(--t-12)] font-semibold leading-none text-ring transition-opacity duration-150",
        visible ? "shine-text opacity-100" : "opacity-0",
        className,
      )}
    >
      ···
    </span>
  );
}

/* ============================================================================
   COMPOSER CONTROLS
   ----------------------------------------------------------------------------
   The one quiet row both composers share: mode, model, permission and (when a
   roster exists) the agent. Every control is a single compact key with a menu
   behind it; nothing here is decorative. The model key opens the three-pane
   picker panel (see ./model-picker-panel) over the real models the backend
   declared, and wears a "Free" badge only where a model truly costs nothing
   per token (a local inference endpoint) — unknown hosted pricing stays
   unlabeled. The permission key keeps the backend's Ask/Auto/Read law behind
   one key instead of three pills.
   ========================================================================= */

/** one key on a composer rail: 32px tall, no resting chrome, one hover wash.
     Press is the spec ladder's 0.97 on pointer-down (100ms); hover colour
     stays 150ms; the focus ring is the 2px accent ring, never animated. */
export const COMPOSER_KEY =
  "inline-flex h-9 shrink-0 select-none items-center gap-1.5 rounded-[var(--shape-control)] px-2 " +
  "text-muted-foreground transition-[background-color,color,transform] duration-[var(--motion-fast)] ease-out " +
  "hover:bg-secondary/60 hover:text-foreground " +
  "active:scale-[0.97] active:duration-100 " +
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-1 focus-visible:ring-offset-background " +
  "data-[state=open]:bg-secondary/60 data-[state=open]:text-foreground " +
  "disabled:pointer-events-none disabled:opacity-50 " +
  "motion-reduce:transition-none motion-reduce:active:scale-100";

/* ============================================================================
   WORKSPACE CHIP — the folder the next task runs in, above the composer
   ========================================================================= */

/** the sidebar WorkspaceFolderPicker's storage key — one truth, two readers */
const WORKSPACE_FOLDER_KEY = "selfimpulse:workspace-folder";
/** fired in-document when the picked folder changes (the sidebar picker and
    this chip both write it, so either surface can refresh the other) */
const WORKSPACE_FOLDER_EVENT = "selfimpulse:workspace-folder-changed";

function workspaceBasename(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  return clean.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * A slim row directly above the composer box naming the current workspace
 * folder. Clicking it runs the SAME pick flow the sidebar's "Select
 * workspace folder…" uses (window.selfimpulse.pickFolder + the shared
 * localStorage key) — no new IPC, no second source of truth.
 */
/** `words`: drawn as part of the composer's sentence instead of as a key. */
export function WorkspaceChip({ className, words = false }: { className?: string; words?: boolean }) {
  const [folder, setFolder] = useState<string | null>(() => {
    try {
      return localStorage.getItem(WORKSPACE_FOLDER_KEY);
    } catch {
      return null;
    }
  });
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    const reread = () => {
      try {
        setFolder(localStorage.getItem(WORKSPACE_FOLDER_KEY));
      } catch {
        /* ignore storage errors */
      }
    };
    window.addEventListener(WORKSPACE_FOLDER_EVENT, reread);
    window.addEventListener("storage", reread);
    return () => {
      window.removeEventListener(WORKSPACE_FOLDER_EVENT, reread);
      window.removeEventListener("storage", reread);
    };
  }, []);

  const handlePick = async () => {
    if (picking) return;
    setPicking(true);
    try {
      const api = (
        window as unknown as {
          selfimpulse?: { pickFolder?: () => Promise<string | null> };
        }
      ).selfimpulse;
      const picked = await api?.pickFolder?.();
      if (picked) {
        setFolder(picked);
        try {
          localStorage.setItem(WORKSPACE_FOLDER_KEY, picked);
        } catch {
          /* ignore storage quota errors */
        }
        window.dispatchEvent(new CustomEvent(WORKSPACE_FOLDER_EVENT));
      }
    } finally {
      setPicking(false);
    }
  };

  if (words) {
    return (
      <button
        type="button"
        onClick={() => void handlePick()}
        disabled={picking}
        title={folder ?? "Choose a folder"}
        aria-label={folder ? `Works in ${workspaceBasename(folder)}. Choose another folder` : "Works without a folder. Choose one"}
        className="si-word"
      >
        {folder ? `in ${workspaceBasename(folder)}` : "without a folder"}
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={() => void handlePick()}
      disabled={picking}
      title={folder ?? "Choose workspace folder"}
      aria-label="Select workspace folder"
      className={cn(
        "inline-flex h-8 max-w-full items-center gap-1.5 rounded-[var(--shape-control)] px-2",
        "text-[length:var(--t-12)] text-muted-foreground",
        "transition-[background-color,color,transform] duration-150 ease-out",
        "hover:bg-secondary/60 hover:text-foreground",
        "active:scale-[0.97] active:duration-100",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
        "disabled:opacity-60",
        "motion-reduce:transition-none motion-reduce:active:scale-100",
        className,
      )}
    >
      <FolderOpen className="size-3.5 shrink-0 opacity-75" strokeWidth={1.8} aria-hidden />
      <span className="truncate">
        {folder ? workspaceBasename(folder) : "No workspace selected"}
      </span>
    </button>
  );
}

/* ============================================================================
   MODE — the two ways a task runs
   ========================================================================= */

const TASK_MODES: readonly { id: TaskMode }[] = [{ id: "chat" }, { id: "cowork" }] as const;

/**
 * Home | Work, as a real segmented switch. The words come from the
 * engine registry via modePresentation — this control hardcodes nothing.
 * Native radios keep arrow-key
 * navigation and the group's single tab stop; the checked half carries the
 * only lift. The checked pill is a shared-layout thumb (layoutId) so the
 * highlight SLIDES between halves on a snappy spring instead of blinking
 * out and back in. Changing the mode on an open task is the caller's
 * business (it writes the task or explains why it cannot) — this control
 * only reports.
 */
export function ModeSwitch({
  name,
  value,
  onChange,
  disabled,
  className,
}: {
  name: string;
  value: TaskMode;
  onChange: (mode: TaskMode) => void;
  disabled?: boolean;
  className?: string;
}) {
  const reduced = useAppReducedMotion();
  return (
    <fieldset
      disabled={disabled}
      className={cn("m-0 flex min-w-0 items-center border-0 p-0", className)}
    >
      <legend className="sr-only">Task mode</legend>
      <div className="flex items-center rounded-[var(--shape-control)] bg-secondary/60 p-0.5">
        {TASK_MODES.map(({ id }) => {
          const on = value === id;
          const presentation = modePresentation(id);
          const label = presentation.label;
          const caps = modeCapabilities(id);
          const ModeGlyph = presentation.glyph === "moon" ? Moon : ChevronRight;
          const capLine = [
            caps.handsOff ? "hands-off runs" : null,
            caps.workspace ? "workspace files" : null,
            caps.shell ? "shell" : null,
            caps.browser ? "browser" : null,
            caps.coding ? "coding tools" : null,
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <label
              key={id}
              title={`${label} · ${presentation.purpose} (${capLine})`}
              className={cn(
                "relative inline-flex h-6 shrink-0 cursor-pointer select-none items-center gap-1 rounded-[var(--shape-control)] px-2",
                "text-[length:var(--t-11)] font-medium",
                "transition-[background-color,color] duration-[var(--motion-fast)] ease-out motion-reduce:transition-none",
                "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50",
                "has-[:disabled]:cursor-not-allowed",
                on
                  ? id === "cowork"
                    ? "text-ring"
                    : "text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <input
                type="radio"
                name={name}
                value={id}
                checked={on}
                onChange={() => onChange(id)}
                className="sr-only"
              />
              {on && (
                <motion.span
                  layoutId={`mode-switch-thumb-${name}`}
                  className={cn(
                    "absolute inset-0 rounded-[6px] shadow-[var(--shadow-tint)]",
                    id === "cowork" ? "bg-ring/20" : "bg-card",
                  )}
                  transition={reduced ? { duration: 0 } : { ...SPRING_SNAPPY, velocity: 20 }}
                  aria-hidden
                />
              )}
              <ModeGlyph className="relative z-10 size-3 shrink-0" strokeWidth={2} aria-hidden />
              <span className="relative z-10">{label}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/* ============================================================================
   MODES — the upward flyout behind one key at the composer's bottom-left
   ========================================================================= */

type ModesSubmenu = "history" | "skills" | "connectors";

const MODES_PANEL =
  "absolute bottom-full left-0 z-40 mb-2 w-64 rounded-[var(--shape-surface)] border border-border bg-card/95 p-1.5 " +
  "shadow-lg";
/* Bottom-anchored, not top: the triggers sit near the bottom of the
   upward-opening panel, so a top-anchored submenu grew down past the
   composer and viewport bottom. bottom-0 grows it upward from the
   trigger's bottom edge, inside the space the parent panel occupies. */
const MODES_SUBPANEL =
  "absolute left-full bottom-0 z-10 ml-1 max-h-72 w-64 overflow-y-auto scrollbar-minimal rounded-[var(--shape-surface)] " +
  "border border-border bg-card p-1.5 shadow-lg";
const MODES_ROW =
  "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[length:var(--t-13)] text-foreground " +
  "transition-[background-color,color] duration-[var(--motion-fast)] ease-out motion-reduce:transition-none " +
  "hover:bg-secondary/60 active:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 " +
  "disabled:pointer-events-none disabled:opacity-50";

const CONNECTOR_STATUS_LABEL: Record<string, string> = {
  connected: "Connected",
  disconnected: "Disconnected",
  error: "Error",
  available: "Available",
};

/**
 * The modes flyout: a quiet key that opens an upward panel over the composer
 * rail — Plan (the read-only permission law, shown only when the caller owns
 * that toggle), Goal (inserts the hands-off starter through the caller's text
 * helper, only when it has one), and flyouts to the side for Task history
 * (recent sessions, opened through the same action the rail uses), Skills
 * (installed skills, inserted as @mentions) and Connectors (live connection
 * state; every row jumps to Settings → Connections).
 * Dismissal is hand-rolled for the upward, left-anchored panel: outside click
 * closes, Escape closes the open submenu first and then the panel, and focus
 * returns to the Modes key.
 */
export function ModesMenu({
  disabled,
  permissionPlanActive,
  onTogglePlan,
  onInsertText,
  onAddFile,
  onAddFolder,
  goalAllowed = true,
  className,
}: {
  disabled?: boolean;
  onAddFile?: () => void;
  onAddFolder?: () => void;
  /** Plan is on when the permission law is the read-only one */
  permissionPlanActive?: boolean;
  onTogglePlan?: () => void;
  onInsertText?: (text: string) => void;
  /** Only the Work engine runs hands-off goals. */
  goalAllowed?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [openSub, setOpenSub] = useState<ModesSubmenu | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [skills, setSkills] = useState<SkillSummary[] | null>(null);

  /* Hover-intent for the side flyouts (spec 19): open after 100ms so a
     drive-by does not flash the panel, close after 250ms so a diagonal
     path to the panel does not kill it, and skip the open delay when
     another flyout closed within the last 300ms. */
  const subTimer = useRef<number | null>(null);
  const lastSubClose = useRef(0);
  const clearSubTimer = () => {
    if (subTimer.current !== null) {
      window.clearTimeout(subTimer.current);
      subTimer.current = null;
    }
  };
  const openSubmenu = (id: ModesSubmenu) => {
    clearSubTimer();
    const skip = Date.now() - lastSubClose.current < 300;
    subTimer.current = window.setTimeout(
      () => {
        subTimer.current = null;
        setOpenSub(id);
      },
      skip ? 0 : 100,
    );
  };
  const scheduleSubmenuClose = () => {
    clearSubTimer();
    subTimer.current = window.setTimeout(() => {
      subTimer.current = null;
      lastSubClose.current = Date.now();
      setOpenSub(null);
    }, 250);
  };
  useEffect(() => {
    return () => {
      if (subTimer.current !== null) window.clearTimeout(subTimer.current);
    };
  }, []);

  const { sessions, connectors } = useBootData();
  const renames = useSessionListStore((s) => s.renames);
  const deleted = useSessionListStore((s) => s.deleted);
  const openSession = useSelfImpulse((s) => s.openSession);
  const setModule = useSelfImpulse((s) => s.setModule);
  const setSettingsTab = useSelfImpulse((s) => s.setSettingsTab);

  const closeMenu = (focusTrigger = true) => {
    setOpen(false);
    setOpenSub(null);
    if (focusTrigger) buttonRef.current?.focus();
  };

  /* outside click closes; the pointer that opened the menu already landed */
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current?.contains(e.target as Node)) return;
      setOpen(false);
      setOpenSub(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  /* installed skills, read lazily on first open through the same bridge the
     composers' mention lists use */
  useEffect(() => {
    if (!open || skills !== null) return;
    let active = true;
    void window.selfimpulse
      ?.listSkills?.()
      .then(
        (list) => {
          if (active) setSkills(Array.isArray(list) ? list : []);
        },
        () => {
          if (active) setSkills([]);
        },
      );
    return () => {
      active = false;
    };
  }, [open, skills]);

  const recentSessions = useMemo(
    () =>
      sessions
        .filter((s) => !deleted[s.id])
        .slice()
        .sort(
          (a, b) =>
            (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0),
        )
        .slice(0, 8),
    [sessions, deleted],
  );

  /* real skills first — the app's bundled skills and your own lead, with
     descriptions riding along so rows read as skills, not folder names */
  const sortedSkills = useMemo(() => {
    /* the app's own bundled skills lead; transplanted catalog bundles
       (si-* folders) follow, then your local skills, then installed ones */
    const rank = (s: SkillSummary) =>
      s.source === "bundled" ? (s.id.startsWith("si-") ? 1 : 0) : s.source === "local" ? 2 : 3;
    return [...(skills ?? [])].sort(
      (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name),
    );
  }, [skills]);

  /* the same jump the slash commands make: leave window mode, then Settings */
  const openConnectors = () => {
    closeMenu(false);
    useWindowStore.getState().setWindowsMode(false);
    setModule("settings");
    setSettingsTab("connections");
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (openSub) {
        const sub = openSub;
        setOpenSub(null);
        rootRef.current
          ?.querySelector<HTMLButtonElement>(`[data-modes-submenu="${sub}"]`)
          ?.focus();
        return;
      }
      closeMenu();
      return;
    }
    if (e.key === "Tab" && e.shiftKey) {
      /* Shift+Tab toggles Plan straight from the open menu */
      if (onTogglePlan) {
        e.preventDefault();
        onTogglePlan();
        closeMenu();
      }
      return;
    }
    if (e.key === "Tab") {
      setOpen(false);
      setOpenSub(null);
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const items = Array.from(
        rootRef.current?.querySelectorAll<HTMLButtonElement>(
          "button:not([disabled])",
        ) ?? [],
      ).filter((el) => el !== buttonRef.current);
      if (items.length === 0) return;
      const dir = e.key === "ArrowDown" ? 1 : -1;
      const idx = items.indexOf(document.activeElement as HTMLButtonElement);
      const next =
        idx === -1
          ? items[dir === 1 ? 0 : items.length - 1]
          : items[(idx + dir + items.length) % items.length];
      next?.focus();
    }
  };

  const submenuTrigger = (id: ModesSubmenu, label: string, Icon: LucideIcon) => (
    <button
      type="button"
      role="menuitem"
      data-modes-submenu={id}
      aria-haspopup="menu"
      aria-expanded={openSub === id}
      onClick={() => setOpenSub(openSub === id ? null : id)}
      onFocus={() => {
        clearSubTimer();
        setOpenSub(id);
      }}
      className={cn(MODES_ROW, openSub === id && "bg-secondary/60")}
    >
      <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
    </button>
  );

  const KBD =
    "shrink-0 rounded border border-border bg-card px-1 font-mono text-[length:var(--t-10)] leading-4 text-muted-foreground";

  return (
    <div
      ref={rootRef}
      className={cn("relative shrink-0", className)}
      onKeyDown={onKeyDown}
    >
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        aria-label="Add files, tools and more"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Add files, tools and more"
        onClick={() => {
          setOpen((v) => !v);
          setOpenSub(null);
        }}
        className={cn(
          "si-write-key focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
        )}
      >
        <Plus
          className={cn("size-[18px] transition-transform duration-200 ease-[var(--ease-pillow)] motion-reduce:transition-none", open && "rotate-45")}
          strokeWidth={1.7}
          aria-hidden
        />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            key="modes-panel"
            role="menu"
            aria-label="Tools and modes"
            initial={{ opacity: 0, y: 4, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, transition: { duration: DUR_FAST, ease: EASE_SMOOTH } }}
            transition={{ duration: DUR_BASE, ease: EASE_SNAPPY }}
            style={{ transformOrigin: "bottom left" }}
            className={MODES_PANEL}
          >
          {onAddFile && (
            <button type="button" role="menuitem" onClick={() => { closeMenu(false); onAddFile(); }} className={MODES_ROW}>
              <FilePlus2 className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
              <span className="min-w-0 flex-1 truncate">Add files</span>
            </button>
          )}
          {onAddFolder && (
            <button type="button" role="menuitem" onClick={() => { closeMenu(false); onAddFolder(); }} className={MODES_ROW}>
              <FolderPlus className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
              <span className="min-w-0 flex-1 truncate">Work in a folder</span>
            </button>
          )}
          {onInsertText && goalAllowed && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onInsertText("/goal ");
                closeMenu(false);
              }}
              className={MODES_ROW}
            >
              <Target className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
              <span className="min-w-0 flex-1 truncate">Goal</span>
            </button>
          )}

          {onTogglePlan && (
            <button
              type="button"
              role="menuitemradio"
              aria-checked={permissionPlanActive ?? false}
              onClick={() => {
                onTogglePlan();
                closeMenu();
              }}
              className={MODES_ROW}
            >
              <ListChecks className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
              <span className="min-w-0 flex-1 truncate">Plan</span>
              {permissionPlanActive && (
                <Check className="size-3.5 shrink-0 text-ring" strokeWidth={2} aria-hidden />
              )}
              <kbd aria-hidden className={KBD}>Shift+Tab</kbd>
            </button>
          )}

          {onInsertText && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onInsertText("Build this in Forge: ");
                closeMenu(false);
              }}
              className={MODES_ROW}
            >
              <Code2 className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
              <span className="min-w-0 flex-1 truncate">Forge</span>
              <span className="shrink-0 rounded-[var(--shape-chip)] border border-border bg-secondary px-1.5 py-px text-[length:var(--t-10)] font-medium text-muted-foreground">
                Beta
              </span>
            </button>
          )}

          {onInsertText && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onInsertText("Create a presentation deck: ");
                closeMenu(false);
              }}
              className={MODES_ROW}
            >
              <Presentation className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
              <span className="min-w-0 flex-1 truncate">Slides</span>
            </button>
          )}

          {onInsertText && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onInsertText("Build a website: ");
                closeMenu(false);
              }}
              className={MODES_ROW}
            >
              <Globe className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
              <span className="min-w-0 flex-1 truncate">Sites</span>
            </button>
          )}

          <div
            className="relative"
            onMouseEnter={() => openSubmenu("history")}
            onMouseLeave={scheduleSubmenuClose}
          >
            {submenuTrigger("history", "Task history", History)}
            <AnimatePresence initial={false}>
              {openSub === "history" && (
                <motion.div
                  key="history"
                  role="menu"
                  aria-label="Task history"
                  initial={{ opacity: 0, x: -4, scale: 0.98 }}
                  animate={{ opacity: 1, x: 0, scale: 1 }}
                  exit={{ opacity: 0, transition: { duration: DUR_FAST, ease: EASE_SMOOTH } }}
                  transition={{ duration: DUR_BASE, ease: EASE_SNAPPY }}
                  style={{ transformOrigin: "left bottom" }}
                  onMouseEnter={clearSubTimer}
                  className={MODES_SUBPANEL}
                >
                {recentSessions.length === 0 ? (
                  <p className="px-2.5 py-2 text-[length:var(--t-12)] text-muted-foreground">
                    No recent sessions
                  </p>
                ) : (
                  recentSessions.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      role="menuitem"
                      title={renames[s.id] ?? s.title}
                      onClick={() => {
                        closeMenu(false);
                        openSession(s.id);
                      }}
                      className={MODES_ROW}
                    >
                      <span className="min-w-0 flex-1 truncate">
                        {renames[s.id] ?? s.title}
                      </span>
                      <span className="shrink-0 text-[length:var(--t-11)] text-muted-foreground">
                        {timeAgo(s.updatedAt)}
                      </span>
                    </button>
                  ))
                )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div
            className="relative"
            onMouseEnter={() => openSubmenu("connectors")}
            onMouseLeave={scheduleSubmenuClose}
          >
            {submenuTrigger("connectors", "Plugins", Plug)}
            <AnimatePresence initial={false}>
              {openSub === "connectors" && (
                <motion.div
                  key="connectors"
                  role="menu"
                  aria-label="Plugins"
                  initial={{ opacity: 0, x: -4, scale: 0.98 }}
                  animate={{ opacity: 1, x: 0, scale: 1 }}
                  exit={{ opacity: 0, transition: { duration: DUR_FAST, ease: EASE_SMOOTH } }}
                  transition={{ duration: DUR_BASE, ease: EASE_SNAPPY }}
                  style={{ transformOrigin: "left bottom" }}
                  onMouseEnter={clearSubTimer}
                  className={MODES_SUBPANEL}
                >
                {connectors.length === 0 ? (
                  <p className="px-2.5 py-2 text-[length:var(--t-12)] text-muted-foreground">
                    No plugins configured
                  </p>
                ) : (
                  connectors.slice(0, 8).map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      role="menuitem"
                      title={c.description || c.name}
                      onClick={openConnectors}
                      className={MODES_ROW}
                    >
                      <Plug className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{c.name}</span>
                      <span className="shrink-0 text-[length:var(--t-11)] text-muted-foreground">
                        {CONNECTOR_STATUS_LABEL[c.status] ?? c.status}
                      </span>
                    </button>
                  ))
                )}
                <div role="separator" className="mx-2 my-1 h-px bg-border" aria-hidden />
                <button
                  type="button"
                  role="menuitem"
                  onClick={openConnectors}
                  className={MODES_ROW}
                >
                  <Settings className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
                  <span className="min-w-0 flex-1 truncate">Open plugins in Settings</span>
                </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div
            className="relative"
            onMouseEnter={() => {
              if (onInsertText) openSubmenu("skills");
            }}
            onMouseLeave={scheduleSubmenuClose}
          >
            {onInsertText ? (
              submenuTrigger("skills", "Skills", BookOpen)
            ) : (
              <button
                type="button"
                role="menuitem"
                disabled
                title="Inserting text is unavailable here"
                aria-disabled="true"
                className={MODES_ROW}
              >
                <BookOpen className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
                <span className="min-w-0 flex-1 truncate">Skills</span>
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
              </button>
            )}
            <AnimatePresence initial={false}>
              {onInsertText && openSub === "skills" && (
                <motion.div
                  key="skills"
                  role="menu"
                  aria-label="Skills"
                  initial={{ opacity: 0, x: -4, scale: 0.98 }}
                  animate={{ opacity: 1, x: 0, scale: 1 }}
                  exit={{ opacity: 0, transition: { duration: DUR_FAST, ease: EASE_SMOOTH } }}
                  transition={{ duration: DUR_BASE, ease: EASE_SNAPPY }}
                  style={{ transformOrigin: "left bottom" }}
                  onMouseEnter={clearSubTimer}
                  className={MODES_SUBPANEL}
                >
                {skills === null ? (
                  <p className="px-2.5 py-2 text-[length:var(--t-12)] text-muted-foreground">
                    Loading skills…
                  </p>
                ) : skills.length === 0 ? (
                  <p className="px-2.5 py-2 text-[length:var(--t-12)] text-muted-foreground">
                    No skills installed
                  </p>
                ) : (
                  sortedSkills.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      role="menuitem"
                      title={s.description || s.name}
                      onClick={() => {
                        onInsertText(`@${s.name} `);
                        closeMenu(false);
                      }}
                      className={MODES_ROW}
                    >
                      <BookOpen className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{s.name}</span>
                        {s.description && s.description !== "(no description)" && (
                          <span className="block truncate text-[length:var(--t-11)] text-muted-foreground">
                            {s.description}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 rounded-md bg-secondary px-1.5 py-px text-[length:var(--t-11)] font-medium text-muted-foreground">
                        {s.source === "bundled" ? "Built-in" : s.source === "local" ? "Yours" : "Installed"}
                      </span>
                    </button>
                  ))
                )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </motion.div>
      )}
      </AnimatePresence>
    </div>
  );
}

/* ============================================================================
   ATTACH — the paperclip opener: Add file / Add folder
   ========================================================================= */

/* ============================================================================
   PERMISSION — one compact key instead of three pills
   ========================================================================= */

const PERMISSION_OPTIONS: readonly {
  id: ComposerPermission;
  name: string;
  short: string;
  blurb: string;
  icon: LucideIcon;
}[] = [
  { id: "ask", name: "Ask every time", short: "Ask every time", blurb: "Before commands, changes to files and going online", icon: ShieldCheck },
  { id: "auto", name: "Ask when it is risky", short: "Ask when risky", blurb: "Goes ahead on its own; asks before sending, paying, deleting or posting", icon: Zap },
  { id: "full", name: "Never ask", short: "Never ask", blurb: "Full use of your files, commands and the internet without stopping", icon: AlertTriangle },
] as const;

export const PERMISSION_WORDS: Readonly<Record<ComposerPermission, string>> = {
  ask: "asks before every step",
  auto: "asks before anything risky",
  full: "never asks",
  read: "plans and changes nothing",
};

/** The session's law behind one selector: shield icon, active mode label,
    chevron, and an upward popover with the three real choices. Plan's
    read-only mode remains representable as the current value. */
export function PermissionKey({
  value,
  onChange,
  className,
  words = false,
  bare = false,
}: {
  value: ComposerPermission;
  onChange: (permission: ComposerPermission) => void;
  className?: string;
  /** part of the composer's sentence */
  words?: boolean;
  /** round eleven: borderless ghost pill for the composer card's bar */
  bare?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const current = PERMISSION_OPTIONS.find((option) => option.id === value);
  const label = current?.short ?? "Plan";
  const blurb = current?.blurb ?? "Read-only plan mode is on. Pick a permission to leave it.";
  const triggerLabel = current?.name ?? "Plan";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Permission mode: ${triggerLabel}. ${blurb}`}
          title={blurb}
          data-warn={words && value === "full" ? true : undefined}
          className={words ? "si-word" : cn(
            COMPOSER_KEY,
            bare
              ? "h-9 rounded-full px-2.5 text-[length:var(--t-12)] font-medium hover:bg-foreground/[0.07]"
              : "h-9 rounded-[10px] border border-border px-2.5 text-[length:var(--t-12)] font-medium",
            className,
          )}
        >
          {words ? PERMISSION_WORDS[value] : <>
          <ShieldCheck className="size-4 shrink-0" strokeWidth={1.7} aria-hidden />
          <span className="hidden truncate sm:inline">{label}</span>
          <ChevronDown className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
          </>}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={12}
        className="w-[min(320px,calc(100vw-1.5rem))] rounded-[12px] border border-border bg-popover p-1.5 text-foreground shadow-[0_16px_40px_-20px_var(--elev-shade)]"
      >
        <div role="radiogroup" aria-label="Permission" className="flex flex-col gap-0.5">
          {PERMISSION_OPTIONS.map(({ id, name, blurb: optionBlurb, icon: OptionIcon }) => {
            const active = value === id;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => {
                  onChange(id);
                  setOpen(false);
                }}
                className={cn(
                  "flex w-full items-start gap-2.5 rounded-[10px] px-2.5 py-2 text-left",
                  "transition-colors duration-150 motion-reduce:transition-none",
                  "hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                  active && "bg-secondary/60",
                  id === "full" && "text-warning",
                )}
              >
                <OptionIcon
                  className={cn(
                    "mt-0.5 size-4 shrink-0",
                    id === "full" ? "text-warning" : "text-muted-foreground",
                  )}
                  strokeWidth={1.8}
                  aria-hidden
                />
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      "block text-[length:var(--t-13)] font-medium",
                      id === "full" ? "text-warning" : "text-foreground",
                    )}
                  >
                    {name}
                  </span>
                  <span className="block text-[length:var(--t-11)] leading-snug text-muted-foreground">
                    {optionBlurb}
                  </span>
                </span>
                {active && (
                  <Check
                    className={cn(
                      "mt-0.5 size-3.5 shrink-0",
                      id === "full" ? "text-warning" : "text-ring",
                    )}
                    strokeWidth={2.2}
                    aria-hidden
                  />
                )}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/* ============================================================================
   MODEL — the trigger key, over the three-pane panel
   ========================================================================= */

function findModel(
  models: OsModel[],
  route: ComposerModel | null,
): OsModel | undefined {
  if (!route) return undefined;
  return (
    models.find(
      (model) =>
        model.providerId === route.providerId && model.name === route.model,
    ) ?? models.find((model) => model.name === route.model)
  );
}

/** Persist one model as the workspace default (Settings) and fold the write
    back into boot data, so every picker agrees immediately instead of a
    reload later. */
export async function persistDefaultModel(model: OsModel): Promise<void> {
  try {
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    if (!api?.saveSettings) {
      throw new Error("This build cannot change the default model.");
    }
    const saved = await api.saveSettings({
      defaultProviderId: model.providerId,
      defaultModel: model.name,
    });
    useOsBoot.setState((s) => ({
      data: {
        ...s.data,
        defaultProviderId: saved.defaultProviderId ?? model.providerId,
        defaultModel: saved.defaultModel ?? model.name,
      },
    }));
    toast.message("Default model updated", {
      description: `${model.name} now starts new sessions.`,
    });
  } catch (err) {
    toast.error("Could not save the default model", {
      description: err instanceof Error ? err.message : undefined,
    });
  }
}

export function ModelPicker({
  selected,
  defaultRoute,
  onSelect,
  onMakeDefault,
  disabled,
  pending,
  className,
  words = false,
  bare = false,
}: {
  /** the per-session route this composer will send, if one is chosen */
  selected: ComposerModel | null;
  /** the workspace default (Settings) */
  defaultRoute: ComposerModel | null;
  onSelect: (model: OsModel) => void;
  /** show "use as default" when the caller can persist it */
  onMakeDefault?: (model: OsModel) => void;
  disabled?: boolean;
  /** a route write is in flight: show the gated pending ring, never a flash */
  pending?: boolean;
  className?: string;
  /** part of the composer's sentence */
  words?: boolean;
  /** round eleven: borderless ghost pill for the composer card's bar */
  bare?: boolean;
}) {
  const { models, providers } = useBootData();
  const prefs = useModelPreferences();
  const [open, setOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const pendingVisible = usePendingVisible(!!pending);

  const defaultModel = findModel(models, defaultRoute);
  const effective = findModel(models, selected) ?? defaultModel;
  const effectiveProvider = providers.find((p) => p.id === effective?.providerId);
  const effectiveProviderName = effective
    ? (effectiveProvider?.name ?? effective.providerId)
    : null;
  const effectiveKey = effective ? modelPrefKey(effective.providerId, effective.name) : "";
  const effortText =
    effective &&
    effectiveKey &&
    effective.capabilities.includes("reasoning") &&
    isThinkingOn(prefs, effectiveKey)
      ? effortLabel(effortFor(prefs, effectiveKey))
      : null;

  return (
    <div className={words ? "contents" : cn("inline-flex min-w-0 items-center gap-0.5", className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            aria-busy={pending || undefined}
            aria-haspopup="dialog"
            aria-label={`Model: ${effective?.name ?? "none configured"}${
              effectiveProviderName ? ` on ${effectiveProviderName}` : ""
            }${effortText ? `, thinking effort ${effortText}` : ""}. Open the model menu.`}
            title={
              effective
                ? `${effective.name}${effectiveProviderName ? ` · ${effectiveProviderName}` : ""}`
                : "Model"
            }
            className={words ? "si-word" : cn(
              COMPOSER_KEY,
              bare
                ? "h-9 min-w-0 max-w-[168px] gap-1 rounded-full px-2 text-[length:var(--t-12)] font-medium hover:bg-foreground/[0.07] sm:max-w-[320px] sm:gap-1.5 sm:px-2.5"
                : "h-9 min-w-0 max-w-[168px] gap-1 rounded-[10px] border border-border px-2 text-[length:var(--t-12)] font-medium sm:max-w-[320px] sm:gap-1.5 sm:px-2.5",
            )}
          >
            {words ? (effective ? `${effective.name}${effortText ? `, ${effortText.toLowerCase()} effort` : ""}` : "choose a model") : <>
            <Cpu className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
            <span className="min-w-0 flex-1 truncate text-left text-foreground">
              {effective?.name ?? "Model"}
            </span>
            {effortText && (
              <span className="hidden shrink-0 text-[length:var(--t-11)] text-muted-foreground sm:inline">
                {effortText}
              </span>
            )}
            {pendingVisible && <KeySpinner visible />}
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
            </>}
          </button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          /* the panel draws its own two surfaces (the list and the card that
             follows the row in hand), so the popover itself is only a place */
          className="w-[min(760px,calc(100vw_-_1.5rem))] rounded-none border-0 bg-transparent p-0 shadow-none backdrop-blur-none"
        >
          <ModelPickerPanel
            models={models}
            providers={providers}
            effective={effective}
            defaultModelId={defaultModel?.id}
            onSelect={onSelect}
            onMakeDefault={onMakeDefault}
            onClose={() => setOpen(false)}
            onManageModels={() => {
              setOpen(false);
              setManageOpen(true);
            }}
          />
        </PopoverContent>
      </Popover>
      <ModelSettingsModal
        open={manageOpen}
        onOpenChange={setManageOpen}
        models={models}
        providers={providers}
      />
    </div>
  );
}

/**
 * The effort pill beside the model pill: the current rung, opening the same
 * six-row effort vocabulary the picker's context menu carries. It renders
 * only when the model in hand really reasons and thinking is on, so the rail
 * never carries a dead control; writes go through the one preference store
 * Settings → Models also edits.
 */
export function EffortPill({
  model,
  disabled,
  className,
}: {
  model: OsModel | undefined;
  disabled?: boolean;
  className?: string;
}) {
  const prefs = useModelPreferences();
  const key = model ? modelPrefKey(model.providerId, model.name) : "";
  const choices = effortChoicesFor(model);
  if (!model || !key || choices.length === 0) return null;
  if (!isThinkingOn(prefs, key)) return null;
  const effort = effortFor(prefs, key);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={`Thinking effort: ${effortLabel(effort)}. Change it for ${model.name}.`}
          title={`Thinking effort for ${model.name}`}
          className={cn(
            COMPOSER_KEY,
            "text-[length:var(--t-12)] font-medium",
            className,
          )}
        >
          <span className="truncate">{effortLabel(effort) === "Default" ? "Default effort" : effortLabel(effort)}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel className="px-2 text-[length:var(--t-11)] font-medium text-muted-foreground">
          Reasoning effort
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={effortLevel(effort)}
          onValueChange={(next) => setModelEffort(key, next as ThinkingEffortLevel)}
        >
          {choices.map((choice) => (
            <DropdownMenuRadioItem
              key={choice.id}
              value={choice.id}
              className="items-start gap-2 rounded-lg py-1.5 text-[length:var(--t-12)]"
            >
              <span className="min-w-0">
                <span className="block font-medium">{choice.label}</span>
                <span className="block text-[length:var(--t-11)] leading-snug text-muted-foreground">
                  {choice.blurb}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
