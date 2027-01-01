# Governance Model

## Who can do what

| Action | Required authority | Enforced by |
| --- | --- | --- |
| Start a workflow | Authenticated human (SSO) + pack role | PolicyEngine + principalMayRunPack |
| Spawn sub-agent | Delegation chain from initiating human | SubAgentSpawner |
| Call any tool | OBO token + per-tool policy decision | ToolGateway steps 2-3 |
| Write to a system | + HITL gate at tier high+ | ApprovalGateManager |
| Export regulated data | DPO role + critical approval | policy pack export rules |
| Issue autonomy certificates | Human with MFA | AutonomyAuthority + config |
| Revoke NHI subtree | Parent agent, operator or policy | AgentIdentityRegistry |
| Rotate/destroy keys | 2-of-N admin quorum | InProcessKms dual control |

## Audit trail guarantees

1. Every record is hash-chained (SHA-256 over canonical JSON + prev hash).
2. `AuditLog.verify()` detects any retroactive edit (first break sequence reported).
3. SIEM export batches carry HMAC-SHA-256 signatures; consumers can verify.
4. Denials are audited with the same fidelity as successes.

## Human-in-the-loop tiers

- **low**: logged auto-approval (read-only tools)
- **medium**: auto within entitlement matrices, logged
- **high**: gate opens, sub-agent pauses, SLA escalation begins
- **critical**: two-person style approval; expiry auto-rejects + rolls back

## Autonomy certificates (L0–L4)

Issued per (agent, scope) by an MFA-authenticated human, with expiry and
constraints. The proactive engine downgrades any action beyond the
certificate to L0 (propose only). Certificates are revocable and audited.

## Proactive governance

- All proactive actions route through the standard orchestrator pipeline.
- Per-tenant hourly caps + minimum intervals + reward-model threshold.
- Human override feedback updates the reward model's learned weights.
- Every judgement is audited with prediction score, reward score,
  wanted vs granted autonomy.
