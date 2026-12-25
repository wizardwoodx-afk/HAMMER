# Research Foundations

The Proactive Mode engine and the orchestration model are grounded in
current research. Implementations cite these papers in code comments.

## Proactive agents

1. **"Proactive Agent: Shifting LLM Agents from Reactive Responses to
   Active Assistance"** — Lu et al., arXiv:2410.12361.
   The ProAct architecture: real-world activity collection → proactive
   task prediction → human accept/reject annotation → reward model
   simulating human judgment → ProactiveBench (6,790 events).
   **Implemented**: anticipation stage, simulated-human reward model
   (ProactiveRewardModel), outcome learning loop, idle-time compute.

2. **"ContextAgent: Context-Aware Proactive LLM Agents with Open-world
   Sensory Perceptions"** — arXiv:2505.14668.
   Multi-signal perception (sensors, environment) feeding prediction.
   **Implemented**: PerceptionBuffer with per-kind weights, retention,
   dedupe; sensor-context signal kind.

3. **"ProactiveVA: Proactive Visual Analytics with LLM-Based UI Agent"** —
   arXiv:2507.18165.
   Screen-context monitoring for proactive assistance.
   **Implemented**: 'screen-context' signal kind in the perception buffer.

4. **"Simulating Active Users to Evaluate Proactive Assistants" (Pare)** —
   Proactive Agent Research Environment.
   **Implemented**: judgment records with human override feedback loop.

## Autonomy governance

5. **"Levels of Autonomy for AI Agents"** — arXiv:2506.12469.
   L0 advisory → L4 full autonomy; AI autonomy certificates.
   **Implemented**: AutonomyLevel enum + AutonomyAuthority certificate
   enforcement with downgrade-to-L0 semantics.

## Orchestration and spawning

6. **"AOrchestra: Automating Sub-Agent Creation for Agentic
   Orchestration"** — arXiv:2602.03786.
   Four-tuple Φ = (I, C, T, M); orchestrator action space
   {Delegate(Φ), Finish(y)}; structured observations; state update.
   **Implemented**: the entire Orchestrator/SubAgentSpawner design.

## Agent harnesses (long-horizon reliability)

7. **Anthropic Engineering: "Effective harnesses for long-running agents"** —
   durable state, checkpoints, verification across context windows.
   **Implemented**: DurableStateStore, verifier, compaction in harness.

8. **LangChain: "The Anatomy of an Agent Harness"** — plan / observe /
   verify loop with guardrails.
   **Implemented**: SubAgentHarness loop structure.
