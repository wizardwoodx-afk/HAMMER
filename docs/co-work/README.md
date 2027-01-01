# Work Space

Work Space is SELFIMPULSE's accountable-progress mode. It asks one question about
every piece of work: **what outcome is required, who owns it, which rules
apply, and what evidence proves it is done?**

It is not a renamed chatbot. The engine still owns the execution episode; the
mode owns everything around it — admission, the mandate, the plan, the evidence,
the outcome, the exception and the passport.

## Where it lives

| Layer | Path | What it is |
| --- | --- | --- |
| Contract | `src/shared/cowork.ts` | The SI-MODE/1 types both sides speak |
| Domain | `src/main/cowork/authority.ts` | Admission, mandates, the authorization check |
| Domain | `src/main/cowork/signatures.ts` | The three signature features |
| Service | `src/main/cowork/service.ts` | The coordinator: cases, runs, evidence, outcomes, the outbox, the supervisor |
| Persistence | `src/main/cowork/store.ts` | One JSON file, one writer, one write chain, atomic writes |
| IPC | `src/main/cowork/ipc.ts` | Twelve channels, every one validated at the boundary |
| UI | `app/components/os/modules/enterprise/enterprise-cowork-panel.tsx` | Mounted in Enterprise: cases, workflows, evidence and packs wired to the preload bridge. |

The Enterprise module mounts `EnterpriseCoworkPanel`, which consumes the CoWork case, workflow,
agent-health and enterprise-pack methods (`coworkListCases`, `coworkCreateCase`, `coworkStartCase`,
`coworkVerifyCase`, `coworkCancelCase`, `coworkAgentHealth`, `coworkAgentEnterprisePacks`).

## The layers that are real

- **Ingress and admission.** A request, an inferred opportunity and context-only
  input are different things. Context-only input can never start work, and an
  unauthenticated opportunity cannot either.
- **Mandates.** Every case carries one: purpose, scope, allowed operations,
  limits, expiry, policy version and revocation. The check happens outside the
  model, before the action, every time.
- **Coordinator.** One case, one owner, one engine episode. A second start on a
  running case is refused, not forked.
- **Engine adapter.** The existing runtime is the substrate. Work Space hands it
  the work and watches the events; it never runs a competing model loop inside
  an episode the engine already owns.
- **Durable effects.** Effects are written with the case and dispatched after
  the write commits. A duplicate source event cannot produce a second
  dispatch — the outbox deduplicates on its key.
- **Context and evidence.** Evidence carries its own status: verified,
  inferred, unavailable or unknown.
- **Outcome assurance.** A case is `verified` only when its criteria are
  supported by fresh evidence *and* the destination was read back. Otherwise it
  is partial, unknown or needs-human. Never "done" by assumption.
- **Proactivity and supervisor.** Effects, schedules and a stalled-case check
  that reports rather than silently escalating.
- **Improvement.** The rehearsal lab, with its budgets and its invariants.

## The three signatures

### 1. Obligation-to-Workflow Compiler

`compileObligations()` turns an authorized procedure into a typed workflow
intermediate representation: each step carries the source, the version and the
quote it came from, the role accountable for it, the evidence it requires, its
approval rule and its dependencies.

It refuses to activate a workflow it could not resolve. It reports, as
ambiguities:

- an approval that names no responsible role,
- a threshold with nobody to apply it,
- a clause that turns on an undefined term ("promptly", "appropriate", "as
  needed"),
- two clauses that give the same subject to two different roles,
- dependencies that form a cycle.

### 2. Exception Rehearsal Lab

`rehearse()` walks a workflow against an injected failure — a missing
document, a conflicting record, a stale approval, a rate limit, an outage, a
duplicate event, a revoked role, an ambiguous timeout — inside a controlled
fixture. Nothing here touches a real destination.

The judge may prefer a candidate. It may not promote one that dropped a step
the procedure requires: a safety violation rejects the candidate whatever it
scored, and the last approved procedure stays active.

### 3. Evidence-Backed Completion Passport

`buildPassport()` connects a business result to the evidence behind it:
criteria, observed state, approvals, identities, policy versions, artifact
hashes, timestamps and the unresolved items. Claims are separated into
verified, inferred, unavailable and unknown, and a viewer outside the
audience receives a redacted package rather than a partial leak.

## What is not implemented yet

Stated plainly, because a mode that claims more than it has is worse than a
mode that admits its edges:

- **Real connectors.** No ERP, accounting or messaging destination is wired.
  The case records what *would* be written; it writes nothing. The first
  destination needs its own adapter, its own credentials and its own tests.
- **Read-back.** There is no real destination to read back, so cases end
  `partial` or `unknown` rather than `verified`. This is the honest state of
  the mode today.
- **Organization identity.** The principal is the local identity `local`. The
  authority layer accepts a `SecurityContext` with an organization and a policy
  version, but nothing signs it yet.
- **Multiple workers per case.** One case runs one engine episode. The worker
  manager's capacity and handoff rules are not implemented.
- **Scheduler-driven automations.** The service owns an outbox, but the durable
  scheduler for Work Space automations is the app's existing scheduler, not a
  mode-owned one.

## The security model, in one paragraph

Identity, policy and approval live outside the model. A mandate is bound to
its owner, its operations, its limits, its policy version and its expiry, and
it is re-checked before every sensitive dispatch. A context-only input — a
document, a webhook, a bot message — never carries authority. Revocation takes
effect at the next dispatch, not at the next resume. Nothing in this mode
promises exactly-once delivery or universal rollback, and nothing here reaches
a destination the user did not authorize.

## Tests

`src/main/cowork/cowork.test.ts` covers admission, mandate state, the
authorization boundary, the compiler's citations and ambiguities, the lab's
safety invariant and the passport's separation of claims. Run them with
`npx vitest run src/main/cowork/cowork.test.ts`.
