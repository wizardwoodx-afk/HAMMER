# SelfImpulse — Architectural Decisions Log

> **Historical record.** Entries are dated when made; the counts and branch names inside (for example D-004's 469 files / 4,658 tests) describe that snapshot and have drifted since. Add new decisions with their own date rather than rewriting old ones.

| ID | Date | Decision | Rationale |
|---|---|---|---|
| D-001 | 2026-12-12 | Work on branch `feat/mission-premium-upgrade` off `feat/merge-new-agents` | Keeps all phase commits reversible without risking `main` or `feat/merge-new-agents`. |
| D-002 | 2026-12-12 | Use system Edge (`channel: 'msedge'`) with Playwright for headless verification | `ms-playwright` browser binaries are not pre-downloaded on this host; Edge provides real Chromium rendering, screenshots, and DOM/CSS inspection without network downloads. |
| D-003 | 2026-12-12 | Keep `window.selfimpulse.*` desktop-native IPC + static `out/renderer` loading | Required by `AGENTS.md` (Desktop-Native Only invariant); never replace with a runtime web server. |
| D-004 | 2026-12-12 | Preserve all existing passing tests (469 files / 4,658 tests) | Non-destructive upgrades: retire dead code to `D:\SELFIMPULSE\archive\` rather than `rm`. |
