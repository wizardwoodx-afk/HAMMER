# Architecture

SelfImpulse is a local-first desktop agent workspace: an Electron main process,
a sandboxed preload bridge, and a React renderer, built with electron-vite. This
page is the map; the detailed contracts live in the linked documents.

## Process layout

| Layer | Root | Role |
|---|---|---|
| Main | `src/main/` | Node/Electron process: windows, IPC, agent runtime, services, storage, security |
| Preload | `src/preload/` | Sandboxed bridge; exposes `window.selfimpulse.*` through `contextBridge` |
| Renderer | `src/renderer/` | React UI (`src/renderer/src/app/` is the current shell) |
| Shared | `src/shared/` | Pure contracts, schemas and engine data imported by both sides |

The renderer is static files served from `app://selfimpulse/index.html` out of
`out/renderer/` (`src/main/window.ts`, `src/main/fileProtocol.ts`); the UI is
never served by a runtime web server. All renderer-to-main communication
crosses the preload bridge, and main-process IPC handlers validate their
arguments with zod (`src/main/ipcValidate.ts`, plus the boundary in
`ipcBoundary.ts`).

## Main-process domains

- **Engines** (`src/shared/engines/`, `src/main/engines/`) - the dual immutable
  engine model (**Personal Space · Personal life** vs **Work Space · Work & operations**),
  tool packs, data boundary, settings scope and migration.
  See [ENGINES.md](ENGINES.md).
- **Agent runtime** (`src/main/agent/`) - the turn loop and the dispatch seam
  (`runtime.ts` `executeToolCall`), the toolbelt (`agent/tools/`), sub-agent
  runs (`agent/subagents/`), governance (`agent/governed.ts`), durable turns,
  hooks and memory. Approvals are brokered by `src/main/approvals.ts`.
- **Proceeder integration** (`src/main/services/proceeder.ts`,
  `src/main/services/proceeder/engine/`, `src/main/agent/tools/proceederTools.ts`,
  `src/main/agent/tools/proceederBrowserTools.ts`,
  `src/renderer/src/app/components/os/modules/proceeder/`) - the governed
  voice/screen computer-use loop (`ProceederService` singleton + `ProceederEngine`)
  with blocker, safety-classification and confirmation gates, hash-chained
  journal, and safe `dry-run` default (`background`, `drive`, `guide` modes).
- **Agent systems** (`src/main/services/`) - the native mechanism services
  (step journal, run control, goal graph, wake queue, credential proxy, IAM,
  policy gateway, tool trust, teammate profiles and routines, rewind guard,
  effect outbox, mandates, authority, portable memory, sensitivity routing,
  flight recorder, cowork orchestration, outcome verification, budget
  incidents, external adapters, skill learning, computer handoff, compute
  drivers, lifecycle hooks, harness kernel, subagent switchboard, proactive
  loop, company charter). Mostly singletons wired in `agentSystems.ts`;
  `AGENTS.md` records the few exceptions and the catalog with storage paths.
- **Language engines** - Personal Space is the first-party package tree under
  `src/main/cothink/` (including its agent runtime); Work Space runs the pure
  TypeScript planner/executor in `src/main/coworkEngine/engine/` with desktop
  adapters beside it (see `src/main/coworkEngine/README.md`).
- **Delegation** - the sub-agent switchboard
  (`src/main/services/subagentSwitchboard.ts`) fences spawns by depth,
  fan-out and company-wide live caps, validates a bounded mandate before
  hiring, and runs the timeout-bounded correlated call intercom; the live
  provider-backed run rail lives in `agent/subagents/`.
- **Learning substrate** - RSIRALS under `src/main/selfimpulse/rsirals/`
  (modules, L1-L4 loops, safety, docs). The bridge
  (`src/main/services/rsiralsProactive.ts`) turns RSIRALS facts into proactive
  signals and lets a governed initiative dispatch one bounded loop (`reflect`
  over L1, or `evolve` over L4 behind a human approval gate);
  `rsiralsEngineBindings.ts` binds the real engine ports and fails by name when
  a port is unavailable.
- **Proactive & company** - the standing-watch engine
  (`src/main/services/proactiveLoop.ts`: scored signals, watch floors and
  caps, the governed initiative ledger with a daily dispatch fence, the nudge
  ladder and per-coworker heartbeats), the proactive delivery service, and the
  company charter/roster/bootstrap services.
- **Storage** - one profile root resolved by `src/main/paths.ts`
  (`getPaths()`); per-task workspaces, per-coworker trees, engine scope, and
  the encrypted vaults (`vaultSystems.ts`, `security/vault.ts`).

## Security in one paragraph

Tool calls are gated before they run (governance, permission rules, identity,
authority, sensitivity, approvals) and then cross the seven-wall harness
kernel; secrets live in vaults behind one security-shell unlock state; the
renderer is sandboxed with a strict CSP and deny-by-default session policy; and
consequential events land in a hash-chained audit ledger with signed receipts.
Details and what is actually wired: [SECURITY.md](SECURITY.md).

## Where to start reading

1. `src/main/index.ts` - app boot order.
2. `src/main/agent/runtime.ts` - the turn loop and dispatch seam.
3. `src/shared/engines/schema.ts` then `src/main/engines/boundary.ts` - the
   space model and its data boundary.
4. `src/main/services/agentSystems.ts` - the service singletons.
5. `docs/ENGINES.md`, `docs/SECURITY.md`, `AGENTS.md`.
