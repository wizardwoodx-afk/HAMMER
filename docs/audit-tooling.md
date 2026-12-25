# Audit tooling

Build/test tooling added for audit findings F-11, F-13 and F-14. All commands
run from the repository root. None of these gates are wired into `build` or
`test` — they are opt-in verification tools.

## Trailmark entrypoints / augmentation (F-13)

Trailmark 0.7.1 only auto-detects web-framework handlers, `pyproject.toml`
scripts and language `main()` functions. This Electron app's real boundary
surfaces are declared in [`.trailmark/entrypoints.toml`](../.trailmark/entrypoints.toml),
the authoritative repo-local override file. It declares: IPC registration
(`register*Ipc`), the cothink app-info listener, the preload `contextBridge`
API, local loopback HTTP/socket handlers, the agent tool registry and cron
scheduled jobs.

```bash
uv tool install trailmark          # if `uv run trailmark` is unavailable
npm run audit:entrypoints          # entrypoints over src/main (TypeScript)
npm run audit:graph                # graph summary as JSON
npm run audit:augment              # full graph -> OS temp dir (~112 MB)
```

`audit:augment` streams the ~112 MB graph to a temp file instead of stdout and
accepts SARIF/weAudit inputs (full pipeline: scanner -> SARIF -> Trailmark):

```bash
npm run audit:augment -- --sarif path/to/semgrep.sarif
node scripts/audit/augment.mjs --weaudit findings.json --out my-graph.json
```

The override schema was verified against the installed source
(`trailmark/analysis/entrypoints.py::_load_override_file`): `[[entrypoint]]`
entries accept `node`, `file_glob`, `param_type`, `name_regex` (ANDed when
combined) plus `kind`, `trust`, `asset_value`, `description`. `file_glob` is a
suffix-matched glob relative to the repo root.

Baseline measurement (2026-11-17): `trailmark entrypoints src/main --language
typescript --json` returned **0** before the config and **74** after (9 IPC,
1 app-info, 17 table, 11 channel, 4 OAuth, 4 supervisor, 5 bridge, 9 CoWork,
5 tool-registry, 9 cron). The preload bridge (`src/preload`) adds 308.

## Vitest coverage (F-14)

Coverage was previously unconfigured. `@vitest/coverage-v8@5.1.0` (matching the
installed Vitest) is now a devDependency, configured in `vitest.config.mts`
with v8 provider, `text`/`html`/`lcov`/`json-summary` reporters, and global
thresholds set from the measured baseline (rounded down to avoid flaky
failures).

```bash
npm run test:coverage              # full suite + coverage, enforces thresholds
```

Measured baseline: statements 34.95%, branches 26.49%, functions 33.08%,
lines 37.06% (299 files, 2701 tests, 395s with coverage). Thresholds:
statements 34, branches 25, functions 32, lines 36.

### Why `isolate: false` is NOT enabled

Module import was 60–86% of tracked time. `isolate: false` was tested: it
cut import share to ~9% and ~58s of wall time, **but** the broader full-suite
run then failed 33 files / 150 tests with shared-singleton errors (e.g.
`Store not initialized`) because test files leak module state into one
another. Isolation stays ON. Two focused runs (65 tests) passed identically,
but the full-run determinism check rejected the change.

## Related verification

```bash
npm run typecheck                  # source errors are owned by source agents
npm run verify:files               # classify source files; fail on unexplained files
npm run verify:no-ports
```
