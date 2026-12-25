# Security Model

## Threat model

| Adversary | Attack | Primary control | Backstop |
| --- | --- | --- | --- |
| Untrusted content | Prompt injection via tickets/docs/web/MCP/A2A | Injection guard + untrusted wrappers | Query-time authz limits blast radius |
| Compromised agent | Lateral movement | NHI fencing + least-privilege scopes | Subtree kill switch |
| Credential theft | Stolen API keys | JIT OBO, TTL ≤ 15 min, no static keys | Token vault encryption + revocation |
| Curious platform | Transcript/content access | E2E user↔agent ratchet channel | AES-256-GCM + CMEK |
| Insider abuse | Unauthorized data access | Query-time field/row RBAC/ABAC | Hash-chained audit + SIEM |
| Tenant bleed | Cross-tenant reads | Tenant isolation checks everywhere | Workspace AAD binding |
| Injection success | Data exfil | Egress allowlist (gateway only) + output URL allowlist | Sandbox network profiles |
| Audit tampering | Record editing | SHA-256 hash chain | verify() detects any break |
| Supply chain | Malicious connector | Tool shapes + policy obligations | Injection-scanned descriptions |
| Shadow agents | Unmanaged NHIs | ShadowAgentScanner inventory | HITL-gated revocation |

## Controls by requirement

### 1. Non-negotiable enterprise features
- **First-class agent identity (NHI) & SSO**: SAML/OIDC on every tier; agents are governed NHIs with OAuth 2.0 OBO passthrough, JIT credentials (no static keys) and full delegation chains proving which human initiated every action.
- **Query-time field-level RBAC/ABAC**: enforced inside connectors BEFORE results reach agents — row filters compile into queries, field projections strip denied columns, permissions scoped per tool.
- **Immutable audit + export**: every run logs identity, prompt, tool parameters, policy decision, result and approvals in a hash-chained log; SIEM export with cursor batches + HMAC signatures.
- **Pre-inference PII/PHI masking + residency**: detection (email/phone/SSN/EIN/IBAN+mod-97/cards+Luhn/MRN/ICD-10/DOB/IP/JWT/API keys/VIN/passport) with reversible token vaulting; EU/US/APAC residency policies; AES-256 at rest, CMEK, TLS 1.2/1.3, right-to-erasure registry across transcripts and caches.
- **Compliance**: SOC 2, ISO 27001, GDPR/DPA, HIPAA BAA, ISO 42001, NIST AI RMF, EU AI Act Art. 50.
- **Model agnosticism + portable exit**: 16-model catalog, BYO/on-prem hosting, per-model zero-retention guarantees, portable export bundle.

### 2. Production execution features
- **Deterministic + agentic hybrid**: workflow templates match objectives deterministically first; agentic reasoning only where rules cannot decide.
- **HITL + rollback**: risk-tiered approval gates with SLAs, escalation chains, expiry; compensating actions and reverse-order rollback engine.
- **MCP + A2A**: full four MCP primitives; A2A Agent Cards validated against injection, inbound delegation mapped to scoped least-privilege principals.
- **Guardrails**: multi-signal injection detection, output validation (credential shapes, URL allowlist, cross-tenant refs), grounded-retrieval citation checks.
- **Sandboxed execution**: six profiles (none → microVM/legacy-ui/heavymcp) with limits, gateway-only egress, syscall profiles, snapshots + restore.
- **Trace + FinOps**: OTel-shaped span trees, per-team/workflow/cost-center allocation, budget alerts, failure clustering.
- **Shadow-agent discovery**: inventory + verdicts (managed/unmanaged/overprivileged/orphaned/dormant) with HITL-gated remediation.
- **Legacy UI automation**: DOM-signature drift detection, script registry, sandboxed browser surface.

## Cryptography

- AES-256-GCM envelope encryption, per-object DEKs wrapped by tenant KEKs
- AAD binds (tenant, agent, path) — ciphertext substitution impossible
- X25519 ECDH + symmetric ratchet for user↔agent E2E channels
- SHA-256 hash-chained audit records; HMAC-SHA-256 batch signing
- HKDF-SHA-256 for key derivation; constant-time comparisons everywhere
- Dual-control (2-admin quorum) for key create/rotate/revoke; revocation is a kill switch
