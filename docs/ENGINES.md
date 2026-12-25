# Engines

An Engine is the declarative profile a Coworker runs under: which tools exist,
which settings a person sees, tone defaults, the data boundary, approval rules,
model rules, limits and logging. It is data, not a fork of the app.

Two engines ship: **Personal Space** (`personal`) and **Work Space** (`work`).
Display names live only in `ENGINE_REGISTRY` (`src/shared/engines/index.ts`);
code, storage and IPC use the neutral ids. Personal mode is described in
[PERSONAL-INTELLIGENCE.md](PERSONAL-INTELLIGENCE.md).

## The model

- One validated `EngineDefinition` per engine (`src/shared/engines/schema.ts`).
  Code asks the resolved definition what is allowed (`resolveEngine(id)`); it
  never branches on an engine id directly.
- A Coworker is bound to exactly one engine **at creation**. The engine never
  changes afterwards: `assertEngineUnchanged` (`src/main/engines/policy.ts`)
  throws `EngineImmutableError` on any write that would change it, task updates
  go through `assertTaskEngineUnchanged` (`taskEngine.ts`), and the teammate
  registry guard refuses a mutated `engineId` on update. Switching spaces means
  creating a new Coworker on the other engine and copying data deliberately.
- `extends` on a definition is an extension point only: `resolveEngine` applies
  the chain (child values win, tool packs merge, UI lists union). No engine uses
  it today.
- Legacy compatibility: a task or Coworker stored before engines existed has
  only `mode`. `chat` maps to `personal`, `cowork` to `work`; reads resolve
  `engineId` first, then the mode, then `personal` (`resolvedEngineId`). Writes
  store `engineId` and the matching `mode`, so old code paths keep working.

## The two shipped engines

The full definitions are `src/shared/engines/personal.ts` and
`src/shared/engines/work.ts`; every value below comes from them.

Both engines enable the `core` pack (pinned on), require every folder root to
be granted explicitly (no default roots), keep memory per coworker, namespace
credentials per engine (`personal:<coworker>:<name>` / `work:<coworker>:<name>`),
deny cross-engine access, and set read-only actions to `auto`, local reversible
to `auto_notify`, and outbound/irreversible to `always_ask`.

| Fact | Personal (`personal`) | Work (`work`) |
|---|---|---|
| Scope (tagline) | Personal life: schedule, inbox, habits, travel, personal finances, private reasoning | Work & operations: projects, code, team workflows, CRM, approvals, multi-agent execution |
| Tool packs on | `core` (pinned) + messaging, calendar, research, travel_search, photos, notes, reminders, browser, documents | `core` (pinned) + documents, data, research, briefing, calendar, email_work (`draft_only`), notes, reminders, browser, terminal |
| Tool packs off | data, email_work, briefing, terminal | messaging, photos, travel_search |
| Runtime | browser, artifacts, coding (`workspace`, `shell`, `handsOff` all false) | workspace, shell, browser, artifacts, coding, handsOff (all true) |
| Model policy | free tier allowed; explicit model not required; data-leaves-device indicator off | free tier refused; explicit model required; data-leaves-device indicator on |
| Approvals | read `auto`, local reversible `auto_notify`, outbound/irreversible `always_ask`; allow-always for irreversible **yes** | the same three; allow-always for irreversible **no** |
| Limits (per task) | 120 steps, USD 50 | 200 steps, USD 100 |
| Orchestration (declared) | `single`, team not allowed | `team`, team allowed |
| Logging (declared) | light, JSONL, 30-day retention | full, JSONL, 365-day retention |
| Settings sections | identity, brain, personality, chatColor, voice, connections, limits, privacy, activityLog; nothing hidden | identity, brain, workFolders, connections, approvals, limits, activityLog; `chatColor`, `voice`, `spokenReplies` hidden |

Concisely:

- **Personal** is the individual's space. It reads and writes inside its own
  Coworker tree, browses, produces documents and creative artifacts, and uses
  research, notes, memory, calendar and photo tools - but it gets no shell, no
  real-folder workspace, no hands-off runs, and the terminal, data, work-email
  and briefing packs are off. Free-tier models are allowed, the
  data-leaves-device indicator is never shown, and "allow always" may be offered
  for irreversible actions.
- **Work** is the organization's space. It has the full runtime (workspace,
  shell, hands-off), terminal, data, briefing and draft-only work-email packs,
  requires an explicit model, refuses free-tier models, shows the
  data-leaves-device indicator, hides chat colour and voice (and the backend
  rejects them - `settingsGuard.ts`), never offers allow-always for irreversible
  actions, and declares team orchestration.
- Packs an engine does not name are off. An enabled pack with no tools mapped to
  it grants nothing: in Personal, `messaging`, `travel_search` and `reminders`
  currently have no entries in `TOOL_METADATA` (`src/main/engines/toolPacks.ts`).

## What is enforced, what is only declared

Enforced in the current tree:

- **Tool packs and runtime capabilities.** `effectiveTools()`
  (`effective-tools.ts`) intersects the tool registry with the engine's enabled
  packs and the Coworker's enabled list; `engineToolsReport`
  (`src/main/agent/tools/index.ts`) then applies the runtime capabilities
  through `gateToolsForEngine` (`modeGate.ts`), which also bolts an
  execution-time check onto every gated tool so a model naming a forbidden tool
  is refused inside `execute`. `src/main/agent/runtime.ts` calls
  `toolPermissionForEngine` again at dispatch.
- **Model policy at the engine IPC surface.** `ENGINE_IPC.checkModel` →
  `checkModelChoiceFor` / `dataLeavesDevice` (`src/main/engines/ipc.ts`,
  `policy.ts`) is the check the new-Coworker UI calls. It is not a dispatch-time
  gate.
- **Hidden settings.** `assertSettingsWriteAllowed` / `checkSettingsPatch`
  (`settingsGuard.ts`) rejects a write of a setting the engine hides, even over
  raw IPC.
- **Engine immutability.** `policy.ts`, `taskEngine.ts` and the teammate
  registry guard.
- **The data boundary.** `workspace.ts` (root set) and `boundary.ts` (path
  access, credential keys).
- **Allow-always for irreversible actions.** The runtime reads the engine's
  `allowAlways` when building an approval request (`runtime.ts`).
- **Per-run cost ceilings.** At the dispatch seam the runtime resolves the
  task's engine and hands its `limits` to `costGuardForRun` (`runtime.ts`;
  `costGuardLimitsForEngine` in `src/main/services/agentSystems.ts`). The run's
  Cost Guard step ceiling is the stricter of the 512 absolute backstop and the
  engine's `maxStepsPerTask` (Personal 120, Work 200), and a declared spend
  ceiling becomes its cost limit (Personal USD 50, Work USD 100). An engine
  that cannot be resolved falls back to 512 steps and the guard's default USD 25
  ceiling - never an unlimited run. `budgetIncidents.evaluateEngine` can also
  seed a Wake Queue spend budget from the same engine cap (80% warn / 100% hard
  stop), but no production caller is wired yet.

Declared data with no consumer found in this tree at the time of writing
(re-check the tree before relying on any of these):

- `logging` retention (30 / 365 days) - no engine-driven retention sweep.
- `orchestration` - `engineOrchestration` is exported but not consumed by a gate.
- `tone.systemPromptFragment` - no injection point found.
- Pack `mode` (`draft_only` on Work email) and `userCanDisable` - carried on
  `ToolPolicyDecision` / the definition, but no consumer beyond tests.

The per-action approval handling (`readOnly` / `localReversible` /
`outboundOrIrreversible`) is carried on `ToolPolicyDecision`; the runtime
approval request reads only `allowAlways` from it. The actual allow/deny/steer
decision comes from governance (`governToolCall` in `agent/governed.ts`) plus
the person's rules and permission mode.

## Busy/Free availability bridge

The only automatic cross-engine contact is the **Busy/Free availability
bridge**: anonymous busy time blocks (start, end, status - never titles or
notes) projected from one space to the other. The wired implementation is the
persisted `busy_blocks` table behind `publishBusyBlock` /
`queryAnonymousAvailability` in `src/main/agent/os/modeController.ts` (schema
in `vaultStore.ts`). An in-memory `BusyFreeBridge` class also exists in
`src/main/agent/os/dualCluster.ts` but is not wired outside tests. Anything else
crosses only by an explicit copy, validated at both ends
(`CoworkerBoundary.copyTo`; no production caller was found in this tree).

## Where things live

- `src/shared/engines/` - `schema.ts` (definition schema, pack ids, runtime
  capabilities, approvals), `personal.ts` / `work.ts` (the definitions),
  `index.ts` (registry, `resolveEngine`, legacy-mode mapping, UI summary
  views), `scope.ts` (settings-group scopes, pure).
- `src/main/engines/` - enforcement: `effective-tools.ts`, `toolPacks.ts`,
  `boundary.ts`, `workspace.ts`, `policy.ts`, `settingsGuard.ts`,
  `scopeResolver.ts`, `migration.ts`, `taskEngine.ts`, `ipc.ts`.
- `src/main/agent/tools/index.ts` - the two engine belts and
  `engineToolsReport`; `modeGate.ts` - runtime-capability gating.
- `src/renderer/src/app/lib/engines.ts` - the renderer's one reader
  (`useEngines`, `useEnginePolicy`, `engineForMode`, display names).
- `src/renderer/src/app/components/os/modules/settings/engines-tab.tsx` -
  the Engines settings surface.
- The behavioural principle/policy registries (evidence → reviewed principle →
  binding policy) are documented in [EVIDENCE-RUNTIME.md](EVIDENCE-RUNTIME.md).

## Effective tools

    effectiveTools = tool registry ∩ engine allowed packs ∩ coworker enabled list

`effectiveTools()` (`src/main/engines/effective-tools.ts`) is the one
computation; UI, dispatch and tests all call it, and the report keeps each
refusal (`unknown`, `pack_not_allowed`, `engine_denied`). `engineToolsReport`
(`src/main/agent/tools/index.ts`) then applies the engine's runtime capabilities
(`workspace`, `shell`, `browser`, `artifacts`, `coding`) through
`gateToolsForEngine` (`modeGate.ts`), which also bolts an execution-time check
onto every gated tool so a model naming a forbidden tool is refused inside
`execute`, not just hidden from the list.

Every tool also has an action class in `toolPacks.ts`: `read`,
`local_reversible`, `stageable` or `irreversible`. A tool with no entry is
`core` + `irreversible` - an unknown tool is assumed to be the loudest kind.

## Data boundary

Each Coworker owns a tree under the app data root:

    <root>/coworkers/<coworkerId>/{workspace,memory,logs,outbox}

plus the folders a person explicitly granted it. `CoworkerBoundary.access()`
(`boundary.ts`) judges every path in three passes:

1. **lexical** - `..` segments and paths outside the roots are refused before
   touching disk;
2. **canonical** - the target and roots are realpath'd (nearest existing
   ancestor for a not-yet-existing path), so a symlink or junction cannot
   re-point a checked path;
3. **cross-engine** - a folder granted to a Coworker of the *other* engine is
   refused even when this one also lists it. `copyTo(source, target)` is the
   explicit copy: both ends are validated first.

`engineWorkspaceRoots()` (`workspace.ts`) builds a task's root set: its own
workspace, the engine's default roots only when the engine does not require
explicit grants (both shipped engines require them and declare no default
roots), and granted folders minus cross-engine ones. Credentials are
namespaced `engine:coworker:name` (`credentialKey`), so one namespace's secrets
are not even addressable from another.

## Resolution path (one tool call)

The path from a Coworker to an executed, logged action:

1. **Coworker → engine** - `resolvedEngineId(record)`: `engineId` first, then
   the legacy mode, then `personal`. The engine never changes afterwards.
2. **Effective tools** - `engineToolsReport(engineId, { enabledTools })`:
   registry ∩ the engine's enabled packs ∩ the Coworker's list, then the
   runtime-capability gate (`gateToolsForEngine`).
3. **Permission rules** - the governance decision (`governToolCall` in
   `agent/governed.ts`) sets allow/deny/steer from role, risk tier and
   approval; the person's rules (`permissionRulesStore.evaluate`) may deny or
   force a human; plan mode and sensitive-action kinds add scrutiny.
4. **Data boundary** - `engineWorkspaceRoots()` fixes the task's roots and
   `CoworkerBoundary.access()` validates each path (lexical, canonical,
   cross-engine); credentials resolve in the engine's namespace.
5. **Approval** - `approvals.request` in `src/main/approvals.ts` (five-minute
   default TTL, always-allowed grants, optional folder grant, tool review)
   when the call is steered and not already allowed.
6. **Execution** - the dispatch seam's remaining gates, the PreToolUse hook
   point, the signed receipt barrier, and the seven harness walls before the
   confined executor runs the tool.
7. **Activity log** - the task's bounded step timeline (`task.steps`), the
   governance audit ledger (`<profile>/audit/runtime.jsonl`), the flight
   recorder, the step journal and the harness receipt chain.

## Settings scope

Each settings group can live in one space, in the other, or hold one value for
both (`src/shared/engines/scope.ts`). `'personal'`/`'work'` name where a group
lives; only `'shared'` makes one value authoritative for both. Workspace,
memory, credentials and logging are `never_share` and throw
`NeverShareScopeError` if sharing is requested. The persisted record is
`<profile>/engines/scope.json` (`EngineScopeResolver` in `scopeResolver.ts`):
tolerant on read (a tampered never-share entry cannot read back as shared),
atomic on write.

Hidden settings are a server-side refusal, not just a missing control: the
settings-writing IPC paths run the patch through `assertSettingsWriteAllowed`
(`settingsGuard.ts`) before storing it, so Work Space rejects `chatColor`,
`voice`, `spokenReplies` and `accentHue` even over a raw IPC call.

## Migration

`migrateToEngines(root)` (`migration.ts`) upgrades pre-engine data once:

- it backs up every file it will change *before* changing it, under
  `engines/backups/<stamp>/`, and writes `engines/migration-marker.json`;
- a stored Coworker that already carries an `engineId` is never rewritten
  (even an id this build does not know);
- a second run is a no-op; `rollbackEngineMigration(root)` restores the backup
  byte-for-byte and removes the marker (refusing any marker entry outside the
  data root).

## Adding an engine

1. Add the id to `EngineIdSchema` and `ENGINE_IDS` in `src/shared/engines/schema.ts`.
2. Write a definition beside `personal.ts` / `work.ts` (or inherit with
   `extends`) and validate it with `parseEngineDefinition`.
3. Add its display entry to `ENGINE_REGISTRY` and its definition to
   `DEFINITIONS` in `index.ts`.
4. Add any engine-specific tool packs to `TOOL_METADATA` in
   `src/main/engines/toolPacks.ts`.
5. Run `npx vitest run src/shared/engines src/main/engines` -
   `engineDefinitionProblems` catches extends cycles, hidden-vs-visible
   conflicts, a missing core pack, and unknown parent engines.

## Coworker templates

`listCoworkerTemplates(root)` (`src/main/coworkers/templates/index.ts`) reads
`<root>/coworkerTemplates/*.json`. A malformed file is skipped rather than
fatal; an absent directory is an empty list. `engineId` is required by the
template schema, and nothing builds templates yet - the folder is an extension
point, and a created Coworker is a normal one bound to the engine named in the
template.
