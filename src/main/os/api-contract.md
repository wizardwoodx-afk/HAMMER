# SelfImpulse OS — HTTP API Contract (binding for API + UI tasks)

Base path: `/api/os`. Same-origin only (port 3000 behind the Next server).
Response envelope (schemas/api.ts): `{ok:true,data}` | `{ok:false,error:{code,message}}`.

## Space tokens (the wall at the API edge)

- `POST /api/os/session` `{space:'home'|'desk'}` -> `{token, space, profiles}`.
  ALSO sets httpOnly cookie `os_tok_<space>` (12h). Mints a space-bound token
  (wall/tokens — payload.space === the route's space).
- Every `/api/os/:space/**` route authenticates via header `x-os-space-token`
  OR cookie `os_tok_<space>`; `verifySpaceToken(token, space, secret)`.
  A token minted for the other space -> HTTP 403 `{code:'wall_violation'}`
  (fail-closed; space claim checked BEFORE signature).
- `GET /api/os/health` -> `{ok, spaces:{home:{ok,tables},desk:{...}}, model:{id,available}}`
  (content-free).

## Chat (SSE)

- `POST /api/os/:space/chat` `{conversationId?, message, mode?}`
  -> `text/event-stream`; each line `data: {json LoopEvent}`; terminal event
  `data: {"type":"task_done","run":{taskId,status,finalText,toolRecords,
  proposedMemories,approvalsCreated,wrongSpaceHint,costUnits,steps}}`.
  When a run pauses for approval the terminal event is
  `{"type":"task_paused","approval":{id,tool,previewJson},"taskId"}`.
  Conversation auto-created when absent (title = first 48 chars, blind).
- `GET /api/os/:space/conversations` -> `{conversations:[{id,title,mode,
  updatedAt,lastMessagePreview}]}`.
- `POST /api/os/:space/conversations` `{title?,mode?}` -> Conversation.
- `GET /api/os/:space/conversations/:id` -> `{conversation, messages:[{id,
  role,content,createdAt,toolTrace?}]}` (content opened IN-SPACE for render;
  403 `storage_locked` while share-lock engaged on home).

## Tasks / approvals

- `GET /api/os/:space/tasks` -> `{tasks:[TaskRecord]}` (blind fields only).
- `POST /api/os/:space/tasks/:id/stop` -> `{stopped:bool}`.
- `GET /api/os/:space/approvals` -> `{approvals:[{id,tool,previewJson,status,
  expiresAt,createdAt}]}`.
- `POST /api/os/:space/approvals/:id` `{decision:'approved'|'rejected'}`
  -> `{resolved:true, run:{...task_done shape}}` (loops through core).

## Memories

- `GET /api/os/:space/memories` `?includeDeleted=1&type=` ->
  `{memories:[{id,type,summary,sourceKind,sourceRef,sensitivity,confidence,
  expiresAt,compartment,pinned,createdAt,updatedAt,deletedAt}]}`.
- `PATCH /api/os/:space/memories/:id` `{content?,pinned?,consent?}` ->
  updated public memory.
- `DELETE /api/os/:space/memories/:id` `?deep=1`.

## Entities (screens' data)

- `GET /api/os/:space/entities/:entity` -> `{rows:[...]}` content opened
  in-space for render. Entity names:
  home: `people|journal|trips|health|bills|vault|reminders|goals|moments|calendar`
  desk: `clients|projects|documents|sheets|code_runs|research|invoices|emails|meetings|deadlines|templates`
  Also `GET /api/os/:space/entities/:entity/:id` -> single row (404 when
  missing; wall on stamp mismatch).
- `GET /api/os/home/brief` -> `{brief:{sections:[{label,lines:string[]}]}}`
  (composed daily brief from reminders/people/bills/goals).

## Connections / files / audit / notifications

- `GET /api/os/:space/connections` -> `{connections:[{id,provider,status,
  scopes,connectedAt}]}`.
- `POST /api/os/:space/connections` `{provider}` -> sandbox-mode connect (mock
  MCP; scopes from provider defaults) `{connection, tools:[{name,title}]}`.
- `DELETE /api/os/:space/connections/:id` -> `{removed, derivedExpired}`
  (disconnect sweep: tokens + derived data + connector memories).
- `GET /api/os/:space/audit?limit=100` -> `{entries:[AuditEntry]}` (content-blind).
- `GET /api/os/:space/notifications` / `POST .../:id/read`.

## Privacy lock

- `GET /api/os/:space/share` -> `{state:'visible'|'hidden'|'locked'}`.
- `POST /api/os/:space/share` `{action:'engage'|'release'}`.

## Data rights

- `POST /api/os/:space/export` -> `{envelope, bytes, asOf}` (in-space sealed
  full export; downloadable as `<space>-export.json`).

## Bridge (no space token; its own tiny auth: any valid space token of EITHER
side + the bridge routes are read-only/policy-gated)

- `GET /api/os/bridge/policy` -> policy JSON.
- `POST /api/os/bridge/policy` `{enabled?,direction?,grain?}`.
- `GET /api/os/bridge/busyfree?from=home&start=ISO&end=ISO` -> `{windows:
  [{start,end,busy}]}` (fixed fields only).
- `GET /api/os/bridge/transfers` -> records.
- `POST /api/os/bridge/transfers` `{from, contentType, contentPreview}` ->
  pending_user record.
- `POST /api/os/bridge/transfers/:id` `{decision}` -> completed/declined +
  audit on both sides.
