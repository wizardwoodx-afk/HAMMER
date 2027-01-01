# Personal-mode DATA connectors

The six data platforms of RSIRALS personal mode: **Gmail**, **Google Drive**,
**Google Calendar**, **GitHub**, **Notion**, and **generic Email (IMAP/SMTP)**.
Every connector implements the core `DataConnector` port
(`src/connectors/core/ports.ts`) — `listRecords` / `getRecord` / `createRecord`
/ `updateRecord` / `deleteRecord` / `watchRecords` over the unified
`NormalizedRecord` envelope — on top of the shared data-core:
`RestJsonClient` (OAuth2 bearer injection, one 401 retry after forced refresh,
rate-limit header folding, 429 → typed retryable error), `BaseDataConnector`
(connection state machine, fail-closed safety gate + hash-chained audit,
cursor-resumed incremental sync loop) and per-platform clients behind ports so
tests run offline against scripted doubles (connectors conventions:
SDK-free domain logic, I/O only behind `PlatformClient`-style ports).

Registering all six on the core registry:

```ts
import { ConnectorRegistry } from '../core/index.js';
import { registerDataConnectors } from './personal/data-index.js';

const registry = new ConnectorRegistry();
registerDataConnectors(registry); // ['gmail','gdrive','gcalendar','github','notion','email-imap']
const gmail = registry.create('gmail', 'personal', {
  config: { emailAddress: 'me@example.com', safety: { policyGate, auditSink, bus } },
  authConfig: { clientId: '…', accessToken: '…', refreshToken: '…', expiresAt: 1_900_000_000_000 },
  onEvent: (event) => { /* ConnectorEvent sink ('record.changed' etc.) */ },
});
```

`email-imap` is registered **disabled by default** (`enabledByDefault: false`)
— outbound email is a high-impact surface, enable it per instance
(`{ enabled: true, … }`).

## Common configuration

| Key | Meaning |
| --- | --- |
| `safety` | Safety ports for the core `ConnectorSafetyBridge`: `{ policyGate, auditSink, piiScan, bus }`. **Every outbound action fails closed when no policy gate is configured** (sends, uploads, edits, deletes). |
| `cursorStore` | `CursorStore` port for incremental-sync cursors (default: in-memory; JSONL-backed in core). |
| `syncIntervalMs` | Incremental sync poll interval (default 60s; `useIdle` replaces polling on email-imap). |
| platform keys | see below. |

Outbound actions are gated (policy engine → `ConnectorPolicyDeniedError` when
denied, audited either way); inbound record changes flow to `watchRecords`
handlers AND the core EventBus topic `connector.record.changed`.

## OAuth2 (PKCE) user consent — Gmail / Drive / Calendar / Notion / GitHub

Personal data platforms ride OAuth2 + PKCE (RFC 7636) through the core flow.
Two phases, two components:

1. **Consent (once, or when the refresh token dies)** — build the platform
   flow, prompt the user, exchange the redirected code:

   ```ts
   import { gmailOAuthFlow } from './personal/data-index.js';

   const flow = gmailOAuthFlow({
     clientId: GOOGLE_CLIENT_ID,
     redirectUri: 'http://localhost:9742/callback',
     prompt: (url) => openBrowser(url),
     http: fetchOAuthHttpClient,
   });
   const { state } = flow.start();
   // …redirect arrives with ?code=…&state=…
   const bundle = await flow.complete(code, state, fetchOAuthHttpClient);
   // persist bundle.refreshToken (token store, encrypted at rest)
   ```

   Equivalent helpers: `driveOAuthFlow`, `calendarOAuthFlow` (Google),
   `notionOAuthFlow` (public integration), `githubOAuthFlow` (GitHub OAuth
   apps). Google flows request `access_type=offline&prompt=consent` so a
   refresh token is issued.

2. **Runtime** — the registry auth factory wraps the completed-flow tokens in
   `PersonalOAuth2Provider` (data-index.ts): `acquire()` returns the bundle
   and refreshes via the refresh-token grant when inside the 60s expiry
   window; without a refresh token it fails as `ConnectorAuthExpiredError`
   (re-consent needed). Pass `authConfig: { clientId, accessToken,
   refreshToken?, expiresAt?, scopes? }`.

GitHub alternatively accepts a **PAT** (`authConfig: { accessToken: 'ghp_…' }`
→ `BotTokenProvider`); email accounts accept **static passwords** (below).

## Gmail (personal)

- **Setup**: Google Cloud project → enable the Gmail API → OAuth2 client
  (desktop/app type). Scopes: `https://mail.google.com/` (send + modify) or
  the narrower readonly/send/modify/labels set exported as `GMAIL_SCOPES`.
- **Config**: `{ emailAddress: 'me@example.com', watchTopic?: 'projects/…',
  labelIds?: ['INBOX'], includeSpamTrash?: false }`.
- **Surface**: labels list/get (system labels canonicalized), message list
  with Gmail `q` syntax + pageToken cursors (free-text search passes through
  verbatim; `after:<epoch>` is appended for `updatedSince`), full fetches
  parsed by the shared MIME engine (multipart, base64/quoted-printable,
  RFC 2047 headers, attachment metadata), **send** through the RFC 2822
  builder (multipart/alternative + attachments, RFC 2047 subjects, threading
  headers), mark read/unread + label changes (`updateRecord` fieldPatch:
  `{ unread, addLabels, removeLabels }`), policy-gated trash, thread
  list/get. Records are `kind: 'note'`.
- **Sync**: `historyId` polling — the connector seeds its cursor from the
  profile's current historyId on first connect, then `users.history.list`
  deltas fire created/updated/deleted record changes; `watchTopic` (Pub/Sub)
  is used when configured, polling is the fallback.

## Google Drive (personal)

- **Setup**: same Google Cloud project → Drive API. Scopes: `GDRIVE_SCOPES`
  (`drive` full or the narrower `drive.file` / readonly set).
- **Config**: `{ rootPath?: '/Work/Reports', includeSharedWithMe?: false }`.
- **Surface**: file list with Drive `q` filters + pageToken cursors, uploads
  (multipart for ≤4 MiB, **resumable sessions** beyond: init + chunked PUT
  with Content-Range/308 handling), binary download (`alt=media`), folder
  navigation with a TTL'd path→id cache (`resolveFolderPath` /
  `ensureFolderPath` — mkdir -p), permissions check, rename/move/star/trash
  patches, `listSharedWithMe`. Records are `kind: 'file'`; app shortcuts are
  resolved to their targets on read.
- **Sync**: the **changes feed** — cursor is the `pageToken`
  (`changes.getStartPageToken` on first connect), each poll drains
  `changes.list` and fires created/updated/deleted changes; token-expiry
  404s keep the cursor (full resync is the caller's call).

## Google Calendar (personal)

- **Setup**: Google Cloud project → Calendar API. Scopes: `GCAL_SCOPES`.
- **Config**: `{ calendarId?: 'primary', windowDays?: 30, defaultTimeZone? }`.
- **Surface**: calendar list, event listing with timeMin/timeMax windows +
  page cursors, event CRUD with attendees / reminders / conference data
  (create requests carry `conferenceDataVersion: 1`), free/busy, and a real
  **ICS engine**: parser (unfolding, TZID zones, DURATION), serializer with
  75-octet folding, **RRULE expansion** (DAILY/WEEKLY/MONTHLY/YEARLY,
  INTERVAL, COUNT, UNTIL, BYDAY, BYMONTHDAY, EXDATE), `importIcs` /
  `exportIcs`. Records are `kind: 'event'`.
- **Sync**: **syncToken** incremental events feed (410 expiry → empty page,
  callers resync); cancelled events fire `deleted` changes.

## GitHub (personal)

- **Setup**: a GitHub OAuth app (or PAT). Scopes: `GITHUB_SCOPES`
  (`repo`, `read:user`, `notifications`, `read:org`).
- **Config**: `{ defaultRepo?: 'owner/repo', webhookSecret?: 'whsec_…' }`.
- **Surface**: repos (→ `doc` records), issues + PRs (→ `ticket` records with
  a `pr/owner/repo/<n>` / `issue/owner/repo/<n>` id scheme), issue
  create/comment/close, PR create + merge (squash/rebase/merge), review
  comments, notifications (→ `note` records), issue/code search, check runs +
  combined status reads, and **GraphQL v4** (`graphql(query, variables)`).
  Issue deletes map to closes (GitHub has no issue-delete API) behind the
  policy gate.
- **Webhooks**: HMAC `x-hub-signature-256` validation via the core webhook
  transport — `receiveWebhook({ headers, body })` fails closed on missing /
  malformed / mismatched signatures and maps issues / issue_comment /
  pull_request events onto record changes. Sync: notifications feed with a
  timestamp cursor.

## Notion (personal)

- **Setup**: a public integration at notion.so/my-integrations →
  **OAuth2 + PKCE** (`notionOAuthFlow`); internal integrations can use a
  static token instead. Scopes: `NOTION_SCOPES` (read/insert/update content).
- **Config**: `{ databaseId: '<uuid>', maxBlockDepth?: 4 }` — the connector
  serves one database (share it with the integration).
- **Surface**: database queries with filters/sorts + cursor pagination,
  page get/create/update, block-tree reads (paginated, depth-limited walk →
  markdown) and block appends, `search`, and schema introspection
  (`describeDatabase` → typed field descriptors mapping Notion property
  types onto record aspects). Rich text ↔ markdown through the core inline
  IR. Records are `kind: 'doc'` / `'task'` (status/priority-bearing pages).
  Deletes map to **archive** (Notion's only tombstone) behind the gate.
- **Sync**: query sorted by `last_edited_time`; the cursor is the latest
  edit timestamp.

## Email — generic IMAP/SMTP (personal)

- **Setup**: any IMAP/SMTP provider (Fastmail, mailbox.org, self-hosted
  Dovecot/Postfix…). Enable an app password (or use OAuth2 via XOAUTH2 for
  providers like Gmail). Recommended ports: IMAPS 993 (`tls: true`) or 143 +
  `startTls: true`; SMTP 587 + STARTTLS (default) or 465 (`tls: true`).
- **Config**: `{ host, port?, tls?, startTls?, user, password, mailbox?
  ('INBOX'), sentMailbox? ('Sent'), useIdle?: false, smtp?: { host?, port?,
  tls?, startTls?, authMethod?: 'plain' | 'login' } }`. For XOAUTH2:
  `authMechanism: 'xoauth2'` + `authConfig: { clientId, accessToken,
  refreshToken? }` (the access token is used as the SASL token).
- **Surface**: mailbox listing, message listing by UID window (cursor =
  last UID), full fetch with ENVELOPE + BODYSTRUCTURE + first text/HTML part
  (shared MIME engine), SMTP send (EHLO → STARTTLS → re-EHLO → AUTH PLAIN /
  AUTH LOGIN → MAIL FROM → RCPT TO → DATA with dot-stuffing) with UTF-8
  bodies + base64 attachments, APPEND-to-Sent filing, mark read/unread and
  flagging via UID STORE, policy-gated deletes (`\Deleted`; `hardDeleteRecord`
  also EXPUNGEs). Records are `kind: 'note'` with `uid/<n>` ids.
- **Sync**: UIDVALIDITY/UIDNEXT-aware mailbox diff (a UIDVALIDITY flip
  surfaces as a full resync), new-UID fetches, expunge detection, flag-change
  detection — driven either by interval polling or by a real **IMAP IDLE**
  push loop (`useIdle: true`; RFC 2177, DONE-on-wake, 29-minute re-issue).

## Testing offline

`tests/connectors/personal-data/` runs every platform against scripted
doubles: a routing fake for the data-core `HttpFetch` port (real error
mapping: 429 → `ConnectorRateLimitError`, 401-refresh retry, non-2xx →
`ConnectorPlatformError`), a scripted IMAP server (literal-aware responses,
IDLE pushes, APPEND), a scripted SMTP server (full dialogue capture), and the
REAL policy engine + hash-chained audit log + core EventBus from the
connectors harness. Highlights: MIME ↔ RFC 2822 round-trips, resumable upload
sessions, ICS RRULE expansion, IMAP BODYSTRUCTURE parsing + IDLE wake, SMTP
dialogue verification, webhook HMAC validation, cursor-resumed syncs and
policy-gated (blocked) destructive actions.
