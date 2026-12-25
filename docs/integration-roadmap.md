# Integration roadmap

The integration slices are built and tested but most are dormant: nothing
imports them from the running app yet. This document is the wiring order and
the exact seam each module plugs into. One module per change, each followed by
the full gate (typecheck, suite, lint, verify:files, build) and a packaged
launch.

## Rules

- Wire one module at a time; never mix two in one change.
- A dormant module that cannot be wired honestly stays documented, not faked.
- The governed path (`AgentRuntime.executeToolCall` → Nomos → approvals →
  receipts) stays authoritative; no module may bypass it.
- No new listeners or ports.

## Order and seams

### 1. Context budget - WIRED

- Module: `src/main/agent/contextBudget.ts` (built, 29 tests).
- Adopted by `src/main/agent/engine.ts` (`effectiveContextBudget` and the
  context-budget logic at the engine loop), which resolves the earlier
  blocker by keeping the input budget and the window budget separate. Its
  archiving planner still waits on persisted archive handles.

### 2. AG-UI bridge - DONE (live mirror)

- Module: `src/main/agent/agui/`
- Wired: `emitter.sendTaskEvent` and `sendApprovalRequest` now publish every
  event through `agui/live.ts`, which keeps per-run mapping state and fans
  mapped envelopes out to in-process subscribers plus a bounded 500-event
  buffer. No port or transport is opened; a future transport attaches to
  `subscribeAgUiEvents`.
- Evidence: `agui/live.test.ts` 5 tests (fan-out, per-run state, buffer bound,
  unsubscribe, throwing subscriber); the whole AG-UI suite is 49 tests.
- Inbound commands remain mapped but not yet connected to a client transport.

### 3. Plugin kernel - DONE (loaded at boot)

- Module: `src/main/agent/plugins/`
- Wired: `startPluginHost()` at boot and `stopPluginHost()` on shutdown in
  `src/main/index.ts`; `pluginTools()` is part of the built-in belt in
  `src/main/agent/tools/index.ts` (both mode lists).
- Remaining: `runtime.ts` does not call the kernel's `decideTool` gate yet;
  the Nomos policy path stays authoritative until a deliberate adoption.
- Acceptance: boot loads the builtin set; dispose leaves no registered tool;
  plugin policy hooks cannot relax a Nomos denial (test).

### 4. Durable queue - DONE in the scheduler

- Module: `src/main/agent/queue/`
- Wired: `src/main/services/schedulerQueue.ts` + `scheduler.ts`. Each schedule
  has its own queue lane; a tick claims the lease, creates and sends the task,
  waits for the task's terminal event (30-min cap), then acks or nacks.
  `init()` recovers and prunes, so a crashed lease cannot wedge a schedule.
- Evidence: `scheduler.test.ts` 9 tests (overlap refused, next run after ack,
  independent schedules, nack on failure/timeout, single ack, restart recovery,
  chat-intent dedupe).
- Open gaps: no background drainer (a retry waits for the next tick), no task
  cancellation on timeout, no lease renewal, and `ScheduleRecord` has no
  outcome field so outcomes live in the queue item and logs.

### 5. Company model + heartbeats

- Module: `src/main/company/`
- Seam: Work Space task creation (`runtime.launch` cowork branch) and
  `ipc.ts` for a first read-only IPC surface.
- Work: dispatch due heartbeats to `coWorkAgentService.submit` through the
  runtime port, record spend from task usage, refuse when over budget.
- Acceptance: a due heartbeat creates exactly one run; over-budget refuses;
  no renderer needed yet.

### 6. Control plane

- Module: `src/main/enterprise/controlPlane/`
- Seam: `ipc.ts` (read-only list/define/deploy) and the settings surface.
- Work: expose the service over validated IPC and a minimal renderer page.
- Acceptance: renderer lists namespaces, defines an agent, deploys a
  revision; RBAC refusal surfaces honestly.

### 7. Company-as-code triggers

- Module: `src/main/triggers/`
- Seam: boot (`src/main/index.ts`) for schedule slots and the existing
  channel service for webhook deliveries.
- Work: load the manifest, admit events, lease/ack, and dispatch through
  `TriggerRuntimePort` implemented over `agentRuntime.sendMessage`.
- Acceptance: one admitted scheduled event starts one task; duplicate
  delivery is refused; restart does not double-run.

### 8. Spaces + AG-UI renderer surfaces

- Module: `src/renderer/src/app/components/os/modules/spaces/`
- Seam: already registered; needs a packaged launch check and library IPC
  smoke test.
- Acceptance: create a page, edit, save, reload shows it; conflict path
  tested against a second write.

### 9. Progressive tool discovery - DONE, opt-in

- Module: `src/main/agent/tools/progressiveDiscovery.ts`
- Wired: `AgentRuntime.collectTools` filters the assembled belt when the new
  `progressiveTools` setting is on (Settings → General → Permissions, default
  off). The latest user message is the query; core tools, `exit_plan_mode`
  while planning, and any tool named verbatim are always kept. Mode mapping:
  hands-off → goal, plan/review-shaped → review, else standard.
- The IPC schema (`SettingsSaveSchema`) declares the setting, so the renderer
  toggle persists.
- Evidence: `progressiveDiscovery.test.ts` 14 tests; store/tools/modeGate/
  runtime 66; handsOff/ipcContract 21; ipcValidate/ipcContract rerun 29.

### 10. Source-linked research & browser profiles - DONE

- Module: `src/main/agent/research/sourceLinkedResearch.ts`
- Wired: durable stores at `<profile>/research/findings.json` and
  `<profile>/browser-profiles.json` (zod validation, atomic writes, corrupt
  files quarantined, findings capped at 500); model-facing
  `save_research_finding` (http(s) source required) and
  `list_research_findings`; the browser service can use an active persistent
  profile via `session.fromPath(...)` while keeping its permission denial,
  download block, egress guard and navigation guards.
- Evidence: `sourceLinkedResearch.test.ts` 10 tests, `browser.test.ts` 2,
  tools/index + progressiveDiscovery 25, gatewayCompleteness/coworkTools/
  askUser 19.
- Open: no IPC/settings surface to create or activate profiles yet.

## Open gaps after wiring

- No cross-provider failover chain configuration.
- Tool-enabled sub-agents remain read-only by design.
- Real Kubernetes/SSH compute drivers and the data plane are contracts only.
- The remaining ~175 master-list features are tracked separately; this map
  only covers the integrated modules.
