# Work Intelligence

Work mode is the **`work` engine** - display name **Work Space** - one of the two
engines shipped as data in `src/shared/engines/` (the other is `personal`,
Personal Space). An engine is a declarative profile: tool packs, runtime
capabilities, approval posture, model policy, limits, logging and a data
boundary. A Coworker is bound to one engine at creation and never changes
afterwards (`assertEngineUnchanged` in `src/main/engines/policy.ts`). The
engine model itself is documented in `docs/ENGINES.md`; this document is about
what the Work engine is for and what it actually allows.

Every value below is read from `src/shared/engines/work.ts` as it is on disk.
Where a rule is enforced, the enforcing file is named. Where a value is only
declared and no consumer exists, the document says so instead of implying
enforcement.

## What Work mode is

Work mode points the product at an organization rather than a person's life: a
business, a profession, a team, an institution. The Coworker is expected to
produce artifacts that survive outside the conversation - documents,
spreadsheets, briefs, code, decisions - and to act through the same approval
machinery as any other agent.

The engine's shipped tagline (`work.ts`):

> Work Space for work & operations: projects, code, team workflows, CRM,
> approvals, and multi-agent execution.

Its tone fragment asks for concise, operational answers that cite sources,
state uncertainty plainly, and draft outward actions for approval. The old
`cowork` task mode is a compatibility spelling for `work` (`chat` maps to
`personal`); reads resolve `engineId` first.

## Two context profiles

Work Coworkers are used from two quite different seats. These are **context
profiles, not selectable modes**: nothing in the engine schema, the settings,
or the toolbelt switches between them, and both run on the same `work` engine
with the same packs and the same storage layout. What differs is what a person
grants, enables and asks for per Coworker.

- **Business Operator** - the person owns or runs the organization. They need
  cross-functional coverage (finance, hiring, customers, operations), decision
  support, briefings, and drafts that can go out under their name. Their Work
  Coworker is usually granted broad folders, several packs, and team
  orchestration.
- **Professional Coworker** - the person works inside an organization for a
  role or team. They need depth on assigned work - a codebase, a document set,
  a research question, a client file - and their output is often prepared for
  someone else's approval. Their Coworker is usually scoped to narrower
  folders and a smaller set of packs.

The closest product expression of the operator shape is the ready-made company
(`src/main/services/companyCharter.ts`, `companyRoster.ts`,
`companyBootstrap.ts`): a charter, a thirteen-department atlas and a roster
instantiated onto the teammate and goal registries. It is separate from the
engine - a Work Coworker does not require it - and it is not a mode either.

## Eight business functions

A Work Coworker's tasks tend to fall into eight functions. This is a way to
describe the work, not a switch: **no engine setting, tool pack, or schema
field names these functions**, and a Coworker does all of them with the same
toolbelt when its packs and folders allow it.

| Function | What the Coworker does | Concrete examples |
| --- | --- | --- |
| **Discover** | Find out what is true or worth doing. | Market and competitor scans, codebase audits, customer-interview synthesis, reading a contract for the clauses that matter. |
| **Decide** | Turn findings into a recommendation. | Options memos with trade-offs, pricing analysis, go/no-go briefs, a decision record with owners and reversal cost. |
| **Build** | Make the artifact. | Code and tests, specs, spreadsheets, decks, SOPs, data cleanup, prototype pages. |
| **Market** | Explain the product to the people who need it. | Positioning drafts, campaign briefs, landing-page copy, content outlines, brand-voice checks. |
| **Sell** | Move a buyer from interest to agreement. | CRM record work, discovery-call notes, proposal and quote drafts, pipeline reviews, objection libraries. |
| **Operate** | Keep the day-to-day running. | Support triage, incident notes, process documentation, weekly ops reviews, vendor comparisons. |
| **Organize** | Keep the company coherent. | Meeting notes and action items, backlog grooming, knowledge-base cleanup, onboarding packs, calendar and reminder work. |
| **Scale** | Grow the system, not just the output. | Hiring plans, role scorecards, automation ideas, KPI dashboards, budget models, delegation to subagents. |

## Tool packs

From `work.ts` (`toolPacks`). `core` is pinned on; the rest can be switched off
per Coworker except where noted.

| Pack | Work | Notes |
| --- | --- | --- |
| `core` | on (pinned) | File tools inside the boundary, plan tools, `ask_user`, teammate tools. |
| `documents` | on | Reading and writing document formats. |
| `data` | on | Structured data and spreadsheet work. |
| `research` | on | Web search and fetch (`web_search`, `web_fetch`). |
| `briefing` | on | Briefing-oriented tools. |
| `calendar` | on | Scheduling and reminders (`schedule_reminder`). |
| `email_work` | on, `mode: 'draft_only'` | Work email/CRM integration tools (`erpnext_*`, `promey_*`). See the note below. |
| `notes` | on | Note-taking tools. |
| `reminders` | on | Reminder tools. |
| `browser` | on | Browser automation (`browser_*`, `stage_*`). |
| `terminal` | on | Shell tools (`run_command`, `run_checks`). Enabled, but the person may switch the pack off. |
| `messaging` | **off** | Reaching other people is not part of the Work belt. |
| `photos` | **off** | - |
| `travel_search` | **off** | - |

The `email_work` mode is declared as `draft_only`, and the permission check
reports it as `packMode` (`src/main/engines/policy.ts`). A search of `src/`
finds no gate that consumes `packMode` to block a send, so "drafts only" is
**unverified as an enforced block**; what is enforced is pack membership and
the action class of each tool (an outbound-shaped tool such as
`erpnext_submit_doc` is `stageable`, so it falls under the always-ask posture
below).

Tool availability is one computation:

```
effectiveTools = tool registry ∩ engine allowed packs ∩ coworker enabled list
```

(`effectiveTools()` in `src/main/engines/effective-tools.ts`), then the
runtime-capability gate (`gateToolsForEngine` in `modeGate.ts`) which also
re-checks inside `execute`, so a model naming a forbidden tool is refused, not
just hidden.

## Model policy

From `work.ts` (`modelPolicy`):

- **No free tier** - `allowFreeTierModels: false`. The `personal` engine allows
  free-tier models; Work refuses them when the model facts mark the model as
  free tier.
- **Explicit model choice** - `requireExplicitModelChoice: true`. A Coworker
  with no model chosen cannot run.
- **Data-leaves-device indicator** - `showDataLeavesDeviceIndicator: true`.
  The check answers whether the chosen model sends work off this machine
  (`dataLeavesDevice` returns true only when the model facts say it is a cloud
  endpoint); it is an indicator, not a block.

These are enforced by `checkModelChoice` / `dataLeavesDevice` in
`src/main/engines/policy.ts`, called from the `ENGINE_IPC.checkModel` handler
(`src/main/engines/ipc.ts`). That handler is the check surface the renderer
uses before saving a model choice; the free-tier refusal depends on the caller
supplying the model's facts.

Nothing here is a statement about how a model was produced; the policy only
governs which models may be chosen and what the person is told about them.

## Approvals

From `work.ts` (`approvals`), mapped per tool action class in
`approvalPolicyForAction` (`src/main/engines/policy.ts`):

| Action class | Meaning | Work posture |
| --- | --- | --- |
| `read` | Reads only. | `auto` - runs. |
| `local_reversible` | Local change that can be undone. | `auto_notify` - runs, tells you. |
| `stageable` | Outward action that can be held. | `always_ask`. |
| `irreversible` | Cannot be undone. | `always_ask`, and **no "allow always"**. |

`outboundOrIrreversible: 'always_ask'` and
`allowAlwaysForIrreversible: false`. A tool with no action-class entry is
treated as `irreversible` on purpose (`src/main/engines/toolPacks.ts`), so an
unknown tool gets the loudest posture. "Allow always" stays possible for the
readable/reversible classes; Work only refuses it for irreversible actions.

Outbound actions are additionally governed by the app-wide layers described in
`docs/ENGINES.md` (permission rules, the approval broker, the egress proxy);
the engine's table is one input, not the whole gate.

## Limits

From `work.ts` (`limits`):

- `maxStepsPerTask: 200`
- `maxSpendPerTaskUsd: 100` - USD 100 per Work task.

Both are consumed. `costGuardLimitsForEngine`
(`src/main/services/agentSystems.ts`) derives the per-run CostGuard from the
engine: the step ceiling is the stricter of the 512-step absolute backstop and
the engine's declared `maxStepsPerTask` (an engine can lower 512, never raise
it), so Work runs with 200; the declared spend becomes the guard's cost limit
(USD 100). The same declared spend seeds the spend ledger through
`budgetIncidents.evaluateEngine` → `WakeQueue.ensureBudget`: an operator raise
already recorded in the ledger wins over the engine default, and the ledger's
80% warning / 100% hard stop applies.

## Data boundary and memory

From `work.ts` (`dataBoundary`):

- `defaultRoots: []` and `rootsRequireExplicitGrant: true` - no folder is
  readable until a person grants it.
- `memoryStore: 'per_coworker'` - memory belongs to the Coworker, not shared
  across the Work engine.
- `credentialNamespace: 'work'` - credentials resolve as
  `work:<coworker>:<name>` (`credentialKey`), and values live only in the
  Credential Proxy's memory.
- `crossEngineAccess: 'deny'` - a folder granted to a Personal Coworker is
  refused even if a Work Coworker lists it.

Each Coworker owns `<root>/coworkers/<coworkerId>/{workspace,memory,logs,outbox}`
plus granted folders. `CoworkerBoundary.access()` (`src/main/engines/boundary.ts`)
checks every path lexically, canonically (realpath, so a junction cannot
re-point it), and cross-engine. `copyTo(source, target)` is the only explicit
copy, validated at both ends.

Runtime capabilities (`runtime` in `work.ts`) are all on for Work: `workspace`,
`shell`, `browser`, `artifacts`, `coding`, `handsOff`. The terminal and browser
packs are enabled and their capabilities granted; their individual actions are
still bound by the action classes above.

Settings that belong to personal expression are hidden *and refused* for Work:
`chatColor`, `voice`, `spokenReplies` (and `accentHue`, which the guard maps
under the colour family). `assertSettingsWriteAllowed`
(`src/main/engines/settingsGuard.ts`) runs before the patch is stored, so a raw
IPC call cannot set them either.

## Logging

From `work.ts` (`logging`): `level: 'full'`, `format: 'jsonl'`,
`retentionDays: 365`.

The Work engine therefore asks for the fullest log and a one-year retention.
The durable records that exist today are the task step timeline, the
governance audit ledger, the Flight Recorder timeline, the step journal and the
harness receipt chain (see `docs/ENGINES.md` and `AGENTS.md`). A search of
`src/` finds no consumer that enforces the engine's `logging` block or its
365-day retention, so the retention policy is **declared, not verified as
enforced**.

## Cross-engine contact: the Busy/Free bridge

The only automatic contact between Work and Personal is the availability
bridge: anonymous busy blocks (start, end, status - never titles or notes)
projected between the spaces. `BusyFreeBridge` lives in
`src/main/agent/os/dualCluster.ts`; the persisted `busy_blocks` table sits
behind `publishBusyBlock` / `queryAnonymousAvailability` in
`src/main/agent/os/modeController.ts`. Anything else crosses only through the
explicit `copyTo` copy, or by a person deliberately moving data.

This bridge is what makes "Busy/Free" a boolean question: is the person
available, without revealing what they are doing in the other space.

## Team orchestration

From `work.ts` (`orchestration`): `mode: 'team'`, `teamAllowed: true`. The
`personal` engine is `single` with `teamAllowed: false`. Work is the engine
that may run multi-agent work - subagents, teammate plans, company heartbeats.

A helper exists (`engineOrchestration` in `src/shared/engines/index.ts`), but a
search of `src/` finds no consumer that gates spawning on it, so `teamAllowed`
is **declared engine data and unverified as a runtime gate**. The multi-agent
machinery itself is real and documented elsewhere: the subagent switchboard,
the cowork orchestrator, and the company control plane
(`docs/company-model.md`).

## What is enforced today

| Rule | Declared in `work.ts` | Consumed / enforced by |
| --- | --- | --- |
| Tool availability | `toolPacks` | `effectiveTools()`, `engineToolsReport`, `gateToolsForEngine` |
| Approval posture | `approvals` | `approvalPolicyForAction` (`src/main/engines/policy.ts`) |
| Hidden settings | `ui.hiddenSettings` | `assertSettingsWriteAllowed` → `checkSettingsPatch` |
| Model policy | `modelPolicy` | `checkModelChoice` / `dataLeavesDevice` via `ENGINE_IPC.checkModel` |
| Folder and credential boundary | `dataBoundary` | `CoworkerBoundary`, `engineWorkspaceRoots`, `credentialKey` |
| Limits | `limits` | `costGuardLimitsForEngine` (`agentSystems.ts`), `budgetIncidents.evaluateEngine` → `WakeQueue.ensureBudget` |
| Orchestration | `orchestration` | Declared only; helper exported, no gate found |
| Logging and retention | `logging` | Declared only; no consumer found |

## Not in this slice

- No separate "business" or "professional" engine, mode or setting: both
  context profiles run on `work`.
- The eight business functions are descriptive; nothing routes or scores work
  by them.
- `email_work`'s `draft_only` mode is reported, but no send-blocking gate was
  found.
- The 365-day log retention is declared but not verified as enforced.
