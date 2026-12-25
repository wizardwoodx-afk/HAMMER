# Channels — consolidation (Composio + gateway; direct webhook and Telegram)

**Decision:** SelfImpulse ships exactly **two** first-class channels. Everything else becomes a plugin adapter on top of these two — not a separate service. Direct transports in this build are the token-bearing webhook server and Telegram polling (see below); WhatsApp and email arrive through the gateway webhook plane.

## Channel 1 — Composio (Apps / Tools)
- Role: governed tool plane (1,500+ apps), managed auth, scoped sessions, per-action read/write toggles
- Transport: Composio MCP gateway; local `mcp.ts` keeps stdio for offline tools
- Auth: `safeStorage`-sealed tokens, never in renderer env; per-principal capability scopes (Nomos)
- Audit: every Composio action emits Sphragis receipt + OTel span

## Channel 2 — Personal Space (Gateway / Chat)
- Role: gateway contracts (channels, routing, session keys, automations) already implemented in `src/main/backend/gateway/`
- Transport: loopback `127.0.0.1` channel server, `timingSafeEqual` token, 64KB cap, allowlisted `allowedChatIds`
- Skills: signed installs only — every skill manifest carries an Ed25519 signature verified before install (`src/main/skills/signing.ts`, `registry.ts`); the `installer.ts` this line used to cite no longer exists in the tree

## Current direct transports (corrected 2026-12-14)
In `src/main/services/channels.ts` the shipped direct transports are the
token-bearing webhook channel (loopback server for enabled channels with a
token) and restored Telegram direct polling: a sealed bot token is required
to create or enable a Telegram channel, chats are deny-by-default behind an
allowlist and explicit pairing, and a missing token surfaces as an error on
the channel record instead of a silent no-start. WhatsApp and email channel
kinds exist in the store contract but have no direct transport in this
build — enabling a stored record reports the direct channel as retired and
points at the unified gateway webhook plane (the Composio MCP gateway +
SelfImpulse gateway). Telegram is therefore no longer in the retired list
below.

## Retired to plugins (not deleted yet)
Slack/Discord/Matrix/WhatsApp direct services, Table host, Harmonia, Promey — migrate to Composio toolkits or Personal Space channel adapters. No new direct integrations allowed without gateway review.

## Security invariants (both channels)
- Frame-asserted IPC, Zod-validated payloads, egress guard on every outbound fetch
- Sandbox: engine shell allowlist (`git,node,npm,npx,python,pip,powershell,cmd`), cwd confined to `selfImpulseDir/engineWorkspace`
- Identity: per-agent UUID, permission = agent role ∩ user permissions; `passport.ts:262` allowed:true → must become deny-unknown before GA
