# Ported OS core

This folder is a feature-flagged port of the standalone SelfImpulse OS core
(kernel, wall, encrypted storage, schemas, policy, memory, model, agent loop,
tools, connectors and bridge).

It is a **library**, not a replacement for the current agent runtime:

- Default: disabled. `getOsCore()` returns `null`.
- Enabled: set `SELFIMPULSE_OS_CORE=1` in the environment that loads the app.
- The core is not wired into chat/tool execution yet; `osCoreStatus().wired`
  is `false` until that integration lands.

## Tests

```bash
npx vitest run src/main/os --maxWorkers=2
```

The ported suite passes 443 tests. The standalone prototype also includes one
API-route test outside this folder, which is why it reported 460.

## Type checking

`@/main/os/*` is mapped in `tsconfig.node.json` and `tsconfig.tsgo.json`, and
in `vitest.config.mts` for suites.
