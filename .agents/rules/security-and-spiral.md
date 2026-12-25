---
trigger: model_decision
description: Enforce SelfImpulse security kernel, dual-vault isolation, and 7-stage Metacognitive Spiral invariants when modifying agent runtime, tools, memory, security, or UI surfaces.
---

# Security Kernel & Metacognitive Spiral Rules

1. **Deterministic Security Boundaries (Zero-LLM)**:
   - Never rely on LLM prompts for access control, egress filtering, secret redaction, or approval verification.
   - Route all outbound HTTP/DNS requests through the host egress guard with taint checks and airgap kill-switch enforcement.
   - Pin MCP tool schemas by cryptographic hash at registration; halt immediately on schema/description mutation.

2. **Dual-Vault Airgap (`vaults/personal` vs `vaults/work`)**:
   - Never allow a query, memory lookup, session list, or tool call in one vault to read or mutate the other vault's state directly.
   - Only opaque boolean `Busy/Free` availability intervals (`opaqueRef`, `start`, `end`, `busy: true`) may cross automatically.

3. **Metacognitive Spiral & Swarm Contracts**:
   - Keep system prompt prefixes immutable for prompt caching; store evolving task state in `CognitiveTaskState`.
   - Enforce typed JSON/Zod handoffs between sub-agents, canonical state ownership, max delegation depth `<= 3`, cycle detection `<= 3` iterations, and summed spend circuit breakers.
   - Every Stage 2 thought architecture must declare both `reveals` and `hides` axes and run an automated blind-spot counter-check.
