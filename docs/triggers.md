# Triggers

Status: main-process runtime and IPC wired, with a renderer surface in Schedule → Trigger
runtime (`TriggerRuntimePanel` calls `triggers.status/reload/dispatchEvent`). The engine admits
and queues deliveries, but the runtime port that would start an agent run is still unimplemented.

The trigger system turns a workspace into **company-as-code**: one YAML manifest declares
the workspace, its agents, skills, connectors and triggers; a trigger engine
authenticates and filters events before anything can run; a connector policy
resolver answers Allow / Ask / Block; and a durable leased queue makes sure an
admitted event is not run twice across a restart.

It is deliberately **not an executor**. It never starts a model, calls a tool or
approves anything. The only way out is `TriggerRuntimePort`, and that port has
no implementation in this slice.

The mechanisms are the company-as-code pattern: a declarative workspace
manifest, a deterministic admission pipeline, a connector policy resolver and a
durable leased queue. Nothing was copied: the schemas, storage, admission
pipeline, policy resolver and queue here are first-party code built around this
app's own primitives (`yaml`, `zod`, the atomic JSON writer and the existing cron
engine).

## Where it lives

- `src/main/triggers/schemas.ts` - manifest zod schemas, limits and cross-reference checks.
- `src/main/triggers/manifest.ts` - YAML parsing, actionable errors and immutable revisions.
- `src/main/triggers/filter.ts` - the deterministic pre-LLM payload filter.
- `src/main/triggers/policy.ts` - pure connector operation policy resolution.
- `src/main/triggers/webhook.ts` - HMAC, timestamp and nonce verification.
- `src/main/triggers/events.ts` - delivery shapes, canonical JSON and fingerprints.
- `src/main/triggers/state.ts` - the persisted workspace state document and queue helpers.
- `src/main/triggers/store.ts` - atomic per-workspace persistence and the append-only log.
- `src/main/triggers/triggerEngine.ts` - admission, dedupe, cooldown, concurrency, lease/ack.
- `src/main/triggers/ports.ts` - the runtime seam.
- `src/main/triggers/index.ts` - the barrel and profile-path helpers.
- `src/main/triggers/*.test.ts` - the unit tests (61 at the time of writing).

## Manifest

`TriggerManifestSchema` is the typed shape of a `company.yaml`. It is parsed
with the `yaml` dependency and validated with `zod`; unknown keys are refused
everywhere (`.strict()`), so a typo cannot silently do nothing.

```yaml
version: 1
workspace:
  id: acme
  tenant: acme-inc
  name: Acme Support
agents:
  - id: support
    name: Support Agent
    instructions: Help customers politely.
    model: { provider: local, name: default }
    skills: [triage]
    connectors: [gmail]
    tools: [files.read]
    triggers: [mail, daily, hook]
    permissions:
      connectors:
        gmail: ask
      operations:
        - match: "gmail.send*"
          action: ask
skills:
  - id: triage
    name: Triage
    instructions: Classify the request first.
connectors:
  - id: gmail
    provider: google
    secretEnv: GMAIL_TOKEN      # a secret *name*, never the value
    defaultAction: ask
    operations:
      - match: "search"
        action: allow
      - match: "send*"
        action: ask
triggers:
  - id: mail
    type: connector_event
    agent: support
    connector: gmail
    event: message.received
    filter:
      from: { not: [noreply@acme.test] }
  - id: daily
    type: schedule
    agent: support
    cron: "0 0 9 * * *"        # six fields, UTC
  - id: hook
    type: webhook
    agent: support
    secretEnv: HOOK_SECRET
    maxBodyBytes: 262144
    timestampToleranceSeconds: 300
  - id: app-ping
    type: app_event
    agent: support
    app: slack
    event: "message.*"
  - id: merge
    type: change_request
    agent: support
    base: main
permissions:
  defaultAction: ask
  operations:
    - match: "gmail.delete*"
      action: block
```

### What the manifest declares

| Key | Meaning |
| --- | --- |
| `workspace.id`, `workspace.tenant` | Identity. Both are path-safe ids and must match the store directory the engine runs against. |
| `agents[]` | `id`, `name`, `instructions`, `model { provider, name }`, `skills`, `connectors`, `tools`, `triggers`, `permissions`. |
| `skills[]` | Reusable instruction/tool bundles referenced by agents. |
| `connectors[]` | `id`, `provider`, `account`, `secretEnv`, `defaultAction`, `operations[]`. |
| `triggers[]` | One of `schedule`, `webhook`, `connector_event`, `app_event`, `change_request`. |
| `permissions` | Workspace connector default and fully-qualified operation rules. |

Every trigger also has `enabled` (default `true`), `prompt`, `filter`,
`concurrency` (default 1, max 32), `cooldownSeconds` (default 0) and
`dedupeWindowSeconds` (default 86400).

### Loading and reloading

```ts
const loader = new TriggerManifestLoader({ file: join(root, 'company.yaml') })
const revision = await loader.load()   // first load
const next = await loader.reload()     // re-read; new revision only if content changed
loader.revision()                     // current revision, never half-updated
```

A revision is `{ revision, file, hash, loadedAt, manifest }`, frozen together
with the whole parsed manifest. Reloading changed content publishes a new
frozen object; callers holding the old revision keep a consistent snapshot.
Unchanged content returns the same object. A failed reload throws and leaves
the previous revision current.

Errors are `TriggerManifestError` with `file` and `issues: { path, message }[]`.
The message looks like:

```
company.yaml: triggers.0.cron: trigger "mail" has an invalid cron: expected 6 fields (sec min hour dom mon dow), found 3; agents.0.skills.0: agent "support" references unknown skill "missing"
```

YAML syntax errors are reported with line and column, files over 4 MiB are
refused before parsing, and cross-reference checks (duplicate ids, unknown
skill/connector/trigger/agent references, invalid cron) run as part of the same
validation.

## Trigger engine

`TriggerEngine` is the admission boundary. `admit(delivery)` takes one
delivery - `schedule`, `webhook`, `connector`, `app` or `change_request` - and
walks this pipeline:

1. **Declared and enabled.** Unknown, disabled or wrong-kind triggers are refused.
2. **Workspace match.** The manifest's tenant/workspace must equal the store's.
3. **Source authentication and envelope match.**
   - Webhook: byte limit, HMAC, timestamp tolerance, nonce.
   - Schedule: `scheduledFor` must be a real slot of the trigger's cron.
   - Connector/app: the connector/app id and event glob must match.
   - Change request: only `merged: true`, and only the watched base branch.
4. **Deterministic filter.** Every `filter` entry must match the payload. This is
   plain TypeScript - no model, no tools, no queue write - so a rejected event
   can never become a run.
5. **Identity and admission.** In one atomic state write: consume the webhook
   nonce, check the fingerprint, check the cooldown, check the per-trigger
   concurrency cap, then enqueue.

The result is either
`{ admitted: true, triggerId, eventId, fingerprint, queuedAt }` or
`{ admitted: false, triggerId, reason, detail }` with a reason such as
`filtered`, `duplicate`, `replay`, `cooldown`, `busy`, `stale-timestamp`,
`invalid-signature`, `not-scheduled`, `source-mismatch` or `not-merged`.

### Filters

`filter` maps a dot path in the payload to a value or exactly one operator:

```yaml
filter:
  from: customer@example.com       # equality
  action: { not: [closed] }        # equals none of
  state: { in: [opened, reopened] }# equals one of
  body.repo: { exists: true }      # present and not null
  ref: { prefix: [refs/heads/release/] }
```

Values compare as text (`true`, `3` and `"3"` behave the same). A missing or
null path reads as an empty string for the text operators; `exists` is how you
distinguish absent from present. Path lookup only follows own properties, so a
filter cannot reach a prototype. For non-webhook events the filter subject is
the payload plus authoritative envelope fields (`connector`, `event`, `app`,
`base`, `merged`, `scheduledFor`), added after the payload so it cannot be
spoofed by the sender.

### Dedupe, cooldown and concurrency

- **Fingerprint**: SHA-256 over trigger id, delivery kind and either the
  source's stable event id or canonical JSON of the payload (plus the cron slot
  for schedules). Object key order does not change the fingerprint.
- **Dedupe**: an admitted fingerprint blocks repeats for
  `dedupeWindowSeconds`. A refused event is not recorded, so it can be retried.
- **Cooldown**: `cooldownSeconds` is measured from the last admitted event of
  that trigger.
- **Concurrency**: active (unexpired) leases of the trigger must be below
  `concurrency`; otherwise the new event is refused as `busy` rather than
  queued.

## Signed webhooks

Headers (case-insensitive):

```
x-triggers-signature: v1=<hex HMAC-SHA256>
x-triggers-timestamp: <integer epoch seconds>
x-triggers-nonce:     <8-128 chars of [A-Za-z0-9._:-]>
```

The signed string is `${timestamp}.${nonce}.${rawBody}`. Verification checks
the UTF-8 body size first, then the timestamp skew against
`timestampToleranceSeconds`, the nonce shape, and the HMAC with
`crypto.timingSafeEqual`. The nonce is remembered until
`timestamp + tolerance`, so after that point the request is stale anyway.
`verifyTriggerWebhook` can use an injected replay store
(`MemoryTriggerWebhookReplayStore` for standalone use); the trigger engine
persists nonces in workspace state instead, which keeps replay protection
across restarts. Secrets are resolved by name through the engine's `secrets`
callback - never read from the manifest.

## Connector operation policy

`resolveConnectorOperationPolicy(input)` is pure and does not execute anything.
Rules come from three scopes:

- workspace rules match the qualified path (`gmail.send_email`),
- connector rules match the operation (`send*`),
- agent rules match the qualified path and narrow one agent.

When several rules match, the **strictest** action wins: `Block > Ask > Allow`.
Order and specificity never weaken a guardrail. With no matching rule the
default resolves in this order: agent connector default, connector default,
workspace default (itself defaulting to `ask`, not `allow`).

```ts
const decision = resolveManifestConnectorPolicy(manifest, {
  agentId: 'support',
  connectorId: 'gmail',
  operation: 'send_email'
})
// decision.action -> 'ask'
```

`match` is an anchored, case-insensitive glob where only `*` is special. An
invalid rule cannot load: the manifest schema refuses it, so the resolver never
has to fail open.

## Event queue: lease, ack, restart

Admitted events are persisted with `status: 'pending' | 'leased' | 'done'`.
The runtime-facing calls are:

```ts
const engine = await TriggerEngine.open({ store, manifest, secrets })

const leased = await engine.lease({ owner: 'main-process', leaseMs: 300_000 })
if (leased.leased) {
  // ... hand leased.event to the runtime ...
  await engine.ack({ leaseId: leased.leaseId, owner: 'main-process', outcome: 'completed' })
  // or, if the runtime refused to start:
  await engine.release({ leaseId: leased.leaseId, owner: 'main-process', reason: 'runtime unavailable' })
}
```

- `lease` takes the oldest pending event, skipping triggers at their
  concurrency cap. It first reclaims expired leases. A live lease is never
  handed out twice, so restarting the process cannot double-run it.
- `ack` marks the event done. It refuses an unknown lease, a lease owned by
  another process, an expired lease, and a second ack (`already-acked`). An
  acked event keeps its final lease record for correlation.
- `release` puts the event back to pending so it can be retried immediately.
- `recover()` (also run by `open()`) returns expired leases to pending and logs
  each one.

Guarantee: exactly one owner while a lease is valid; at-least-once after the
lease expires. A run that outlives its lease can be retried, so runtimes must
be idempotent or renew before expiry (lease renewal is not in this slice).

## Runtime seam

`TriggerRuntimePort` is the only exit:

```ts
interface TriggerRuntimePort {
  startRun(request: TriggerRunRequest): Promise<TriggerRunStart>
}
```

`TriggerRunRequest` carries the tenant/workspace, event id, trigger id, an
agent view (`id`, `name`, `model`, `skills`, composed `instructions`), the
admitted payload and the lease (`id`, `owner`, `expiresAt`). `startRun` answers
`{ accepted, runId?, reason? }`.

A future runtime would consume it like this:

1. call `lease()`;
2. call `startRun()` with the leased event;
3. on refusal or throw, `release()`;
4. on run completion, `ack()` with the outcome.

Every run started this way still crosses Nomos and the approval broker like any
other agent action; the port does not grant authority.

## Persistence

```
<profile>/triggers/<tenantId>/<workspaceId>/state.json
<profile>/triggers/<tenantId>/<workspaceId>/trigger-log.ndjson
```

`triggerDirectory()` and `triggerWorkspaceDirectory(tenant, workspace)`
resolve these from `getPaths()`. The store itself takes an injected `rootDir`,
so tests use a temp directory.

`state.json` holds the queue, lease records, dedupe fingerprints, cooldowns and
webhook nonces. It is written through the app's atomic JSON writer (unique temp
file, fsync, rename) under a per-file chain, so concurrent admit/lease/ack calls
cannot interleave a read-modify-write. Tenant and workspace ids are path-safe
single segments, and a state file whose ids disagree with its directory is
refused (`store/workspace-mismatch`) rather than trusted.

`trigger-log.ndjson` is append-only: each entry is one JSON line, written and
fsynced, and the file is never rewritten. Entries are `admitted`, `rejected`,
`leased`, `acked`, `released` or `lease-expired` with trigger, event,
fingerprint, reason and a bounded detail string. A crash between the state write
and the log append can lose that one audit line; the state itself is never
half-written.

## Tests

The suite next to the module covers:

- manifest validation errors (unknown key, YAML syntax, missing references,
  duplicate ids, invalid cron, bad filter operators);
- immutable revision reload, unchanged reload and failed-reload retention;
- webhook signature, tampering, wrong secret, stale/future timestamp, missing
  header, size limit, malformed nonce/signature and replay store;
- filter rejection before any queue write;
- dedupe by event id and by payload, cooldown, per-trigger concurrency;
- cron slot admission, connector/app/change-request envelope matching;
- lease/ack/release, wrong owner, expired lease, restart recovery and stale-lease
  ack refusal;
- policy precedence (`Block > Ask > Allow`) and manifest policy integration;
- tenant/workspace isolation and a copied state file being refused;
- concurrent admissions serialized into a valid state document;
- the append-only log never being rewritten.

Run scoped:

```
npx vitest run src/main/triggers --maxWorkers=2
npx eslint src/main/triggers
```

## Gaps in this slice

- No `TriggerRuntimePort` implementation; runs cannot start yet.
- Renderer/IPC surface exists (`schedule/trigger-runtime-panel.tsx` + preload `triggers`), but the
  runtime port gap means admitted events cannot start runs yet.
- No cron ticker: the engine validates and admits a delivered slot; a scheduler
  that calls `admit()` for due slots is future wiring.
- No connector/app event subscription adapters; deliveries are accepted from
  trusted in-process callers.
- No lease renewal. A run longer than its lease can be retried.
- Cross-process write coordination relies on atomic rename, not a lock file; two
  processes writing the same workspace concurrently can still lose an update.
  A future slice should add an inter-process lease around the state file.
- Connector policy is a resolver only; nothing executes a connector operation.
