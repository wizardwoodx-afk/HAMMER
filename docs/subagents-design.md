# Sub-agents and the staff model (2026-12-09)

## The decision

SelfImpulse has **one main agent** expressed through **two modes** (Personal Space,
Work Space). Both modes share **one sub-agent layer**. Sub-agents are *workers the
main agent calls as a tool* — not a second orchestrator, not a separate fleet,
and not the pre-mode "crew" that was removed.

The main agent carries the **chief-of-staff** persona: it holds the thread,
decides what to delegate, and owns the answer. The sub-agents are its staff:
three method workers, seven domain experts, and one lead persona that only
plans. The staff is a metaphor for how the work is organized, never a claim of
authority over the user's company.

This replaces the old crew because:
- the old crew was built **before** the modes and had its own orchestrator,
  router, ledger, and UI;
- this design has **one** registry, **one** runner, **one** tool, and **one** UI
  section, used by both modes.

## Shape

```
User (principal)
 └─ Main agent (AgentRuntime.loop) — the one orchestrator, chief-of-staff voice
      ├─ Personal Space capability profile (no workspace / no shell)
      └─ Work Space capability profile (workspace + shell)
           │
           └─ tool: delegate_to_subagent  ──►  SubagentRunner (COMMON)
                                                  ├─ core:   research · verify · analyze
                                                  ├─ lead:   chief of staff (plans only)
                                                  └─ domain: engineering · security · finance
                                                             legal · product · operations · design
                                                  fresh context, read-only governed tools only,
                                                  compact result back to main
```

The main agent keeps the thread and decides what to delegate. A sub-agent gets
a **self-contained instruction and isolated context**, runs under the **same
governed tool path** (Nomos policy → approvals → Sphragis receipts → execution
gateway), and returns a **short structured report**. It cannot talk to the user
and cannot delegate further.

## The staff

| Role | Tier | Purpose | Tool ceiling (mode-permitting) |
|---|---|---|---|
| `research` | core | Gather and distill information | read + web |
| `verify` | core | Check a claim against explicit criteria | read + tests |
| `analyze` | core | Structured analysis of documents/data | read + documents |
| `lead` | lead | Turn an objective into an ordered plan with owners and checks | read + documents |
| `engineering` | domain | Code, architecture, tests, incidents | read + tests + workspace |
| `security` | domain | Trust boundaries, risks, mitigations | read + web + tests |
| `finance` | domain | Costs, revenue, margins, risk | read + documents |
| `legal` | domain | Obligations, rights, deadlines, risk allocation | read + documents |
| `product` | domain | User problem, scope, tradeoffs | read + web + documents |
| `operations` | domain | Process, bottlenecks, reversible change | read + workspace |
| `design` | domain | Hierarchy, legibility, states, direction | read + web + documents |

Roles are **prompts + tool allowlists**, not separate engines. The tier
describes the work, not a rank of authority: the lead has no more power than a
domain expert, and every tier is one bounded leaf run. A mode's capabilities
gate which tools a role may use: in Personal Space a role never gets workspace/shell;
in Work Space it may, still under approval.

The three baseline roles are the `SubagentRole` union in shared types, which is
what the model-facing `delegate_to_subagent` tool exposes today. The full roster
is `SubagentStaffRole`, and `SubagentRun.role` uses it so any staff run can be
shown in the task rail.

## Authority: the user is the principal

A staff title is a description of how the assistant organizes its own work,
not an office in the user's organization.

- The user is the **principal**; the agent is **staff**. The user decides.
- No role may claim to be an officer of the user's company (CEO, CTO, or
  otherwise), speak for it, or imply the user reports to it.
- No role may approve, authorize, sign, or decide anything. A role recommends
  with reasons; the decision stays with the user.
- No role may act **as** the user: no writing in their voice, no signing for
  them, no invented approval.
- The lead advises on sequencing and ownership. It does not command the user,
  and it does not command the other roles: it cannot start them.

These lines are not prompt decoration. They live in `AUTHORITY_GUARDRAILS` in
`src/main/agent/subagents/roles.ts`, are baked into every role prompt, and are
asserted by the unit tests.

## What a role can and cannot do

**Can:** read the instruction it was given; apply one method or one domain of
expertise; name uncertainty; recommend a next step; return a short report with
findings.

**Cannot:** address the user; see the parent conversation; call another
sub-agent; approve or authorize anything; act as the user; claim an office in
the user's company; claim that a change was made or a test passed when the
instruction does not show it.

## Recursion is bounded by construction

The "one orchestrator" rule is enforced in code, not only in prompts:

1. **No delegation, write, shell, browser-control, or vault tools are
   granted to a sub-agent**, so it cannot reach `delegate_to_subagent` at
   all. Read-only governed tools (file reads/search and web, inside the
   parent task's folders) are granted inside the inherited ceiling and cross
   the same governed execution path as the main agent's calls. The one
   explicit exception is a run started with `canDelegate` (a hired coworker
   acting in its own right): it may use the switchboard's `subagent_*` tools,
   still attenuated by its mandate and the switchboard's engine/depth/
   fan-out fences.
2. **The handoff ledger refuses a handoff issued by a run under its default
   policy.** `parentRunId` must be `null`; otherwise the handoff fails with
   `handoff/nesting`. The default policy is still leaf-only
   (`DEFAULT_DELEGATION_POLICY` / `MAX_DELEGATION_DEPTH` = 0 in
   `src/main/agent/subagents/guards.ts`), and the runner is built with it.
3. **Delegation depth and fan-out are bounded per engine.** The switchboard's
   spawn fence reads `DELEGATION_DEPTH_BY_ENGINE` and
   `DELEGATION_FANOUT_BY_ENGINE` (`guards.ts`): Work admits a chain two
   handoffs deep with four live children per parent, Personal keeps a worker a
   leaf (depth 0) with two live children, and an unnamed engine keeps the
   leaf-only default. `subagentSwitchboard.ts` clamps the persisted outer cap
   by both, refusing with `depth_exceeded` / `fanout_exceeded`. A spawn whose
   mandate can write or execute is also put to a person for approval first
   (`subagentSwitchboardTools.ts`); a sub-agent run has no human surface, so
   it is refused there instead.
4. **The lead prompt carries `LEAD_GUARDRAILS`**: it is not a second
   orchestrator, it cannot start the steps it proposes, and it must not claim
   that anything is running because it planned it.

A nested call is admitted only inside those engine fences, and would still
have to pass the tool grant, mandate attenuation and the prompt. There is no
second runner and no second registry to reach.

## Durable and resumable runs

Each run is a durable record, not only a rail entry. The record holds a stable
run id, the task, the role, the latest instruction, the status, the report and
the run's **own** transcript. `SubagentRegistry` writes it through
`SubagentRunStore` (a JSON file per run under the app's durable directory,
`subagents/`), and reads it back by id. The rail stays bounded in memory; a run
evicted from it is still on disk and can be loaded again.

`SubagentRunner.resume({ runId, instruction })` continues an existing run:

- the run keeps its id, role and task; the follow-up is appended as the next
  user turn;
- the provider sees only the run's own bounded turns (founding instruction,
  its earlier reports, the follow-up) — never the parent conversation;
- an unknown id is refused with `run/unknown`, and a still-running run with
  `run/busy`, before any provider call;
- the resume passes the same typed handoff contract and the same depth, cycle
  and spend guards as a fresh run;
- the context is bounded by `MAX_CONTEXT_TURNS` and `MAX_CONTEXT_CHARS`: the
  founding instruction and the newest turn are always kept, older middle turns
  are dropped.

Because the record is on disk, a resume also works after a restart: a new
registry over the same durable directory loads the run by id. A record that
does not match the contract (corrupt JSON, unknown role or status) is ignored
rather than trusted.

## Background runs

`SubagentRunner.start(input)` records the run, launches the provider call and
returns immediately with the run record (and its id). The run's status and
result are exposed through the same registry (`get`/`list`), and
`SubagentRunner.wait(id)` awaits the report when it is wanted. `run(input)` is
exactly `start` followed by `wait`, so the foreground tool path is unchanged.

Cancellation is real, not a label: `SubagentRegistry.cancel(id)` aborts the
`AbortController` registered for the run, which is the signal passed to the
provider call, and marks the run `cancelled`. A per-call timeout aborts the same
controller but records a `failed` run with a timeout error, so a slow provider
is distinguishable from a user cancel. The handoff ledger still charges the
tokens a call used and still refuses the next handoff once a task is over its
spend cap.

## Permission inheritance

A sub-agent is staff of the same principal, so it starts from the parent task's
already-approved reach:

- the parent's **permission mode** (`plan` < `manual` < `auto` < `skip`): a run
  may inherit a narrower mode, never a wider one;
- the parent's **reachable categories** under its mode (Personal Space has no
  workspace or shell);
- the parent's **granted tool names** and the standing "always allow"
  approvals the user already gave that task (these arrive in the parent
  snapshot; the runner never asks the approval broker itself);
- the parent's **folders**, and only when the workspace category survived.

`inheritPermissions` is an intersection at every step: categories, tools,
standing approvals and folders are filtered through the parent's set, so a run
can be narrower but can never gain a capability the parent lacks. A caller that
supplies a parent snapshot can only lower the ceiling; the runner clamps it
against the task's own mode, permission mode and folders. Without a snapshot the
runner derives those three from the task and starts from zero tool grants.

**The sub-agent's executable tools are read-only.** The runner grants only
read-side-effect tools inside the inherited ceiling (`resolveSubagentTools`
in `src/main/agent/subagents/runner.ts`), and every granted call crosses
`executeGovernedTool` (the same gate and receipt path as the main agent),
with the dispatch-seam gates applied to leaf runs as well: Policy Gateway
fail-closed verdict, Agent Authority kill switch and registered-agent check,
sensitivity S3 egress block, rewind classification, and step-journal /
flight-timeline recording. The inherited set is also recorded on the run
(`SubagentRun.permissions`) and can only lower the ceiling. The role's
mode-gated categories are written into the prompt as the advisory ceiling
behind that grant.

## Report contract

Every run returns the typed `SubagentReport`: a one-line `summary`, up to eight
`findings`, and optional `artifacts`. The free-form model answer is compacted to
that shape by `formatCompactResult` and validated by `parseReport` before the
main agent sees it. Each role also states its own report contract in its prompt
(for example, the lead returns step, owning role, and completion check per
finding), so the shape is part of the role, not an afterthought.

## Role resolution and the mode gate

- `SUBAGENT_ROLES` is an exhaustive record over the roster; `getRole` resolves a
  known id and falls back to `research` for display-only callers.
- The handoff schema validates the role against the roster, so an **unknown
  role is refused at the door** (before a run is recorded or a provider is
  called).
- `resolveToolCategories(role, mode)` drops `workspace`/`shell` in Personal Space and
  keeps them in Work Space. The category result is the advisory ceiling in the
  prompt; the runner's actual grant is read-only governed tools inside the
  inherited ceiling, in both modes.

## Why these boundaries

- Multi-agent only pays off for **context isolation, genuine parallelism, or
  specialization** — exactly what the staff roles provide.
- Decomposition is **context-centric**, not problem-centric: no "planner /
  implementer / tester" chain (that is the telephone game).
- Sub-agents are **called as tools**, so the main agent holds the conversation
  and receives compact results rather than lossy handoffs.
- The **verification** role is the highest-value pattern; it is black-box and
  needs little context.

## Invariants

1. One registry, one runner, one tool — used by both modes. No per-mode copies.
2. Every sub-agent action passes the existing governed tool path. No separate
   policy engine, no separate approvals, no privilege escalation.
3. Sub-agents never address the user and never delegate recursively. The lead
   is a persona, not a second orchestrator.
4. No role approves, authorizes, or impersonates the user; the user is the
   principal.
5. Results are compact and attributed; the UI shows them in the task rail.
6. ZERO brand, Pulsidian fonts, no new hue. Motion transform/opacity only,
   `data-motion-mode` reduced honored.
7. Naming in UI: "Sub-agents". No "crew", "specialists", "teammates", "fleet".

## Delivery slices

1. **Contracts**: `SubagentRole`, `SubagentStaffRole`, `SubagentRun`,
   `SubagentResult`, IPC channels, preload API, validation schemas.
2. **Runner**: `src/main/agent/subagents/` — registry, durable run store,
   role prompts, bounded model loop, compact-result formatter, event emission,
   cancellation, resume by id, background start, permission inheritance.
3. **Wiring**: `delegate_to_subagent` tool in the belt, mode capability gate,
   system-prompt section, `subagent` task events, governed execution.
4. **UI**: task-rail Sub-agents section with real status; settings page for
   role visibility. No mode switch changes.
5. **Docs**: update `PRODUCT.md`, `.ui-craft/brief.md`, `README.md` to state
   "one agent, two modes, one common sub-agent layer".

**Status and gap:** the staff roster is wired through the runner, registry,
handoff contract, durable store and shared run type. Other surfaces still speak
only the three baseline roles: the model-facing `delegate_to_subagent` tool, the
autonomous-routine directives, and the deliberation council. The tool still
delegates in the foreground (`run`); background `start`, `resume`, `wait` and
`get` exist on the service but have no IPC/renderer door yet. Durable run records
are kept until their task is deleted. Sub-agents now run with read-only
governed tools (reads/search and web inside the parent task's folders,
through the same dispatch gates as the main agent); write, shell,
browser-control, and vault tools remain ungranted to leaf runs.

## Verification

- scoped vitest: `npx vitest run src/main/agent/subagents --project main`
- full suite and typecheck run in CI, not in this slice
- live CDP/screenshot proof: both modes expose the same sub-agent tool; a
  delegated run appears in the rail with real status
