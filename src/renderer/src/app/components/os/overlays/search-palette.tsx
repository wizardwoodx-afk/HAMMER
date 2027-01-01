"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import { GOTO_KEYS, NAV_ICONS, NAV_ITEMS, RAIL_MODULES } from "@/lib/nav";
import { Boxes, PanelsTopLeft, type LucideIcon } from '@/components/ui/icons';
import { toast } from "@/lib/orbit-toast";
import {
  buildResults,
  loadCompanyCatalogs,
  type PaletteContext,
} from "@/components/command/search-providers";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useWorkspace } from "@/lib/stores/workspace-store";
import { useBootData } from "@/lib/stores/os-boot-store";
import { useRecents, type RecentKind } from "@/lib/stores/recents-store";
import { useWindowStore } from "@/lib/stores/window-store";
import { replayBootCeremony } from "@/lib/stores/boot-ceremony-store";
import { cn } from "@/lib/utils";
import { timeAgo } from "@/components/os/primitives";
import { PalettePreviewPane } from "./search-palette-preview";
import type { ModuleId } from "@/lib/types/selfimpulse";
import type { SessionSearchHit } from "@shared/types";
import { shortcutLabel } from "@/lib/shortcut-label";

/* ============================================================================
   SELFIMPULSE — Search palette (⌘K), layer 2
   One palette for the whole company, now with the operator's own memory:
   the recent paths open first, a preview pane states where each row leads
   before it is taken, and the actions layer carries the big moves — panes,
   persona, the boot encore. Everything with a name stays findable.
   ========================================================================= */

type PaletteAction = {
  id: string;
  label: string;
  group: string;
  hint?: string;
  kbd?: string;
  run: () => void;
  icon: React.ReactNode;
  /** the preview pane's glyph — shown large when the row leads the pane */
  previewIcon?: LucideIcon;
  /** the module the row leads to, if any — feeds the preview's description */
  moduleId?: ModuleId;
  /** a real preview body derived where the row is built (a session's last
      message) — leads the preview pane ahead of hint/description */
  previewText?: string;
  /** a real meta line derived where the row is built (a session's relative
      time + space) — stated under the preview body */
  previewMeta?: string;
};

/** A row as rendered — the palette's own actions, plus provider rows that
    carry an extra keyword trail for cmdk's own filter. */
type PaletteEntry = PaletteAction & { keywords?: string[] };

/** The provider layer's ceiling — the palette stays fast, never a wall. */
const MAX_PROVIDER_RESULTS = 24;

/** While searching, no group grows past four rows (spec §24) — the palette
    stays a decision surface; the full set is one query refinement away. */
const MAX_ROWS_PER_GROUP = 4;

/** How many of the operator's own paths lead the empty palette. */
const MAX_RECENT_ROWS = 5;

export function SearchPalette() {
  const open = useSelfImpulse((s) => s.searchOpen);
  const setOpen = useSelfImpulse((s) => s.setSearchOpen);
  const setModule = useSelfImpulse((s) => s.setModule);
  const openSession = useSelfImpulse((s) => s.openSession);
  const setActiveAgentId = useSelfImpulse((s) => s.setActiveAgentId);
  const setActiveChangeRequestId = useSelfImpulse((s) => s.setActiveChangeRequestId);
  const setActiveConnectorId = useSelfImpulse((s) => s.setActiveConnectorId);
  const setSettingsTab = useSelfImpulse((s) => s.setSettingsTab);
  const toggleTheme = useSelfImpulse((s) => s.toggleTheme);
  const toggleRail = useSelfImpulse((s) => s.toggleRail);
  /* subscribed, not read once: the panes action's label describes the live
     mode, and a memo that captured the old value kept claiming the wrong one */
  const windowsMode = useWindowStore((s) => s.windowsMode);

  const data = useBootData();
  const [query, setQuery] = useState("");
  const [previewId, setPreviewId] = useState<string | null>(null);
  /* true while cmdk has NO selected (visible) row for the current query —
     the list then says "No results", and the preview must clear with it
     instead of falling back to a pool row cmdk is hiding. */
  const [selectionMissing, setSelectionMissing] = useState(false);
  const [backendHits, setBackendHits] = useState<SessionSearchHit[]>([]);
  /* debounced result count for the polite live region (spec §24): the
     announcement trails the last keystroke instead of narrating each one */
  const [announcedCount, setAnnouncedCount] = useState<number | null>(null);

  /* ——— the operator's own memory, and its door ——— */
  const recent = useRecents((s) => s.recent);
  const record = useRecents((s) => s.record);

  /* ——— the company's catalogs: fetched the first time the palette opens,
     so the shell's first paint never pays for the palette's reach ——— */
  const [catalogsReady, setCatalogsReady] = useState(false);

  useEffect(() => {
    if (!open) return;
    /* the palette speaks from the z-50 family — the motion lab rides z-70
       above it, so the lab yields the stage when search rises: ⌘K must
       always be answered with the palette, never with silence under a
       diagnostic (⌘⇧L reopens the lab whenever the operator wants it) */
    useWorkspace.getState().setGalleryOpen(false);
    let alive = true;
    /* loads once, lazily: the first open fetches the twelve domains, every
       later open resolves from the cache — and a same-value setState is a
       no-op React bails out of, so nothing re-renders */
    void loadCompanyCatalogs().then(() => {
      if (alive) setCatalogsReady(true);
    });
    return () => {
      alive = false;
    };
  }, [open]);

  /* ——— backend session recall: with a non-empty query, ask the main
     process's trigram index over transcripts (the palette's own sessions
     only carry titles/previews, so body matches only exist there). Any
     failure — no bridge, a rejected call, an empty reply — leaves the
     client filter below standing alone, silently. ——— */
  useEffect(() => {
    const trimmed = query.trim();
    /* remote tier waits for two characters (spec §23): one letter is a
       local filter, never a transcript scan */
    if (!open || trimmed.length < 2) {
      if (backendHits.length) setBackendHits([]);
      return;
    }
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (typeof api?.sessionSearch !== "function") return;
    let alive = true;
    const timer = setTimeout(() => {
      void api
        .sessionSearch({ query: trimmed, limit: 20 })
        .then((hits) => {
          if (alive) setBackendHits(Array.isArray(hits) ? hits : []);
        })
        .catch(() => {
          if (alive) setBackendHits([]);
        });
    }, 160);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // backendHits is read only to skip a redundant clear; open/query drive it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, query]);

  /* ——— the filter always resets when the palette leaves the stage, no
     matter which door closed it — Esc, a result's Enter, ⌘⇧K, a route.
     The dialog's onOpenChange only hears the Radix-side doors; the
     store-side doors are heard here, by adjusting state during the close
     render itself (the effect-free pattern for reacting to a change). ——— */
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (!open) {
      if (query !== "") setQuery("");
      if (previewId !== null) setPreviewId(null);
    }
  }

  /* ——— the narrow routing context the providers are allowed ——— */
  const paletteCtx = useMemo<PaletteContext>(
    () => ({
      setModule,
      openSession,
      setActiveConnectorId,
      openSettings: (tab) => {
        useWindowStore.getState().setWindowsMode(false);
        setSettingsTab(tab);
        setModule("settings");
      },
      toggleTheme,
      toggleRail,
      /* the motion lab's door — ⌘⇧L's programmatic twin; the lab keeps
         its last tab, so the palette never overrides the operator's shelf */
      openMotionLab: () => useWorkspace.getState().setGalleryOpen(true),
      toast: (title, description) => {
        if (description === undefined) toast(title);
        else toast(title, { description });
      },
    }),
    [setModule, openSession, setActiveConnectorId, setSettingsTab, toggleTheme, toggleRail],
  );

  const actions = useMemo<PaletteAction[]>(() => {
    const nav: PaletteAction[] = RAIL_MODULES.map((id) => {
      return {
        id: `nav-${id}`,
        label: labelFor(id),
        group: "Go to",
        hint: hintFor(id),
        ...(kbdFor(id) ? { kbd: `G ${kbdFor(id)}` } : {}),
        icon: <PaletteIcon moduleId={id} />,
        previewIcon: NAV_ICONS[id],
        moduleId: id,
        /* Go-to rows are primary navigation: one clean page, never a new
           mini-pane piled into the panes floor (entered via its own
           explicit palette action / Panes toggle instead). */
        run: () => {
          useWindowStore.getState().setWindowsMode(false);
          setModule(id);
        },
      };
    });

    const sessions: PaletteAction[] = data.sessions.slice(0, 24).map((s) => {
      /* the preview's real fields, derived here where the session is in
         hand: its last-message preview, and its relative time + the space
         it lives in (only segments that exist are stated) */
      const ago = timeAgo(s.updatedAt);
      const spaceName = s.spaceId
        ? data.spaces.find((sp) => sp.id === s.spaceId)?.name
        : undefined;
      const meta = [ago !== "—" ? ago : undefined, spaceName]
        .filter(Boolean)
        .join(" · ");
      return {
        id: `session-${s.id}`,
        label: s.title,
        group: "Sessions",
        hint: `${agentName(data, s.agentId)} · ${s.status}`,
        previewText: s.preview?.trim() ? s.preview : undefined,
        previewMeta: meta || undefined,
        moduleId: "sessions",
        icon: (
          <span className="flex size-4 items-center justify-center">
            <span
              className={cn(
                "size-1.5 rounded-full",
                s.status === "running"
                  ? "bg-ring"
                  : s.status === "waiting"
                    ? "bg-warning"
                    : s.status === "error"
                      ? "bg-destructive"
                      : "bg-muted-foreground/50",
              )}
            />
          </span>
        ),
        run: () => {
          useWindowStore.getState().setWindowsMode(false);
          openSession(s.id);
        },
      };
    });

    const agents: PaletteAction[] = data.agents.slice(0, 30).map((a) => ({
      id: `agent-${a.id}`,
      label: a.name,
      group: "Agents",
      hint: a.title,
      moduleId: "agents",
      icon: <AvatarGlyph glyph={a.glyph} accentIndex={a.accentIndex} />,
      run: () => {
        useWindowStore.getState().setWindowsMode(false);
        setActiveAgentId(a.id);
        setModule("agents");
      },
    }));

    const reviews: PaletteAction[] = data.changeRequests
      .filter((cr) => cr.status === "open" || cr.status === "changes_requested")
      .slice(0, 10)
      .map((cr) => ({
        id: `cr-${cr.id}`,
        label: `#${cr.number} ${cr.title}`,
        group: "Review",
        hint: `${agentName(data, cr.agentId)} · ${cr.files?.length ?? 0} files`,
        moduleId: "review",
        icon: <AvatarGlyph glyph="±" accentIndex={3} />,
        run: () => {
          setActiveChangeRequestId(cr.id);
          setModule("review");
        },
      }));

    /* ——— the actions layer, grown: the big moves live beside the
        navigation now — panes, persona, the encore ——— */
    const actions: PaletteAction[] = [
      {
        id: "action-new-session",
        label: "Start a new session",
        group: "Actions",
        hint: "Blank composer, fresh context",
        kbd: shortcutLabel("⌘⇧O"),
        moduleId: "sessions",
        icon: <PaletteIcon moduleId="sessions" />,
        run: () => useSelfImpulse.getState().requestNewSession(),
      },
      {
        id: "action-theme",
        label: "Toggle graphite / paper theme",
        group: "Actions",
        hint: "Switch between graphite and paper",
        moduleId: "settings",
        icon: <PaletteIcon moduleId="settings" />,
        run: () => useSelfImpulse.getState().toggleTheme(),
      },
      {
        id: "action-collapse",
        label: "Toggle sidebar",
        group: "Actions",
        hint: "Show or hide the sidebar",
        kbd: shortcutLabel("⌘B"),
        moduleId: "home",
        icon: <PaletteIcon moduleId="home" />,
        run: () => useSelfImpulse.getState().toggleRail(),
      },
      {
        id: "action-panes",
        label: windowsMode
          ? "Leave workspace panes"
          : "Enter workspace panes",
        group: "Actions",
        hint: "Every module in its own pane — drag, snap, tile",
        kbd: shortcutLabel("⌘\\"),
        previewIcon: PanelsTopLeft,
        icon: <PanelsTopLeft className="size-4" strokeWidth={1.7} />,
        run: () => {
          const store = useWindowStore.getState();
          if (store.windowsMode) {
            store.setWindowsMode(false);
          } else {
            store.openWindow(useSelfImpulse.getState().activeModule);
            store.setWindowsMode(true);
          }
        },
      },
      {
        id: "action-boot-encore",
        label: "Replay the boot ceremony",
        group: "Actions",
        hint: "The cold-start ritual, on demand",
        moduleId: "whatsnew",
        icon: <PaletteIcon moduleId="whatsnew" />,
        run: () => replayBootCeremony(),
      },
    ];

    return [...nav, ...sessions, ...agents, ...reviews, ...actions];
  }, [data, setModule, openSession, setActiveAgentId, setActiveChangeRequestId, windowsMode]);

  /* ——— the operator's memory resolved into live rows — only paths that
     still resolve are shown; a removed session leaves quietly ——— */
  const recentActions = useMemo<PaletteAction[]>(() => {
    if (query.trim() !== "") return [];
    const byId = new Map(actions.map((a) => [a.id, a]));
    const resolved: PaletteAction[] = [];
    for (const entry of recent) {
      const action = byId.get(entry.id);
      if (!action) continue;
      resolved.push({ ...action, group: "Recent" });
      if (resolved.length >= MAX_RECENT_ROWS) break;
    }
    return resolved;
  }, [recent, actions, query]);

  /* group order stable for filtering */
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      const nav = actions.filter((a) => a.group === "Go to");
      const top = actions.filter((a) => a.group === "Actions");
      return [
        ...recentActions,
        ...top,
        ...nav,
        ...actions.filter((a) => a.group === "Sessions").slice(0, 5),
      ];
    }
    return actions
      .filter(
        (a) =>
          a.label.toLowerCase().includes(q) ||
          (a.hint?.toLowerCase().includes(q) ?? false) ||
          a.group.toLowerCase().includes(q),
      )
      .slice(0, 40);
  }, [actions, query, recentActions]);

  /* ——— backend hits folded into the Sessions group: backend order first,
     the palette's own row for the same session dropped (the row id is the
     session's, rendered exactly once — the snippet leads its preview on a
     body match, and rides in keywords so cmdk's own filter keeps the row).
     With no backend hits, the client filter stands alone untouched. ——— */
  const backendSessionActions = useMemo<PaletteEntry[]>(() => {
    if (!backendHits.length) return [];
    const known = new Map(
      actions.filter((a) => a.group === "Sessions").map((a) => [a.id, a]),
    );
    return backendHits.map((hit) => {
      const id = `session-${hit.sessionId}`;
      const keywords = [hit.title, hit.snippet].filter(Boolean);
      const existing = known.get(id);
      if (existing) {
        return hit.matchedField === "body" && hit.snippet
          ? { ...existing, previewText: hit.snippet, keywords }
          : { ...existing, keywords };
      }
      return {
        id,
        label: hit.title || "Untitled session",
        group: "Sessions",
        hint: hit.snippet || undefined,
        previewText: hit.snippet || undefined,
        keywords,
        moduleId: "sessions",
        icon: (
          <span className="flex size-4 items-center justify-center">
            <span className="size-1.5 rounded-full bg-muted-foreground/50" />
          </span>
        ),
        run: () => {
          useWindowStore.getState().setWindowsMode(false);
          openSession(hit.sessionId);
        },
      };
    });
  }, [backendHits, actions, openSession]);

  const mergedFiltered = useMemo<PaletteEntry[]>(() => {
    if (!backendSessionActions.length) return filtered;
    const backendIds = new Set(backendSessionActions.map((a) => a.id));
    const rest = filtered.filter(
      (a) => !(a.group === "Sessions" && backendIds.has(a.id)),
    );
    const firstSessionAt = rest.findIndex((a) => a.group === "Sessions");
    if (firstSessionAt < 0) return [...rest, ...backendSessionActions];
    return [
      ...rest.slice(0, firstSessionAt),
      ...backendSessionActions,
      ...rest.slice(firstSessionAt),
    ];
  }, [filtered, backendSessionActions]);

  /* ——— provider results — the company's catalogs, fuzzy-matched ———
     Providers reuse the palette's own row ids where the surfaces overlap
     (nav-, session-, agent-, action-), so whichever layer matched the
     query, the row renders exactly once: the fuzzy layer only ever ADDS
     reach — a module, session, agent or action the palette already shows
     is dropped here, never double-rendered. */
  const shownIds = useMemo(() => new Set(mergedFiltered.map((a) => a.id)), [mergedFiltered]);

  const providerResults = useMemo(
    () =>
      buildResults(query, paletteCtx)
        .filter((result) => !shownIds.has(result.id))
        .slice(0, MAX_PROVIDER_RESULTS),
    // catalogsReady is an intentional re-run TRIGGER, not a read: the lazy
    // catalogs land in a module cache buildResults reads, and flipping this
    // flag is what re-runs the layer when they arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, paletteCtx, shownIds, catalogsReady],
  );

  const groups = useMemo(() => {
    const byGroup = new Map<string, PaletteEntry[]>();
    for (const action of mergedFiltered) {
      const list = byGroup.get(action.group) ?? [];
      list.push(action);
      byGroup.set(action.group, list);
    }
    /* provider rows fold in after the palette's own: same-named groups
       (Go to, Sessions, Agents, Actions) absorb them; the company's own
       domains (People, Docs, Meetings…) land below as new groups. */
    for (const result of providerResults) {
      const entry: PaletteEntry = {
        id: result.id,
        label: result.label,
        group: result.group,
        hint: result.hint,
        run: result.perform,
        icon: <ProviderIcon icon={result.icon} />,
        previewIcon: result.icon,
        keywords: result.keywords,
      };
      const list = byGroup.get(result.group);
      if (list) list.push(entry);
      else byGroup.set(result.group, [entry]);
    }
    const entries = [...byGroup.entries()];
    if (query.trim() === "") return entries;
    return entries.map(
      ([group, items]) =>
        [group, items.slice(0, MAX_ROWS_PER_GROUP)] as [string, PaletteEntry[]],
    );
  }, [mergedFiltered, providerResults, query]);

  const resultCount = useMemo(
    () => groups.reduce((n, [, items]) => n + items.length, 0),
    [groups],
  );
  useEffect(() => {
    if (!open) {
      setAnnouncedCount(null);
      return;
    }
    const timer = setTimeout(() => setAnnouncedCount(resultCount), 250);
    return () => clearTimeout(timer);
  }, [open, resultCount]);

  /* ——— the preview pane follows the row the operator is courting — the
     first row leads by default; the hover of any row takes the pane.
     The pool is the RENDERED rows (groups flattened in display order),
     not just the palette's own actions: provider rows set previewId on
     hover/focus too, and searching only `filtered` made every provider
     row fall back to the first palette row instead of its own preview. ——— */
  const previewEntry = useMemo(() => {
    /* cmdk is hiding every row we rendered (its own filter scored them
       zero) — the pane clears rather than previewing an invisible row. */
    if (selectionMissing && query.trim()) return null;
    const pool = groups.flatMap(([, items]) => items);
    if (previewId) {
      const found = pool.find((a) => a.id === previewId);
      if (found) return found;
    }
    return pool[0] ?? null;
  }, [groups, previewId, selectionMissing, query]);

  /* arrow-key highlight sync: cmdk moves its own selection while focus
     stays on the input, so no item ever receives DOM focus to hear — the
     pane follows the row cmdk has marked selected instead, read back from
     the rendered rows via data-preview-id. Ground truth, in both
     directions: keyboard, pointer, and filtering all land here. */
  const paneSyncRef = useRef<HTMLDivElement>(null);
  /* The sync readback, kept reachable for the query-change effect below.
     It re-reads the ref every call, so a Radix remount of the dialog
     content can never strand it on a detached tree. */
  const syncRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (!open) return;
    let observer: MutationObserver | null = null;
    let raf = 0;
    let cancelled = false;
    const sync = () => {
      const root = paneSyncRef.current;
      if (!root) return;
      const el = root.querySelector<HTMLElement>('[aria-selected="true"][data-preview-id]');
      const id = el?.getAttribute("data-preview-id");
      if (id) {
        setPreviewId((prev) => (prev === id ? prev : id));
        setSelectionMissing((prev) => (prev ? false : prev));
      } else {
        setSelectionMissing((prev) => (prev ? prev : true));
      }
    };
    syncRef.current = sync;
    /* Radix mounts the dialog content a commit after `open` flips, so the
       ref can still be null on the first pass — retry on the next frame
       instead of giving up and leaving the pane unsynced for the session. */
    const attach = () => {
      if (cancelled) return;
      const root = paneSyncRef.current;
      if (!root) {
        raf = requestAnimationFrame(attach);
        return;
      }
      sync();
      observer = new MutationObserver(sync);
      observer.observe(root, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["aria-selected"],
      });
    };
    attach();
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      observer?.disconnect();
    };
  }, [open]);

  /* Belt and braces for the mount-timing gap: every query change ends in a
     render where cmdk has re-filtered, so one direct readback per query
     settles the pane even if the observer attached late. */
  useEffect(() => {
    if (open) syncRef.current();
  }, [open, query]);

  /* ——— every taken path becomes memory: the palette remembers the way ——— */
  const takeAndRemember = (a: PaletteAction | PaletteEntry) => {
    record({
      kind: kindOfGroup(a.group),
      id: a.id,
      label: a.label,
      hint: a.hint,
    });
    setOpen(false);
    a.run();
  };

  return (
    <CommandDialog
      /* Geometry from spec §11/§23/§24: 640px wide, 12px radius, 18vh from
         the top, 480px ceiling, the palette's own layered shadow. Motion:
         120ms fade + 8px settle on open, instant on close (a 100+/day
         shortcut never pays 250-400ms). The scrim takes the deeper blur. */
      className="top-[18vh] max-h-[min(480px,80vh)] w-full max-w-[calc(100vw-2rem)] translate-y-0 rounded-[12px] shadow-[0_16px_70px_rgba(0,0,0,0.20),0_2px_10px_rgba(0,0,0,0.08)] data-[state=open]:duration-[120ms] data-[state=open]:ease-out data-[state=closed]:duration-0 sm:max-w-[min(640px,calc(100vw-2rem))]"
      overlayClassName="bg-black/40 backdrop-blur-[12px]"
      open={open}
      onOpenChange={(next) => {
        if (!next) setQuery("");
        setOpen(next);
      }}
    >
      <span role="status" aria-live="polite" className="sr-only">
        {announcedCount === null
          ? ""
          : announcedCount === 0
            ? "No results"
            : `${announcedCount} result${announcedCount === 1 ? "" : "s"}`}
      </span>
      {/* @container root: the preview pane keys on the PANEL's width
          (@min-[640px] — two panes fit honestly only above it), never the
          viewport's lg breakpoint the old fixed-width pane used. */}
      <div
        ref={paneSyncRef}
        className="@container flex min-h-0 w-full flex-1"
        onKeyDown={(e) => {
          /* Esc walks back one level (spec §24): a live query clears first;
             only an empty query closes the palette (Radix then returns
             focus to the opener). */
          if (e.key === "Escape" && query !== "") {
            e.preventDefault();
            e.stopPropagation();
            setQuery("");
          }
        }}
      >
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Neutral focus indication: the global focus law outlines inputs
              in --ring (house blue), which clashes on the pure-black palette.
              composer-quiet suppresses that outline on this field; the
              wrapper's focus-within ring (foreground, not ring) is the
              visible keyboard-focus indication instead. */}
          <div className="transition-[box-shadow,background-color] duration-150 focus-within:bg-foreground/5 focus-within:ring-1 focus-within:ring-inset focus-within:ring-foreground/25">
            <CommandInput
              autoFocus
              aria-label="Search everything"
              className="composer-quiet"
              placeholder="Search chats, pages, people and files"
              value={query}
              onValueChange={setQuery}
            />
          </div>
          <CommandList className="scrollbar-minimal">
            <CommandEmpty>
              <p>No results for “{query}”.</p>
              {query.trim() !== "" && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  className="mt-1.5 text-[length:var(--t-11)] text-muted-foreground underline underline-offset-2 transition-colors duration-150 hover:text-foreground"
                >
                  Clear search
                </button>
              )}
            </CommandEmpty>
            {groups.map(([group, items], gi) => (
              <div key={group}>
                {gi > 0 && <CommandSeparator />}
                <CommandGroup heading={group}>
                  {items.map((a) => (
                    <CommandItem
                      key={a.id}
                      data-preview-id={a.id}
                      value={
                        a.keywords
                          ? `${a.label} ${a.hint ?? ""} ${a.keywords.join(" ")}`
                          : `${a.label} ${a.hint ?? ""}`
                      }
                      onSelect={() => takeAndRemember(a)}
                      onMouseEnter={() => setPreviewId(a.id)}
                      onFocus={() => setPreviewId(a.id)}
                      className="data-[selected=true]:[&_mark]:bg-amber-400/70 dark:data-[selected=true]:[&_mark]:bg-amber-400/60"
                    >
                      {a.icon}
                      <span className="flex min-w-0 flex-1 items-baseline gap-2">
                        {/* the label wins the row: hints shrink, never the name
                            ("Organizati…" with the description intact was the bug) */}
                        <span className="max-w-[60%] shrink-0 truncate text-[length:var(--t-13)]">
                          <Highlight text={a.label} query={query} />
                        </span>
                        {a.hint && (
                          <span className="hidden min-w-0 truncate text-[length:var(--t-11)] text-muted-foreground sm:inline">
                            {a.hint}
                          </span>
                        )}
                      </span>
                      {a.kbd && <CommandShortcut>{a.kbd}</CommandShortcut>}
                    </CommandItem>
                  ))}
                </CommandGroup>
              </div>
            ))}
          </CommandList>
        </div>

        {/* ——— the preview pane — where this row leads, stated before the
            step. Right ~45% of the panel; below ~640px of panel width the
            small window keeps its single column ——— */}
        {previewEntry && <PalettePreviewPane entry={previewEntry} />}
      </div>

      {/* Footer: the three keys that run this surface, stated where the eye
          already rests (spec §23/§24). Esc's label follows the contract:
          clear while there is a query, close when there is nothing to clear. */}
      <div className="flex items-center gap-3 border-t border-border/60 px-4 py-2 text-[length:var(--t-11)] text-muted-foreground">
        <span className="flex items-center gap-1">
          <span className="os-kbd">↑</span>
          <span className="os-kbd">↓</span>
          navigate
        </span>
        <span className="flex items-center gap-1">
          <span className="os-kbd">↵</span>
          open
        </span>
        <span className="flex items-center gap-1">
          <span className="os-kbd">esc</span>
          {query ? "clear" : "close"}
        </span>
      </div>
    </CommandDialog>
  );
}

/* ——— small pieces ——— */

/** A provider row's icon, drawn exactly like PaletteIcon draws the nav's —
    same wrapper, same size, same muted stroke. */
function ProviderIcon({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
      <Icon className="size-4" strokeWidth={1.7} />
    </span>
  );
}

function PaletteIcon({ moduleId }: { moduleId: ModuleId }) {
  const Icon = NAV_ICONS[moduleId] ?? Boxes;
  return (
    <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
      <Icon className="size-4" strokeWidth={1.7} />
    </span>
  );
}

/** The memory's filing instinct — where each row belongs in the mind. */
function kindOfGroup(group: string): RecentKind {
  switch (group) {
    case "Go to":
      return "module";
    case "Sessions":
      return "session";
    case "Agents":
      return "agent";
    default:
      return "action";
  }
}

function AvatarGlyph({
  glyph,
  accentIndex,
}: {
  glyph: string;
  accentIndex: number;
}) {
  const tones = [
    "bg-ring/15 text-ring",
    "bg-chart-2/15 text-chart-2",
    "bg-chart-4/15 text-chart-4",
    "bg-chart-6/15 text-chart-6",
    "bg-success/15 text-success",
    "bg-warning/15 text-warning",
  ];
  return (
    <span
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded-full text-[length:var(--t-11)] font-bold",
        tones[accentIndex % tones.length],
      )}
    >
      {glyph}
    </span>
  );
}

/** The matched substring of a row's label, marked in the spec's amber
    (never the browser's default yellow-on-black in dark mode). */
function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const at = text.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-[3px] bg-amber-300/40 px-px font-semibold text-inherit [box-decoration-break:clone] dark:bg-amber-400/30">
        {text.slice(at, at + q.length)}
      </mark>
      {text.slice(at + q.length)}
    </>
  );
}

function labelFor(id: ModuleId) {
  return id === "session" ? "Session" : id.charAt(0).toUpperCase() + id.slice(1);
}

function hintFor(id: ModuleId) {
  const hints: Record<string, string> = {
    home: "The greeting — start work with any agent",
    sessions: "Every conversation, one computer each",
    inbox: "Slack, email, Teams and web messages",
    agents: "The company roster",
    apps: "Artifacts agents build and host",
    goals: "Long-horizon outcomes",
    review: "Change requests for approval",
    memory: "Shared knowledge",
    drive: "Company folders and files",
    connectors: "3,000+ apps wired in",
    computer: "Cloud computers",
    analytics: "Usage, spend, the ledger",
    settings: "Members, models, providers, keys",
    session: "One conversation",
  };
  /* modules past the original map (profile, docs, billing…) fall back to
     the registry description, so their rows and previews carry a hint */
  return hints[id] ?? NAV_ITEMS.find((n) => n.id === id)?.description;
}

function kbdFor(id: ModuleId) {
  const kbd: Record<string, string> = {
    home: "H",
    sessions: "S",
    inbox: "I",
    agents: "A",
    apps: "P",
    goals: "G",
    review: "R",
    memory: "M",
    drive: "D",
    connectors: "C",
    computer: "O",
    analytics: "N",
    settings: "T",
    session: "S",
  };
  if (kbd[id]) return kbd[id];
  /* modules past the original map take their chord from the shared
     G-key map (the same law the shell listens for) */
  const gotoKey = Object.entries(GOTO_KEYS).find(([, moduleId]) => moduleId === id)?.[0];
  return gotoKey ? gotoKey.toUpperCase() : "";
}

function agentName(
  data: import("@/lib/stores/os-boot-store").BootData,
  agentId: string,
) {
  return data.agents.find((a) => a.id === agentId)?.name ?? "agent";
}

