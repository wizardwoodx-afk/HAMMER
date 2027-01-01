# SelfImpulse Product Thesis

**Other agents know your life. Others know your work. SelfImpulse knows you — an autonomous local-first AI desk built for both PersonalSpace and WorkSpace, with verifiable receipts.**

## The Missing Middle
Cloud assistants split your context in half: consumer tools know your personal life but lack governed execution; enterprise tools run workflows in cloud VMs without knowing your personal context. SelfImpulse unifies both on your local machine under one Principal, with strict compartment boundaries.

## Dual Immutable Engines (`src/shared/engines/`, v2)
Each agent is permanently bound at creation to one immutable engine:
- **PersonalSpace (`personal`, v2):** Warm, emotionally attuned, anti-sycophancy private-life desk — schedule, inbox, habits, travel, household planning, and clear thinking. Local-only memory vault (inspectable, editable, erasable), explicit confirmation before sending/spending/booking, incognito zero-save mode, no shell, cloud models disclosed openly.
- **WorkSpace (`work`, v2):** Terse, evidence-first execution bench — projects, code, research, operations, approvals, and multi-agent delegation. Strict folder confinement (`defaultRoots: []`), Plan-mode read-only enforcement, `<fetched-content>` isolation, spend caps ($100/task), and mandatory receipt closure (`Done / Verified / Uncertain / Not done`).

## Desktop Experience — Atelier Desk
- **Asymmetric Two-Column Home:** Editorial `Newsreader Variable` masthead, eye-level composer with quick real-action prompts, hairline-ruled recent threads ledger, and a contextual right rail carrying the interactive **3×3 Live Matrix**, unified crew roster, and aligned activity disclosure.
- **Top Command Bar:** Unobstructed 36px native Windows 11 drag bar with a live **`PersonalSpace | WorkSpace`** switcher, compact Live Matrix indicator, **Overview** dropdown (`Review · Files · Terminal · Browser · Plugins ›` + real counts), and **3-pane Inspector Panel** toggle.
- **Mascot Avatars & Catalog:** 1,000+ unique procedural mascot faces with live cursor gaze tracking and a compact, zero-mock, token-driven 200-component UI catalog (`src/renderer/src/app/components/os/catalog/`).

## Governance, Receipts & Kill Switch
- Every consequential action routes through governed policies (`Nomos` / `classifySensitiveAction` / `approvals.ts`) and emits an Ed25519-signed Sphragis receipt.
- Kill switch is fail-closed and operates per compartment (`work` vs `personal`).

## Renderer Entry
Active desktop UI lives in `src/renderer/src/app/` (entry: `src/renderer/src/app/main.tsx`).
