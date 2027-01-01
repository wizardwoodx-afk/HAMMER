# API Reference

Public surface (also exported via `src/index.ts`). Selected key APIs;
the barrel re-exports everything.

## Orchestration

| Export | Purpose |
| --- | --- |
| `Orchestrator` | The MAIN agent: Delegate(Φ)/Finish(y) loop, budget+deadline enforcement, durable checkpoints, replan-once |
| `SubAgentSpawner` | NHI registration, tool-set fencing, residency checks, delegation chains, JIT OBO minting, subtree kill |
| `TaskDecomposer` / `WORKFLOW_TEMPLATES` | Deterministic-first decomposition (finance, secops, cs, compliance + generic) |
| `DurableStateStore` | Long-horizon state across restarts and context windows |
| `Verifier` | Machine-checks success criteria (7 check types) |

## Security

| Export | Purpose |
| --- | --- |
| `encryptString/decryptString` | AES-256-GCM envelopes, AAD-bound, tamper-throwing |
| `rewrapEnvelope/reencryptString` | CMEK rotation paths |
| `InProcessKms` | KMS with dual-control quorum, rotation, kill-switch revoke |
| `E2eEndpoint/E2eSessionRegistry` | X25519 + symmetric ratchet user↔agent channels, replay rejection |
| `AgentIdentityRegistry` | NHI lifecycle state machine, depth/concurrency caps, subtree revocation |
| `OboAuthority` | JIT OBO mint/validate/refresh/revoke, TTL cap 15 min, PoP signatures |
| `DelegationService` | Chain building + validation (subject continuity, expiry, lineage) |
| `OidcValidator/SamlValidator` | SSO assertion validation (issuer, audience, nonce, replay, signature hooks) |
| `PolicyEngine` | RBAC/ABAC query-time decisions, field projection, row filters, obligations |
| `evaluateCondition` | Safe non-Turing-complete ABAC expression evaluator |
| `PiiMasker` | 15 detector families, Luhn/mod-97 validation, reversible token vault |
| `ErasureRegistry` | GDPR Art. 17 erasure across stores |
| `AuditLog/SiemExporter` | Hash-chained records, cursor export + HMAC, retrying webhook push |
| `scanForInjection/validateOutput` | Multi-signal injection detection, output guardrails, grounding checks |
| `SecureWorkspace` | Per-agent encrypted files, path-traversal defense, quotas |
| `INJECTION_CORPUS/PII_CORPUS` | Labeled regression corpora (injection-guard.ts / pii corpus modules) |

## Agents

| Export | Purpose |
| --- | --- |
| `SubAgentHarness` | perceive→reason→gate→observe→verify→compact loop |
| `ToolGateway` | The 11-step pipeline every tool call crosses |
| `ROLE_CATALOG` (54 roles) | Mission, reporting line, tool scopes, autonomy + risk ceilings |
| `COMPANY` / `routeObjective` | Ready-made org chart + objective routing |
| `ROLE templates` (`src/agents/templates/*`) | Per-role four-tuple seeds + monitoring configs |

## Proactive mode

| Export | Purpose |
| --- | --- |
| `ProactiveEngine` | signal → anticipation → reward model → autonomy gate → execute → learn |
| `PerceptionBuffer` | Deduped, retention-scoped multi-signal perception |
| `ProactiveRewardModel` | Simulated-human judgment (ProAct) |
| `AutonomyAuthority` | L0–L4 certificates with downgrade-to-L0 semantics |

## Protocols

| Export | Purpose |
| --- | --- |
| `McpClient/McpServer` | Tools, Resources, Prompts over JSON-RPC transports |
| `validateCard` | A2A Agent Card validation (injection-checked) |
| `A2aTaskRegistry` | Stateful task lifecycle |
| `mapInboundPrincipal` | Inbound delegation → scoped least-privilege principal |
| `McpGovernedGateway` | Residency, rate limits, circuit breakers, tool catalog export |

## Execution features

| Export | Purpose |
| --- | --- |
| `ApprovalGateManager` | Risk-tiered gates, SLA escalation, expiry |
| `RollbackEngine/buildRollbackPlan` | Compensating actions in reverse order |
| `ReferenceSandboxRuntime` | Profiles, egress rules, snapshots, safe interpreter |
| `TraceCollector/FinOpsLedger` | OTel-shaped traces + per-team cost allocation |
| `ShadowAgentScanner` | Managed/unmanaged/overprivileged/orphaned/dormant verdicts |
| `LegacyUiExecutor` | DOM-signature drift detection + UI scripts |
| `ModelRouter/MODEL_CATALOG` | Residency+guarantee-aware routing, 16 models |
| 6 vendor adapters | OpenAI-compatible, Anthropic, Mistral, Gemini, Bedrock, on-prem |

## Compliance + use cases

| Export | Purpose |
| --- | --- |
| `fullComplianceScan` | Readiness reports for SOC2/ISO27001/ISO42001/NIST-RMF/GDPR/HIPAA/EU-AI-Act |
| `USE_CASE_PACKS` | The 4 highest-ROI workflows with deterministic rules |
| `checkRefundEntitlement/checkPatchEntitlement` | Entitlement matrices |
| `loadConfig` | Fail-closed profile loader (production/eu-sovereign/staging/dev) |
