# SelfImpulse Project Agent Rules

1. Always read `docs/STATE.md` and `docs/DECISIONS.md` before starting work.
2. Follow `AGENTS.md` invariants: desktop-native static loading (`out/renderer`), sandboxed preload (`window.selfimpulse.*`), non-destructive archiving to `D:\SELFIMPULSE\archive\`, no stubs or mock data, dual-vault isolation (`CO-THINK` ↔ `CO-WORK`).
3. Verify every change by running `npm run typecheck`, `npm run lint`, `npm run verify:files`, and relevant `vitest` suites.
4. Distinguish `VERIFIED`, `INFERRED`, and `ASSUMED` in all reports.
