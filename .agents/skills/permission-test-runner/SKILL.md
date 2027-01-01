---
name: permission-test-runner
description: Run all permission, governance, air-gap, and prompt-injection security test suites.
---
# Permission Test Runner Skill
Run:
```powershell
npx vitest run src/main/approvals.test.ts src/main/approvals.stateMachine.test.ts src/main/approvals.tiers.test.ts src/main/agent/governed.test.ts src/main/agent/governedGuards.test.ts src/main/agent/os/permissionRules.test.ts src/main/agent/os/releaseGates.test.ts src/main/security-sinks.test.ts --maxWorkers=2
```
Verify 0 failures and 0 skipped assertions.
