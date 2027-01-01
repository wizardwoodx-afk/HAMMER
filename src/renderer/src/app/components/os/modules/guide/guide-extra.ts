"use client";

/* ============================================================================
   GUIDE — The deep-dive chapters (extra shelf)
   ----------------------------------------------------------------------------
   Eight chapters that go one level under the nine in guide-content.ts:
   the session lifecycle end to end, the permission ladder, how memory
   writes back and decays, connector OAuth and rotation, what a computer
   can actually touch, the review queue's four-eyes rule, the roadmap's
   honesty policy, and the billing line nobody crosses quietly. The shape
   mirrors GuideChapter exactly — the module appends these to the same
   tracks, and the reader never knows they were written separately.
   ========================================================================= */

import type { GuideChapter } from "@/lib/data/company/guide-content";

/* ————————————————————————————————————————————————————————
   Chapters 10–17 — the deep dives
   ———————————————————————————————————————————————————————— */

export const GUIDE_CHAPTERS_EXTRA: GuideChapter[] = [
  /* ——— Chapter 10 — the session lifecycle ————————————————— */
  {
    id: "ch-session-lifecycle",
    track: "running_work",
    number: 10,
    title: "The session lifecycle — from draft to artifact",
    outcome:
      "You can follow any piece of work from the composer draft to the artifact it leaves behind, and name every state in between.",
    steps: [
      {
        id: "st-10-1",
        title: "A draft is a promise, not a message",
        body: `Everything starts as a draft in the composer — yours on Home, or a customer's arriving in the Inbox. A draft carries its intent with it: the addressees, the source channel, and the deadline if one was promised.

The moment it sends, the draft and its routing hand off to a **new session** — the unit all work lives in. Nothing is paraphrased in the handoff, because the draft IS the first turn. Watch the Home composer once: the chip that says who takes the work is the session's owner before the session exists.`,
        targetModule: "home",
        minutes: 4,
        takeaway: "Draft → handoff → session. The draft is the first turn, not a summary of one.",
        tips: [
          "The Inbox shows the same handoff from the customer's side — a thread becomes a session with a link back.",
          "A draft you abandon never becomes a session; abandoned drafts say so in the composer's footer.",
        ],
      },
      {
        id: "st-10-2",
        title: "The turn economy — thinking, tools, bylines",
        body: `A session advances in turns, and every turn is priced honestly. The thinking block streams while the agent plans, collapses when the doing starts, and stays expandable forever after. Tool calls appear as cards — input, output, duration — never as magic.

Every agent turn carries a **byline**: who answered, on which model, at what token cost, in what wall time. When a turn needs hands, the session's computer lights up, and the same commands appear in the transcript as story and in the console as tape. Nothing runs outside the meter.`,
        targetModule: "session",
        minutes: 5,
        takeaway: "Thinking, tool calls, bylines — a turn you can audit is a turn you can trust.",
        tips: [
          "The usage meter in the session header is the sum of the bylines under it, not an estimate.",
          "The stop button keeps whatever already streamed — a stopped turn is partial work, not lost work.",
        ],
      },
      {
        id: "st-10-3",
        title: "Artifacts — what the session leaves behind",
        body: `When a session makes something, the thing it makes is an **artifact**: a file in Drive, content-addressed, versioned, stamped with the session that produced it. Previews render text artifacts as diffs against the previous version, so the artifact is a change, not just a file.

The discipline that matters: sessions write versions, humans read them, and if two artifacts claim to be the same thing, the content address arbitrates. Follow one artifact's history — the invoice Mint renders monthly is a good one — and you can reconstruct every session that touched it.`,
        targetModule: "drive",
        minutes: 4,
        takeaway: "Artifacts are content-addressed versions with receipts — the session chain is the provenance.",
        tips: [
          "Drive search matches artifact content, not just names — the body a session wrote is searchable.",
          "Binary artifacts keep their honest state; the preview says so rather than pretending.",
        ],
      },
      {
        id: "st-10-4",
        title: "Closing out — done, parked, or handed to review",
        body: `A session ends one of three ways, and only one of them is "finished." **Done** means the outcome the draft asked for exists and is inspectable. **Parked** means the session is waiting on something outside itself — a human, a grant, a clock — and the wait-state says exactly what and links to it.

**Handed to review** means the session changed something a policy protects, and the change request now carries the diff. The session can close; the work is not done until the queue says so. This is the whole honesty model in one sentence: no state pretends to be further along than it is.`,
        targetModule: "review",
        minutes: 4,
        takeaway: "Done, parked, or in review — three endings, all honest, none silent.",
        tips: [
          "The board view in Sessions lays these endings across columns — the parked lane is a to-do list for the company.",
          "A session parked more than 30 minutes releases its computer; the work survives, the sandbox does not.",
        ],
      },
    ],
  },

  /* ——— Chapter 11 — permission modes ———————————————— */
  {
    id: "ch-permissions",
    track: "running_work",
    number: 11,
    title: "Permission modes and the escalation ladder",
    outcome:
      "You know what an agent may do unasked, what pauses for a human, and how a request climbs from a grant to break-glass.",
    steps: [
      {
        id: "st-11-1",
        title: "Reads run free, writes ask",
        body: `The baseline is asymmetric on purpose: **reads run free** — file reads, web searches, connector GETs — because nothing can be mutated by looking. **Writes ask** — every mutation of something the company owns lands as a change request or waits on a grant, depending on the policy it touches.

Open Settings → Policies and read the two switches that encode this: auto-approve reads (on, always) and require approval for terminal.exec (on, always). The asymmetry is the product's handshake: agents are fast where fast is safe and patient where patient is right.`,
        targetModule: "settings",
        minutes: 5,
        takeaway: "Reads free, writes gated — the asymmetry is a policy, not a mood.",
        tips: [
          "The policy engine reloads per session — a switch you flip applies at the next session boundary.",
          "Every gate has an audit trail entry; the queue is where patience becomes visible.",
        ],
      },
      {
        id: "st-11-2",
        title: "The escalation ladder, rung by rung",
        body: `When an agent needs more than it has, the request climbs a ladder with exactly four rungs: **default** (work within its grants), **elevated** (a supervisor agent vouches, the action still lands in the queue), **human approval** (a change request with the diff and the reason), and **break-glass** (an incident, a named human, a critical audit event).

The rungs are ordered by cost to trust, not by power. An agent that escalates to break-glass for a routine deploy did not get the job done faster — it spent the most expensive coin the company has. The ladder's job is to make that spend visible before it becomes a habit.`,
        targetModule: "review",
        minutes: 5,
        takeaway: "Default → elevated → human → break-glass. Each rung costs more trust, and says so.",
        tips: [
          "Elevated approvals name the supervisor that vouched — vouching is a byline, not a rubber stamp.",
          "Break-glass checkouts auto-expire; the vault page shows the countdown, not just the log entry.",
        ],
      },
      {
        id: "st-11-3",
        title: "Budgets are permissions of a different unit",
        body: `The rate limit (60 turns an hour) and the budget ceiling ($8 a session) are the same idea in different units: runaway loops stop themselves and ask. A session that crosses either line pauses mid-turn — the transcript shows exactly where — and requests a top-up with the reason a human needs.

Exec research is exempt by routing rule, and the exemption is a policy you can read, not a quiet loophole. When Mint pauses a marketing swarm at $7.94, that is the ceiling working, not the agent failing.`,
        targetModule: "sessions",
        minutes: 4,
        takeaway: "Rate limits and ceilings are self-applied brakes — a paused session is the system succeeding.",
        tips: [
          "A paused session keeps its computer for 30 minutes — enough to approve and continue without a cold boot.",
          "Top-up approvals land in Review with the session's spend line itemized, not summarized.",
        ],
      },
      {
        id: "st-11-4",
        title: "Least privilege is the default state, not the goal",
        body: `Every agent's detail page shows the same three things side by side: its prompt, its model, and its permissions. Permissions are additive grants — an agent starts with its department's baseline and earns tools one by one, each grant recorded with who granted it and why.

Revocation is just as quiet: a tool off in the grant grid is off for every agent regardless of what its manifest says. The fleet runs least-privilege by default, which is why escalations are rare enough to be events worth reading.`,
        targetModule: "agents",
        minutes: 4,
        takeaway: "Grants are earned one by one and revoked grid-wide — least privilege is the resting state.",
        tips: [
          "The allowed-tools grid in Settings → Policies is the fleet-wide floor; agent grants sit above it.",
          "A permission change is an audit event — check the trail when a tool 'disappears' from an agent.",
        ],
      },
    ],
  },

  /* ——— Chapter 12 — memory deep dive ————————————— */
  {
    id: "ch-memory-deep",
    track: "running_work",
    number: 12,
    title: "Memory — write-backs, decay, and the conflict queue",
    outcome:
      "You can read any write-back receipt, explain a strength score, and take a conflict case from open to ruled.",
    steps: [
      {
        id: "st-12-1",
        title: "Write-backs — the five kinds of learning",
        body: `Every session that learns something writes it back, and every write-back is one of five kinds: **distill** (the session compressed what it read), **human** (a person edited the doc), **sync** (a connector brought outside truth in), **infer** (the fleet concluded something new), and **fix** (a correction of an earlier write).

The kind matters because trust is assigned by it: syncs corroborate against their source, humans carry their author, and infers start life as single-source until a second write agrees. Open the Write ledger and sort by kind — the mix tells you whether the library is learning from the world or from itself.`,
        targetModule: "memory",
        minutes: 5,
        takeaway: "Five write kinds, five trust profiles — the ledger's shape is the library's diet.",
        tips: [
          "Infer writes link the session that inferred them; follow one and read its transcript.",
          "Fix writes show the before and after side by side — corrections never overwrite history.",
        ],
      },
      {
        id: "st-12-2",
        title: "Decay without deletion",
        body: `A doc's strength is recency × reinforcement, half-life 21 days, trajectory rising / steady / fading. Nothing auto-expires — decay is decay-and-surface, not decay-and-delete — because the company's answer to a stale doc is a human decision, not amnesia.

Read the Decay panel with the offsite policy in mind: 0.34, fading, and correct, because nobody had to touch it. Then the okrs doc: 0.95, nine writes a week, the most-reinforced thing the fleet knows. Strength is not a quality score — a fading doc is not a wrong doc. It is a doc nobody needed lately, surfaced for exactly that reason.`,
        targetModule: "memory",
        minutes: 4,
        takeaway: "Strength surfaces what needs deciding; it never judges what is true.",
        tips: [
          "Fading-first is the default sort on purpose — flip it and the healthy docs crowd the view.",
          "The health strip is half freshness, a quarter trust, a quarter conflict load.",
        ],
      },
      {
        id: "st-12-3",
        title: "The conflict queue — the library's courtroom",
        body: `When two writes claim opposite things about the same field, both land in a **conflict case** with their evidence attached and the stakes named. The queue does not auto-resolve on recency or volume — a case closes one of two ways: a human rules, or an adjudicated write supersedes.

Read one open case slowly, the way you would read a contract: both claims, both sources, the field they disagree about, and what breaks if each side is right. The six cases that sit open are open on purpose — they are waiting for rulings that matter, and pretending to resolve them would be the only dishonest thing the library could do.`,
        targetModule: "memory",
        minutes: 6,
        takeaway: "Conflicts close by ruling or supersede — never by forgetting, never by volume.",
        tips: [
          "Parked cases say why — usually 'the shadow score runs one more cycle.'",
          "A contradicted write in the ledger links its case; the red trail is the queue's front door.",
        ],
      },
      {
        id: "st-12-4",
        title: "Trust is a verdict, not a feeling",
        body: `Every write earns one of four verdicts: **verified** (a system of record backs it), **corroborated** (two independent sources agree), **single source** (nothing backs it, nothing contradicts it), or **contradicted** (a case is open). The verdict travels with the claim — into the graph, into search, into the brief.

This is why the trust mix bar at the top of the ledger matters more than any write count: a library with 500 single-source writes is a rumor mill with receipts. Watch the mix move when a connector syncs — corroborated should jump, because outside truth walked in.`,
        targetModule: "memory",
        minutes: 4,
        takeaway: "Verified, corroborated, single, contradicted — the verdict is the claim's passport.",
        tips: [
          "The morning brief cites verdicts inline — 'corroborated' after a number means it earned the word.",
          "Human writes get verdicts too; being a person is a source, not an exemption.",
        ],
      },
    ],
  },

  /* ——— Chapter 13 — connectors deep dive ————————— */
  {
    id: "ch-connectors-oauth",
    track: "running_work",
    number: 13,
    title: "Connectors — OAuth, scopes, and rotation",
    outcome:
      "You can read a connector's grant like a contract, know why scopes are tiny, and watch a rotation ride the queue.",
    steps: [
      {
        id: "st-13-1",
        title: "A connector is a grant with a health check",
        body: `A connector is the company's standing permission to reach an outside system: the auth mode (OAuth2, API key, or gateway), the scopes actually granted, the rate the provider tolerates, and the health check that proves it still works. The card on the Connectors page shows all four at a glance.

Open the Stripe connector and read the scopes: they are deliberately tiny — read payments, write refunds, nothing about payouts. A scope you do not grant is an incident that cannot happen, which is the cheapest security there is.`,
        targetModule: "connectors",
        minutes: 5,
        takeaway: "Auth, scopes, rate, health — a connector card is a contract rendered as UI.",
        tips: [
          "Degraded connectors show the failing check and the last good probe — no mystery outages.",
          "The egress policy pins which regions a connector may talk to; a blocked call says which rule blocked it.",
        ],
      },
      {
        id: "st-13-2",
        title: "Rotation is a change request, not a chore",
        body: `Every credential rotates on a schedule — 90 days for provider keys, 30 for tokens that carry writes — and rotation rides the same review queue as everything else. The CR shows old and new key fingerprints, the verify step's 200, and the retire step with its one-hour delay so in-flight calls land first.

When the ci-config near-miss paged at 2 a.m., the log showed the whole story: a real key in a config, the critical event, the rotation CR opened and merged in eleven minutes. Rotation is boring exactly until it is the only thing that saved the quarter.`,
        targetModule: "review",
        minutes: 4,
        takeaway: "Rotate on schedule, verify before trust, retire with a delay — all visible in one CR.",
        tips: [
          "The vault page shows each secret's age in days; amber means a rotation CR should already exist.",
          "A failed rotation auto-opens a critical event — the fleet does not quietly retry for a week.",
        ],
      },
      {
        id: "st-13-3",
        title: "Scopes shrink, and that is a decision",
        body: `The scope list a connector runs with is shorter than the provider's menu, on purpose, and the difference is a decision someone made — visible in the audit trail when the connector was provisioned. When a session needs a scope the connector lacks, the request escalates rather than improvising.

That escalation is healthy friction: it lands in the inbox with the session, the reason, and a one-click grant path through Settings. Most requests are granted; the point is that each grant is a choice with a byline, not a silent capability creep.`,
        targetModule: "inbox",
        minutes: 4,
        takeaway: "Narrow scopes plus visible escalation beats generous scopes plus quiet drift.",
        tips: [
          "The connectors-api spec in Drive's Product/specs folder is the canonical scope menu.",
          "Grant paths through Settings are audit events — even the one-click ones.",
        ],
      },
    ],
  },

  /* ——— Chapter 14 — computers deep dive ————————— */
  {
    id: "ch-computers-sandbox",
    track: "running_work",
    number: 14,
    title: "Computers — sandboxes and what they can touch",
    outcome:
      "You can read a computer's reach — files, network, tools — and know when it sleeps and why it releases.",
    steps: [
      {
        id: "st-14-1",
        title: "The sandbox contract",
        body: `A computer is a sandbox with a contract: the tools it boots with, the filesystem slice it sees, and the network policy its calls must satisfy. The contract comes from the template it booted — check a machine card for exact versions — and nothing outside the contract exists, including by accident.

Watch a session with hands work once and notice the symmetry: the transcript is the story, the console is the tape, and both come from the same event stream. If the console shows a command the transcript does not, that is a bug; file it from What's new like anything else.`,
        targetModule: "computer",
        minutes: 5,
        takeaway: "Template in, contract out — a computer can touch exactly what its card says.",
        tips: [
          "The ports panel shows what the sandbox listens on; an open port is on the card or it is an incident.",
          "Processes render live with their owners; zombies get reaped and logged, not hidden.",
        ],
      },
      {
        id: "st-14-2",
        title: "The filesystem is a slice, not the drive",
        body: `Each computer sees a workspace mount — its own scratch plus the company folders its grants allow — and writes there are versioned like everything else. The Drive module renders those versions with the session that made each, so a computer's files are never orphaned.

The rule worth internalizing: the fleet is append-only from the computer's side. A session that writes the same path twice creates two versions, and the content address arbitrates which is real. Nothing on a computer is a surprise to Drive, and nothing in Drive is writable by a computer that lacks the grant.`,
        targetModule: "drive",
        minutes: 4,
        takeaway: "Workspace mounts are versioned writes, not a shared folder with feelings.",
        tips: [
          "Restore drills run quarterly — the restore-drill doc in Operations is the receipt.",
          "Backup policy pins the snapshots cadence; snapshots live inside the same 50 GB quota as everything else.",
        ],
      },
      {
        id: "st-14-3",
        title: "Sleep, release, and the idle math",
        body: `A session asleep for 30 minutes releases its computer — the fleet is not a parking lot. The idle threshold is a policy knob (idleSleepMin, currently 15 on the swarm pool), and the money it saves is real: the tuning that took it from 20 to 15 is worth about $310 a quarter in the budget's own handwriting.

The machine returns to the pool clean: scratch wiped, versions kept, the audit trail keeping every command it ran. A released computer is not a lost one — it is capacity the next session can use, and the pool page shows the recycle rate as a number you can be proud of.`,
        targetModule: "computer",
        minutes: 4,
        takeaway: "Idle sandboxes go back to the pool — clean, versioned, and fully receipted.",
        tips: [
          "The pool card shows recycle rate next to wake latency; both matter, neither lies.",
          "A waking computer shows 'waking' rather than a spinner pretending — wait-states are honest here too.",
        ],
      },
    ],
  },

  /* ——— Chapter 15 — the review queue ————————————— */
  {
    id: "ch-review-queue",
    track: "running_work",
    number: 15,
    title: "The review queue — four eyes, no exceptions",
    outcome:
      "You can read a CR like an approver, follow its checks and eval evidence, and explain why nothing self-merges.",
    steps: [
      {
        id: "st-15-1",
        title: "What lands in the queue, and why",
        body: `The queue is where the company's protected surfaces meet change: merges to main, policy edits, permission grants, key rotations, and any write an escalation rung routed to a human. If a change did not need a human, it never queued; if it queued, the diff is the first thing you see.

The queue is honest about its own health: median time to first review, oldest open item, and the split by kind. The number to watch is not queue depth — it is the oldest item, because age is where trust goes to die.`,
        targetModule: "review",
        minutes: 5,
        takeaway: "The queue holds changes to protected surfaces — depth is noise, age is the signal.",
        tips: [
          "Filters mirror the escalation kinds — rotate through them once to learn the mix.",
          "A CR parked with changes_requested shows the reviewer's reason; nothing un-parks without a human.",
        ],
      },
      {
        id: "st-15-2",
        title: "Reading a CR like an approver",
        body: `A change request is three arguments stapled together: the **diff** (what actually changes, line by line), the **checks** (tests, lint, the eval suite's verdict), and the **evidence** (the session or doc that justifies the change). An approver reads all three, and the UI refuses to summarize the diff into vibes.

The eval evidence is the part reviewers skim and should not: it is the before/after on real work, scored. When the connectors v2 launch CR landed, its eval table — 41 fixtures, three regressions caught and fixed pre-merge — was the reason approval took nine minutes instead of a day.`,
        targetModule: "review",
        minutes: 6,
        takeaway: "Diff, checks, evidence — approve what you read, never what you assume.",
        tips: [
          "j/k walks the queue; Enter opens; comments thread per file, not per CR.",
          "The author's avatar links their session — provenance is one click, not a search.",
        ],
      },
      {
        id: "st-15-3",
        title: "No agent merges its own change request",
        body: `The four-eyes rule is absolute: no agent merges its own CR, and an approver-class human clicks merge or it does not happen. Supervisor agents may vouch, but a vouch is a byline on the CR, not a merge. Break-glass exists for incidents and writes a critical audit event with the operator's name on it.

The rule sounds expensive until you price the alternative. The one time the fleet tried self-merge on a low-risk path, the eval regression it shipped cost a weekend; the policy closed the path the same week, and the audit trail still shows the decision with its reasoning attached.`,
        targetModule: "review",
        minutes: 4,
        takeaway: "Four eyes, no exceptions — vouches are bylines, and break-glass has a name on it.",
        tips: [
          "Approvals show who, when, and their reason line — a bare 'approved' is a review smell.",
          "The audit trail cross-links every merge; a CR id resolves in the trail's search.",
        ],
      },
    ],
  },

  /* ——— Chapter 16 — roadmaps and honesty ————————— */
  {
    id: "ch-roadmap-honesty",
    track: "administration",
    number: 16,
    title: "Roadmaps and the honesty policy",
    outcome:
      "You can read the roadmap the way the board does — and you know why at-risk initiatives stay at-risk until the evidence changes.",
    steps: [
      {
        id: "st-16-1",
        title: "The board shows status, not hope",
        body: `The roadmap board renders initiatives in lanes by status — on track, at risk, parked, shipped — and the status is derived from linked goals and their check-in evidence, not entered by hand to make a deck look better. An initiative whose verifier evidence is stale turns at-risk on its own.

The honesty policy underneath is one sentence long: **at-risk initiatives stay at-risk until the evidence changes.** No status flips because a meeting wanted it to. When the marketplace initiative slipped two weeks, the card said so for two weeks — and the board read the reason in the check-in, not in a rewrite.`,
        targetModule: "goals",
        minutes: 5,
        takeaway: "Status derives from evidence; the board cannot be talked out of the truth.",
        tips: [
          "Initiative cards link their goals; a goal's check-in trail is the status's source code.",
          "Shipped cards keep their ship date and the CR that shipped them — receipts on the board itself.",
        ],
      },
      {
        id: "st-16-2",
        title: "Check-ins feed the board",
        body: `Every goal writes a check-in on its cadence — what moved, the evidence, what is blocked, what changed, when next — and the roadmap reads those posts the way a compiler reads source: if the definition of done is unverifiable, the initiative cannot ship, no matter what the lane wants.

Read two check-ins back to back on a linked goal and notice what they never contain: adjectives without units. 'Strong momentum' is not a check-in; 'conversion 0.9% → 1.4%, n=1,204' is. The on-time percentage on the goals page is the ritual's health number, and it is published honestly, including the bad weeks.`,
        targetModule: "goals",
        minutes: 5,
        takeaway: "Check-ins are the board's input language — units or it did not happen.",
        tips: [
          "Missed check-ins surface in the morning brief; the fleet notices before the board meeting does.",
          "Definition of done is verified by a verifier session, not self-attested — progress 1.0 means confirmed.",
        ],
      },
      {
        id: "st-16-3",
        title: "The quarterly re-plan, in the open",
        body: `Once a quarter the roadmap is re-planned in the open: initiatives proposed with a problem statement and a kill criterion, argued in review threads, and admitted by the same four-eyes rule as code. Anything that cannot name what would make it stop does not start.

The re-plan is where the honesty policy pays rent. Two initiatives were parked last quarter with their reasoning attached, and both parked cards link the evidence that parked them. A roadmap that never parks anything is not confident — it is unread.`,
        targetModule: "review",
        minutes: 4,
        takeaway: "Re-plans ride the queue like everything else — proposed, argued, admitted, or parked.",
        tips: [
          "Parked initiatives keep their lane, their evidence, and their kill criterion — reviving is a CR, not a vibe.",
          "The roadmap folder in Drive holds the proposal docs; the board holds the decisions.",
        ],
      },
    ],
  },

  /* ——— Chapter 17 — billing ——————————————————————— */
  {
    id: "ch-billing-line",
    track: "administration",
    number: 17,
    title: "Billing — budgets, forecasts, and the over-line call",
    outcome:
      "You can read the budget as a policy, the forecast as a number with error bars, and know exactly what happens over the line.",
    steps: [
      {
        id: "st-17-1",
        title: "The budget is a policy the fleet enforces",
        body: `The budget is not a spreadsheet people are asked to respect — it is the spend policy the fleet runs under: model ceilings per session, computer hours declared up front by swarms, and the card rules that route purchases to the queue. The budget's lines and the policy's switches are the same facts in two renderings.

Read the Q3 budget doc next to Settings → Policies once and the symmetry clicks: every watch item in the budget has a switch, and every switch has a line item. When computers paced 4% over, the fix was a policy knob (idleSleepMin 20 → 15), not a memo.`,
        targetModule: "settings",
        minutes: 5,
        takeaway: "Budget lines and policy switches are one truth rendered twice.",
        tips: [
          "The spend policy caps same-day escalations: vendor invoice 20% over PO goes to a human, always.",
          "Subscriptions over $500/mo need a named owner and a kill date or they do not renew.",
        ],
      },
      {
        id: "st-17-2",
        title: "Forecasts carry their error bars",
        body: `The forecast page shows spend as a range with its error bars and the assumptions that widen or tighten it — model mix, swarm hours, seat growth — not a single confident line. The runway model in Drive is the same honesty in csv form: months E-suffixed, assumptions footnoted, nothing smoothed.

The discipline: marketing underspend is timing, not savings, and the forecast refuses to re-forecast it away. A forecast that moves to flatter the reader is a forecast that will be wrong in the expensive direction.`,
        targetModule: "analytics",
        minutes: 4,
        takeaway: "Ranges with assumptions beat lines with confidence.",
        tips: [
          "The forecast's model-mix assumption links the routing policy that implements it.",
          "Currency exposure over $10k escalates same-day — Hedge owns that line, by name.",
        ],
      },
      {
        id: "st-17-3",
        title: "The over-line call",
        body: `When a month is going to cross its line, the call is made in week two, not week four — by the member who owns the line, in the open, with the options: cut the discretionary spend, move budget from a cold line, or raise the line and say why. All three are legitimate. Silently absorbing the overage is not.

The over-line call lands as a CR when it changes a policy, and as a memory write when it changes a plan, and both carry their reasoning. The billing module shows the envelope against actuals with the pace factor; when pace crosses 1.0 the amber is a signal to make the call, and the call's home is the over-line review, held before the line is crossed.`,
        targetModule: "review",
        minutes: 5,
        takeaway: "Over-line calls happen in week two, in the open, with three honest options.",
        tips: [
          "Pace is the early number; the amber means decide, not panic.",
          "Every historical over-line call is readable in the audit trail — including the ones that raised the line.",
        ],
      },
      {
        id: "st-17-4",
        title: "Invoices are artifacts with receipts",
        body: `Provider invoices land in Drive monthly as PDFs with line items extracted, and the csv copies in Finance are the same data, machine-readable. Tally reconciles each against the ledger entries the fleet wrote, and a mismatch over 2% opens a review before the invoice is due.

The billing module renders the plan against seats and the shared quota (one 50 GB envelope for every agent and computer), and the numbers agree with the invoice PDFs because they come from the same ledger. Billing you cannot reconcile is a vendor problem; billing you never see is a you problem.`,
        targetModule: "drive",
        minutes: 4,
        takeaway: "Invoices reconcile against the fleet's own ledger — same data, two renderings, no gaps.",
        tips: [
          "The invoices folder in Finance keeps every month; names are stable, diffs are readable.",
          "Seat sweeps run quarterly — unused seats die before they cost a quarter.",
        ],
      },
    ],
  },
];
