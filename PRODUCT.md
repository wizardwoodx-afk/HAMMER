# SelfImpulse Product Thesis

**Other agents know your life. Others know your work. SelfImpulse knows you — an AI team that runs your whole day, on your machine, with receipts.**

## The Missing Middle
Cloud assistants split your context in half: consumer tools know your personal life but lack governed execution; enterprise tools run workflows in cloud VMs without knowing your personal context. SelfImpulse unifies both on your local machine under one Principal.

## Surface & Modes
- **Personal Space:** Personal mode for thinking, planning, and daily continuity.
- **Work Space:** Enterprise Workforce mode for delegating outcomes to named Specialists.

## Specialist Workforce Model
- **Lead Specialist:** Decomposes Principal goals into **Dispatch Board** tasks (`queued` / `active` / `blocked` / `done`), assigns Specialists, and merges verified results.
- **Specialists & Chambers:** Each Specialist has a short name, one primary job, a standing note, a provider-agnostic model binding, a human-readable **Charter** (`workforce/charters/<slug>.json`), and an isolated local **Chamber** (`workforce/chambers/<slug>/`).
- **Allotments & Principal Approvals:** Every mission carries a hard cost/token **Allotment**; high-risk actions pause for Principal approval directly in the conversation (`ApprovalCard`).
- **Sphragis Attribution & Kill Switch:** Every consequential action emits an Ed25519-signed receipt attributed to the acting Specialist. The kill switch is fail-closed and operates per compartment (`work` vs `personal`).

## Renderer Implementation
The active desktop UI lives in `src/renderer/src/app/` (entry: `src/renderer/src/app/main.tsx`).
