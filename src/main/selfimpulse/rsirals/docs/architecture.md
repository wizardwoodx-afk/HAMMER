# Architecture

RSIRALS is a single-agent platform (with spawnable sub-agent teams) that
improves itself through four stacked, safety-gated loops.

```
                        ┌─────────────────────────────────┐
                        │      RSIRALSRuntime (facade)    │
                        │  run_task / train / distill /   │
                        │  evolve / improve / tick        │
                        └───────────────┬─────────────────┘
        ┌───────────────┬───────────────┼────────────────┬──────────────┐
        ▼               ▼               ▼                ▼              ▼
  ┌──────────┐    ┌──────────┐    ┌───────────┐   ┌────────────┐  ┌──────────┐
  │   L1     │    │   L2     │    │    L3     │   │     L4     │  │ Proactive│
  │Reflect-  │    │ SAGE RL  │    │  MASS     │   │  DGM       │  │ Scheduler│
  │ion       │    │ skill+   │    │  team ->  │   │  harness   │  │ (cron /  │
  │critique, │    │ GRPO     │    │  distill  │   │  evolution │  │  events) │
  │lessons   │    │          │    │           │   │  (HITL)    │  │          │
  └────┬─────┘    └────┬─────┘    └─────┬─────┘   └─────┬──────┘  └────┬─────┘
       │              │                │               │              │
  ─────┴──────────────┴────────┴───────┴───────────────┴──────────────┴─────
                        shared subsystem layer
  memory (episodic/semantic/reflection/working/prospective)
  skill library (4 ops, audited lineage)
  tools (sandboxed python, shell, file, code, web, data, skills, memory)
  safety (constitution, gates, injection, audit chain, HITL, rollback, probguard)
  security (NHI identity, JIT/OBO, RBAC+ABAC, PII vault, residency)
  rl (backends, GRPO, rewards, curriculum, replay, SFT, preference)
  eval (frozen suites, harness, regression gate, canary)
  observability (OTel tracing, FinOps, metrics)
  interop (MCP client/server, A2A client/server)
```

## Request lifecycle (run_task)

1. `TaskSpec` built (description + verifiable `OutcomeCheck`s).
2. `RSIRALSAgent` builds the prompt: identity + constitution summary +
   skill block (top-k retrieved for the scenario) + tool manifest.
3. ReAct loop: policy `generate` -> for each tool call:
   ABAC/RBAC authorize -> gate pipeline (HITL pause on HIGH/CRITICAL) ->
   execute via the registry -> output PII-scan + injection scan -> observe.
4. Outcome verified by the task's executable checks (never self-graded).
5. Episode recorded (episodic memory + events + trace + cost).
6. L1 reflection fires: critique, lessons, proposed skills (validated,
   audited), semantic distillation.

## Improvement cadence (ImprovementCycleManager)

- **L1** after every episode (cheap, no training).
- **L2** on demand / scheduled: canary suite must pass first; SAGE chains
  over the curriculum; GRPO update; inflation monitor active.
- **L3** on demand: team execution -> curated trajectories + preference
  pairs; low-confidence teams rejected (anti blind-spot).
- **L4** on demand: proposals (policy + seeded rules) -> frozen-suite
  regression gate -> archive admission -> **human approval mandatory**
  before a variant becomes active.

## Safety invariants (non-negotiable)

1. Rewards are verifiable outcomes, never model self-assessment.
2. Every skill save/update, policy update and harness patch is a sealed,
   hash-chained audit event.
3. Every improvement candidate re-runs the frozen regression suite; safety
   regressions auto-reject.
4. HIGH/CRISK actions require human approval; L4 always requires it.
5. Mutating actions create rollback checkpoints (compensating undo).
6. The sandbox blocks imports, dunders, eval/exec, file and network access
   by construction (AST whitelist, not regex).

## Model agnosticism

The policy is a `PolicyBackend` interface with four implementations:
`local` (deterministic, offline, trainable via exponential weights — used by
CI and tests), `openai` (any OpenAI-compatible endpoint), `anthropic`,
`vllm`. Swap via configuration; the entire loop stack (L1-L4) runs against
any of them.
