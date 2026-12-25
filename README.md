# SelfImpulse

**SelfImpulse** is a local-first, dual-vault desktop AI workspace built with **Electron**, **React**, **TypeScript**, and **electron-vite**. It unifies personal continuity and governed multi-agent execution on your machine under one Principal, with cryptographic receipts and fail-closed security gates.

**Version:** 0.4.0 (`package.json`; `APP_VERSION` in `src/shared/constants.ts`).

---

## Dual Immutable Engines (One Shared Harness)

Each Coworker is permanently bound at creation to one of two immutable engines (`src/shared/engines/`, enforced by `assertEngineUnchanged` in `src/main/engines/policy.ts`). Switching spaces means creating a new Coworker on the other engine and deliberately copying data — never mutating an existing one:

- **Personal Space (`personal` / legacy `chat` mode — Personal life):** Everyday personal work: schedule, inbox, habits, travel, personal finances and private reasoning. Tool packs: core (pinned), messaging, calendar, research, travel search, photos, notes, reminders, browser, documents; work email, data, briefing and terminal off. Runtime: browser, artifacts and coding only (no `workspace`, `shell` or `handsOff`). Any model, free tier included, with no data-leaves-device indicator (suppressed — not a promise that nothing leaves the device). Outbound and irreversible actions always ask; allow-always may be offered for irreversible actions. Limits: 120 steps / USD 50 per task (enforced per run, under the 512-step absolute backstop); single-agent orchestration and light logging (30-day retention) are declared engine data — see [docs/ENGINES.md](docs/ENGINES.md) for what the runtime enforces.
- **Work Space (`work` / legacy `cowork` mode — Work & operations):** Operational mission control for projects, code, team workflows, CRM, approvals and multi-agent execution. Tool packs: core, documents, data, research, briefing, calendar, draft-only work email, notes, reminders, browser, terminal. Runtime: workspace, shell, browser, artifacts, coding and hands-off execution. Free-tier models refused and an explicit model required, with the data-leaves-device indicator shown. Outbound and irreversible actions always ask, with no allow-always. Limits: 200 steps / USD 100 per task (enforced per run, under the 512-step absolute backstop); team orchestration allowed; full logging (365 days).

Both engines start with no folder roots (each grant is explicit), keep memory per coworker, hold their own credential namespace, deny cross-engine access, and touch each other only through the anonymous Busy/Free availability bridge.

See [docs/ENGINES.md](docs/ENGINES.md) for the full engine contract, tool packs, data boundary, and settings-scope rules.

---

## Key Platform Capabilities

- **Event-Triggered Ephemeral Sub-Agents (`src/main/services/subagentSwitchboard.ts`, `src/main/agent/subagents/`):** Fenced, bounded-mandate ephemeral workers spawned on demand or by lifecycle events with code-enforced depth (`maxDepth`), fan-out (`maxFanoutPerParent`), and company-wide live caps (`maxLiveRuns`). Capabilities are strictly attenuated from the parent (never elevated), settled once (`succeeded`, `failed`, `timed_out`, `cancelled`), and reaped cleanly with correlated timeout-bounded call intercom (`subagent_spawn`, `subagent_call`, `subagent_answer`, `subagent_settle`). See [docs/subagents-design.md](docs/subagents-design.md).
- **Proceeder Integration (`src/main/services/proceeder.ts`, `src/main/services/proceeder/engine/`, `src/main/agent/tools/proceederTools.ts`, `src/main/agent/tools/proceederBrowserTools.ts`):** Governed voice/screen computer-use loop (`ProceederService` singleton + `ProceederEngine`) with blocker detection, safety classification, human confirmation gates, frame differ, and hash-chained journal. Defaults strictly to safe `dry-run` (no actuation) with `background`, `drive`, and `guide` modes; UI companion lives in `src/renderer/src/app/components/os/modules/proceeder/`.
- **App icon (`scripts/icon/generate-icon.mjs`):** the Lamp, a small mushroom lamp on a plum ground. Painted at 48px and up, a drawn version without the face below that, and a one-colour silhouette for the tray. Regenerate with `npm run brand`. See [resources/brand/ICON_SPEC.md](resources/brand/ICON_SPEC.md).

---

## Verified Architecture

```text
Electron Main (src/main/)
  ├── SelfImpulseHarness (src/main/agent/harness/) — phase machine, bias critic, errorEngine
  ├── Governance & Security (src/main/agent/governance/, src/main/security/)
  │     ├── Nomos fail-closed policy by permission mode, kill switch, path jail
  │     ├── Sphragis Ed25519 receipts & keychain (ML-DSA-65 dual-signs the audit identity; ML-KEM-768 hybrid wrapping in the protocol handshake)
  │     └── Content guard (untrusted content framed as data; a tool result can never authorize a call)
  ├── Built-in Tools (src/main/agent/tools/) — files, diff/undo, shell, web, Electron browser, docs
  └── Sandboxed Preload Bridge (src/preload/index.ts → window.selfimpulse.*)
        │
Electron Renderer (src/renderer/src/app/ → out/renderer/index.html)
  ├── OsShell (AppSidebar + TopBar + ModuleOutlet / WindowCanvas + StatusBar; model & mode live in the composer)
  ├── HomeModule (Distinct Personal Space brief vs Work Space mission control)
  ├── SessionModule (10+8 windowed thread, tool-call cards, Question/Approval cards, inspector rail)
  └── SelfImpulse UI catalog (src/renderer/src/selfimpulse-ui/, integrated behind adapters in
        app/components/selfimpulse-ui-adapter/; see docs/UI-CATALOG.md)
```

---

## Native Agent Systems

Twenty-nine deterministic mechanism services (`src/main/services/`, wired as shared singletons in `agentSystems.ts`) give the agent durable execution and governed teamwork. Each one is unit-tested and feature-named; twenty-five are reachable through typed agent tools, and four are runtime/IPC-only (Lifecycle Hooks, Harness Kernel, Proactive Loop, Company Template) — no prompt-only behaviour.

| System | What it guarantees | Agent tool | On-disk state |
|---|---|---|---|
| **Durable Step Journal** | Hash-chained JSONL record of every model/tool step per task with idempotency keys; a crashed turn leaves a verifiable, replayable trail. The runtime journals each tool execution (begin → complete/fail). | `run_journal` | `step-journal/<taskId>.jsonl` |
| **Run Control** | Retry policies (backoff, max attempts, pause-or-kill on exhaustion), pause/resume/cancel/kill/restart-as-new, per-scope concurrency limits. | `run_journal` | `run-control/run-control.json` |
| **Goal Graph & Task Leases** | Goal/project hierarchy; every task resolves its goal ancestry (task → project → goal chain). Atomic single-holder checkout leases with epochs + TTL — two runners can never claim the same task. Goals may carry a definition of done (outcome criteria + continuation cap) graded by the independent Outcome Verifier. | `goal_graph` | `goal-graph/goals.json` |
| **Wake Queue & Spend Budgets** | Coalescing wake queue (assignment/comment/approval/manual/routine/timer; timers opt-in) and monthly spend caps per company/agent/project — warning at 80%, hard pause at 100%, unpriced usage counted, never treated as $0. | `wake_queue` | `wake-queue/spend-budgets.json` |
| **Credential Proxy** | Secrets live only in main-process memory. Agents hold `cred://<ref>` placeholders; the `fetch` action injects the credential into the outbound request server-side and returns only the response. Scoped per principal, audited, revocable — and deliberately no reveal operation. | `credential_proxy` | _(memory only)_ |
| **Agent Identity & Access** | Immutable per-agent principals (no inherited creator rights), roles/bindings/restrictions with fail-closed authorization, and a sandbox denial → grant workflow with revocable exceptions. | `agent_iam` | `agent-iam/store.json` |
| **Policy Gateway** | Deterministic first-match verdicts (allow/deny/require-approval) evaluated on every tool call before dispatch, fail-closed, with decision hashes (BOM). The live wiring exempts the credential tools, denies recognizable credential material in outbound tool arguments, and caps each run at 512 tool calls. | `tool_trust` (`policy_check`) | _(in-memory rules)_ |
| **Tool Trust Scanner** | Scans tool/MCP descriptors for hidden instructions, credential-exfiltration asks, prompt injection, typosquatting and homoglyph names; detects rug-pull drift against registered hashes; maintains 0–1000 trust scores from findings and outcomes. | `tool_trust` | `tool-trust/registry.json` |
| **Teammate Profiles** | Persistent AI teammates — name, one job, standing instructions, and durable memory (preferences, rules, facts, dated work log; some facts shared across all teammates). Memory is inspectable/correctable/forgettable from chat. Governed lifecycle (proposed → preparing → ready, pause/resume/terminate, manager chains with cycle refusal) and immutable configuration revisions with restore-as-new-revision. | `teammate` | `teammates/teammates.json` |
| **Teach-to-Skill Routines** | Demonstrated steps become a reusable skill draft (`SKILL.md`); skills + schedule/event triggers become routines; teammates hand work to each other; consequential actions wait on human approvals that expire after 30 minutes when unattended. | `teammate_routine` | `teammate-routines/state.json`, `teammate-skills/<id>/<slug>/SKILL.md` |
| **Rewind Guard** | Every action is classified before it runs — read-only, reversible (snapshot target recorded), compensable (inverse registered), or irreversible (waits for a human through the approval gate). `plan_revert` turns a task timeline into an honest rollback plan: restore, compensate, or plainly cannot-undo. Never promises to undo everything. | `rewind_guard` | _(memory only)_ |
| **Effect Outbox** | Compensable/irreversible effects are staged as durable intents before they run, committed on clean success and failed on error (the runtime seam does this automatically) — deduped by idempotency key so a crash + retry finds the one intent. Cancelling records the cancel and names the compensation tool the agent must run next to undo the effect. | `effect_outbox` | `effect-outbox/outbox.json` |
| **Mandate Store** | Hierarchical agent mandates and role cards: issue a mandate for an agent, delegate it onward only by narrowing (a delegate never receives more scope or a higher limit than its parent), resolve an agent's delegation chain to one governing mandate, and check each intended action against scope, limits, and approval tier before it runs. Usage (steps/spend) is recorded against the active mandate. | `mandate` | `mandate-store/store.json` |
| **Agent Authority** | Every agent can carry its own identity — owner, purpose, scoped permissions (least privilege by default). Intent grants are short-lived and task-scoped; high-stakes tools step up to a human approval queue (one-use, 5-minute approvals); per-agent and global kill switches stop activity mid-flight, checked before every dispatch. | `agent_authority` | _(memory only)_ |
| **Portable Memory** | Local memory exports as an open, model-neutral bundle — NDJSON records plus a checksummed manifest, deduped on import, validated before anything is retained, imported facts carrying honest `import` provenance. Switch models without losing what the agent remembers; vaults stay isolated. | `portable_memory` | memory-engine vaults |
| **Sensitivity Routing** | A local classifier tiers inference by data sensitivity (S0 public → S3 credentials/financial/regulated). S3 stays on the local model and fails closed; S2 reaches the cloud only redacted; hard reasoning uses the person's own cloud key only when the tier allows. Every decision explains where the data went and is ledgered without storing content. | `sensitivity_route` | _(memory only)_ |
| **Flight Recorder & Cost Guard** | Every run seals into a hash-chained, tamper-evident timeline — replayable, exportable for auditors, verifiable offline. Per-run cost guards enforce hard ceilings on steps, time, tokens, and spend with typed, sticky breach reasons. The same timeline powers audit and rewind. | `flight_record` | _(memory only)_ |
| **Cowork Orchestrator** | Supervisor-style planning for the teammate crew: a goal decomposes into modality-routed steps (researcher/browser, operator/computer, builder/file, coordinator/text, reviewer/verify) with dependencies. Computer-use steps need human approval to claim and screenshot evidence to complete; failures retry under the primary or block honestly. | `cowork_orchestrate` | _(memory only)_ |
| **Outcome Verification & Change Gate** | Goals can carry a definition of done (criteria checked by test/command, file-exists hashing, or manual review — never the worker's own claim). An independent verifier (a different session than the worker, enforced) grades every criterion with recorded evidence; non-pass verdicts issue capped continuations and the cap blocks honestly. Workspace changes land as human-reviewed proposals — nothing merges without a non-proposer approver, and merging applies exactly the recorded writes. | `outcome_verify` | `outcome-verification/store.json` |
| **Budget Incidents** | Durable incident records over the spend ledger: warning at 80%, hard-stop at 100%, deduped per scope + month while open (a hard-stop supersedes an open warning). Resolution names an approver and applies any limit raise through the ledger itself, so the derived pause lifts by construction. Threshold crossings from `record_spend` open incidents automatically. | `wake_queue` (`incidents_*`) | `wake-queue/budget-incidents.json` |
| **External Agent Adapters** | Operator-declared external runtimes (CLI program, HTTP endpoint, MCP server) as validated descriptors: exactly one template, capabilities, env variable NAMES only, per-principal scoping (empty usableBy = owner-only). Specs are template-free; HTTP probes are real guarded checks; other probes report honestly as unwired. The registry never spawns or fetches by itself. | `external_adapters` | `external-adapters/store.json` |
| **Skill Learning** | Completed conversations become pending skill proposals (30-minute expiry, named decider, deterministic security scan — literal secrets, pipe-to-shell, destructive instructions block approval). Approved skills are immutable versions (v1, v2, …) with rollback-as-new-version; declared checks run recorded evaluations pinned to the exact version, with command checks executed only through the tool door's bounded runner. | `skill_learning` | `skill-learning/state.json`, `skill-learning/skills/<scope>/<slug>/v<n>.md` |
| **Computer Handoff** | Human takeover of the desktop: requested → taken → released/expired (10-minute windows; a taken window that lapses stays blocking until explicitly released — the clock never hands the keyboard back mid-sign-in). While a person holds control, every agent computer action refuses in every seat (tools, kernel, actuator, backend runner); screenshots/windows stay read-only. | `computer_handoff` | _(memory only)_ |
| **Compute Drivers** | Operator-declared execution environments — Kubernetes clusters (https endpoint, optional context/namespace), SSH hosts, the local container runtime — as validated descriptors with capabilities. Probes are real bounded checks (ssh batch, cluster-info, runtime version) recorded on the descriptor; `assert_ready` admits a driver only when enabled and freshly probed OK (configured fail-closed). Mission Control lists drivers and probes them inline. | `compute_drivers` | `compute-drivers/store.json` |
| **Lifecycle Hooks** | User-declared shell commands at SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, SubagentStart, and QueryEnd, with optional tool-name glob matchers. Every command is safety-scanned at save time (download-pipe-to-shell, recursive forced delete, credential-file and secret-store paths, encoded-payload shells are flagged needs-attention with a reason; Settings → Hooks surfaces every enabled flagged hook). Hooks run bounded under the platform shell with the JSON payload on stdin; a PreToolUse hook that exits non-zero or answers `{"decision":"deny"}` blocks the tool call, and every other dispatch is warn-only so a broken hook store never wedges a run. Settings → Hooks manages them; there is no agent tool door. | _(runtime dispatch)_ | `hooks/store.json` |
| **Harness Kernel** | The seven-wall gate every dispatched tool call passes: ① the Policy Gateway verdict (one evaluation per call), ② hazard scanning of arguments, shell lines, network targets and paths plus filesystem/process confinement, ③ a per-agent × per-tool rate bucket, ④ capability tickets (HMAC-sealed, attenuating, caveat-checked and use-consumed), ⑤ a whole-workspace checkpoint for destructive batches, ⑥ the governed executor, ⑦ a model-bound output seal and a hash-chained receipt. Refusals name the wall that refused, and the receipt chain is verifiable from the UI. | _(dispatch seam)_ | `harness/harness-state.json` |
| **Sub-agent Switchboard** | Fenced spawn of ephemeral sub-agents under a bounded mandate (objective, budget, wall clock, allowed tools, writable prefixes, success criteria) with depth, fan-out and company-wide live caps enforced in code, plus the correlated call intercom: a timeout-bounded question/answer pair between coworkers, a busy callee refused honestly, and wait cycles declined by construction. | `subagent_spawn`, `subagent_call`, `subagent_answer`, `subagent_settle` | `subagents/switchboard.json` |
| **Proactive Loop** | The standing-watch engine: signals from tasks, goals, responsibilities, approvals and spend scored on saturating curves; watches with severity floors, cool-downs and per-day caps; the governed initiative lifecycle (candidate → … → settled, parked/dismissed) with a daily dispatch fence; the nudge ladder (owner → manager → human); per-coworker heartbeats that act at most once per cycle; and the operating cadence with restart-safe occurrence ids. The Proactive hub in the inbox drives it. | _(IPC hub)_ | `proactive-loop/state.json` |
| **Company Template** | The ready-made company as data and derivation: a charter with DACI decision rights, an escalation ladder, meeting protocols and red lines; a thirteen-department atlas with KPI families and shared drives; the operating reviews, standup and board-pack shapes; and a validated roster of fully-specified seats. The bootstrapper instantiates it onto the teammate and goal registries (hire → responsibilities → watches → department goals → cadence) resumably and can dismantle it. | _(IPC hub)_ | `company-charter/company.json` |

**Status surface:** Settings → Policies → **Agent Systems** shows teammates and active routines, credential references (metadata only), lowest tool-trust scores, and open denial/approval/handoff counts, plus the guardian counts — rewind-classified actions (including irreversible), registered agents and whether the Agent Authority kill switch is active, sensitivity-routed dispatches, flight-timeline event count and chain verification, and live cowork plans — via the secret-free `agent-systems:status` IPC channel.

**Enterprise Mission Control:** the sidebar's **Mission Control** page is the one-view fleet surface — teammate roster, scoped spend budgets (warn 80% / hard-pause 100%), durable run handles, approval queues (routine + authority), governance verdict counts and recent decisions, vault/airgap/ledger posture, channel health, guardian counters, and lowest tool-trust scores. Operational actions inline on its cards act on the same governed services (pause/resume runs, set budget limits, resolve budget incidents with a named approver, revoke sandbox grants, probe compute drivers); only kill switch and vault switching stay in Settings → Policies. Every number comes from the same secret-free status bridges, and a missing bridge renders an honest empty state instead of invented values. Behind it sit the four mechanism families this app was built from: durable execution (hash-chained step journal, run control with retry/pause/kill, flight recorder), fleet management (goal graph with task leases, wake queue with spend budgets, teammate profiles + routines, cowork orchestration), identity & governance (per-agent principals, policy gateway, tool-trust scoring, agent authority with intent grants and kill switches), and the proactive coworker layer (watcher with attention posture, routines, handoffs) — plus the five guardian systems in the table above.

**Safety invariants across all twenty-nine:** deterministic typed code (no prompt-only faking); fail-closed authorization and dispatch; secret values never enter model context, logs, journal records, or IPC replies; stores live under the profile data root and never bridge the Personal ↔ Work vaults. Twenty-seven are reached as singletons through `agentSystems.ts` (Skill Learning, Computer Handoff, Effect Outbox, and Mandate Store export their instance from their own module and are re-exported there; Lifecycle Hooks exports its instance from its own module and is imported directly by the runtime, the sub-agent runner, and IPC); the per-run cost guards are created per run by `costGuardForRun`, and Portable Memory is a pure, stateless module (no instance, no filesystem) around the memory engine.

**Dual-vault Settings surface:** Settings → Policies shows the **Dual vault — Personal ↔ Work** card (`VaultCard` in `settings/agent-systems-card.tsx`): the active compartment, the airgap state, the receipt-ledger check, and explicit Switch-to-Personal / Switch-to-Work / airgap-toggle controls. Switching is user-initiated and never silent; the card is a window onto the vault bridge (`os.getState` / `switchVault` / `setAirgap`), not a second vault implementation.

**Kill-switch card:** the same Policies surface carries the **Kill switch** card (`KillSwitchCard`): engage with a reason (recorded in the signed state), and release only after re-authentication with the Secured Memory password — unlocking the vault at the release prompt is the fresh proof the gate mints from, so a bare button press can engage but never disengage. This governance kill switch is distinct from the Agent Authority kill switches in the table above, which are checked in-process before every dispatch.

**Models & providers configuration:** Settings → **Models** lists every model id the configured providers declare, grouped by provider (add / rename / remove a model id, pick the workspace default); adding a model opens the full provider dialog (kind, base URL, API key sealing, model ids, enable) even when no provider exists yet. Settings → **Providers** is the provider registry: add/edit, enable toggle, test against the live record, sync model ids, and confirmed removal (the provider's sealed key is deleted with it). A hosted provider still needs a key; a compatible provider pointed at a local endpoint is usable without one.

**Channels:** the channel service (`src/main/services/channels.ts`) starts enabled webhook channels that carry a token, and Telegram direct polling is live again — a sealed bot token is required to create or enable a Telegram channel, with a deny-by-default chat allowlist and explicit pairing. WhatsApp and email channel records have no direct transport in this build: they ride the unified gateway webhook plane, and the service says so instead of pretending a direct connection exists.

**In-built browser:** a real tabbed browser lives inside the app — tab strip (above the address bar, like a real browser) with favicons and loading state, secure address bar with bookmark toggle, Home/Back/Forward/Reload/Stop, find-in-page with match counts, zoom, a bookmarks bar, persistent history, and a downloads panel (files save under the app's downloads folder). Pages render as native views over the pane, sharing the agent browser's egress guard and permission denials.

**Proactive watcher & mode attention posture:** the watcher wakes on a budget, never on impulse. Each mode carries its own attention posture in `shared/modes.ts` — Personal Space (personal) allows 12 unprompted wakes/day with a 22:00–07:00 quiet window; Work Space (enterprise) allows 24 with 22:00–06:00 quiet. Inside quiet hours only urgent (overdue, waiting-on-a-person) signals break through; briefs defer to morning. As the day's wakes approach the budget, the events debounce widens (×2 at 75%, ×4 at 90%), and low-score event batches defer into the daily brief instead of interrupting. The persisted per-person quiet-hours setting and the mode posture share one shape and one enforcement point in the wake policy, and the person's own persisted quiet window outranks the mode posture default.

---

**Agent faces:** agent avatars are drawn from a stored seven-part face spec (`body.coat.eyes.mouth.ears.wear.colour`) under `src/renderer/src/app/components/os/modules/agents/faces/` — generated from the agent name, picked from 240+ ready-made faces across 13 cast rooms (including the five round-five rooms: studio, garden, harbor, kitchen, cosmos), or edited part by part. See [docs/agent-faces.md](docs/agent-faces.md).

---

## Setup & Commands (Verified)

```powershell
cd D:\selfimpulse\source
npm install
npm run brand           # Regenerate resources/icon.png, icon.ico, tray.png
npm run typecheck       # Sharded TypeScript check
npm run lint            # ESLint
npm run verify:files    # Entrypoint reachability check
npm run verify:no-ports # Ensure no hard-coded/open runtime server ports
npx vitest run --maxWorkers=2
npm run build           # Produces out/main, out/preload, out/renderer
npm run pack            # Packages unsigned desktop app to release/win-unpacked
npm run release:status  # Validate version, channel, and changelog alignment
npm run release:win     # Signed Windows NSIS installer (--require-signed)
```

### GPU Escape Hatch
On machines with faulty display drivers (e.g. `atidxx64.dll`), set `SELFIMPULSE_DISABLE_GPU=1` before launching `SelfImpulse.exe` to disable hardware acceleration cleanly.

---

## Permission Model & Security Notes

- **Permission modes (`plan`, `manual`, `auto`, `skip`; `src/shared/types.ts`):** enforced in the main process by the Nomos policy (`src/main/nomos/policy.ts`) at dispatch - ordered first-match rules, fail-closed. Plan mode is read-only and also filters the tool list in `src/main/agent/runtime.ts`. The person's own rules (`permissionRulesStore`) can deny a call outright or turn an allow into a human steer, and steered calls wait on the approval broker.
- **Invariants:** A hard denial (kill switch, identity, capability, protected location) cannot be overruled by a mode; a matching `deny` rule always overrides `allow`; workspace path traversal (`..`) is blocked; permission configuration is immutable to the agent runtime.
- **Content handling:** the content guard (`src/main/security/contentGuard.ts`) frames fetched web/file/tool content as untrusted data and makes a tool result unable to authorize a call - an authorization attempt only ever adds a human approval. The all-verb egress proxy is wired for renderer navigation and the MCP HTTP path; no production caller feeds it untrusted taint labels yet, so it evaluates `USER_DIRECT`.
- **Strict CSP:** Renderer loads static files from `out/renderer/index.html` with `object-src 'none'`, `base-uri 'none'`, and no remote script execution.

## License

SelfImpulse is proprietary software. See [LICENSE](LICENSE) for the terms: all rights reserved, and no permission is granted to copy, modify, distribute or use it except as expressly authorized in writing by SelfImpulse.

## Current Limitations

- **Code Signing:** Windows builds are unsigned unless `CSC_KEY_PASSWORD` / signing certificate is provided at build time.
- **Enterprise Compute Drivers:** the control plane's Kubernetes/SSH drivers in `src/main/enterprise/controlPlane/compute.ts` are declared fail-closed contracts (no cluster or host is contacted). Separately, the operator-declared compute drivers in `src/main/services/computeDrivers.ts` do run real bounded probes (`ssh`, `kubectl cluster-info`, `docker version`).
- **Updates:** there is no shipped update-signing key in this tree (`resources/release-signing-pub.pem` is absent), so the manual update check (`src/main/services/updater.ts`, wired in `src/main/ipc.ts`) verifies nothing and offers no update — it fails closed until a pinning key ships inside the app resources. Releases are manual installs; see `docs/build-and-release.md`.
