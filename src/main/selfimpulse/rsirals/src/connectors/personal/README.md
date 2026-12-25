# Personal-mode messaging connectors

The five chat platforms of RSIRALS personal mode: **Slack** (personal
workspace), **Discord** (personal servers + DMs), **Telegram** (personal bot),
**WhatsApp** (personal account, unofficial bridge — ToS-risk, opt-in), and
**Matrix** (personal homeserver account). Every connector implements the core
`ChannelConnector` port (`src/connectors/core/ports.ts`) on top of the shared
core: message mapping (`NormalizedMessage` + per-platform markup converters),
connection transports (reconnecting websocket / long-poll / webhook),
rate limits (header-aware model + priority queue), auth (bot-token / OAuth2
providers) and the safety bridge (policy gate + hash-chained audit + core
EventBus publish).

Registering all five on the core registry:

```ts
import { ConnectorRegistry } from '../core/index.js';
import { registerMessagingConnectors } from './personal/index.js';

const registry = new ConnectorRegistry();
registerMessagingConnectors(registry); // ['slack','discord','telegram','whatsapp','matrix']
const slack = registry.create('slack', 'personal', {
  config: { appToken: process.env.SLACK_APP_TOKEN!, botToken: process.env.SLACK_BOT_TOKEN!, safety: { policyGate, auditSink, bus } },
  authProvider, // or authConfig: { botToken: 'xoxb-…' }
  onEvent: (event) => { /* ConnectorEvent sink */ },
});
await registry.connect(registry.instanceKeys('slack')[0]!);
```

WhatsApp is registered **disabled by default** (`enabledByDefault: false`) —
enable it explicitly per instance (`{ enabled: true, … }`) because the
unofficial bridge carries ToS-risk (see the banner below).

## Common configuration

Every connector accepts these config keys (validated by per-platform Zod
schemas):

| Key | Meaning |
| --- | --- |
| `transports` | Injection surface for tests / custom hosts: `{ http: PlatformClient, poll: PollFn, dial: SocketDialer, clock, download, sessionStore }` — production defaults use `FetchPlatformClient`, the WHATWG WebSocket dialer (`ws-adapter.ts`) and the real clock. |
| `safety` | Safety ports consumed by the core `ConnectorSafetyBridge`: `{ policyGate, auditSink, piiScan, bus }`. **Outbound actions fail closed when no policy gate is configured.** |
| platform keys | e.g. `botToken`, `appToken`, `homeserverUrl`, `mode` — see below. |

Inbound messages run through the PII scan port (when provided) before they
are emitted; every outbound send passes the policy engine first, and every
action (connect / disconnect / send / receive / auth refresh / rate-limit
hit) lands in the hash-chained audit log token-free.

## Slack (personal workspace)

- **Auth**: two tokens from api.slack.com/apps → your app — an **app-level
  token** `xapp-…` (Socket Mode, scope `connections:write`) and a **bot
  token** `xoxb-…` (Web API; `chat:write`, `channels:history`,
  `app_mentions:`, `reactions:write`, `users:read`, `channels:read`).
  Config: `{ appToken, botToken }`; the registry auth factory wraps the bot
  token in `BotTokenProvider` (static, re-provision on rotation).
- **Realtime**: Socket Mode websocket via the core reconnecting transport —
  `apps.connections.open` for the URL, `hello` handshake, envelope acks,
  ping/pong keepalives, event-id replay dedup across reconnects.
- **Events**: Events API `message` (incl. `message_changed` /
  `message_deleted` subtypes, file shares), `app_mention` (bot token
  stripped before dispatch), `reaction_added` / `reaction_removed`.
- **Outbound**: `chat.postMessage` (mrkdwn via the core converter, `thread_ts`
  threading, `reply_broadcast`, metadata idempotency tags),
  `chat.postEphemeral` (per-user visibility), `chat.update` / `chat.delete`,
  `reactions.add` / `reactions.remove` (emoji name normalization), typing is
  a documented no-op (no Slack typing API).
- **Enumeration**: `conversations.list` channels + DMs, `users.list` cache
  powering @handle mention resolution, `conversations.history` /
  `conversations.replies` for `fetchHistory`.
- **Limits**: 4000 chars per message (chunked by the core planner), Slack
  tier headers folded into the rate-limit model.

## Discord (personal servers + DMs)

- **Auth**: one **bot token** from discord.com/developers → Bot (config
  `{ botToken: '…' }`; `BotTokenProvider` under the hood).
- **Realtime**: discord.js-style gateway over the core websocket transport —
  HELLO → IDENTIFY with the intents mask, heartbeats with sequence numbers
  (`HeartbeatKeeper`, stale detection), READY capture (session id + guild
  permission bitfields), RESUME after disconnects, INVALID_SESSION fallback
  to a fresh IDENTIFY. Intents selected: `Guilds`, `GuildMessages`,
  `MessageContent`, `DirectMessages`.
- **Events**: `MESSAGE_CREATE/UPDATE/DELETE`, `MESSAGE_REACTION_ADD`,
  `TYPING_START`, `INTERACTION_CREATE` (slash commands).
- **Outbound**: REST v10 through the rate-limited queue with **pre-send
  permission checks** against the READY bitfields (`VIEW_CHANNEL` +
  `SEND_MESSAGES`; DMs bypass — the platform enforces), chunking at 2000
  chars, replies via `message_reference`, silent sends via
  `SUPPRESS_NOTIFICATIONS`, embed mapping (rich blocks + link previews),
  bulk delete (2–100 ids, `MANAGE_MESSAGES`), reactions (unicode + custom
  `name:id`).
- **Interactions**: ACK-first contract — `INTERACTION_CREATE` handlers ACK
  (deferred or with message) inside the 3s window, then follow up through
  the webhook endpoint; unknown commands get help text.
- **Enumeration**: guild channels + DM channels (`dm:<username>` display
  names), mention resolution over the self user + DM partners, channel
  history with `before` cursors.

## Telegram (personal bot)

- **Auth**: one **bot token** from @BotFather (config `{ botToken }`; the
  client base embeds `/bot<token>`).
- **Ingestion**: either `getUpdates` **long polling** through the core
  LongPollTransport (offset cursor = `update_id + 1`, persisted in the
  resume tracker, re-used after transport failures) or **webhook mode**
  (`{ mode: 'webhook', webhookUrl, webhookSecretToken }` → `setWebhook` with
  `secret_token` + allowed updates; deliveries are verified against the
  `X-Telegram-Bot-Api-Secret-Token` header, fail-closed on mismatch).
- **Events**: `message` (text, photos by largest size, documents, voice),
  `edited_message`, `business_message` (channel override
  `business:<connection id>`), `callback_query` (inline keyboard taps →
  `answerCallbackQuery` + inbound command message), `chat_member` /
  `my_chat_member` (presence mapping).
- **Outbound**: `sendMessage` with **MarkdownV2** escaping (per chunk after
  chunking at 4096), reply targets, silent sends, `sendPhoto` /
  `sendDocument` by `file_id` (uploadRef), inline keyboards
  (`reply_markup`), `editMessageText`, `deleteMessage`, file downloads via
  `getFile` → binary fetch through the download port.
- **Limits**: Bot API retry_after surfaces as a 429 → the queue waits the
  server hint and retries user messages in place.

## WhatsApp (personal account — unofficial bridge, ToS-risk)

> **ToS-risk**: this connector drives an unofficial WhatsApp Web bridge.
> Automating a personal WhatsApp account may violate the WhatsApp Terms of
> Service and can lead to account bans. Prefer the official Business API for
> production use. (Also embedded in `whatsappMetadata().description` /
  `WHATSAPP_TOS_RISK_BANNER`; the connector is disabled by default.)

- **Auth**: QR pairing against a local whatsapp-web bridge (default
  `http://127.0.0.1:8225`, config `{ bridgeBase }`). `connect()` runs the
  lifecycle: `logged_out → qr_pending` (QR events with attempt counters +
  expiry for the Electron renderer, auto-refreshed) → `authenticated`
  (credentials persisted through the `WhatsAppSessionStore`) → `ready`
  (multi-device linked account). Connect fails closed while unpaired;
  `pairing.invalidated` (logged out from the phone) clears credentials and
  re-arms a fresh QR cycle; `pairing.conflict` surfaces the conflicting
  device label.
- **Events**: the bridge feed via the core LongPollTransport (cursor-driven):
  `message` (WhatsApp formatting → markdown, `@+phone` mentions, quoted
  replies, media), `message_ack` (1/2/3 → sent/delivered/read),
  `message_edit`, `message_revoke`, `chat_presence` (typing/recording).
- **Outbound**: text sends (markdown → `*bold*`-style formatting + mention
  rendering), media/voice-note placeholder sends (base64 through the
  bridge), `chat_presence` typing toggles; outbound edits/deletes/reactions
  are bridge-side unsupported and fail typed.
- **Enumeration**: `GET /chats` with group (`@g.us`) vs DM (`@c.us`)
  typing; mention resolution `@+1555…` → chat ids.

## Matrix (personal homeserver)

- **Auth**: either a static **access token** (config
  `{ homeserverUrl, accessToken }` — identity resolved via `/whoami`) or the
  `MatrixLoginAuthProvider` (one-shot `m.login.password` → access token,
  wrapped in the AuthProvider port).
- **Realtime**: the `/sync` long poll through the core LongPollTransport
  (since cursor persisted in the resume tracker; `timeout` long poll;
  transport failures degrade + resume from the acknowledged cursor).
- **Events**: room timeline `m.room.message` (msgtype variants,
  `formatted_body` HTML → markdown via the core converter, pills → mentions,
  `m.in_reply_to` replies), edits (`m.new_content` + `m.replace`),
  reactions (`m.annotation`), redactions (`m.room.redaction`), plus
  ephemerals: `m.typing` → typing events, `m.receipt` → read delivery
  status.
- **E2EE**: rooms with `m.room.encryption` state are detected; sends fail
  closed with a clear `e2ee-unsupported` error (olm/megolm is out of
  scope); `m.room.encrypted` events are skipped, never garbled.
- **Outbound**: `m.room.message` sends with txn ids and
  `formatted_body` HTML, chunking at 32k, edits as `m.replace` with
  `m.new_content`, reactions as `m.annotation`, typing (`PUT /typing`),
  read receipts (`POST /receipt/m.read/{eventId}`); redactions are
  receive-side only.
- **Enumeration**: `/joined_rooms` + room state (name, member cache with
  display names, encrypted flag) powering `@localpart` mention resolution,
  `/messages` history with `dir=b` cursors.

## Layout

```
personal/
├── platform-client.ts   # PlatformClient port (fetch impl + safety-port extraction)
├── connector-base.ts    # event fanout + safety-bridge factory + clocks
├── ws-adapter.ts        # WHATWG WebSocket → core SocketLike dialer
├── slack/               # schemas · api (Web API) · socket-mode · mapper · connector
├── discord/             # schemas · gateway · rest · interactions · mapper · connector
├── telegram/            # schemas · bot-api · webhook · mapper · connector
├── whatsapp/            # schemas · api (bridge) · session (QR) · mapper · connector
├── matrix/              # schemas · client (CS API) · mapper · connector
└── index.ts             # barrel + ConnectorRegistry wiring for all five
```

Tests: `tests/connectors/personal/` — 12 spec files, all offline through the
core mock-kit (scripted sockets/pollers) and the scripted fake
`PlatformClient`, with the REAL policy engine, hash-chained audit log and
EventBus wired through the safety harness.
