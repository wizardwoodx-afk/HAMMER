"use client";

/* ============================================================================
   ISLAND — the Dynamic Island, round twenty-one ("two islands, one physics")
   ----------------------------------------------------------------------------
   Round eighteen built the brain: one morphing capsule, four real activity
   sources in priority order (notes → waiting asks → board approvals →
   running agents), spring-driven shape, alert expansion, long-press,
   Escape, keyboard paths. Round twenty-one rebuilds the BODY — separately
   per mind, because Home and Work are different rooms, not two skins:

     HOME — the pet pod. A soft squircle companion (after the mechanics of
     Louis-CFM/coucou's Mochi, drawn here with the app's own agents): the
     active Home face lives in the pill, its pupils follow the cursor,
     poking it gives it a squish. Activity widens the pod into a warm
     capsule; expansion opens a rounded card with the face in a tile.

     WORK — the bench instrument. A flat, square-cornered bar with mono
     readouts: a live clock and counts at idle, a hairline progress edge
     while compact, and an instrument panel when expanded — spec cells
     (elapsed / steps / tokens / state), ticked meter, square buttons.
     No pet. No warmth. Numbers only.

   The shape physics, activity model, priorities and keyboard law are
   shared and unchanged; presentation, material, geometry and copy tone
   are completely separate per mind (data-mode on the host).

   Presentations, like Apple's: idle → compact → minimal (detached side
   pills) → expanded. A tap opens the activity's home, a long-press
   expands, Escape collapses, hover pauses clocks.
   ========================================================================= */

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronUp,
  Info,
  MessageSquare,
  ShieldCheck,
  X,
  type LucideIcon,
} from "@/components/ui/icons";
import { Equalizer } from "@/components/animations";
import { AgentAvatar } from "@/components/os/modules/agents/agent-avatar";
import { useOrbitStore, type OrbitKind, type OrbitNote } from "@/lib/orbit-store";
import { useWaitingStore, type WaitingItem } from "@/lib/stores/waiting-store";
import { useBootData } from "@/lib/stores/os-boot-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { isLive, useWorkRuns, type WorkRun } from "@/lib/work-record";
import { useOrgStore } from "@/components/os/modules/organizations/org-store";
import { SessionStatusDot } from "@/components/os/shell/app-sidebar";
import { useIslandSpring, type IslandSize } from "./island-spring";
import "./island.css";

type Mind = "personal" | "work";

/* The renderer learns the active mind from the vault state — the same
   source chat history stamps sessions with. Polls quietly (in-process
   bridge) so the island body swaps the moment the mind does. */
function useActiveMind(): Mind {
  const [mind, setMind] = useState<Mind>("personal");
  useEffect(() => {
    let alive = true;
    const read = () => {
      const bridge = (
        window as unknown as {
          selfimpulse?: { os?: { getState?: () => Promise<{ vault?: string }> } };
        }
      ).selfimpulse?.os;
      bridge
        ?.getState?.()
        .then((s) => {
          if (alive && (s?.vault === "personal" || s?.vault === "work")) setMind(s.vault);
        })
        .catch(() => undefined);
    };
    read();
    const t = window.setInterval(read, 2000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, []);
  return mind;
}

/* ————————————————————————————————————————————————————————————————————————
   The unified activity model — static identity + dynamic state, the same
   split ActivityKit uses on iOS.
   ———————————————————————————————————————————————————————————————————————— */

type IslandActivity =
  | { key: string; source: "note"; note: OrbitNote }
  | { key: string; source: "waiting"; item: WaitingItem }
  | { key: string; source: "approvals"; count: number }
  | { key: string; source: "run"; run: WorkRun };

const NOTE_ICON: Record<Exclude<OrbitKind, "custom">, LucideIcon> = {
  success: CheckCircle2,
  error: AlertTriangle,
  warning: AlertTriangle,
  info: Info,
  message: MessageSquare,
};

function noteTone(kind: OrbitKind): string {
  if (kind === "success") return "success";
  if (kind === "error") return "error";
  if (kind === "warning") return "warning";
  if (kind === "message") return "info";
  return "info";
}

function waitingLabel(item: WaitingItem): string {
  if (item.kind === "approval") return "Approval needed";
  if (item.kind === "question") return "Question waiting";
  return "Handoff requested";
}

function elapsedLabel(since: number, now: number): string {
  const s = Math.max(0, Math.floor((now - since) / 1000));
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}:${String(s % 60).padStart(2, "0")}` : `${s}s`;
}

function clockLabel(now: number): string {
  return new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function activityTitle(a: IslandActivity): string {
  switch (a.source) {
    case "note": return a.note.title ?? "Notice";
    case "waiting": return waitingLabel(a.item);
    case "approvals": return `${a.count} approval${a.count === 1 ? "" : "s"} waiting`;
    case "run": return a.run.title.trim() || "Agent run";
  }
}

function activitySpoken(a: IslandActivity): string {
  switch (a.source) {
    case "note": return a.note.description ? `${activityTitle(a)} — ${a.note.description}` : activityTitle(a);
    case "waiting": return `${waitingLabel(a.item)} in a run`;
    case "approvals": return activityTitle(a);
    case "run": return `Agent run: ${activityTitle(a)}`;
  }
}

/* target shapes per presentation — completely separate geometries per mind */
const IDLE_SIZE: Record<Mind, IslandSize> = {
  personal: { w: 58, h: 46, r: 18 },
  work: { w: 178, h: 30, r: 9 },
};
function compactSize(mind: Mind, a: IslandActivity): IslandSize {
  const len = activityTitle(a).length;
  if (mind === "work") return { w: Math.min(392, Math.max(302, 268 + len * 3)), h: 34, r: 9 };
  return { w: Math.min(322, Math.max(248, 216 + len * 3)), h: 46, r: 23 };
}
function expandedSize(mind: Mind, a: IslandActivity): IslandSize {
  if (mind === "work") {
    const h = a.source === "run" ? 156 : a.source === "note" ? 118 : 106;
    return { w: 424, h, r: 10 };
  }
  const h =
    a.source === "note" ? (a.note.description ? 122 : 104)
    : a.source === "run" ? 128
    : 110;
  return { w: 404, h, r: 28 };
}

function runProgress(run: WorkRun): { done: number; total: number; pct: number } {
  const total = run.steps.length;
  const done = run.steps.filter((s) => s.state === "done").length;
  return { done, total, pct: total > 0 ? Math.round((done / total) * 100) : 0 };
}

/* ————————————————————————————————————————————————————————————————————————
   Small faces
   ———————————————————————————————————————————————————————————————————————— */

function NoteGlyph({ note }: { note: OrbitNote }) {
  if (note.kind === "custom") return null;
  const Icon = NOTE_ICON[note.kind];
  return (
    <span className="si-island-glyph" data-tone={noteTone(note.kind)} aria-hidden>
      <Icon className="size-4" strokeWidth={1.9} />
    </span>
  );
}

function ActivityGlyph({ a }: { a: IslandActivity }) {
  if (a.source === "note") return <NoteGlyph note={a.note} />;
  if (a.source === "waiting") {
    return (
      <span className="si-island-glyph" data-tone="warning" aria-hidden>
        <SessionStatusDot status="waiting" />
      </span>
    );
  }
  if (a.source === "approvals") {
    return (
      <span className="si-island-glyph" data-tone="warning" aria-hidden>
        <ShieldCheck className="size-4" strokeWidth={1.9} />
      </span>
    );
  }
  return (
    <span className="si-island-glyph" data-tone="info" aria-hidden>
      <Equalizer height={11} label="" />
    </span>
  );
}

/* The Home companion face — the app's own agent look, cursor-tracking gaze.
   One seed, so the pod is always the same friend. */
function HomeFace({ size = "md" }: { size?: "md" | "lg" }) {
  return <AgentAvatar seed="companion:home" gaze="track" size={size} />;
}

/* ————————————————————————————————————————————————————————————————————————
   The host
   ———————————————————————————————————————————————————————————————————————— */

export function DynamicIslandHost() {
  const mind = useActiveMind();
  const notes = useOrbitStore((s) => s.notes);
  const dismissNote = useOrbitStore((s) => s.dismiss);
  const waitingItems = useWaitingStore((s) => s.items);
  const pendingApprovals = useOrgStore(
    (s) => s.approvals.reduce((n, a) => n + (a.status === "pending" ? 1 : 0), 0),
  );
  const { runs } = useWorkRuns();
  const data = useBootData();
  const openSession = useSelfImpulse((s) => s.openSession);
  const setModule = useSelfImpulse((s) => s.setModule);

  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const [hover, setHover] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [boop, setBoop] = useState(0);
  const longPress = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);
  const alertTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seenWaiting = useRef<Set<string>>(new Set());

  /* the unified, priority-ordered activity list */
  const activities = useMemo<IslandActivity[]>(() => {
    const list: IslandActivity[] = [];
    for (const note of notes) list.push({ key: `note:${note.id}`, source: "note", note });
    const waiting = Object.values(waitingItems).sort((x, y) => x.since - y.since);
    for (const item of waiting) list.push({ key: `waiting:${item.id}`, source: "waiting", item });
    if (pendingApprovals > 0) {
      list.push({ key: "approvals", source: "approvals", count: pendingApprovals });
    }
    for (const run of runs) {
      if (isLive(run) && run.status === "running") {
        list.push({ key: `run:${run.id}`, source: "run", run });
      }
    }
    return list;
  }, [notes, waitingItems, pendingApprovals, runs]);

  const focused =
    activities.find((a) => a.key === expandedKey) ??
    activities.find((a) => a.key === pickedKey) ??
    activities[0];
  const minis = activities.filter((a) => a !== focused).slice(0, 2);

  const isNoteFront = focused?.source === "note";
  const expanded = focused != null && (focused.key === expandedKey || isNoteFront);

  const target: IslandSize = !focused
    ? IDLE_SIZE[mind]
    : expanded
      ? expandedSize(mind, focused)
      : compactSize(mind, focused);
  const size = useIslandSpring(target);

  /* clocks: elapsed labels tick once a second while anything is live;
     the Work bench bar keeps its clock always. */
  const hasTimers =
    activities.some((a) => a.source === "run" || a.source === "waiting") || mind === "work";
  useEffect(() => {
    if (!hasTimers) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [hasTimers]);

  /* front note clock — hovering the island stops time (the Orbit law) */
  const frontNote = notes[0];
  useEffect(() => {
    if (!frontNote || frontNote.duration <= 0 || hover) return;
    const t = window.setTimeout(() => dismissNote(frontNote.id), frontNote.duration);
    return () => window.clearTimeout(t);
  }, [frontNote, hover, dismissNote]);

  /* a fresh waiting ask alert-expands the island, then lets it settle */
  useEffect(() => {
    const seen = seenWaiting.current;
    for (const a of activities) {
      if (a.source !== "waiting" || seen.has(a.key)) continue;
      seen.add(a.key);
      if (!hover) {
        setExpandedKey(a.key);
        if (alertTimer.current) clearTimeout(alertTimer.current);
        alertTimer.current = setTimeout(() => setExpandedKey(null), 5000);
      }
    }
    for (const key of [...seen]) {
      if (!activities.some((a) => a.key === key)) seen.delete(key);
    }
  }, [activities, hover]);

  /* Escape collapses (capture, ahead of the shell's back-navigation) */
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setExpandedKey(null);
      setPickedKey(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [expanded]);

  /* Alt+T focuses the front note's close key */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || (e.key !== "t" && e.key !== "T")) return;
      const close = document.querySelector<HTMLElement>("[data-island-close]");
      if (close) {
        e.preventDefault();
        close.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (typeof document === "undefined") return null;

  const openActivity = (a: IslandActivity) => {
    if (a.source === "note") {
      a.note.action?.onClick();
      return;
    }
    if (a.source === "waiting") {
      const taskId = a.item.taskId;
      if (taskId && data.sessions.some((s) => s.id === taskId)) openSession(taskId);
      else setModule("inbox");
      return;
    }
    if (a.source === "approvals") {
      setModule("organizations");
      return;
    }
    if (data.sessions.some((s) => s.id === a.run.id)) openSession(a.run.id);
    else setModule("live");
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    longPressed.current = false;
    if (longPress.current) clearTimeout(longPress.current);
    longPress.current = setTimeout(() => {
      longPressed.current = true;
      if (focused) setExpandedKey((cur) => (cur === focused.key ? null : focused.key));
    }, 350);
  };
  const cancelLongPress = () => {
    if (longPress.current) clearTimeout(longPress.current);
    longPress.current = null;
  };

  const onCapsuleClick = () => {
    if (longPressed.current) {
      longPressed.current = false;
      return;
    }
    /* poking the Home pod when nothing is happening: a happy squish */
    if (!focused && mind === "personal") {
      setBoop((n) => n + 1);
      return;
    }
    if (!focused || expanded) return;
    openActivity(focused);
  };

  const collapse = () => {
    setExpandedKey(null);
    setPickedKey(null);
  };

  return createPortal(
    <div
      className="si-island-host"
      data-island-host
      data-mode={mind === "personal" ? "home" : "work"}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => {
        setHover(false);
        cancelLongPress();
      }}
    >
      <span className="sr-only" role="status" aria-live="polite">
        {focused ? `Dynamic Island: ${activitySpoken(focused)}` : "Dynamic Island: nothing active"}
      </span>
      <div className="si-island-row">
        {minis[0] && <MiniPill a={minis[0]} onPick={() => { setPickedKey(minis[0]!.key); setExpandedKey(null); }} />}
        <div
          className="si-island-pill"
          data-kind={focused?.source === "note" ? focused.note.kind : focused?.source}
          data-state={focused ? (expanded ? "expanded" : "compact") : "idle"}
          style={{ width: size.w, height: size.h, borderRadius: size.r }}
          role={focused && !expanded ? "button" : "region"}
          tabIndex={focused && !expanded ? 0 : -1}
          aria-label={
            focused
              ? expanded
                ? `Dynamic Island: ${activitySpoken(focused)}`
                : `${activitySpoken(focused)}. Activate to open.`
              : "Dynamic Island"
          }
          onPointerDown={onPointerDown}
          onPointerUp={cancelLongPress}
          onPointerLeave={cancelLongPress}
          onClick={onCapsuleClick}
          onKeyDown={(e) => {
            if (expanded) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              if (focused) openActivity(focused);
            }
          }}
        >
          {!focused ? (
            mind === "personal" ? (
              <div className="si-island-face si-island-idle" aria-hidden>
                <span className="si-island-pod" data-testid="home-pod" key={boop} data-boop={boop > 0 ? "" : undefined}>
                  <HomeFace />
                </span>
              </div>
            ) : (
              <div className="si-island-face si-island-idle si-bench-idle" data-testid="work-bar" aria-hidden>
                <span className="si-bench-mark" />
                <span className="si-bench-word">WORK</span>
                <span className="si-bench-clock">{clockLabel(now)}</span>
                {pendingApprovals > 0 && (
                  <span className="si-bench-count" data-warn>
                    <ShieldCheck className="size-3" strokeWidth={2.2} aria-hidden />
                    {pendingApprovals}
                  </span>
                )}
              </div>
            )
          ) : expanded ? (
            <ExpandedFace
              a={focused}
              mind={mind}
              now={now}
              onOpen={() => openActivity(focused)}
              onCollapse={focused.source === "note" ? undefined : collapse}
              onDismissNote={
                focused.source === "note" ? () => dismissNote(focused.note.id) : undefined
              }
            />
          ) : (
            <CompactFace a={focused} mind={mind} now={now} />
          )}
        </div>
        {minis[1] && <MiniPill a={minis[1]} onPick={() => { setPickedKey(minis[1]!.key); setExpandedKey(null); }} />}
      </div>
    </div>,
    document.body,
  );
}

/* ————————————————————————————————————————————————————————————————————————
   Compact faces — Home is a warm capsule with the friend inside;
   Work is a mono readout line with a progress hairline on its edge.
   ———————————————————————————————————————————————————————————————————————— */

function CompactFace({ a, mind, now }: { a: IslandActivity; mind: Mind; now: number }) {
  if (mind === "work") {
    const trail =
      a.source === "waiting" ? elapsedLabel(a.item.since, now)
      : a.source === "run" ? (() => { const p = runProgress(a.run); return p.total > 0 ? `${p.done}/${p.total}` : elapsedLabel(a.run.at, now); })()
      : a.source === "approvals" ? `${a.count}`
      : "";
    const tag =
      a.source === "waiting" ? "NEEDS YOU"
      : a.source === "run" ? "RUNNING"
      : a.source === "approvals" ? "BOARD"
      : "NOTICE";
    const p = a.source === "run" ? runProgress(a.run) : null;
    return (
      <div className="si-island-face si-bench-compact" aria-hidden>
        <span className="si-bench-tag" data-warn={a.source === "waiting" || a.source === "approvals" ? "" : undefined}>
          {tag}
        </span>
        <span className="si-island-title si-bench-title">{activityTitle(a)}</span>
        {trail && <span className="si-island-trail si-bench-trail">{trail}</span>}
        {p && p.total > 0 && (
          <span className="si-bench-hairline" aria-hidden>
            <span style={{ width: `${p.pct}%` }} />
          </span>
        )}
      </div>
    );
  }

  const trail =
    a.source === "waiting" ? elapsedLabel(a.item.since, now)
    : a.source === "run" ? elapsedLabel(a.run.at, now)
    : a.source === "approvals" ? `${a.count}`
    : "";
  const sub =
    a.source === "waiting" ? "needs you"
    : a.source === "run" ? "working"
    : a.source === "approvals" ? "on the board"
    : a.note.description;
  return (
    <div className="si-island-face" aria-hidden>
      {a.source === "note" ? (
        <ActivityGlyph a={a} />
      ) : (
        <span className="si-island-home-tile-sm">
          <HomeFace />
        </span>
      )}
      <span className="si-island-words">
        <span className="si-island-title">{activityTitle(a)}</span>
        {sub && <span className="si-island-sub">{sub}</span>}
      </span>
      {trail && <span className="si-island-trail">{trail}</span>}
    </div>
  );
}

/* ————————————————————————————————————————————————————————————————————————
   Expanded faces
   ———————————————————————————————————————————————————————————————————————— */

function ExpandedFace({
  a,
  mind,
  now,
  onOpen,
  onCollapse,
  onDismissNote,
}: {
  a: IslandActivity;
  mind: Mind;
  now: number;
  onOpen: () => void;
  onCollapse?: () => void;
  onDismissNote?: () => void;
}) {
  if (mind === "work") {
    return (
      <WorkExpanded
        a={a}
        now={now}
        onOpen={onOpen}
        onCollapse={onCollapse}
        onDismissNote={onDismissNote}
      />
    );
  }
  return (
    <HomeExpanded
      a={a}
      now={now}
      onOpen={onOpen}
      onCollapse={onCollapse}
      onDismissNote={onDismissNote}
    />
  );
}

function HomeExpanded({
  a,
  now,
  onOpen,
  onCollapse,
  onDismissNote,
}: {
  a: IslandActivity;
  now: number;
  onOpen: () => void;
  onCollapse?: () => void;
  onDismissNote?: () => void;
}) {
  if (a.source === "note") {
    const note = a.note;
    return (
      <div className="si-island-face" data-expanded key={note.id}>
        {note.kind === "custom" ? (
          note.node
        ) : (
          <>
            <div className="si-island-xrow">
              <ActivityGlyph a={a} />
              <span className="si-island-words">
                <span className="si-island-title" role="status" aria-live="polite">{note.title}</span>
                {note.description && <span className="si-island-sub">{note.description}</span>}
              </span>
              <span className="si-island-actions">
                {note.action && (
                  <button
                    type="button"
                    className="si-island-action"
                    onClick={(e) => { e.stopPropagation(); note.action?.onClick(); }}
                  >
                    {note.action.label}
                  </button>
                )}
                <button
                  type="button"
                  className="si-island-close"
                  data-island-close
                  aria-label="Dismiss notification"
                  title="Dismiss"
                  onClick={(e) => { e.stopPropagation(); onDismissNote?.(); }}
                >
                  <X className="size-3.5" strokeWidth={2.1} aria-hidden />
                </button>
              </span>
            </div>
            {note.duration > 0 && (
              <div className="si-island-progress" aria-hidden>
                <span key={note.id} style={{ animationDuration: `${note.duration}ms` }} />
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  if (a.source === "run") {
    const p = runProgress(a.run);
    return (
      <div className="si-island-face" data-expanded key={a.run.id}>
        <div className="si-island-xrow">
          <span className="si-island-home-tile">
            <HomeFace size="lg" />
          </span>
          <span className="si-island-words">
            <span className="si-island-title">{activityTitle(a)}</span>
            <span className="si-island-sub">
              {elapsedLabel(a.run.at, now)} elapsed{p.total > 0 ? ` · ${p.done}/${p.total} steps` : ""}
              {a.run.tokens > 0 ? ` · ${a.run.tokens.toLocaleString()} tokens` : ""}
            </span>
          </span>
          <span className="si-island-actions">
            <button type="button" className="si-island-action" onClick={(e) => { e.stopPropagation(); onOpen(); }}>
              Open <ArrowUpRight className="size-3.5" strokeWidth={2} aria-hidden />
            </button>
            {onCollapse && (
              <button type="button" className="si-island-close" aria-label="Collapse" title="Collapse" onClick={(e) => { e.stopPropagation(); onCollapse(); }}>
                <ChevronUp className="size-3.5" strokeWidth={2.1} aria-hidden />
              </button>
            )}
          </span>
        </div>
        <div className="si-island-xbottom">
          <span className="si-island-meter" aria-hidden>
            <span style={{ width: `${p.pct}%` }} />
          </span>
          <span className="si-island-trail">{p.pct}%</span>
        </div>
      </div>
    );
  }

  if (a.source === "waiting") {
    return (
      <div className="si-island-face" data-expanded key={a.item.id}>
        <div className="si-island-xrow">
          <span className="si-island-home-tile">
            <HomeFace size="lg" />
          </span>
          <span className="si-island-words">
            <span className="si-island-title">{waitingLabel(a.item)}</span>
            <span className="si-island-sub">waiting {elapsedLabel(a.item.since, now)} · needs you</span>
          </span>
          <span className="si-island-actions">
            <button type="button" className="si-island-action" onClick={(e) => { e.stopPropagation(); onOpen(); }}>
              Open ask <ArrowUpRight className="size-3.5" strokeWidth={2} aria-hidden />
            </button>
            {onCollapse && (
              <button type="button" className="si-island-close" aria-label="Collapse" title="Collapse" onClick={(e) => { e.stopPropagation(); onCollapse(); }}>
                <ChevronUp className="size-3.5" strokeWidth={2.1} aria-hidden />
              </button>
            )}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="si-island-face" data-expanded key="approvals">
      <div className="si-island-xrow">
        <span className="si-island-home-tile">
          <HomeFace size="lg" />
        </span>
        <span className="si-island-words">
          <span className="si-island-title">{activityTitle(a)}</span>
          <span className="si-island-sub">nothing hires or spends without your say</span>
        </span>
        <span className="si-island-actions">
          <button type="button" className="si-island-action" onClick={(e) => { e.stopPropagation(); onOpen(); }}>
            Open board <ArrowUpRight className="size-3.5" strokeWidth={2} aria-hidden />
          </button>
          {onCollapse && (
            <button type="button" className="si-island-close" aria-label="Collapse" title="Collapse" onClick={(e) => { e.stopPropagation(); onCollapse(); }}>
              <ChevronUp className="size-3.5" strokeWidth={2.1} aria-hidden />
            </button>
          )}
        </span>
      </div>
    </div>
  );
}

function WorkSpec({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <span className="si-bench-spec">
      <span className="si-bench-spec-k">{label}</span>
      <span className="si-bench-spec-v" data-warn={warn ? "" : undefined}>
        {value}
      </span>
    </span>
  );
}

function WorkExpanded({
  a,
  now,
  onOpen,
  onCollapse,
  onDismissNote,
}: {
  a: IslandActivity;
  now: number;
  onOpen: () => void;
  onCollapse?: () => void;
  onDismissNote?: () => void;
}) {
  const closeBtn = onCollapse ? (
    <button type="button" className="si-bench-btn" aria-label="Collapse" title="Collapse" onClick={(e) => { e.stopPropagation(); onCollapse(); }}>
      <ChevronUp className="size-3.5" strokeWidth={2.1} aria-hidden />
    </button>
  ) : null;

  if (a.source === "note") {
    const note = a.note;
    return (
      <div className="si-island-face si-bench-expanded" data-expanded key={note.id}>
        {note.kind === "custom" ? (
          note.node
        ) : (
          <>
            <div className="si-island-xrow">
              <span className="si-bench-tag" data-warn={note.kind === "warning" || note.kind === "error" ? "" : undefined}>
                NOTICE
              </span>
              <span className="si-island-words">
                <span className="si-island-title si-bench-title" role="status" aria-live="polite">{note.title}</span>
                {note.description && <span className="si-island-sub si-bench-sub">{note.description}</span>}
              </span>
              <span className="si-island-actions">
                {note.action && (
                  <button
                    type="button"
                    className="si-bench-btn si-bench-btn-main"
                    onClick={(e) => { e.stopPropagation(); note.action?.onClick(); }}
                  >
                    {note.action.label}
                  </button>
                )}
                <button
                  type="button"
                  className="si-bench-btn"
                  data-island-close
                  aria-label="Dismiss notification"
                  title="Dismiss"
                  onClick={(e) => { e.stopPropagation(); onDismissNote?.(); }}
                >
                  <X className="size-3.5" strokeWidth={2.1} aria-hidden />
                </button>
              </span>
            </div>
            {note.duration > 0 && (
              <div className="si-bench-progress" aria-hidden>
                <span key={note.id} style={{ animationDuration: `${note.duration}ms` }} />
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  if (a.source === "run") {
    const p = runProgress(a.run);
    return (
      <div className="si-island-face si-bench-expanded" data-expanded key={a.run.id}>
        <div className="si-island-xrow">
          <span className="si-bench-tag">RUNNING</span>
          <span className="si-island-words">
            <span className="si-island-title si-bench-title">{activityTitle(a)}</span>
          </span>
          <span className="si-island-actions">
            <button type="button" className="si-bench-btn si-bench-btn-main" onClick={(e) => { e.stopPropagation(); onOpen(); }}>
              OPEN <ArrowUpRight className="size-3.5" strokeWidth={2} aria-hidden />
            </button>
            {closeBtn}
          </span>
        </div>
        <div className="si-bench-specs">
          <WorkSpec label="ELAPSED" value={elapsedLabel(a.run.at, now)} />
          <WorkSpec label="STEPS" value={p.total > 0 ? `${p.done}/${p.total}` : "—"} />
          <WorkSpec label="TOKENS" value={a.run.tokens > 0 ? a.run.tokens.toLocaleString() : "—"} />
          <WorkSpec label="PROGRESS" value={`${p.pct}%`} />
        </div>
        <div className="si-bench-meter" aria-hidden>
          <span style={{ width: `${p.pct}%` }} />
        </div>
      </div>
    );
  }

  if (a.source === "waiting") {
    return (
      <div className="si-island-face si-bench-expanded" data-expanded key={a.item.id}>
        <div className="si-island-xrow">
          <span className="si-bench-tag" data-warn>
            NEEDS YOU
          </span>
          <span className="si-island-words">
            <span className="si-island-title si-bench-title">{waitingLabel(a.item)}</span>
          </span>
          <span className="si-island-actions">
            <button type="button" className="si-bench-btn si-bench-btn-main" onClick={(e) => { e.stopPropagation(); onOpen(); }}>
              OPEN ASK <ArrowUpRight className="size-3.5" strokeWidth={2} aria-hidden />
            </button>
            {closeBtn}
          </span>
        </div>
        <div className="si-bench-specs">
          <WorkSpec label="WAITING" value={elapsedLabel(a.item.since, now)} warn />
          <WorkSpec label="STATE" value="PARKED" warn />
        </div>
      </div>
    );
  }

  return (
    <div className="si-island-face si-bench-expanded" data-expanded key="approvals">
      <div className="si-island-xrow">
        <span className="si-bench-tag" data-warn>
          BOARD
        </span>
        <span className="si-island-words">
          <span className="si-island-title si-bench-title">{activityTitle(a)}</span>
          <span className="si-island-sub si-bench-sub">nothing hires or spends without your say</span>
        </span>
        <span className="si-island-actions">
          <button type="button" className="si-bench-btn si-bench-btn-main" onClick={(e) => { e.stopPropagation(); onOpen(); }}>
            OPEN BOARD <ArrowUpRight className="size-3.5" strokeWidth={2} aria-hidden />
          </button>
          {closeBtn}
        </span>
      </div>
      <div className="si-bench-specs">
        <WorkSpec label="PENDING" value={`${a.count}`} warn />
        <WorkSpec label="STATE" value="AWAITING SAY" warn />
      </div>
    </div>
  );
}

function MiniPill({ a, onPick }: { a: IslandActivity; onPick: () => void }) {
  return (
    <button
      type="button"
      className="si-island-mini"
      aria-label={`${activitySpoken(a)}. Switch to it.`}
      title={activityTitle(a)}
      onClick={onPick}
    >
      <ActivityGlyph a={a} />
    </button>
  );
}

/* ————————————————————————————————————————————————————————————————————————
   Automation bridge — lets scripts and future automations push real
   activities (notes, parked asks) into the island from outside React.
   Read-mostly by design: it only writes through the app's own stores.
   ———————————————————————————————————————————————————————————————————————— */

declare global {
  interface Window {
    selfimpulseIsland?: {
      note: (title: string, description?: string, kind?: OrbitKind) => string;
      waiting: (id?: string) => void;
      settleWaiting: (id?: string) => void;
    };
  }
}

if (typeof window !== "undefined") {
  window.selfimpulseIsland = {
    note: (title, description, kind = "info") =>
      useOrbitStore.getState().push({ kind, title, description, duration: 0 }),
    waiting: (id = "island-bridge-waiting") =>
      useWaitingStore.getState().raise({ id, kind: "approval", taskId: null }),
    settleWaiting: (id = "island-bridge-waiting") =>
      useWaitingStore.getState().settle(id),
  };
}

export default DynamicIslandHost;
