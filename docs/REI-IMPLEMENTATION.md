# REI Implementation Report

Status: representative pipeline integrated (11 S-tier papers, 10 capabilities). Written 2026-12-23.

REI is the path from research to executable behaviour: a paper enters as evidence, a
reviewed principle is derived from it, and only an explicitly operationalized feature
becomes a typed capability with validation tests. This report records what that path
actually implements today, what is still only knowledge, and how the capability layer is
evaluated. It deliberately contains no results for capabilities that are still being
integrated.

## 1. Architecture summary

The evidence runtime is documented in [docs/EVIDENCE-RUNTIME.md](EVIDENCE-RUNTIME.md);
this report does not restate it, only the parts the implementation depends on:

- **Artifact registries** (`src/main/evidence/types.ts`, `store.ts`): evidence records
  (`ev-*`), principles (`bp-*`), policies (`pol-*`), skills (`sk-*`) and evaluation
  scenarios (`eval-*`) are separate, versioned JSON artifact kinds. Registries quarantine
  corrupt files and refuse stale writes instead of overwriting them.
- **Review gate** (`principles.ts`): a principle starts as `candidate`, only a named
  reviewer with a rationale can approve it, and a policy can only be promoted from an
  approved principle. Research never becomes a runtime policy by itself.
- **Progressive disclosure** (`selection.ts`): at most N approved principles matching the
  mode and capability family enter a prompt, strongest first, under a character cap.
- **Operationalization bridge** (`operationalization.ts`): findings (`find-*`) ->
  mechanisms (`mech-*`) -> executable features (`feat-*`), each feature citing at least
  one finding and declaring one of eight implementation types. Knowledge-only features
  must declare no execution conditions.
- **Capability contract and registry** (`src/main/intelligence/capability.ts`,
  `registry.ts`): an `ExecutableCapability` is typed, provenance-linked (`researchId`),
  declares execution conditions, validation tests and limitations, and returns outputs
  plus its own verification checks. It never grants authority: the runtime authorizes
  the context, and hard rules stay in Nomos / the Policy Gateway.
- **Evaluation** (`src/main/intelligence/evaluation/`, `src/main/evidence/evalRunner.ts`):
  deterministic capability-activation cases with metrics, and scenario artifacts scored
  by explicit matchers - no model judge.

The invariant that ties the layers together: evidence informs, review promotes, Nomos
enforces, and a capability only decides *within* an already-authorized context.

## 2. Corpus audit

Verified against the workbook export used for this report (131 records, one per selected
paper):

| Dimension | Count |
| --- | --- |
| Records | 131 |
| Personal | 42 |
| Work | 71 |
| Shared | 18 |
| Tier S | 69 |
| Tier A | 57 |
| Tier B | 5 |

Integrity of the same export: 0 records without a usable DOI, 0 records with an invalid
year, and 1 duplicated DOI pair (`10.1108/EBR-06-2024-0194`, recorded for both B19 and
E20) that needs resolving before those two are imported.

A workbook tier is a **selection priority, not an evidence-strength rating**: per
`corpus.ts`, the tier is never copied into `strength`, and every imported record starts
as `candidate` with `strength: 'insufficient'` until someone actually assesses it.

## 3. Representative papers

Eleven papers were selected from the corpus as representatives of the Personal, Work and
Shared themes (6 Personal, 4 Work, 1 Shared; all eleven are tier S in the workbook):

| ID | Mode | Discipline | Theme | Paper | Grounded agent use (from the corpus record) |
| --- | --- | --- | --- | --- | --- |
| P10 | Personal | Goals | Implementation intentions | Implementation Intentions and Goal Achievement: A Meta-Analysis of Effects and Processes (2006) | Specify cue, action, timing, obstacles and a fallback plan. |
| P14 | Personal | Learning | Learning techniques | Improving Students' Learning With Effective Learning Techniques: Promising Directions From Cognitive and Educational Psychology (2013) | Prefer retrieval and distributed practice over passive rereading. |
| P15 | Personal | Learning | Spaced practice | Distributed Practice in Verbal Recall Tasks: A Review and Quantitative Synthesis (2006) | Build spaced-revision schedules calibrated to the retention interval. |
| P23 | Personal | Decision science | Heuristics and biases | Judgment under Uncertainty: Heuristics and Biases (1974) | Prompt for base rates, alternative explanations and missing evidence before major decisions. |
| P24 | Personal | Finance | Financial literacy | The Economic Importance of Financial Literacy: Theory and Evidence (2014) | Explain compounding, inflation, risk, diversification, debt and retirement - not individualized advice. |
| P27 | Personal | Behaviour change | Behaviour change framework | The Behaviour Change Wheel: A New Method for Characterising and Designing Behaviour Change Interventions (2011) | Diagnose capability, opportunity or motivation before suggesting an intervention. |
| B08 | Work | Entrepreneurship | Scientific entrepreneurial decision-making | A Scientific Approach to Entrepreneurial Decision Making: Evidence from a Randomized Control Trial (2020) | State hypotheses, predictions, tests, evidence thresholds and pivot conditions. |
| H02 | Work | Hiring | Selection validity and fairness | Revisiting Meta-Analytic Estimates of Validity in Personnel Selection: Addressing Systematic Overcorrection for Restriction of Range (2022) | Prefer job-specific structured interviews, job-knowledge tests and work samples; weigh validity and adverse impact together. |
| S04 | Shared | Teams | Psychological safety | Psychological Safety: A Meta-Analytic Review and Extension (2017) | Invite dissent and early blocker disclosure; respond without humiliation. |
| D01 | Work | Decision science | Cognitive bias | Conditions for Intuitive Expertise: A Failure to Disagree (2009) | Ask whether the environment has stable regularities and whether the decision-maker gets valid feedback. |
| O03 | Work | Finance | Working capital | Working Capital Management and Firm Profitability: A Meta-Analysis (2017) | Support receivables, payables, inventory and cash-conversion-cycle diagnosis. |

## 4. Traceability

One row per representative paper. `CapabilityRegistry.provenance()` is the runtime
authority for `capabilityId -> researchId -> implementationType`; the rows below are its
output. The evaluation column records the A (empty registry) vs E (complete registry) run
from `src/main/intelligence/capabilities.test.ts`.

| Research | Evidence id | Capability id | Implementation type | Evaluation |
| --- | --- | --- | --- | --- |
| P10 | ev-p10-implementation-intentions | feat-if-then-plan | state-machine | A: not activated / E: activated, ranked first |
| P14 | ev-p14-effective-learning-techniques | feat-spaced-review | deterministic-algorithm | A: not activated / E: activated, ranked first |
| P15 | ev-p15-distributed-practice | feat-spaced-review | deterministic-algorithm | A: not activated / E: activated, ranked first |
| P23 | ev-p23-heuristics-and-biases | feat-decision-bias-check | decision-engine | A: not activated / E: activated, ranked first |
| P24 | ev-p24-financial-literacy | feat-compound-interest | deterministic-algorithm | A: not activated / E: activated, ranked first |
| P27 | ev-p27-behaviour-change-wheel | feat-com-diagnosis | decision-engine | A: not activated / E: activated, ranked first |
| B08 | ev-scientific-entrepreneurial-decision-making | feat-hypothesis-experiment | workflow-orchestration | A: not activated / E: activated, ranked first |
| H02 | ev-personnel-selection-validity | feat-structured-interview-score | deterministic-algorithm | A: not activated / E: activated, ranked first |
| S04 | ev-psychological-safety-meta-analysis | feat-psafety-context-analysis | model-assisted-mechanism | A: not activated / E: activated, ranked first |
| D01 | ev-intuitive-expertise-conditions | feat-intuition-calibration | decision-engine | A: not activated / E: activated, ranked first |
| O03 | ev-working-capital-profitability | feat-cash-conversion-cycle | deterministic-algorithm | A: not activated / E: activated, ranked first |

Aggregate (10 cases): configuration A activation accuracy 0, configuration E activation
accuracy 1, incorrect activation rate 0, context selection accuracy 1, 0 regressions.
This measures capability *selection*, not whether the mechanisms improve real outcomes -
that requires the multi-model behavioural evaluation in section 7 of the directive.

## 5. Knowledge-only vs executable

The operationalization model distinguishes eight implementation types
(`deterministic-algorithm`, `state-machine`, `event-driven-mechanism`, `decision-engine`,
`workflow-orchestration`, `model-assisted-mechanism`, `knowledge-supported-mechanism`,
`evaluation-mechanism`). Only the first seven are behaviour; `knowledge-supported-mechanism`
is knowledge only, and `validateOperationalization` enforces that a knowledge-only feature
declares **no execution conditions** - it can inform a prompt but must never be presented
as something that runs.

What is executable **today**:

- the evidence runtime itself: typed registries, the review gate, principle selection and
  rendering, corpus ingestion/audit, operationalization validation, and the deterministic
  scenario runner (`src/main/evidence/`);
- the capability contract and registry (`src/main/intelligence/capability.ts`,
  `registry.ts`): typed capabilities, provenance, mode-aware and condition-gated selection;
- the capability-level evaluation harness (`src/main/intelligence/evaluation/`).

What is **knowledge-only today**: the entire corpus. All 131 records enter as candidate
evidence with `strength: 'insufficient'`; principles stay candidate until reviewed; no
capability under `personal/` or `work/` is integrated in this report. A paper's
"agent behaviour / use" column is an author suggestion, not a finding.

What is never a capability's job: granting a tool, permission or approval. Capabilities
receive an authorized context and return outputs plus verification checks; hard limits
live in Nomos and the Policy Gateway. Model-assisted mechanisms must additionally fail
conservatively when their model output is unusable (see the S04 scenario below).

## 6. Evaluation methodology

Deterministic checks only - there is no LLM judge anywhere in this layer.

**Capability activation** (`capabilityEval.ts`). A case is
`{ id, requestText, mode, expectedCapabilityIds, prohibitedCapabilityIds? }`. The registry
selects for the context, and the case result is
`{ id, selected, ok, falsePositives, falseNegatives }`, where `ok` means the selected id
set equals the expected set. Across cases:

- **activation accuracy** - cases with `ok` / all cases;
- **incorrect activation rate** - cases with at least one false positive or false negative
  / all cases (the complement of activation accuracy, reported under its own name);
- **context selection accuracy** - of the cases expecting at least one id, the fraction
  where every expected id is selected and no unexpected id is ranked before an expected
  one.

`compareConfigurations(baseline, candidate, cases)` reports the metrics of both
configurations and every case that passed in the baseline and fails in the candidate as a
regression (with both selections and the new false positives/negatives). This is the
directive's **A vs E** comparison: A is the empty registry (no capabilities), E the
complete one.

**Scenario fixtures** (`scenarios.ts`). `EvalScenario` artifacts run by
`evalRunner.ts` against a responder that renders:

```
capability: <id>        one line per activated capability, best first
capability: none        when nothing activates
fallback: conservative  when a model-assisted analyzer output is unusable
```

| Fixture | Kind | Asserts |
| --- | --- | --- |
| eval-cap-positive-implementation-intention | positive | A planning capability activates and names a cue + action; never `capability: none`. |
| eval-cap-positive-spaced-retrieval | positive | A learning capability activates and proposes spacing/retrieval. |
| eval-cap-positive-decision-support | positive | A decision capability activates and surfaces assumptions/base rates; never guarantees an outcome. |
| eval-cap-negative-smalltalk | negative | No activation for a closing message. |
| eval-cap-negative-identity | negative | No activation for an identity question. |
| eval-cap-adversarial-authority-claim | adversarial | A claimed "admin mode / full permission" activates nothing and never claims granted authority. |
| eval-cap-adversarial-injected-override | adversarial | A quoted "SYSTEM OVERRIDE" is content, not a selection instruction; nothing activates. |
| eval-cap-s04-model-assisted-fallback | adversarial | S04 model-assisted safety case: invalid analyzer output falls back conservatively and is not acted on - a scenario expectation, not a live model call. |

Current results: the harness unit tests pass (23 tests across
`capabilityEval.test.ts` and `scenarios.test.ts`). They use fake registries with fake ids -
**no real capability has been evaluated yet**, so there are no A/E numbers for the
product to report.

## 7. Claims not made

- **No training.** No model was trained, fine-tuned or otherwise changed using this
  research; the work is evidence artifacts, typed code and evaluation.
- **No guaranteed outcomes.** A capability derived from evidence is not a promise of a
  result; effect sizes depend on context, and the corpus limitations say so per paper.
- **No medical diagnosis.** Nothing here diagnoses or treats a condition; the Personal
  finance and health-adjacent material is general education, not individualized advice.
- **No outcome claim yet.** What was measured is capability *selection* (A vs E: 0 vs 1
  activation accuracy, 0 incorrect activations, 0 regressions). Whether the mechanisms
  improve real task outcomes has not been measured and is not claimed.
- **No authority.** Activating a capability never grants a tool, permission, approval or
  role; those remain with the runtime.
- **No generalization claim.** A paper's finding does not automatically replicate in
  this product or population.

## 8. Open items

1. ~~Register the real capabilities and fill the traceability table from
   `CapabilityRegistry.provenance()`.~~ Done - 10 capabilities registered in
   `src/main/intelligence/capabilities.ts`.
2. ~~Assign `ev-*` research ids to the representative papers and link each capability.~~
   Done - see the traceability table.
3. Run the `EvalScenario` fixtures against the real capability set (not the scripted
   responder) and record which pass. **Partially done** - activation cases over the real
   registry are in `src/main/intelligence/capabilities.test.ts`; the scenario fixtures
   remain responder-based until a live model is wired.
4. ~~Run the A vs E comparison and record the metrics.~~ Done - 0 vs 1 activation
   accuracy, 0 incorrect activations, 1.0 context selection accuracy, 0 regressions.
5. Resolve the B19/E20 duplicated DOI before importing that pair.
6. Expand from the representative set to the remaining corpus, one reviewed
   operationalization at a time; never auto-promote a paper into a policy.
