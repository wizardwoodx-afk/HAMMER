# Evidence-Informed Behaviour Runtime

Status: first increment implemented (`src/main/evidence/`). Written 2026-12-23.

## 1. Architecture audit (existing system)

Every piece below already exists in the tree; the point of this audit is to show what
the evidence runtime can reuse instead of duplicating.

| Concern | Existing component | Reuse |
| --- | --- | --- |
| Charters as data | `src/shared/engines/{personal,work}.ts`, registry in `src/shared/engines/index.ts` | The two behavioural charters are already declarative engine definitions (tool packs, model policy, approvals, limits, logging, data boundary). |
| Mode / intent routing | `src/main/agent/modes/personalCapabilities.ts`, `workCapabilities.ts` (build wave) | Capability family ids are the join key between a request and the principles that apply. |
| Context assembly | `src/main/agent/prompt.ts`, `src/main/backend/index.ts` | Where a capped principle hint and skill summary can be injected. |
| Hard policy enforcement | `src/main/nomos/policy.ts`, `src/main/services/policyGateway.ts`, `src/main/services/harnessKernel.ts` | Policy records that must be binding are enforced here, in code - never in a prompt. |
| Skills | `src/main/services/skills.ts`, `skillLearning.ts`, `coworkEngine/engine/skills/retrieval.ts` | Existing discovery/retrieval infrastructure; the artifact registry only adds evidence links and review status. |
| Memory isolation | `src/main/engines/boundary.ts`, `workspace.ts`, `modeController.ts`, `services/portableMemory.ts` | Personal/work isolation already exists and is tested; behavioural artifacts must not bypass it. |
| Sub-agents | `src/main/services/subagentSwitchboard.ts`, `src/main/agent/subagents/roles.ts` | Evidence extraction and adversarial evaluation can run as bounded sub-agents. |
| Telemetry / verification | `flightRecorder.ts`, `runtimeLedger.ts`, `stepJournal.ts`, `outcomeVerifier.ts` | Execution records for evaluation runs. |
| Evaluation harnesses | `cothink/agent-runtime/src/eval-harness.ts`, `rsirals` eval runner/comparator, `coworkEngine/engine/evaluation` | Existing harnesses; the evaluation registry adds scenario and rubric artifacts, not a new runner. |
| Durable stores | `src/main/atomic.ts`, `src/main/util.ts` | Atomic writes, quarantine-on-corruption, write serialization. |

### Missing (built in this increment)

There was no evidence repository, no reviewed-principle registry, no policy charter
registry with precedence, no evidence-linked skill artifacts, no behavioural evaluation
scenario registry, and no review gate between research and behaviour.

## 2. Integration architecture

```
research metadata + licensed text
        │  (ingest, manual or sub-agent)
        ▼
EvidenceRecord  ──►  PrincipleRecord (candidate)
        │                   │  explicit review (reviewer + rationale)
        │                   ▼
        │            PrincipleRecord (approved)
        │                   │  explicit promotion
        │                   ▼
        │            PolicyRecord ──► Nomos / Policy Gateway (hard enforcement)
        │
        └────────►  SkillRecord (procedural, evidence-linked, never a permission grant)
                             │
                             ▼
                    Skill registry (progressive disclosure)

EvalScenario ──► evaluation harness (configurations A-E) ──► regression report
```

Integration points, in order of preference:

1. `personalCapabilities.ts` / `workCapabilities.ts` produce the capability family.
2. `selectPrinciples()` (this module) picks at most N approved principles for that family.
3. `renderPrincipleContext()` (this module) emits a character-capped hint for the prompt.
4. Anything that must be *binding* is promoted to a `PolicyRecord` and enforced in Nomos,
   never left as prompt text.

## 3. Artifact model (typed)

`src/main/evidence/types.ts` - five discriminated artifact kinds, each versioned and
provenance-linked:

- `EvidenceRecord` (`ev-*`): bibliographic source, design, population, sample, findings,
  effect sizes, limitations, replication status, strength, extracted summary, licence.
- `PrincipleRecord` (`bp-*`): statement, evidence ids (at least one), contexts
  (modes + capability families), strength, limitations, conflicting evidence, approved
  applications, review status, review history.
- `PolicyRecord` (`pol-*`): scope (global/personal/work), rule kind (product,
  behavioural, prohibited, safety), statement, numeric precedence, principle ids.
- `SkillRecord` (`sk-*`): triggers, preconditions, inputs, steps, decision points,
  failure modes, recovery, verification, evidence/principle links, contexts.
- `EvalScenario` (`eval-*`): positive/negative/adversarial, prompt, expected and
  prohibited behaviours, weighted rubric, linked principles, configurations A-E.

## 4. Review gate and precedence

`principles.ts` enforces, in code:

- A review requires a named reviewer, a rationale and a timestamp.
- Only a `candidate` can become `approved`; every transition is appended to `history`.
- A policy can only be promoted from an **approved** principle.
- Two policies with equal precedence are refused, not silently resolved.

Research findings never become runtime policies by themselves.

## 5. Progressive disclosure

`selection.ts` filters to approved principles, matches mode and capability family,
orders by evidence strength, caps the item count (default 3) and renders whole lines only
under a character budget. The full library never enters a prompt.

## 6. Storage posture

`store.ts` uses the repo's atomic writer, quarantines corrupt or incompatible registry
files (`.corrupt-<timestamp>`) instead of overwriting them, serializes writes, and
enforces optimistic concurrency (a stale version is a `RegistryConflictError`).

## 7. ADRs

- **ADR-1: Artifacts are versioned JSON registries, not a database.** The repo already
  runs JSON service stores with atomic writes and quarantine; a new database would be a
  second durability system for the same job. Revisit when registries exceed ~10k items.
- **ADR-2: Evidence, principle, policy, skill and evaluation are five separate kinds.**
  Mixing them makes "the paper said X" indistinguishable from "the product must do X".
- **ADR-3: Human review is mandatory between evidence and behaviour.** An automatic
  promotion would turn a single paper into a global rule.
- **ADR-4: Binding rules live in Nomos, not in principles.** The principle registry is
  advisory context; only policies enforced in code are guarantees.
- **ADR-5: Skills are procedures, never permissions.** A `SkillRecord` carries no tool
  grants; the tool allowlist remains the runtime's.
- **ADR-6: Evaluation scenarios are first-class artifacts** with positive, negative and
  adversarial cases, so a behavioural change can be shown to regress something.

## 8. Non-goals (explicitly honoured)

No model weight changes, no RL pipeline, no claim that any model was trained on
research, no dumping summaries into the default prompt, no one-skill-per-paper, no
skills as security boundaries, no replacement of the existing runtime.

## 9. Increment 2 - research-to-executable operationalization (REI)

`operationalization.ts` adds the structured bridge a paper must pass before any code
exists: `ResearchOperationalization` = findings (`find-*`) -> mechanisms (`mech-*`) ->
executable features (`feat-*`), each feature citing at least one finding and declaring
an implementation type from the eight legal kinds (deterministic algorithm, state
machine, event-driven, decision engine, workflow orchestration, model-assisted,
knowledge-supported, evaluation). `validateOperationalization` enforces cross-references,
unique ids, that knowledge-only features declare no execution conditions, and that the
research id exists in the evidence registry. `featuresForResearch` answers "which code is
affected if this paper is corrected".

`corpus.ts` ingests the workbook export (`CorpusRecordSchema` with the exact 17 columns)
into candidate evidence drafts and audits integrity (counts, missing/duplicate DOIs,
invalid years). Two deliberate rules: a selection tier (S/A/B) is never copied into
evidence strength, and imported records are always `candidate` with `strength:
'insufficient'` until someone actually assesses them.

