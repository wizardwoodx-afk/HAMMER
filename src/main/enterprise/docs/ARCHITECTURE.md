# Architecture

## Module map

```
src/
├── core/            Orchestrator (main agent), spawner, decomposer, state, verifier
├── agents/          Sub-agent harness, ToolGateway, roles (54), company, templates
├── proactive/       Proactive engine (perception → anticipation → reward → autonomy)
├── security/
│   ├── crypto/      AES-256-GCM envelopes, KMS/CMEK, E2E ratchet channel
│   ├── identity/    NHI registry, OBO/JIT, delegation chains, SAML/OIDC SSO
│   ├── authz/        RBAC/ABAC policy engine (query-time, field-level)
│   ├── pii/          Detectors + masker + residency + erasure registry + corpus
│   ├── audit/        Hash-chained audit log + SIEM exporter
│   ├── guardrails/   Injection scanning, output validation, grounding + corpus
│   └── secure-workspace.ts  Encrypted per-agent file storage
├── hitl/            Approval gates (risk-tiered) + rollback engine
├── sandbox/          Container/microVM profiles, egress rules, snapshots
├── protocols/        MCP client/server, A2A agent cards, governed gateway
├── observability/    OTel tracing, AI FinOps, shadow-agent scanner, legacy UI
├── model/            Router, catalog, 6 vendor adapters, wire types
├── connectors/       42 enterprise connectors × 8 modules each
├── compliance/       7 framework catalogs + readiness engine
├── policies/         Department policy packs
├── playbooks/        SecOps playbooks
├── usecases/         4 high-ROI workflow packs
└── __tests__/        Unit + integration + 42 connector conformance suites
```

## The main agent and spawning model

The orchestrator's action space is exactly two actions (AOrchestra,
arXiv:2602.03786): **Delegate(Φ)** and **Finish(y)**. It never calls
enterprise tools itself. Every delegation:

1. Registers a sub-agent NHI (identity first — no ghost agents).
2. Fences the requested tool set through the policy engine against the
   delegating human's roles (per-TOOL, not per-agent).
3. Checks model residency vs context residency.
4. Extends the delegation chain (human → main → … → leaf).
5. Mints JIT OBO tokens per connector audience (TTL ≤ 15 min).
6. Materializes the sub-agent with an ISOLATED context copy.

Depth is capped (default 4), concurrency is capped (default 64), and
credentials die with the NHI. Killing a parent revokes the whole subtree.

## The 11-step gateway pipeline

Every tool call from any sub-agent crosses the ToolGateway:

1. NHI liveness (revoked/dead agents refuse)
2. OBO validation (audience + scopes, short TTL)
3. Policy decision (RBAC/ABAC at query time)
4. HITL gate (risk-tier approval, pauses the agent)
5. Input masking (PII/PHI redaction before egress)
6. Injection scan (parameters carrying retrieved content)
7. Execution (connector executor / MCP / sandbox)
8. Output masking
9. Row filter + field projection (query-time enforcement)
10. Audit record (hash-chained, SIEM-exportable)
11. Cost attribution (AI FinOps line item)

## Harness loop (per sub-agent)

perceive → reason (ModelAdapter) → gate (ToolGateway) → observe →
verify (criteria) → compact (context budget). Long-horizon survival via
durable checkpoints after every integrated observation.

## Proactive pipeline

Signals (screen, calendar, ITSM bursts, ledger anomalies, cost
thresholds, compliance deadlines, sensors, crons) → PerceptionBuffer
(dedupe + retention + residency scoping) → Anticipation (rule-based or
model) → RewardModel (simulated human judgment, ProAct) → AutonomyAuthority
(certificate enforcement, downgrades to L0) → execution through the
standard orchestrator (never a side door) → outcome learning.
