"use client";

/* ============================================================================
   SELFIMPULSE — Tour data
   ----------------------------------------------------------------------------
   The three guided walks, authored against the live DOM. There are no
   data-tour-id hooks in the shell yet, so every tethered step targets an
   aria-label the component already renders — the census below is the
   contract; if a label moves, its step falls back to a centered card
   (by design, never a crash):

     welcome   · [aria-label="New session composer"]      home composer dock
               · [aria-label="Modules"]                   sidebar nav (desktop)
               · [aria-label^="Notifications"]            the bell (count is dynamic)
               · [aria-label="Session inspector"]         inspector rail (xl and up)
               · [aria-label="Search (Command K)"]        the top bar search chip
     first-session
               · [aria-label="Session thread"]           the thread log
               · [aria-label^="Permission mode"]          the composer's law pill
               · [aria-label="Artifacts"]                the inspector's artifacts tab
               · [aria-label^="Send message"] …          the send disc (label is state-driven)
     analytics · [aria-label="Analytics view"]           the tab pill group (every tab)
               · [aria-label^="Reliability posture score"] the gauge (reliability tab)
               · [aria-label="Audit ledger"]             the ledger (audit tab)
               · [aria-label="Sessions by source"]       the drill list (usage tab)

   The analytics walk's tethered steps live on specific tabs of the module,
   and TourStep speaks modules, not sub-tabs — STEP_TAB_ROUTES below is the
   data's routing addendum the launcher honors when a step routes into
   analytics: route the tab first, then measure.
   ========================================================================= */

import type { AnalyticsTab } from "@/lib/stores/os-store";
import type { Tour, TourStep } from "./tour-types";
import { shortcutLabel } from "@/lib/shortcut-label";

/* ——— the welcome walk — six steps, the shape of the whole OS ——— */

const WELCOME_STEPS: TourStep[] = [
  {
    id: "welcome-hello",
    title: "Welcome to SelfImpulse",
    body: "This is where your agents live. A short walk shows you where to talk to them, where your chats are kept, and how to find anything.",
    cta: "Start the walk",
  },
  {
    id: "welcome-composer",
    title: "Start by asking",
    body: `Write what you want done and choose the agent for it. ${shortcutLabel("⌘↵")} sends from any message box, and / brings you back to this one.`,
    module: "home",
    target: '[aria-label="New session composer"]',
  },
  {
    id: "welcome-sidebar",
    title: "Everything is on the left",
    body: `Your agents and their chats sit here, with every other screen above them. ${shortcutLabel("⌘B")} folds this side away when you want more room.`,
    target: '[aria-label="Modules"]',
  },
  {
    id: "welcome-bell",
    title: "What happened while you were away",
    body: "The bell shows a dot when something needs a look. Open it for the five newest events.",
    target: '[aria-label^="Notifications"]',
  },
  {
    id: "welcome-inspector",
    title: "See how the work was done",
    body: "Beside each chat you can open what the agent used: sources, files, its browser and its terminal.",
    module: "session",
    target: '[aria-label="Session inspector"]',
  },
  {
    id: "welcome-palette",
    title: "Find anything",
    body: `${shortcutLabel("⌘K")} searches chats, agents, files and screens. Start with > for commands, @ for people, or # for chats.`,
    target: '[aria-label="Search (Command K)"]',
    cta: "Finish",
  },
];

/* ——— the first session — five steps, from empty composer to send disc ——— */

const FIRST_SESSION_STEPS: TourStep[] = [
  {
    id: "fs-composer",
    title: "Start from Home",
    body: "A session begins the way all of them do: pick the agent for the job — the router can choose for you — then write the ask the way you'd write it to a person. The composer keeps your draft if you wander off.",
    module: "home",
    target: '[aria-label="New session composer"]',
  },
  {
    id: "fs-thread",
    title: "Turns, grouped and legible",
    body: "The thread is the record: your asks, the agent's turns, tool calls folded into honest groups instead of a scroll of noise. On wide screens the conversation splits from the inspector; your other sessions wait in the chat rail.",
    module: "session",
    target: '[aria-label="Session thread"]',
  },
  {
    id: "fs-pills",
    title: "The pills tell the truth",
    body: "While an agent works, its status rides as a live pill on the turn — searching, reading, writing — no spinners pretending. The pill under the composer is the session's law: ask, auto, or read-only.",
    module: "session",
    target: '[aria-label^="Permission mode"]',
  },
  {
    id: "fs-artifacts",
    title: "Whatever it builds lands here",
    body: "Docs, charts, whole apps — the artifacts panel in the inspector collects everything the session produces, each one previewable in place. Below the widest screens the inspector rides in a drawer you open from the right edge.",
    module: "session",
    target: '[aria-label="Artifacts"]',
  },
  {
    id: "fs-send",
    title: "Enter sends. That's the law.",
    body: "Enter sends the turn — it never inserts a newline; ⇧↵ is the only way to get one, and Esc stops a streaming turn mid-sentence. When the tour closes you'll be back on Home — go start your first session.",
    module: "session",
    target:
      '[aria-label^="Send message"], [aria-label="Stop the stream"], [aria-label="Write a message first"]',
    cta: "Go start one",
  },
];

/* ——— the analytics suite — five steps, the ledger of the whole fleet ——— */

const ANALYTICS_STEPS: TourStep[] = [
  {
    id: "an-kpis",
    title: "Eight numbers, honestly kept",
    body: "The Overview leads with the KPI strip — sessions, agents, spend, latency, success, reviews, connectors, computers — each card carrying its own nine-point sparkline and a delta that tells the truth about the trailing window.",
    module: "analytics",
  },
  {
    id: "an-tabs",
    title: "Eight views, one tab bar",
    body: "Usage, cost, departments, audit, models, reliability, activity — and Charts, the newest tab: the entire chart library mounted on one wall, fed by a deterministic seedbed so it never rearranges itself between visits.",
    module: "analytics",
    target: '[aria-label="Analytics view"]',
  },
  {
    id: "an-posture",
    title: "One gauge for the fleet",
    body: "The Reliability tab folds its four signals — spend-weighted uptime, session success, incident load, repair speed — into one 0–100 posture gauge. The number moves only when the fleet does.",
    module: "analytics",
    target: '[aria-label^="Reliability posture score"]',
  },
  {
    id: "an-ledger",
    title: "Every action, on the record",
    body: "The Audit tab is the ledger: every action the fleet takes lands here, newest first, filterable by severity, actor, and window. The bell in the top bar is this ledger's pulse — this is the whole heart.",
    module: "analytics",
    target: '[aria-label="Audit ledger"]',
  },
  {
    id: "an-drill",
    title: "Every headline drills down",
    body: "Headline charts open into tables and drill lists — tokens by model, sessions by source, cost by provider. When a number looks wrong, the layer that explains it is one click below it.",
    module: "analytics",
    target: '[aria-label="Sessions by source"]',
  },
];

/* ——— the tours ——— */

export const TOURS: Tour[] = [
  {
    id: "welcome",
    name: "The welcome walk",
    steps: WELCOME_STEPS,
  },
  {
    id: "first-session",
    name: "Your first session",
    steps: FIRST_SESSION_STEPS,
  },
  {
    id: "analytics",
    name: "The analytics suite",
    steps: ANALYTICS_STEPS,
  },
];

/** Look up a tour by id — unknown ids resolve to undefined, never a crash. */
export function findTour(id: string): Tour | undefined {
  return TOURS.find((tour) => tour.id === id);
}

/* ——— the analytics tab addendum ——— */

/**
 * The analytics walk's tethered steps live on specific tabs, and TourStep
 * speaks modules, not sub-tabs. This addendum is the data's say in the
 * matter: when the launcher routes a step whose module is analytics, it
 * routes the mapped tab first, then waits for the dwell and measures. Steps
 * not listed keep whatever tab the operator left open.
 */
export const STEP_TAB_ROUTES: Partial<Record<string, AnalyticsTab>> = {
  "an-kpis": "overview",
  "an-tabs": "overview",
  "an-posture": "reliability",
  "an-ledger": "audit",
  "an-drill": "usage",
};
