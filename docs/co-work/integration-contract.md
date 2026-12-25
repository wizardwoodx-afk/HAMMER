# SI-MODE/1 — the integration contract

Both modes implement this contract. It is defined once, here, and the types
live in `src/shared/cowork.ts`; nothing in the contract is specific to one
mode's screens.

## Identity

- Mode ids: `co-think` | `co-work`. This mode is `co-work`.
- Object ids are opaque strings, prefixed by the mode that owns them
  (`cowork-case_…`). **A path is never an authority.**
- Times are ISO-8601 UTC at the boundaries. Schedules store their own timezone
  and DST policy.

## Security context

```
SecurityContext { id, mode, principalId, workspaceId, organizationId?, policyVersion }
```

Every read, search, count, file, index, context retrieval, approval, event
stream, mutation, export and background job is checked against it.

## Task states

```
draft | scoped | planned | waiting-input | waiting-approval | waiting-dependency
      | queued | running | verifying | completed | partial | unknown
      | blocked | failed | cancelled
```

`completed` is a claim about evidence, not about effort.

## Task

```
Task { schemaVersion: 1, id, mode, contextId, ownerId, goal,
       constraints: string[], successCriteria: string[], state, revision,
       createdAt, updatedAt }
```

## The engine seam

```
EngineRunRequest { schemaVersion: 1, taskId, contextId, mandateId,
                   harnessVersion, prompt, workspaceRef, capabilityIds: string[],
                   budgetRef?, correlationId }
EngineRunHandle  { runId, taskId, engineSessionId, acceptedAt }
EngineEvent      { schemaVersion: 1, eventId, runId, sequence, kind, occurredAt, payload }
```

The port has four methods: `capabilities()`, `submit(request)`,
`inspect(runId)`, `events(runId, afterSequence?, abortSignal?)` and `cancel(runId,
reason)`.

Events are replayable and deduplicated by `runId`/`eventId`, and ordered by
`sequence`. A gap in the sequence requires reconciliation, not a guess. A
feature the adapter cannot support is reported as unsupported rather than
silently emulated.

A permission reply is a separate authorized adapter operation. It is never an
event the adapter answers on its own.

## Outcome

```
Outcome { schemaVersion: 1, taskId, runId?, status, evidenceIds: string[],
          unresolved: string[], createdAt }
status ∈ verified | partial | failed | unknown | needs-human
```

## Host module

```
registerMode(hostServices) -> disposable registration
```

The registration exposes the mode definition, its commands, its lazy views,
its settings, its availability and its migration requirements.

`HostServices` carries the engine, identity, approvals, credentials,
notifications, the clock, artifact access and domain-scoped persistence. Each
port advertises the capability and contract versions it supports, and runtime
validation rejects an incompatible major version.

## Boundaries between modes

No module mutates the other mode's memory, tasks, credentials, database or
browser profile. Shared base schema implementations are provisional until the
integration owner consolidates them; shared bytes count once.
