# Work Space agent engine

This directory is SelfImpulse's Work Space agent engine: the pure-TypeScript
planner/executor, tool layer, governance stack, verifier and event ledger that
Work Space runs in SelfImpulse's main process. It is a real engine, not a mock or
a UI shell.

## Layout

- `engine/` — the engine itself. It depends on `zod` only and has no Node,
  Electron or filesystem imports.
- Desktop adapters in this directory bind the engine to the app:
  - `nodeHost.ts` — filesystem, child processes, crypto, time and network.
  - `storage.ts` — durable JSON/NDJSON `StoragePorts`.
  - `modelTransport.ts` — the engine's LLM port over SelfImpulse's provider
    layer.
  - `web.ts` — search through the app's stealth search router, page reading
    through the app's egress guard.
  - `service.ts` — composition, run-to-task mirroring, gates and controls.
  - `ipc.ts` — the validated IPC boundary.

## Why a path namespace

The engine treats its world as POSIX and deliberately rejects Windows drive
letters. SelfImpulse gives each task a virtual root, `/co-work/<taskId>`, and
`nodeHost.ts` maps that tree onto the real task workspace
(`%APPDATA%/.../workspaces/<taskId>`). Confinement, checkpoints and absolute
path checks stay inside the engine; only the operating-system calls see a
Windows path.

## Run lifecycle

1. A Work Space task is launched from the normal task pipeline.
2. `CoWorkAgentService.submit` resolves the task's model, starts a run in the
   task workspace, and subscribes to its event stream.
3. Engine events are mirrored into the task:
   - `plan.proposed` → the task plan
   - `step.*` → step rows
   - permission questions → the live permission gate
   - `run.completed` / `run.failed` → the assistant turn and terminal status
   - files written during the run → task artifacts
4. The renderer reads the serialized run view through `coworkAgentState`,
   `coworkAgentTrace`, and answers gates through the `coworkAgent*` IPC calls.

## Storage

`FileCoWorkStorage` writes atomic JSON tables under the profile's
`cowork/agent` directory and an append-only NDJSON ledger per run. Event
hashes and sequence numbers are persisted unchanged, so a run reopened after a
restart shows the same trace.

## Security

- The engine's own governance, policy, redaction, approval and egress layers
  run unchanged.
- Model calls go through the existing SelfImpulse provider layer: keychain
  secret, SSRF guard, air-gap rule and egress-redaction gateway.
- Page reads go through `safeEgressFetch`; search uses the existing stealth
  router.
- IPC arguments are validated with zod at the main-process boundary.
- The renderer receives redacted argument previews and view DTOs, never engine
  internals or credentials.
