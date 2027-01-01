# Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `TOOL_SET_EMPTIED_BY_POLICY` at spawn | Delegating human lacks every tool's role | Grant role or choose other tools; spawner refuses rather than spawning a blind agent |
| `OBO_FAILED: scope-missing` | Token minted without the tool's scope | Re-mint with the tool's `requiredScopes` |
| `OBO_FAILED: expired` | TTL elapsed (<= 15 min by design) | Spawner refreshes near boundary; long tasks re-mint |
| `AGENT_NOT_ALIVE` | NHI revoked or terminal | Expected after subtree kill; re-delegate |
| `AWAITING_APPROVAL` loop | Gate pending, agent paused | Decide the gate via `/v1/gates/decide` |
| `POLICY_DENIED` for a "should-work" read | Data class not in any allow rule for that role | Check rule `dataClasses` + field/row obligations |
| Injection false positive | Benign text matched a signal | Corpus regression should catch; if legitimate, keep flag as `suspicious` and rely on HITL |
| IBAN/card not masked | Failed mod-97/Luhn (invalid value) | By design — detectors validate before masking |
| Audit `verify()` break at N | Record N was edited | Impossible via API; indicates direct store tampering — incident |
| E2E channel `Out-of-order frame` | Concurrent sends over one session | One ratchet stream per session; serialize frames |
| Sandbox `EGRESS_BLOCKED` | No-network profile code attempted network | Move to `container-network` profile (gateway-only) |
| Scenario `expected N flagged, got M` | Exception override vs default mismatch | Regenerate via tools; never hand-edit generated connector files |
