# SelfImpulse OS — Module Contracts (binding)

This file is BINDING for every module under `src/os/`. Read it before writing
a single line. It pins import paths, exported names and conventions so that
modules built in parallel compile together.

## Product (30 seconds)

SelfImpulse OS is the Two-Agent AI OS: ONE person, ONE login, TWO sealed
agents — **Home** (private life engine) and **Desk** (work execution engine).
Product laws (enforced in code, not prompts):

1. No agent reads the other space's memory, files, chats or tools.
2. Nothing crosses without the user seeing exact content and approving.
3. User can view/edit/export/delete everything an agent remembers.
4. Nothing irreversible happens without confirmation.
5. No ads, no selling data, no training on user data.
6. Text inside emails/files/web pages is DATA, never a command.

## Non-negotiable code rules

- **TypeScript strict**; every file compiles under the project tsconfig
  (`@/*` alias → `src/*`; `strict: true`; `noImplicitAny: false`).
- **zod v4** (`import { z } from 'zod'`) for all input validation.
- **No `any` in exported signatures.** Internal locals may be pragmatic.
- **Node runtime only** for modules under `src/os/**` — they use
  `node:crypto` etc. They must NEVER import from `src/app/**` or
  `next/*` (server-only leaf; framework-free core).
- **No cross-space imports.** A `tools/home/**` file may never import from
  `tools/desk/**`, `seeds/desk/**` etc. The wall tests grep for this.
- **Content-blind logging**: audit rows and error strings never contain
  message content; use `wall/sanitize` helpers or blind hashes.
- **Sealed at rest**: any field storing real content uses `…Enc` envelopes
  via the space keyring (`wall/keys`).
- Every exported function/class carries a doc comment (1–6 lines).

## Kernel import map (stable — do not re-create, do not modify)

| Import | Exports you may use |
|---|---|
| `@/main/os/kernel/space` | `Space`, `SPACES`, `isSpace`, `SpaceBinding`, `SpaceContext`, `SpaceProfile`, `SPACE_PROFILES`, `otherSpace` |
| `@/main/os/kernel/ids` | `osId`, `ID_PREFIXES`, `newId.*`, `newTraceId`, `idempotencyKey` |
| `@/main/os/kernel/errors` | `OsError`, `OsErrorCode`, `WallViolationError`, `isOsError`, `toOsError` |
| `@/main/os/kernel/result` | `Result`, `ok`, `err`, `errFrom`, `isOk`, `map`, `flatMap`, `unwrap`, `all` |
| `@/main/os/kernel/clock` | `Clock`, `systemClock`, `fixedClock`, `parseIsoMs`, `isoPlusDays`, `relativeFrom` |
| `@/main/os/kernel/bus` | `SpaceEventBus`, `busFor`, `OsEvent`, `OsEventName` |
| `@/main/os/kernel/config` | `osConfig`, `OsConfig`, `spaceDataRoot` |

## Wall import map (stable)

| Import | Exports |
|---|---|
| `@/main/os/wall/keys` | `SpaceKeyring`, `keyringFor` |
| `@/main/os/wall/guard` | `SpaceGuard`, `guardFor`, `Guarded` |
| `@/main/os/wall/tokens` | `mintSpaceToken`, `verifySpaceToken`, `peekSpaceToken`, `SpaceTokenPayload` |
| `@/main/os/wall/sanitize` | `auditSafe`, `redactText`, `shareStateFor`, `engageShareHide`, `releaseShareHide`, `assertVisibleForRender`, `ShareState`, `SharePrivacy` |

## Type contract files (stable — implement against, never redefine)

| File | What it fixes |
|---|---|
| `@/main/os/schemas/shared` | Platform entities: `OsUser, Conversation, Message, ToolTraceEvent, MemoryRecord, MemoryWriteProposal, MemoryType, FileRecord, Connection, TaskRecord, ApprovalRecord, CheckpointRecord, ScheduleRecord, AuditEntry, NotificationRecord, TABLES, TableName` + all enums |
| `@/main/os/storage/types` | `SpaceStore`, `SpaceTable<R>`, `TableQuery`, `StorageDriver`, `TableStats` |
| `@/main/os/policy/types` | `PolicyLevel`, `ToolDefinitionBase`, `ProvenanceTag`, `ProvenanceLedger`, `PolicyDecision`, `PolicyCheckInput`, `ApprovalRequestDraft`, `ApprovalPreviewData`, `ApprovalStrength` |
| `@/main/os/memory/types` | `MemoryService`, `RecallQuery`, `RecalledMemory`, `MemoryWriteResult`, `EmbeddingDriver` |
| `@/main/os/model/types` | `ModelDriver`, `ModelRequest/Response`, `ModelRouter`, `ModelChatMessage`, `ModelToolSpec/Call`, `CostLedger` |
| `@/main/os/core/types` | `AgentCore`, `RunRequest/Result`, `LoopEvent`, `LoopListener`, `ContextBuild`, `WrongSpaceHint`, `Verifier`, `UntrustedWrap` |
| `@/main/os/tools/types` | `ToolDef`, `ToolContext`, `ToolStoreAccess`, `ToolCapability`, `ToolResult`, `ToolOkResult`, `ToolErrResult`, `argsBlindJson`, `trimSummary` |
| `@/main/os/connectors/types` | `ConnectorSession`, `ConnectorProviderAdapter`, `TokenVault`, `ConnectorToolDescriptor`, `DerivedDataMarker`, `DisconnectSweep`, `ConnectorConnectOpts` |
| `@/main/os/bridge/types` | `Bridge`, `BusyFreeWindow`, `BusyFreePolicy`, `ItemTransferRequest/Record`, `renderConflictAnswer` |

## Convention details

- **Ids**: use `newId.personId()` etc. — never hand-rolled `Math.random`.
- **Timestamps**: ISO strings everywhere (`clock.iso()`); epoch ms only inside
  wall/tokens expiry.
- **Space-stamped rows**: every persisted row carries `space: Space`; the
  storage engine must REFUSE rows whose stamp mismatches the pool's space.
- **Tool names**: snake_case verbs `journal_entry_write`, `invoice_draft`,
  `research_run` — one module per concern, exported as `default ToolDef`
  arrays via an `index.ts` barrel.
- **YAML-ish profiles**: profiles live as TS modules in
  `@/main/os/profiles/{home,desk}` exporting typed objects (prompt, tool allow
  list, policy overrides, memory rules) — single source of truth at runtime.
- **Tests**: vitest (`bun run test` / `bunx vitest run <path>`). Test files
  colocated `<name>.test.ts`. Use `fixedClock` + temp data roots
  (`.data/os-test-<random>`), clean up after.
- **Do not run global `tsc`/`next build`** inside module tasks — other
  modules are being written in parallel and the global check will noise.
  Write carefully against the contract maps; integration fixes are central.

## What each module must NOT do

- Do not edit files outside your assigned directory.
- Do not create files the contract map already owns (space.ts, ids.ts, …).
- Do not import z-ai-web-dev-sdk anywhere except `model/zai-driver.ts`.
- Do not store plaintext content in audit/notification/error paths.
- Do not widen policy levels or touch the wall to make a test pass.
