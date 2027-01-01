# Operations Runbook

## Daily

| Check | Command / API | Healthy |
| --- | --- | --- |
| Test suite | `node --test "dist/__tests__/*.test.js" ...` | 880 pass, 0 fail |
| Audit chain | `AuditLog.verify()` via `/v1/audit/query` | valid, no break |
| Connector circuits | `/v1/connectors/stats` | no open circuits |
| Gate SLA backlog | `/v1/gates` | zero past `escalateAtMs` |
| Shadow agents | `/v1/shadow-agents` | zero new unmanaged |
| Budget alerts | `FinOpsLedger.budgetAlerts()` | no team >= 80% |
| Compliance scan | `/v1/compliance/scan` | all frameworks >= 80% |

## Incident procedures

### Agent runaway (looping, overspending)
1. `/v1/agents/kill` with the NHI id — subtree revocation + token wipe.
2. Verify: audit shows `spawn.kill-subtree`; OBO vault count drops.
3. Postmortem: pull the thread's OTel trace; identify the unbounded step.

### Suspected prompt injection via a connector
1. The gateway has already blocked `INJECTION_DETECTED` calls — check audit.
2. Quarantine the source connector: revoke its governed-gateway registration.
3. Re-scan the corpus regression: `injection-guard` tests must stay green.

### Key compromise / CMEK rotation
1. Two admins rotate the KEK (dual control): re-wrap is payload-transparent.
2. If exfiltration suspected: revoke the key (kill switch) — data becomes
   unreadable platform-wide; restore from re-encrypted backups after
   remediation.

### SIEM export stalled
1. `SiemExporter.flush()` retries with backoff, then throws.
2. Check webhook reachability + shared secret.
3. Cursor is preserved; batches resume without loss (hash chain intact).

### Proactive engine noise
1. Lower `proactive.maxPerHour` in config.
2. Adjust reward threshold via config (default 0.5).
3. Human overrides (`/v1/proactive/override`) feed the learned weights.

## Change management

- Policy pack changes: version the rule ids; denials shift with rules —
  test matrix in `security-matrix.test.ts` + connector suites must pass.
- Model catalog additions: verify residency + guarantees before registering.
- Connector onboarding: register via `registerAllConnectors`, add policy
  pack, run the connector conformance suite for the new system.
