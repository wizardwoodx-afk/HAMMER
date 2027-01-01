# Security layers

Every layer below is first-party code in this repository. The rule across the
gates is fail-closed: when a check cannot run, the action is refused, and a
refusal names the layer that refused it. Where a check is deliberately
advisory (provider-side sensitivity routing below S3, lifecycle hooks) the code
says so and this page does not hide it.

## Layer map

| Layer | Code | Wired into the app? |
|---|---|---|
| Dispatch gates | `src/main/agent/runtime.ts`, `governed.ts`, `approvals.ts` | Yes - the main dispatch seam (sub-agent leaf runs share the gates) |
| Harness walls | `src/main/services/harnessKernel.ts`, `harnessBoundary.ts` | Yes - the dispatch seam in `runtime.ts` |
| Policy Gateway | `src/main/services/policyGateway.ts` | Yes - wall ① of the harness |
| Sentinel | `src/main/cothink/security/src/sentinel.ts` | Library surface; its test suite is the only consumer today |
| Protocol stack | `src/main/protocol/` | Library surface; no main-process code opens it today |
| Security shell & vaults | `src/main/securityShell/`, `src/main/security/vault.ts`, `src/main/services/{vaultSystems,chatVault,fileVault}.ts` | Yes - IPC and agent tools |
| Anti-tamper | `src/main/antitamper/` | Yes - packaged builds and window hardening |
| Audit & receipts | `src/main/audit/`, governance receipts, flight recorder, step journal, harness receipts | Yes |

## Dispatch gates

Before a tool runs, `runtime.ts` `executeToolCall` checks, in this order:

1. the agent-role policy (`governanceService.authorize`), the air-gap and
   neuro-symbolic gates, enterprise policy, and plan-mode restrictions;
2. Agent Identity (IAM, opt-in per actor, fail-closed once a binding exists),
   rewind classification and the per-run cost guard, Agent Authority (global
   kill switch, then registered agents), and sensitivity routing at the egress
   seam (S3 credential/financial material in outbound arguments is blocked);
3. the governance decision (`governToolCall` - risk tier and approval steer),
   then the person's permission rules (`permissionRulesStore`: a matching
   `deny` blocks outright, an `ask` turns an allow into a human steer);
4. a human approval (`approvals.request`, five-minute default TTL) when the
   call is steered, the PreToolUse hook point, the signed receipt barrier, and
   the harness walls below.

Denials never reach the tool: zero side effects, no approval prompt.

## Content handling and provenance

- **Content guard** (`src/main/security/contentGuard.ts`): retrieved web, file
  and tool content is framed as data (`<fetched-content origin="…"
  trust="untrusted" …>`) before it reaches the model, and a tool result can
  never authorize a tool call. When a result tries to, the directive ledger
  escalates the next matching call to a human; the guard can only add
  scrutiny, never waive it.
- **Provenance taint**: the all-verb egress proxy (`TaintEgressGuard` in
  `agent/os/zeroTrustKernel.ts`) accepts taint labels, and the memory graph can
  quarantine `UNTRUSTED_*` facts. In production the proxy is called with
  `USER_DIRECT` from renderer navigation (`window.ts`) and from the MCP HTTP
  egress path (`backend/mcp.ts` → `agent/os/egressHttp.ts`); no production
  caller marks content `UNTRUSTED_*` yet, so taint is wired at the boundary,
  not end-to-end.

## Harness walls

`HarnessKernel.run()` is the seven-wall pipeline every consequential act
crosses:

1. **policy** - the Policy Gateway verdict (`allow` / `ask` / `deny`).
2. **hazard** - the boundary scanner over args, shell lines, network targets
   and paths (`allow` / `redact` / `block`), plus confinement of paths and
   spawns.
3. **rate** - a per-agent × per-tool token bucket.
4. **capability** - an attenuating HMAC capability ticket: verify, check
   caveats, consume a use.
5. **checkpoint** - a whole-workspace photograph for destructive batches that
   name a workspace, with an honest rollback.
6. **execute** - the confined executor port, never a direct import.
7. **seal** - a model-bound output scan and a hash-chained receipt.

A blocked act fails with the specific wall that refused it. The kernel returns
blocked/ask outcomes instead of throwing for policy reasons; it throws only
for infrastructure faults. State (hazard reports, checkpoint manifests,
receipts) lives in `<profile>/harness/harness-state.json`; `verifyReceipts()`
re-walks the chain and never throws on tampered data.

## Sentinel

`SecuritySentinel` (`src/main/cothink/security/src/sentinel.ts`) is one facade
over the Personal Space security family: inbound screening, the outbound vault sweep,
the permit ladder, capability fences, the anomaly wall, the incident desk and
the control posture. It adds no detection logic of its own - it routes, counts
and reports, and all decisions come from the family modules. It is a library
surface: the main runtime does not hold one today, and its tests are the only
callers.

## Protocol

`src/main/protocol/` is a socket-free secure channel stack with no I/O:
versioned framing and bounded message splitting, a sliding anti-replay window,
a three-flight post-quantum hybrid authenticated handshake (ML-KEM-768 +
X25519 key agreement; Ed25519 + ML-DSA-65 signatures, both halves verified
before any session key exists), an AEAD session with rekey and forward
secrecy, channel multiplexing and heartbeat scheduling. The host supplies
transport, clock and nonce sources. No main-process code opens a session
through it today; its test suite is the consumer.

## Security shell and vaults

- `SecurityShell` (`src/main/securityShell/securityShell.ts`) owns one
  "unlocked" state over every attached secret-holding service. `unlock()` is
  all-or-nothing (a failure closes what already opened), `lock()` closes in
  reverse order, and `AppLockController` locks on idle timeout and (by
  default) a hidden window; the app also locks the shell on OS suspend. The
  IPC plan is schema-validated,
  rate-limited, unlock-gated, and accepts only the main window's main frame as
  sender.
- The live shell composes the encrypted credential vault
  (`src/main/security/vault.ts`, AES-256-GCM file store, OS-keychain key when
  available) and password-locked secured memory.
- `vaultSystems.ts` gives the conversation vault (`chatVault.ts`: prekey
  establishment, double-ratchet sealing, hash-chained sealed transcript) and
  the file vault (`fileVault.ts`: sealed `.sifv` records, per-record keys,
  sealed tree manifests, upload scan/quarantine pipeline) their keys from the
  `ciphercore` key hierarchy under `<profile>/key-hierarchy`.
- Renderer sessions are deny-by-default (`security/sessionPolicy.ts`):
  camera, microphone, geolocation and the rest are refused; the only grant is
  the clipboard write the copy buttons use, and only to the app's own document.
  `<webview>` attachment is refused on every web contents.

## Anti-tamper

`src/main/antitamper/` holds the tamper-evidence layers:

- **Integrity manifest** (`manifest.ts`) - a signed canonical file list folded
  into a Merkle root, verified fail-closed; a watchdog re-verifies the packaged
  tree on an interval only when the manifest and public key are actually
  shipped (they are build outputs, so an absent pair is reported, never faked).
- **Canaries** (`canary.ts`) - per-install tokens, honeypot exports and
  tamper-evident objects. A trip is sticky: the install is marked compromised
  and registered secret caches are wiped. The honeypot exports are deliberate
  decoys and must not be "implemented".
- **Anti-debug** (`antidebug.ts`) - inspector/environment/timing/stack
  detectors and the integrity policy executor.
- **Licenses** (`license.ts`) - sealed, machine-bound, offline verification
  with expiry grace, revocation and a rollback watermark.
- **Obfuscation** (`obfuscation.ts`) - build-time string sealing, syntax gate
  and structural fingerprint.
- **Electron hardening** (`electron/`) - fuse plan, CSP baseline and
  `webPreferences` baseline, consumed by `window.ts` and audited against the
  real configuration.

`bootAntiTamper()` runs only in packaged builds: it installs the canary
listener, sweeps for a debugger (15 s after startup, then every five minutes)
and arms the manifest watchdog; a violation locks the security shell with
reason `policy`.

## Audit

- `runtimeAudit` appends typed events to a hash-chained JSONL ledger
  (`<profile>/audit/runtime.jsonl`), rotated in segments with signed head
  anchors, and verifies the chain on read. It is flushed during shutdown.
- Governance records tool decisions, signed receipts bracket high-impact
  effects (intent before, result after), the flight recorder keeps a
  hash-chained timeline, and the step journal records each dispatch.
- The harness receipt chain is a second, kernel-local record the UI can
  verify independently.

A ledger line is evidence, not a permission: nothing in the app consults the
audit trail to decide whether an action may run.
