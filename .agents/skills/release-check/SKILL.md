---
name: release-check
description: Run full pre-release verification gates (typecheck, lint, verify:files, verify:craft-apps, verify:no-ports, vitest, build).
---
# Release Check Skill
1. `npm run typecheck`
2. `npm run lint`
3. `npm run verify:files`
4. `npm run verify:craft-apps`
5. `npm run verify:no-ports`
6. `npx vitest run --maxWorkers=2`
7. `npm run build`
