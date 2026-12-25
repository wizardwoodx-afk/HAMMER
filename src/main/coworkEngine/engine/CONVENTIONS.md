# Work Space Engine — Engineering Conventions (MANDATORY)

This document is binding for every contributor (human or agent) to `@cowork/engine`.
Read it fully before writing a single line. Violations are integration blockers.

---

## 1. Architectural Invariants

1. **Pure core.** The engine never imports Node/Bun built-ins and never
   touches `process`, `fs`, `network` directly. All environment capabilities
   flow through the `Host` port (`src/host/types.ts`) and the transport ports
   (`src/host/llm.ts`, `src/host/web.ts`), injected by the application shell
   (the Electron main process). The only external dependency of the engine is
   `zod`.
2. **Hexagonal boundaries.** Cross-module type contracts live in `src/shared/`
   and `src/{module}/ports`-style public interfaces. A module may import from
   `shared/`, `host/`, `events/`, `storage/` and its OWN directory freely. A
   module may import concrete logic from another module ONLY through that
   module's `index.ts` barrel, and only in the composition layer
   (`runtime/`). Feature modules must not import each other's internals.
3. **Event sourcing.** Every state mutation of a run is expressed as an
   immutable, hash-chained event appended to the `EventLedger`
   (`src/events/ledger.ts`). Events are the single source of truth; state
   objects are projections of events. Never mutate an event after append.
4. **Determinism.** Anything serialized into a prompt, an event payload, or a
   hash must go through `stableStringify` (`src/shared/json.ts`). Maps are
   sorted by key, object keys are sorted, IDs are stable. The same event log
   must produce byte-identical output on every machine.
5. **Deny-by-default security.** Every capability that touches the world
   (files, shell, network, memory writes, skill installs) passes the
   governance permission gate first. Read-only operations may bypass the user
   prompt but never bypass policy.

## 2. TypeScript Rules

- `strict` is on. `noUncheckedIndexedAccess` is on — index access yields
  `T | undefined`; narrow it (`arr[i] ?? fallback`, `if (!x) return ...`).
- **No `any`.** Use `unknown` + narrowing, or generics. The linter of truth is
  `bunx tsc --noEmit` from the engine root; your code must pass it.
- Type assertions (`as`) only at documented parse boundaries, each with a
  `// SAFETY:` comment explaining the invariant.
- `verbatimModuleSyntax` is on: use `import type` for type-only imports.
- Prefer discriminated unions + exhaustive `switch` with a
  `default: assertNever(x)` exhaustiveness check (`src/shared/errors.ts`
  exports `assertNever`).
- Public API surfaces are exported through each module's `index.ts` barrel
  with explicit named exports (no `export *`).
- Every exported symbol carries JSDoc. Format:

```ts
/**
 * One-line summary in imperative mood.
 *
 * Longer explanation when the behavior is subtle. Explain WHY, cite the
 * design doc section when relevant (e.g. "Spec §3.1: resultRef stores
 * results in the run store instead of the context").
 *
 * @param a - meaning, constraints
 * @returns meaning, failure modes
 * @throws {EngineError subtype} when
 * @example
 * ```ts
 * const out = bindArgs({ id: "$s2.result.id" }, results);
 * ```
 */
```

- Internal helpers still get one-line JSDoc. No bare undocumented exports.

## 3. Naming & Files

- Files: `camelCase.ts`, named after the primary export
  (`plannerValidate.ts` may export several helpers around validation).
- Directories: lowercase single word or camelCase (`shared`, `policyEngine`).
- Identifiers: `PascalCase` types/classes/components; `camelCase`
  functions/variables; `SCREAMING_SNAKE_CASE` for module-level constants;
  prefix interfaces with `I` **only** for ports already named that way in
  foundation (`IGateway`); elsewhere plain names.
- Event names: `domain.verb_past` (`step.dispatched`, `context.compacted`).
- Tool names: `family.action` (`fs.read`, `shell.run`, `mcp.github.issue`).
- Zod schemas: `XxxSchema`; inferred types: `Xxx`.

## 4. Errors & Results

- Programmer errors (bad arguments, impossible states): throw subclasses of
  `EngineError` from `src/shared/errors.ts` — one class per family
  (`ValidationError`, `BindingError`, `BudgetExceededError`, ...). Include a
  stable `code` string and structured `details`.
- Expected operational failures propagate as values where callers must react
  (tool results carry `ok: false`; check evaluations carry pass/fail).
  Never swallow an error silently: every `catch` either rethrows, returns a
  failure value, or records an event + logs through the provided `logger`.
- Wrap unknown thrown values: `toEngineError(x)` normalizes them.

## 5. Concurrency & Time

- All waits use `sleep`, `withTimeout`, `Semaphore`, `mapWithConcurrency` from
  `src/shared/async.ts`. Never busy-loop.
- Long-running operations accept an optional `signal?: AbortSignal` and check
  it at safe points; on abort, clean up and rethrow `AbortError`.
- Timestamps come from `host.time` (injectable clock); never call
  `Date.now()` directly inside the engine.

## 6. Security-Minded Coding

- Validate all external input with Zod at the boundary; internal calls trust
  types.
- Paths are resolved and confined via `resolveWithin`-style helpers —
  reject traversal outside the workspace root before any fs operation.
- Never log secrets; content passed to persistence goes through
  `governance/redact.ts` (`redactContent`) — engine code must not invent
  its own redaction.
- Shell commands are arrays (no string interpolation into a shell); the
  shell tool joins them only after policy checks.
- Compare tokens/hashes with `host.crypto.timingSafeEqual`, never `===`.

## 7. Size & Quality Bar

- Files target 150–600 lines; split beyond that. A module spec assigning you
  N files means N complete files — no stubs, no `// TODO`, no placeholder
  bodies, no dead code, no commented-out alternatives.
- Every function body is a real implementation with defensive validation at
  entry, exhaustive handling of cases, and clear failure paths.
- JSDoc, inline `// SAFETY:` / `// WHY:` notes where behavior is subtle.
- Comments explain intent; code explains mechanics. No noise comments.

## 8. Module Index Barrels

Each feature module (`planner`, `executor`, `context`, `memory`, `gateway`,
`tools`, `skills`, `governance`, `verifier`, `economics`, `observability`,
`runtime`, `channels`) exposes exactly one `index.ts` listing its public
surface. Keep barrels stable — the composition root and the service shell
compile against them.

## 9. Vocabulary (from the build spec — use it in identifiers and docs)

- **Run** — one goal execution, from `run.started` to a terminal event.
- **Plan** — typed DAG of steps (`PlanStep`), with assumptions and checks.
- **Step** — a node of the plan; **check** — a mechanical acceptance criterion.
- **$ref** — placeholder like `$s3.result.invoiceId`, bound at dispatch.
- **Observation** — a tool result recorded as an event + run-store artifact.
- **todo.md** — the living plan file recited at the prompt tail.
- **Scratchpad** — `.co-work/runs/<runId>/` workspace area.
- **Gate** — permission decision point (readonly / policy / granted / denied).
- **Ledger** — the hash-chained event log for a run.
- **Compaction** — summarizing older history when context crosses threshold.
- **Verifier horizons** — inner (per step), outer (per run), meta (across runs).
- **Economics** — token/cost budgets, cache hit-rate, graceful degradation.

## 10. Definition of Done (per module)

1. `bunx tsc --noEmit` passes at the engine root with your files included.
2. Every file has a header comment (one line) + module doc block.
3. Public exports documented; barrels updated.
4. No TODOs, no placeholders, no `any`, no direct env access.
5. LOC within ±15% of the module target given in your assignment.
