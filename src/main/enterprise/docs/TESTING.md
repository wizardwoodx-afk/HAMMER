# Testing Guide

## Layout

- `src/__tests__/*.test.ts` — core suites (crypto, policy, masking, audit, injection, identity, orchestration, proactive, protocols, platform, shadow agents, legacy UI, e2e)
- `src/__tests__/connectors/<id>.test.ts` — 42 conformance suites (tools, policies, scenarios, journals, transforms)
- `src/__tests__/integration/<id>.int.test.ts` — 42 full-pipeline gateway suites (NHI + OBO + policy + audit)

## Commands

```bash
npx tsc                       # build to dist/
node --test "dist/__tests__/*.test.js" "dist/__tests__/connectors/*.test.js" "dist/__tests__/integration/*.test.js"
```

Current status: **700 tests, 100% passing.**

## What the suites prove

- **crypto.test.ts**: envelope roundtrips, tamper/AAD/wrong-key rejection, rewrap/reencrypt, HKDF determinism, KMS dual-control, E2E ratchet + replay rejection.
- **policy-engine.test.ts**: baseline pack denies credentials; finance rows filtered by region; field projection strips denied columns at query time; tenant isolation precedes rules; deny beats allow; malformed conditions fail closed.
- **pii-masker.test.ts**: detector corpus incl. Luhn/mod-97 validation; no false positives on invalid SSNs; JSON walk masking; vault roundtrip; residency gating; erasure registry.
- **injection-guard.test.ts**: attack corpus (100+ payloads incl. hidden channels), benign business text stays clean, output credential/URL blocking, A2A card blocking.
- **identity.test.ts**: depth/concurrency caps, lifecycle machine, subtree revocation, OBO TTL/scope/audience, PoP signatures, delegation chains, OIDC/SAML validation incl. replay.
- **orchestration.test.ts**: spawn lifecycle, full reconciliation run, deterministic template matching, verifier checks, durable state, role/company integrity.
- **proactive.test.ts**: perception dedupe, anticipation, reward calibration, autonomy downgrades, execution + learning, rate caps.
- **protocols.test.ts**: MCP roundtrips over in-process transport, A2A cards/tasks/delegation, governed gateway residency+rate+circuit.
- **e2e.test.ts**: whole platform in one run — proactive signal → orchestrator → spawned agents → governed tool calls → audit chain verify → FinOps attribution → compliance scan.
- **connector suites**: every list tool is read-only + agent-bound; write rules approval-gated; scenarios flag exactly seeded exceptions; journals compute volumes/error rates/MTTRepair; transforms dedupe by stable keys.
- **integration suites**: viewer vs outsider vs tokenless vs revoked-agent outcomes across the full 11-step pipeline.
