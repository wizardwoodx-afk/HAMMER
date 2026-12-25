# Enterprise Connectors

Enterprise-mode connector suite: nine platforms sharing the tenant-aware
foundation in this directory. Every connector threads the **tenant context**
(tenantId, workspaceId, data-residency region, policy profile) through every
API call, routes outbound actions through the **stricter policy gate**
(read-only / strict / isolated profiles deny by rule, fail-closed), and lands
**every action** in the hash-chained audit log stamped with the tenant.
Auth is enterprise-grade everywhere: admin consent, app-only credentials,
on-behalf-of (OBO) user-delegated access, domain-wide delegation, service
accounts and JWT bearers.

Layout:

- `tenant.ts` — TenantContext, data-residency routing, TenantPolicyGate, webhook clientState derivation
- `client.ts` — EnterpriseHttpClient port (app/delegated auth injection, consistency-level headers, rate folding, typed errors)
- `safety.ts` — enterprise bridge factory, event fanout, tenant-stamped authorize helper, DLP scan hook
- `msgraph/` … `notion-enterprise/` — the nine platforms (one folder each, own barrel)

Registration: `registerEnterpriseConnectors(registry)` from
`src/connectors/enterprise/index.ts` wires all nine into the core
`ConnectorRegistry` (`registry.create(id, 'enterprise', …)`). Registered but
opt-in: `whatsapp-cloud` (ToS-sensitive customer-contact) and
`notion-enterprise` (requires the admin allowlist first).

---

## Per-app setup runbook

### Microsoft Graph (`msgraph`)

1. Entra ID → App registrations → New registration (multitenant or single).
2. **App-only**: add an application secret or upload a certificate public key;
   grant **application permissions** (`TeamMember.Read.All`,
   `ChannelMessage.Read.All`, `ChannelMessage.Send`, `Mail.Read`,
   `Mail.Send`, `Calendars.ReadWrite`, `Files.ReadWrite.All`) and
   *admin consent* them.
3. **OBO delegated**: expose an API scope, add a delegate **delegated**
   permission set (`Mail.Read`, `Calendars.ReadWrite`, …) — inbound user
   assertions are exchanged via the OBO v2 grant (`auth.ts`).
4. Change notifications (Teams messages / calendar events): expose a public
   `notificationUrl`; the connector answers the `validationToken`
   handshake and verifies the per-tenant `clientState` on every delivery.
5. Config: `entraTenantId`, `clientId`, `clientSecret`,
   `notificationUrl`, `webhookSecret`, `teamsSubscribe` (team:channel pairs
   to subscribe on connect). Enterprise traits: `$batch` orchestration,
   delta queries, consistency-level headers on advanced queries.

### Google Workspace (`google-workspace`)

1. Create a **service account** (JSON key) in the GCP project; enable the
   Gmail / Drive / Calendar / Chat / Admin SDK APIs.
2. **Domain-wide delegation**: Admin Console → Security → API Controls →
   Domain-wide Delegation → authorize the client id for exactly the scopes
   in `google-workspace/scopes.ts` (the connector validates every configured
   scope against that registry before any token is minted).
3. Chat: publish a Chat app using the service account (app auth — no DWD).
4. Config: `serviceAccountEmail`, `domain`, `defaultDelegatedUser` +
   per-API scope lists; pass the RS256 signer (core JwtSigner port) under
   `transports.signer`. Per-user impersonation mints assertions with the
   `sub` claim = delegated user email; shared drives use the
   `supportsAllDrives` corpora; Directory (users/groups read) powers mention
   resolution.

### Slack Enterprise Grid (`slack-enterprise`)

1. Create an **org-level app** (api.slack.com/apps → From manifest, org
   distribution) — org token surfaces admin APIs.
2. Scopes: `chat:write`, `channels:read`, `admin.teams:read`,
   `admin.users:read`, `auditlogs:read`.
3. Events API: request `message` + `app_mention`; set the request URL — the
   connector answers the `url_verification` challenge and verifies the
   `v0` HMAC signature (5-minute replay window) on every delivery.
4. Config: `orgId`, `signingSecret`, `verificationToken` (legacy optional),
   `dlpQuarantine` (drop+audit flagged inbound content). Retry dedupe covers
   Slack's ≤3 redeliveries; posting uses Block Kit blocks.

### WhatsApp Business Platform (`whatsapp-cloud`)

1. WhatsApp Business → create a **WABA**, add + verify a phone number.
2. Create a system-user token with `whatsapp_business_messaging` +
   `whatsapp_business_management`; set it as `botToken` (authConfig).
3. Webhooks: configure the callback URL + `verifyToken`; the connector
   answers `hub.challenge` and verifies `X-Hub-Signature-256`.
4. Config: `phoneNumberId`, `wabaId`, `appSecret`, `verifyToken`.
   The 24-hour customer-service window is enforced client-side: free-form
   sends are rejected outside the window (approved **templates** only),
   with `blockOutsideWindow` for a hard stop. Status webhooks (sent /
   delivered / read / failed + Cloud API error codes) drive delivery
   updates and the pricing-category-aware business metrics.

### Salesforce (`salesforce`)

1. Create a **connected app** with OAuth2; enable JWT-bearer flow, upload
   your certificate's public key, and pre-authorize profiles.
2. Mint the JWT assertion with the private key (core `JwtSigner` port,
   RS256) — claims: `iss` = consumer key, `sub` = integration user,
   `aud` = instance base. Refresh-token flow works as the secondary
   credential.
3. Config: `instanceBase`, `consumerKey`, `apiUser`, `apiVersion`,
   `recordObjects` (kind → sobject bindings). Surface: SOQL builder +
   executor, sobject CRUD, describe, Bulk 2.0 ingest/query (job + poll +
   failedResults), Platform Events / CDC long-poll with ReplayId cursor
   resume, DailyApiRequests limits monitoring.

### HubSpot (`hubspot`)

1. Create a **private-app / public app**; for the public-app flow complete
   the OAuth2 install once to obtain the refresh token.
2. Scopes: `crm.objects.*.read/write` for the bound objects.
3. Webhooks: set the app's client secret; the connector verifies the
   **signature v3** (hex HMAC-SHA256 over `${method}${uri}${body}${timestamp}`,
   5-minute window) on every delivery.
4. Config: `clientId`, `clientSecret`, `refreshToken`, `webhookSecret`,
   `portalId`. Surface: typed search (filter groups), CRUD, batches
   (chunked to the cap), pipelines/deal-stages; 409/429 map onto the typed
   error ladder with retry hints.

### Jira Cloud (`jira`)

1. Atlassian **API token** (id.atlassian.com/manage-profile/security/api-tokens)
   for the machine user, or a full **OAuth 2.0 (3LO)** app with
   `read:jira-work write:jira-work read:jira-user offline_access` and a
   refresh token.
2. Webhooks: register JQL-filtered webhooks (`jiraFilter`) — deliveries
   carry the shared secret (verified fail-closed).
3. Config: `siteBase`, `userEmail` + `apiToken` (or `oauthClientId` +
   `oauthClientSecret` + `refreshToken`), `webhookSecret`,
   `allowedProjects`. Descriptions and comments convert **markdown ↔ ADF**
   (Atlassian Document Format) in both directions at the API boundary;
   transitions expose workflow introspection; agile boards/sprints read.

### GitHub App / Enterprise (`github-enterprise`)

1. Create a **GitHub App** (org settings → Developer settings → GitHub
   Apps); generate + download the private key.
2. Install the app on the org (all or selected repositories).
3. Webhooks: set the app's webhook secret; the connector verifies
   `X-Hub-Signature-256` and handles installation lifecycle events
   (deleted/suspend evict the cached installation token).
4. Config: `appId`, `org`, `webhookSecret`, `installationId` (optional —
   auto-resolved on connect), `rateBudgetRatio` + `rateReserve` for local
   rate budgeting per installation. Auth chain: App JWT (RS256, iss =
   appId, ≤ 10 min TTL) → installation token (refreshed 5 min before
   expiry). Surface: org repos/teams/members, branch protection read,
   Projects v2 GraphQL, issues as ticket records.

### Notion (`notion-enterprise`)

1. Create a public **integration** at notion.so/my-integrations (capabilities:
   read + update content, read users).
2. Complete the enterprise OAuth2 **PKCE** install once (authorization URL
   carries the S256 challenge; the code exchange posts the verifier) to
   obtain the refresh token.
3. **Allowlist**: `allowedDatabases` lists the database ids the connector may
   touch — empty = fail-closed (nothing readable or writable).
   `allowedUserIds` scopes the permission filter for workspace enumeration
   and the redaction of people/email properties on query results.
4. Config: `clientId`, `clientSecret`, `refreshToken`,
   `allowedDatabases`, `allowedUserIds`, `notionVersion`. Every read and
   write is recorded in the access audit trail.

---

## Testing offline

All specs under `tests/connectors/enterprise/` run against the scripted fake
`EnterpriseHttpClient` (request router + canned JSON) plus fake token
clients, deterministic clocks and HMAC test signers — no network access
anywhere. The shared harness lives in `tests/connectors/enterprise/helpers.ts`.
