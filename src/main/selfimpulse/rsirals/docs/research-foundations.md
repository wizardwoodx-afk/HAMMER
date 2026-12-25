# Research foundations of RSIRALS
## How the 2025-2026 literature maps to this codebase

RSIRALS is a deliberate fusion of the strongest results from the current
self-improving-agent literature. Every design decision below is traceable to
a specific paper result, including the failure modes those papers warn about.

## The four loops

| Loop | Mechanism | Paper | Where in this codebase |
|---|---|---|---|
| L1 | Reflection: episode -> critique -> lessons -> memory | "Self-Improvements in Modern Agentic Systems" survey (arXiv:2607.13104) | `rsirals/loops/l1_reflection.py`, `rsirals/memory/reflection.py` |
| L2 | Skill library (Usage/Generation/Update/Save) + sequential rollout + skill-integrated GRPO | **SAGE** — "RL for Self-Improving Agent with Skill Library" (arXiv:2512.17102, ACL 2026; UW-Madison + AWS Agentic AI) | `rsirals/rl/sage.py`, `rsirals/rl/rewards/skill.py`, `rsirals/memory/skill_library.py` |
| L3 | Multi-agent self-supervision: sub-agent teams -> curated winning trajectories -> distillation | **MASS** — "Recursive Self-Improvement through Multi-Agent Self-Supervision" (arXiv:2610.12176, Sakana AI + UC Berkeley) | `rsirals/loops/l3_mass.py`, `rsirals/core/orchestrator.py` |
| L4 | Archive evolution of harness variants, benchmark-gated admission | **Darwin Godel Machine** (arXiv:2505.22954, Sakana AI + UBC / Jeff Clune's lab) | `rsirals/loops/l4_dgm.py` |

## The exact SAGE reward (implemented and unit-tested)

From arXiv:2512.17102, the skill-integrated reward conditions the skill bonus
on BOTH task successes AND verified reuse of a skill generated earlier in the
same chain — this is what makes skill generation non-greedy:

```
R1 = r1 + 1[r1=1] * 1[r2=1] * 4_skill(q2|q1)
R2 = r2 + 1[r2=1] * 4_skill(q2|q1)
```

`rsirals/rl/sage.py::compute_sage_reward` implements this literally; the
empty-output penalty (-1.0) and generation shaping follow the paper's
Appendix J. Test vectors in `tests/rl/test_sage.py` assert the hand-computed
values.

## Failure modes we defend against (and where the defenses live)

| Failure mode | Source | Defense |
|---|---|---|
| **Memory reward inflation** — agents farm self-assigned memory/skill scores instead of task outcomes | arXiv:2608.00017 | Rewards are *verifiable outcomes only* (`rsirals/rl/rewards/outcome.py`); the inflation monitor detects and caps memory-derived reward share (`rsirals/rl/rewards/inflation.py`) |
| **Homogeneous-evaluator blind spots** — a model grading its own team reinforces its own errors | MASS paper (Sakana AI safety discussion) | Evaluator confidence threshold rejects low-confidence pairs (`rsirals/loops/l3_mass.py`); rewards never come from the policy itself |
| **Unsafe self-modification** — a rewriting agent breaks its own safety rails | DGM paper (safety section) | L4 patches are *structured* (schema-validated add/remove/tweak ops, never free-form rewrites) + frozen regression suite + mandatory human approval (`rsirals/loops/l4_dgm.py`) |
| **Prompt injection through tool outputs / agent cards** | MCP/A2A ecosystem threat model | Runtime injection detector + quarantine (`rsirals/safety/injection.py`), untrusted content marking in the agent loop |
| **Shadow-agent privilege creep** | enterprise agent security practice | NHI identity + JIT/OBO scoped delegation with revocation (`rsirals/security/identity.py`), query-time RBAC/ABAC (`rsirals/security/`) |

## Proactive behavior (the "when to act" layer)

- **Prospective memory** — future-directed intentions with time (cron),
  event (fnmatch) and state (predicate DSL) triggers:
  arXiv:2611.05731, implemented in `rsirals/memory/prospective.py` +
  `rsirals/core/scheduler.py` with an idle/cost/risk-aware firing policy.
- **ProbGuard** — proactive runtime risk prediction pausing sessions that
  drift toward unsafe action distributions (ASE 2026), implemented as a
  deterministic, explainable logistic model in `rsirals/safety/probguard.py`.

## Additional influences

- **Skill-R1** (arXiv:2605.09359): skills evolved via RL with verifiable
  metrics — mirrored by usage-statistics-driven skill ranking
  (`SkillLibrary.search` success-rate prior).
- **Audited Skill-Graph Self-Improvement** (arXiv:2512.23760): every skill
  mutation is audited with lineage — `SkillLibrary` audit hook + version
  parentage + the hash-chained audit log (`rsirals/safety/audit.py`).
- **Godel Machine** (Schmidhuber, 2003): the original provably-beneficial
  self-modification framing — DGM replaced the proof requirement with
  empirical benchmark gating, which we harden further with human approval.
- **Self-distillation reality check** (arXiv:2610.19789): 10 methods vs GRPO
  across 132 runs — justifies our GRPO backbone with conservative KL and
  curated-only distillation data.

## Bibliography

1. Wang, J. et al. *Reinforcement Learning for Self-Improving Agent with
   Skill Library.* ACL 2026. arXiv:2512.17102.
2. Zhang, J. et al. *Darwin Godel Machine: Open-Ended Evolution of
   Self-Improving Agents.* 2025. arXiv:2505.22954.
3. Lee, H. et al. *Recursive Self-Improvement through Multi-Agent
   Self-Supervision.* 2026. arXiv:2610.12176.
4. Asadolahi, M. et al. *Memory Reward Inflation in Self-Improving LLM
   Agents.* 2026. arXiv:2608.00017.
5. *Prospective Memory for Proactive LLM Agents.* 2026. arXiv:2611.05731.
6. *Self-Improvements in Modern Agentic Systems: A Survey.* 2026.
   arXiv:2607.13104.
7. *Audited Skill-Graph Self-Improvement for Agentic LLMs.* 2026.
   arXiv:2512.23760.
8. *Skill-R1: Agent Skill Evolution via Reinforcement Learning.* 2026.
   arXiv:2605.09359.
9. *More Methods, Better Agents? A Reality Check on Self-Distillation in
   Agentic RL.* 2026. arXiv:2610.19789.
10. *ProbGuard: Proactive Runtime Monitoring for LLM Agent Safety.* ASE 2026.
11. Schmidhuber, J. *Godel Machines.* 2003.
