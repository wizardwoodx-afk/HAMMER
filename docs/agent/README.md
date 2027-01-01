# Agent task guides

Short, verified recipes for common changes in this repository. Read
`AGENTS.md` first - its invariants are not optional - then the guide for the
task.

- [add-a-tool.md](add-a-tool.md) - add or change an agent tool.
- [add-an-engine.md](add-an-engine.md) - add a third engine or change one.
- [add-a-migration.md](add-a-migration.md) - upgrade stored data safely.
- [markdown-enterprise-roles.md](markdown-enterprise-roles.md) - the 54-role Markdown roster and how the runner dispatches it.

## Commands

Run from the repository root (`D:\selfimpulse\source`).

| What | Command |
|---|---|
| Install dependencies | `npm install` |
| Run the app (dev) | `npm run dev` |
| Preview a build | `npm run start` |
| Build | `npm run build` |
| Lint | `npm run lint` |
| Typecheck | `npm run typecheck` |
| Full test suite | `npm test` |
| One test file | `npx vitest run src/main/engines/boundary.test.ts` |
| One test by name | `npx vitest run src/main/engines/boundary.test.ts -t "refuses"` |
| Coverage | `npm run test:coverage` |
| Reachability check | `npm run verify:files` |
| Regenerate the markdown agent roster | `npm run gen:agent-roster -- --zip <platform.zip> --out src/main/agent/markdown` |
| Verify the markdown agent roster | `npm run verify:agent-roster` |
| Package (unsigned dir) | `npm run pack` |

`npm test` is `vitest run` across two projects: `main` (Node) and `renderer`
(happy-dom). A single file still runs under the project that includes it.
The full suite is large; `npx vitest run --maxWorkers=2` is the conservative
invocation used in `AGENTS.md`.

## Rules that bite

- Every change keeps the baseline green: typecheck, lint, tests and
  `verify:files`.
- Tests sit beside the code as `*.test.ts` / `*.test.tsx`.
- Retired code moves to `D:\SELFIMPULSE\archive\`, never `rm`.
- No stubs, TODO placeholders or prompt-only behavior: a mechanism is real,
  typed and tested code.
- Name things by the feature they are: no external product or system names
  in source, tests, UI or docs.
