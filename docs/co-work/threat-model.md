# Work Space — threat model

The mode's job is to act inside authority. This is what could go wrong, and
what stops it.

## Trust boundaries

| Boundary | What crosses it | The rule |
| --- | --- | --- |
| Renderer → main | Case commands, evidence, compilations | Every argument is parsed by a schema at the channel. A command is never authority by itself. |
| Case → engine | The prompt and the workspace | The engine owns the episode. Work Space never opens a second model loop inside one. |
| Engine → authority | Permission requests | Answered by a human through the existing approval broker, never by the model. |
| Documents → policy | Procedure text | Data. It can produce a *proposal*; it can never grant authority. |
| Destination → outcome | Read-back | The only evidence that turns "inferred" into "verified". |

## The threats, and what answers them

**A context-only input escalating a case.** A document, a webhook or a bot
message is admitted as `context-only`. Admission refuses to start work from
it, and a mandate is only ever issued for an authenticated request.

**A stale mandate doing work.** The mandate carries an expiry and a policy
version. The authorization check compares both on every sensitive dispatch, not
once when the case was planned. An expired or revoked mandate permits nothing.

**A principal acting outside its mandate.** Delegated authority is the
intersection of the owner's grant, the mandate's operations and the operation's
own rules. A mandate bound to another owner is refused.

**A reviewer approving their own restricted action.** Separation of duties is
checked in the same pass as everything else. The reviewer cannot be the actor.

**A procedure that hides a decision.** The compiler lists every ambiguity and
refuses to activate the workflow until they are resolved. "Promptly" is not an
instruction.

**A candidate that trades safety for speed.** The rehearsal lab rejects a
candidate that drops a required step, whatever the judge prefers. The
evaluator and the holdout answers are not editable by the candidate.

**A duplicate source event causing a second write.** Effects are written with
the case, dispatched after the commit, and deduplicated on their key. A
restart replays the outbox, not the intents.

**A timeout mistaken for a failure.** An ambiguous timeout is `unknown` and
must be reconciled. The mode does not blind-retry a write it cannot confirm.

**A passport leaking what it should not.** A viewer outside the audience
receives a redacted package: no goal, no criteria, no artifacts, no identity.

**A store that loses work.** One writer, one write chain, atomic writes. A file
that cannot be parsed is an error, not an invitation to start empty.

## Known limits

- The local identity is `local`. There is no signed principal and no
  organization backend yet, so the isolation this document describes is
  enforced by the code path, not by a tenant boundary.
- No destination is connected, so nothing is written outside the profile. That
  also means the read-back path is untested against a real system.
- The improvement lab runs against fixtures. It cannot rehearse a real
  irreversible action, by design.
