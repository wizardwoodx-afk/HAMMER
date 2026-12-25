---
name: ui-audit
description: Run headless Chromium (Edge) Playwright verification on out/renderer/index.html to check console errors, mobile overflow, focus rings, and capture screenshots in docs/evidence/.
---
# UI Audit Skill
1. Build renderer via `npm run build`.
2. Serve `out/renderer/` locally on `127.0.0.1` ephemeral port inside a Playwright script using `channel: 'msedge'`.
3. Assert 0 console errors, 0 page errors, 0 horizontal overflow at `390x844` and `1280x800`, and inspect composer `:focus-visible` / `focus-within`.
4. Save screenshots to `docs/evidence/`.
