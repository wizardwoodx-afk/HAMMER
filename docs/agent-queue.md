# Agent task queue

Durable, per-agent FIFO task queue for the SelfImpulse agent runtime. It owns
ordering, leases, retries, pause/resume, cancellation, reassignment and the
on-disk record. It never runs an agent or a tool: `QueueRuntimePort` is the only
execution seam.

Source: `src/main/agent/queue/` · Tests: `src/main/agent/queue/*.test.ts`

## Design decisions

- **One JSON document per agent** under `<profile>/agent-queue/`, not a shared
  journal. An operation is always addressed to one agent id; the store opens
  only that agent's file and refuses a document whose `agentId` disagrees with
  the file. That makes isolation structural instead of a filter that could be
  forgotten.
- **Atomic writes.** Every save goes through the app's `atomicWriteJson`
  (unique temp file, fsync, rename with the Windows retry policy). Every
  read-modify-write for a file runs on a per-file promise chain, so concurrent
  claims or acks cannot interleave and lose an update.
- **Case-safe file names.** The file is `<agentId>-<sha256(agentId)[0..12]>.json`.
  `Agent` and `agent` are different agents but the same file on a
  case-insensitive volume; the digest keeps them apart.
- **Single writer.** Operations on one `AgentTaskQueue` instance are serialized
  through one chain, so recovery can never interleave with the operation after
  it. Electron has one main process; multi-process writers are out of scope.
- **No execution, no filesystem artifacts.** The queue hashes artifact content
  the caller already holds. It never resolves a path, reads a file or spawns
  anything.

## Storage layout

```
<getPaths().root>/agent-queue/
  agent-a-3f2c1d9a8b7e.json
  agent-b-91aa0c4e77d2.json
```

`AgentQueueStore` resolves the profile lazily (`agentQueueDirectory()`), so the
module is usable in tests without Electron by injecting `rootDir`. A missing
file is an empty queue; unreadable JSON or a schema violation is
`queue/corrupt` (never silently treated as empty); a document copied into
another agent's file is `queue/agent-mismatch`.

## Document model

`QueueDocument` (`schemas.ts`):

| Field | Meaning |
| --- | --- |
| `version` | Document format, currently `1`. |
| `agentId` | Owner; must match the file. |
| `paused` | Claims stop; enqueue/ack/nack/cancel keep working. |
| `sequence` | Monotonic counter; FIFO is "smallest eligible sequence first". |
| `items` | FIFO entries plus retained terminal history. |
| `transferReceipts` | Transfer id → proof the target agent accepted a reassignment. |

Each `QueueItem` carries its `agentId`, `sequence`, `status`
(`queued | running | succeeded | failed | cancelled`), the opaque `task`
(`kind`, optional `title`, JSON-safe `input`, optional `artifactName`),
`attempts`/`maxAttempts`, timestamps, the current `lease` (token, owner,
claimedAt, expiresAt), `nextEligibleAt` for backoff, `lastError`, `summary`, the
artifact integrity record, `finishedAt`, and the `transferOut`/`transferIn`
bookkeeping used only during reassignment.

## API

```ts
const queue = new AgentTaskQueue({ rootDir?, store?, limits?, clock?, idFactory? })

queue.enqueue(agentId, { task, maxAttempts?, id? })        // -> QueueItem
queue.claim(agentId, owner)                                // -> QueueClaim | null
queue.ack(agentId, itemId, leaseToken, { artifact?, summary? }) // -> QueueItem
queue.nack(agentId, itemId, leaseToken, { error?, retryable? }) // -> QueueItem
queue.pause(agentId) / queue.resume(agentId)               // -> QueueSnapshot
queue.cancel(agentId, itemId, reason?)                     // -> QueueItem
queue.reassign(agentId, itemId, targetAgentId)             // -> QueueItem
queue.recover(agentId)                                    // -> QueueRecoveryReport
queue.prune(agentId, { retainFinishedMs?, maxFinishedItems? }) // -> number
queue.snapshot(agentId)                                   // -> QueueSnapshot (read-only)
```

Failures are `AgentQueueError` with a stable `code` (`queue/full`,
`queue/not-found`, `queue/lease-mismatch`, `queue/not-claimable`,
`queue/terminal`, `queue/invalid-agent`, `queue/corrupt`, …).

`QueueClaim` is the hand-off to the runtime: `{ agentId, itemId, attempt,
task, lease: { token, owner, claimedAt, expiresAt }, enqueuedAt }`.

## Lifecycle

```
        enqueue
           │
           ▼
        ┌──────┐   claim (lease + attempts+1)   ┌─────────┐
        │queued│ ─────────────────────────────▶ │ running │
        └──────┘ ◀───────────────────────────── └─────────┘
           ▲        nack (backoff or fail)          │
           │                                        │ ack
           │ cancel                                 ▼
           │                                   ┌───────────┐
           └──────────────────────────────────▶│ succeeded │
                                                └───────────┘
   cancel / nack at cap / lease expiry at cap
           │
           ▼
     ┌──────────┐  ┌───────────┐
     │ failed   │  │ cancelled │
     └──────────┘  └───────────┘
```

- A claim is refused while `paused`, while `maxConcurrentLeases` runs are
  active, or when nothing is eligible. An item in retry backoff does not block
  the items behind it.
- `ack` and `nack` require the item to be `running` under exactly the current
  token. A stale token is `queue/lease-mismatch`; a finished item is
  `queue/not-claimable`. That is what makes a double ack impossible: two acks
  race through the file chain and exactly one sees the live lease.
- `nack` retries with `min(base * 2^(attempts-1), cap)` until `maxAttempts`,
  then fails. `retryable: false` fails immediately.
- `cancel` accepts queued or running items, revokes a running lease and refuses
  anything already terminal.
- `maxAttempts` is per item but clamped to the configured ceiling.

## Recovery policy

`recover()` runs explicitly and at the start of `claim`, `cancel` and
`reassign`. It is idempotent and never acks.

| Situation found on disk | Action |
| --- | --- |
| Running item, lease not expired | Left alone. |
| Running item, lease expired, `attempts < maxAttempts` | Lease revoked, item requeued with exponential backoff (`lastError = "lease expired; retry scheduled"`). |
| Running item, lease expired, `attempts >= maxAttempts` | Failed with `lastError = "lease expired after N attempt(s)"`. |
| Source item marked `transferOut`, target has the receipt/item | Source copy removed (transfer completed). |
| Source item marked `transferOut`, target has nothing | Rolled back to `queued`; a previously running item gets backoff. |

An ack that arrives after expiry **but before recovery** is accepted: the work
really finished and nobody else holds the item. Once recovery has reclaimed it,
the old token is dead. Execution is therefore at-least-once, acknowledgement
at-most-once (`QueueRecoveryReport` lists what happened).

## Reassignment protocol

Moving an item between two agent files is a three-phase protocol, because a
crash between writes must not duplicate or lose it:

1. **Mark source** – set `transferOut = { id, toAgentId, fromStatus,
   fromNextEligibleAt }`, revoke any lease, keep the item out of claims.
2. **Write target** – append a copy with a fresh sequence at the target tail,
   plus `transferReceipts[transferId]`. Idempotent: an existing receipt or
   `transferIn` is a no-op.
3. **Remove source** – delete the marked item.

Crash windows: after 1, recovery rolls the source back (target has no receipt);
after 2, recovery removes the source (target has the receipt). The old lease
token is invalid from phase 1, so the previous owner cannot ack. Receipts are
capped at 512, oldest first, and are never needed after the source is clean.

## Bounds

`DEFAULT_QUEUE_LIMITS` (all overridable per queue, validated by
`normalizeQueueLimits`):

| Limit | Default | Range |
| --- | --- | --- |
| `maxDepth` (active items per agent) | 100 | 1–10 000 |
| `maxAttempts` | 3 | 1–100 |
| `leaseMs` | 120 000 | 1 000–86 400 000 |
| `backoffBaseMs` | 1 000 | 0–86 400 000 |
| `backoffMaxMs` | 60 000 | ≥ base |
| `maxConcurrentLeases` | 1 | 1–64 |

The document itself is capped at 10 000 retained items; terminal history is
removed with `prune` (default: keep 7 days / 200 finished items), not counted
against `maxDepth`.

## Artifact integrity

On ack the caller may pass `{ content: string | Uint8Array, name?, mimeType? }`.
The queue computes SHA-256 over the bytes (`TextEncoder` for strings, so the
byte count is UTF-8 length, not character count) and records
`{ sha256, bytes, name?, mimeType?, recordedAt }`. Names fall back to the
task's `artifactName`. Nothing is read from disk or executed; verifying an
artifact later means re-hashing the bytes and comparing.

## How the runtime consumes it

`QueueRuntimePort` (`ports.ts`) is the only seam; no implementation lives in
this slice. A runtime loop would look like:

```ts
// pseudo-code: one drainer per agent, owned by the agent runtime
for (;;) {
  const claim = await queue.claim(agent.id, runtimeId)
  if (!claim) break                       // paused, empty, or all runs active

  const started = await port.startRun({
    agentId: claim.agentId,
    itemId: claim.itemId,
    attempt: claim.attempt,
    lease: claim.lease,
    task: claim.task
  })

  if (!started.accepted) {
    await queue.nack(agent.id, claim.itemId, claim.lease.token, {
      error: started.reason ?? 'runtime refused the run'
    })
    continue
  }
  // The run continues elsewhere; its completion handler calls:
  //   success -> queue.ack(agentId, itemId, leaseToken, { artifact, summary })
  //   failure -> queue.nack(agentId, itemId, leaseToken, { error })
}
```

Operational notes for the runtime:

- Keep the lease token with the run; never ack with a token from an earlier
  attempt.
- Renew by re-claiming only after the item is reclaimed; there is no lease
  extension in this slice, so `leaseMs` must exceed the longest expected run.
- On `cancel`/reassign/expiry the queue revokes the lease first; a late ack is
  rejected, so the runtime should also stop the run (`cancelRun`) when it can.
- One drainer per agent preserves FIFO; concurrent claims are safe but
  `maxConcurrentLeases` controls how many can be running.
- Call `prune` periodically for long-lived agents.

## Not in this slice

- `QueueRuntimePort` implementation, IPC/preload exposure, renderer UI.
- Lease renewal/heartbeat (a long run should either finish inside `leaseMs` or
  be retried; recovery is at-least-once).
- Cross-process file locking (single Electron main process assumption).
- Queue-level metrics/event emission (the runtime can derive them from
  `QueueSnapshot` and `QueueRecoveryReport`).
