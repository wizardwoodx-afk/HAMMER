# Company Model

Status: the control plane and its runtime adapter run in the main process - the idle proactive heartbeat drives `runCompanyHeartbeatPass` (`src/main/services/proactiveService.ts:424`), and the adapter is wired at boot in `src/main/index.ts:702`, so an admitted heartbeat becomes an ordinary Work Space task. There is still no IPC or renderer surface for this service, and nothing in the app creates its organizations, agents, goals, budgets or heartbeats yet; the `company:*` channels belong to the company charter/bootstrap services (`src/main/services/companyCharter.ts`, `companyRoster.ts`, `companyBootstrap.ts`), not to this control plane. One wiring detail is a real gap: the production pass is called without `taskStatus` or `maxPerTick` (see Heartbeats and Known gaps).

The company model gives SelfImpulse a durable picture of an organization of
agents: who exists, who reports to whom, what the organization is trying to
achieve, what it may spend, and when an agent should be woken. It is deliberately
**not** an executor. It never starts a run, calls a tool, or decides an approval.

Model shape and vocabulary follow a control-plane design. The implementation
here is first-party: our own schemas, storage and service.

## Where it lives

- `src/main/company/schemas.ts` - zod schemas and inferred types for every record and operation input.
- `src/main/company/tree.ts` - pure reporting-tree validation.
- `src/main/company/heartbeat.ts` - pure heartbeat selection.
- `src/main/company/invariants.ts` - cross-record checks run before every write and after every load.
- `src/main/company/store.ts` - durable per-organization documents.
- `src/main/company/service.ts` - the control-plane operations.
- `src/main/company/ports.ts` - the one seam to the agent runtime.
- `src/main/company/runtimeAdapter.ts` - the real runtime port: an admitted heartbeat becomes an ordinary Work Space task through the app's task pipeline.
- `src/main/company/tick.ts` - the bounded heartbeat pass (reconcile, select, capped dispatch) run by the proactive tick.
- `src/main/company/index.ts` - barrel and production wiring.
- `src/main/company/company.test.ts`, `tick.test.ts`, `runtimeAdapter.test.ts` - the unit tests.
- `src/main/company/budgetGuard.ts` / `qaGate.ts` - standalone in-memory helpers that happen to live in this folder: a token/cost budget guard and a QA review state machine. Neither is part of the control plane, neither persists anything, and neither is imported by production code - today only tests import them (`src/main/agent/learning/trajectoryStore.test.ts`, `src/main/agent/hooks/loopHooks.test.ts`).

## Persistence

One JSON document per organization:

```
<profile>/company/<organizationId>.json
```

`organizationId` must match `^[A-Za-z0-9][A-Za-z0-9._-]*$`, so it is always one
safe path segment. Writes use the app's atomic JSON writer (temp file, fsync,
rename) and are serialized per organization; reads share that queue so a cached
document can never be older than the last write. The directory is injected into
`CompanyStore`, and `companyDirectory()` in `index.ts` supplies
`join(getPaths().root, 'company')` in production.

A document is refused on load if it is not valid JSON, fails its zod schema, is
filed under a different organization id, or breaks a cross-record invariant:

- every record's `organizationId` equals the document's organization;
- ids are unique within each collection;
- the reporting tree is valid;
- goal parents and owners, budget scopes, heartbeat assignees and spend budget
  references all resolve;
- there is at most one budget per `(scope, scopeId)`;
- each budget's `spentCents` equals the sum of the spend records that name it.

## Entities

### Organization

`id`, `name`, `description?`, `status` (`active | paused | archived`),
`createdAt`, `updatedAt`. One document is one organization; multiple
organizations are separate files and separate service calls.

### AgentMember

`id`, `organizationId`, `name`, `role` (short machine-ish label), `title`
(human-facing), `reportsTo`, `capabilities[]`, `status` (`active | paused |
inactive`), `createdAt`, `updatedAt`.

The reporting rules: every organization has exactly one root (`reportsTo:
null`), every other member names exactly one manager inside the same
organization, and following `reportsTo` from any member terminates at the root.
A second root, an unknown manager, self-management and cycles are all refused.

`capabilities` are advisory labels (for example `fs.read`,
`mission.dispatch`). They are not grants. A runtime adapter maps them onto its
own authority, and Nomos still decides every action.

### Goal

`id`, `organizationId`, `title`, `description?`, `level` (`company | project |
agent | task`), `status` (`planned | active | achieved | dropped`), `parentId`,
`ownerAgentId`, timestamps. Goals form their own acyclic tree; a goal cannot
become its own ancestor.

### Budget

`id`, `organizationId`, `scope` (`company | project | agent`), `scopeId`,
`limitCents`, `spentCents`, timestamps.

- `company` is always the organization itself.
- `agent` must name an agent in the same organization.
- `project` is an opaque project key: this slice has no project registry, so
  the caller owns its meaning (a workspace or task grouping id).

Limits and amounts are integer cents, never floats. Lowering a limit below what
was already spent is refused.

### SpendRecord

One charge: `amountCents`, `reason`, optional `agentId`/`projectId`, the
`budgetId`s charged, an optional idempotency key, and `at`. A spend is charged
against every budget that covers it (company always, plus agent and project
when named and budgeted). If any of them would go over, the whole spend is
refused and nothing is partially charged. Replaying an idempotency key returns
the earlier record without charging again.

### Heartbeat

A request to wake one agent: `agentId`, `trigger`, optional `triggerRef` and
`detail`, `scheduledFor` (null means due now), `status` (`queued | dispatched |
completed | failed | cancelled`), `attempts`, `runId`, `approvalId`, `result`
and timestamps.

Triggers: `schedule`, `assignment`, `comment`, `manual`, `approval-resolution`.
The `approval-resolution` trigger is meant for when an approval resolves, and
the schema accepts it - but no production code creates heartbeats yet, so
nothing in the app raises one today; the company model would only record it.

### ActivityEntry

Append-only audit trail: `at`, `kind`, `actor` (`human | agent | system`), a
one-line `summary`, and flat string `details`. The service only ever appends;
there is no update or delete operation. A refused spend is recorded too, so the
trail shows attempts, not only successes.

## Service API

`CompanyService` (`src/main/company/service.ts`), all scoped by organization id:

| Operation | Result |
| --- | --- |
| `createOrganization(input)` | the organization |
| `getOrganization(id)` / `listOrganizations()` | reads |
| `addAgent(orgId, input)` | the agent, or a tree refusal |
| `updateAgent(orgId, agentId, patch)` | the agent, or a tree refusal |
| `getAgent` / `listAgents(orgId)` | reads |
| `setGoal(orgId, input)` | create, or replace fields of an existing goal by id |
| `listGoals(orgId)` | read |
| `setBudget(orgId, input)` | upsert the one budget for a scope |
| `recordSpend(orgId, input)` | spend + charged budgets, or `budget/exceeded` |
| `listBudgets` / `listSpends` | reads |
| `requestHeartbeat(orgId, input)` | the queued heartbeat |
| `dueHeartbeats(orgId, now?)` | what a tick would select |
| `dispatchDue(orgId, now?)` | what the runtime accepted, refused or left pending |
| `resolveHeartbeat(orgId, id, input)` | complete/fail/cancel |
| `listHeartbeats` / `listActivity(orgId, { limit? })` | reads |

Mutations return `CompanyResult<T>`: `{ ok: true, value }` or
`{ ok: false, code, message, details? }`. Refusals are data, not exceptions:
`agent/multiple-roots`, `agent/cycle`, `agent/unknown-manager`,
`budget/exceeded`, `budget/limit-below-spend`, `heartbeat/invalid-state`,
`validation/invalid`, and so on. Storage corruption and I/O failures still
throw, because they are not answers to the operation.

## Heartbeats and the runtime seam

`selectDueHeartbeats` picks at most one queued wake per agent, only for
`active` agents, only when `scheduledFor` is null or past. Priority:

```
approval-resolution > comment > assignment > manual > schedule
```

Within a priority, the longest-waiting heartbeat goes first; ties break on
creation time and id. Two caps apply: `selectDueHeartbeats` caps one selection
at 20 by default (`DEFAULT_MAX_HEARTBEATS_PER_TICK`), while the app-level pass
dispatches at most 2 per pass (`COMPANY_MAX_HEARTBEATS_PER_TICK`), because
`proactiveService` passes no `maxPerTick`.

A refused wake is not re-selected immediately: `heartbeatRetryAt` defers it
2 minutes, doubling up to a 30-minute cap, and after 5 attempts
(`COMPANY_MAX_HEARTBEAT_ATTEMPTS`) it stays queued but is parked - no longer
selected.

`dispatchDue` hands each selected heartbeat to a `CompanyRuntimePort`:

```ts
interface CompanyRuntimePort {
  dispatchHeartbeat(request: HeartbeatDispatchRequest): Promise<HeartbeatDispatchResult>
}
```

The request carries the organization, heartbeat, agent identity (including
capability labels), trigger cause and detail. The result says whether a run was
admitted, its run id, and an approval id when the run parked behind one. An
accepted heartbeat becomes `dispatched`; a refused one stays `queued` with its
attempt count raised, a deferred retry and a `heartbeat.refused` activity
entry. With no runtime attached the selected wakes are reported as `pending`
and nothing changes.

The pass also reconciles a heartbeat left `dispatched` by a previous process
against the task's real state - but only when its caller supplies
`taskStatus`. The production call in `proactiveService.ts` does not, so in the
app today a dispatched heartbeat is not closed from task state; the
reconciliation path is exercised by `tick.test.ts` with an injected
`taskStatus`.

The runtime adapter is the only exit from this module. Whatever it does with a
wake still goes through Nomos (`govern()`) and the approval broker. Approvals
are resolved outside this module; their resolution returns as another heartbeat.
The company model holds no tool handles and imports no agent runtime.

## Intended UI surface (not in this slice)

- Organizations: a switcher and an overview (status, agent count, goal summary,
  spend against budget).
- Org chart: the reporting tree with each member's title, status and
  capabilities; add/edit in a side panel, with tree refusals shown inline.
- Goals: a tree by level, owner avatars, status chips, parent picker that
  refuses cycles.
- Budgets: company/project/agent rows with spend meters, a refusal banner when
  a charge would exceed a limit, and a recent-spend list.
- Heartbeats: a queue grouped by agent showing trigger, schedule and attempts,
  plus dispatch/cancel controls.
- Activity: the append-only feed, filterable by kind and actor.
- Multi-organization: every view is scoped to the selected organization; the
  renderer never receives another tenant's records.

The renderer contracts would be appended to `src/shared/types.ts` and exposed
through the preload bridge when that slice starts; nothing was added there now.

## Tests

`npx vitest run src/main/company/company.test.ts` covers:

- reporting-tree validation: empty, one root, multiple roots, unknown manager,
  self-manager, cycles, duplicate ids;
- create/list and a full persistence round-trip through a fresh store on the
  same temp directory;
- tenant isolation in the service (cross-organization references are refused)
  and at rest (a tampered file is refused), plus path-segment validation;
- agent mutation refusals and that a refused update leaves the tree unchanged;
- goal create/update and goal-cycle refusal;
- budget refusal at the company limit and at a tighter agent limit, no partial
  charging, idempotent spend, and refusing a limit below spent;
- heartbeat selection: priority coalescing, schedule gating, inactive agents,
  already-dispatched wakes, and wait-time ordering;
- heartbeat dispatch: accepted/refused outcomes, request payload, activity,
  resolution state machine, pending without a runtime, and future scheduling.

`tick.test.ts` covers the bounded pass: dispatch exactly once, the per-tick cap
across agents and organizations, budget refusal with deferred retry, the kill
switch (including a throw read as engaged), runtime refusal with backoff,
restart reconciliation, a vanished task, a throwing runtime, and a corrupt
document. `runtimeAdapter.test.ts` covers task creation from a heartbeat,
adoption of a task an interrupted dispatch already created, a draft adopted task
getting its first turn, creation failure, abandoning a task whose run cannot
start, and never abandoning an adopted one.

## Known gaps

- No IPC or renderer surface yet; no shared renderer contracts were added, and
  no production code creates organizations, agents, goals, budgets or
  heartbeats through `CompanyService`.
- The project budget scope is an opaque key until a project registry exists.
- Restart reconciliation is implemented but not wired: `runCompanyHeartbeatPass`
  needs `taskStatus` to close a dispatched heartbeat from its task, and the
  `proactiveService` call does not pass it.
- Organization `status` (`paused | archived`) cannot be changed through the
  service: `createOrganization` always writes `active` and there is no update
  or archive operation, so the tick's active filter only matters for documents
  edited outside the service.
- The activity array is append-only and therefore grows without bound; a
  retention/rotation policy is future work (the schema currently caps it at
  100,000 entries rather than silently pruning history).
- Approval stages are represented only by `approvalId` on a heartbeat; the
  approval state machine remains the approval broker's.
- No agent removal: status `inactive` retires a member while preserving history
  and tree validity.
