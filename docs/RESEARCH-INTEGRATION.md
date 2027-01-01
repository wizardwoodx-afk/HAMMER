# Research integration (EDAO + RSIRALS + selfimpulse-ui v2)

This build integrates the research modules into the SelfImpulse source tree under their own namespaces and wires the parts that fit existing product seams.

## Integrated modules

| Package | Location | What is used |
|---|---|---|
| selfimpulse-ui v2.0.0 | `src/renderer/src/selfimpulse-ui` | All v1 families kept byte-for-byte; 76 new UI families and 11 new chart families added. The app's scoped `.si-ui-scope` CSS and adapters remain the only styling boundary. |
| EDAO | `src/shared/edao` | `triggers` (condition DSL, cron, webhook, rules, rule packs), `recursion` (guard, ancestry, cycles, policy presets), `lifecycle` (state machine, reaper, hibernation, tombstones, policy presets), plus the core/rbac/types support modules. |
| RSIRALS v3 | `src/shared/rsirals` | `trust` (exact sign-test promotion gate, holdout store, graders, releases), `evolution` (failure miner, case compiler, replay lab), `security` (taint propagation, injection pattern packs, quarantine). |

No template gallery, echo kernel, duplicate ledger/budget code, RL branding or model-training claims were brought into the product.

## Live wiring

1. **EDAO condition DSL in trigger admission.**
   `TriggerBaseShape` accepts an optional `condition` expression. `TriggerEngine.admit` evaluates it through `evaluateTriggerCondition` (`src/main/triggers/condition.ts`) after the static filter. A malformed condition fails closed with reason `filtered`; a false condition never enqueues the event.
2. **RSIRALS injection patterns in tool-output screening.**
   `UntrustedOutputSanitizer.sanitizeToolOutput` (`src/main/selfimpulse/trust/untrustedOutput.ts`) now runs RSIRALS `scanForInjection` in addition to the five legacy hijack patterns. Detections are reported with their RSIRALS class and quarantined before the model sees the output.
3. **selfimpulse-ui v2 in the renderer.**
   The context popover renders selfimpulse-ui v2's `TokenMeter` via the `SiTokenMeter` adapter (`src/renderer/src/app/components/selfimpulse-ui-adapter/token-meter.tsx`). The rest of the new v2 families are available through `@renderer/selfimpulse-ui/components/ui`.

## Available planes (typechecked)

- EDAO `RecursionGuard` / `intersectPolicies` / `SOLO_LEAF_PRESET` etc. can be consumed by future delegation-policy work without widening existing caps.
- EDAO `computeSweepPlan` / `TransitionEngine` back future ephemeral-agent cleanup work.
- RSIRALS `createPromotionGate` / `HoldoutStore` / `signTestPValue` / `marginTestPValue` back evidence-gated promotion of skills, workflows and routing policies.
- RSIRALS `mineFailures` / case compiler / replay lab back failure-driven harness improvement.

## Boundary note

"Learning" in RSIRALS means in-process statistics and evidence-gated policy evolution. No model weights are trained or fine-tuned anywhere in this integration.
