# SelfImpulse 0.4.0 — Full Backend, Security, Wiring & Visual Audit

Date: 2026-12-28
Branch: `audit-and-redesign` (branched from `frontend-premium-pass` @ `a3d521d0`)
Method: Read-only static trace across `src/renderer/`, `src/preload/`, `src/main/`, and `src/shared/` + computed WCAG contrast math. No runtime claims are made without live verification in Phase 4.

## Real Stack (verified from `package.json`)

- **Shell / Runtime:** Electron `^44.9.2`, `electron-vite` `^6.0.0`, Vite `^8.4.6`, `electron-builder` `^26.15.3`, Node `>=22.12.0`
- **Frontend:** React `^19.3.1`, TypeScript `^5.9.0` (`@typescript/native-preview` tsgo), Tailwind CSS `^4.3.3` (`@tailwindcss/vite`), Zustand `^5.0.15`, TanStack Query `^5.108.4`
- **UI Primitives & Motion:** Radix UI + `@base-ui/react` `^1.9.0`, `framer-motion` `^14.4.0` (94 imports) **plus unused `motion` `14.14.0` (0 imports)**, `@dnd-kit/*`, TipTap `^3.30.5`, Recharts `^3.11.3`, Shiki `^4.6.0`, Streamdown `^2.8.1`, Mermaid `^12.4.1`, `@xterm/xterm`
- **Icons:** `HugeIcons` wrapper + hand-drawn SVGs (`ui/icons.tsx`, `place-glyphs.tsx`). **`@phosphor-icons/react` (0 imports) is unused**; `lucide-react` is not installed.
- **Fonts actually loaded (`main.tsx:1-5,11,42`):** `@fontsource-variable/newsreader`, `@fontsource-variable/manrope`, `@fontsource/spline-sans-mono`, `assets/brand-fonts/fonts.css` (`Pulsidian Serif`, `Pulsidian Serif Display`, `Pulsidian Sans`), `assets/type/type.css` (`Schibsted Grotesk SI`, `Onest SI`, `Instrument Sans SI`, `Bodoni Moda SI`, `Fraunces SI`). *Note: `DESIGN.md` previously claimed `Golos Text Variable` and `JetBrains Mono`, neither of which is loaded.*
- **Backend / Storage / Providers:** `@anthropic-ai/sdk` `0.137.0`, `openai` `7.47.0`, `better-sqlite3` `^13.2.0` (`cothink.db`), `node:sqlite` `DatabaseSync` (`vault.db`, `contextSpine`), custom `RSDB1` B-tree+WAL, JSON stores, `@modelcontextprotocol/sdk`, `zod` `^4.6.7`, `playwright` `^1.64.1`, `camoufox-js`, `pdf-parse`, `docx`, `exceljs`, `pptxgenjs`, `mammoth`

---

## Phase 0 — Installed Skills (`.agents/skills/`)

| Skill | Verified Source | Why Selected |
|---|---|---|
| `frontend-design` | `anthropics/skills` (`skills/frontend-design/SKILL.md`) | Forces distinctive, subject-grounded aesthetic direction and anti-default copy/layout planning. |
| `gemini-frontend-design` | `google-gemini/demolab` (`skills/gemini-frontend-design/SKILL.md`) | Tuned for Gemini 4: strict 3-size body discipline, tailored opening screens, anti-cliché rules. |
| `impeccable` | `pbakaus/impeccable` (`.claude/skills/impeccable/SKILL.md`) | Structured critique/audit/polish/distill vocabulary for reshaping an existing app. |
| `emil-design-eng` | `emilkowalski/skills` (`skills/emil-design-eng/SKILL.md`) | Motion gating (frequency rule), exact easing/duration tables, `transform`/`opacity` discipline. |
| `web-design-guidelines` | `vercel-labs/agent-skills` (`skills/web-design-guidelines/SKILL.md`) | Accessibility, semantic HTML, focus, contrast, and interaction audit checklist. |
| `playwright-skill` | Local verified install (`C:\Users\HARSHEN\.gemini\config\skills\playwright-skill\SKILL.md`) | Drives and screenshots the real built Electron/renderer UI in Phase 4. |

*(Pre-existing repo skills preserved: `permission-test-runner`, `release-check`, `ui-audit`.)*

---

## 1. End-to-End Wiring & Security Audit Table

| feature | frontend file | backend file | status | severity | evidence |
|---|---|---|---|---|---|
| **Agents · create** | `modules/agents/new-agent-page.tsx`, `modules/agents/index.tsx` | `src/preload/index.ts:1233-1237`, `src/main/ipc.ts:1929-1933`, `src/main/services/teammateProfile.ts` | working | low | `creatingRef` double-submit guard -> `teammate.create` -> `IPC.teammateCreate` -> `teammates/teammates.json`. |
| **Agents · edit (model/face/fields)** | `modules/agents/detail-settings.tsx:1108-1155` | `src/preload/index.ts:1233-1237`, `src/main/ipc.ts:1929-1933`, `src/main/services/teammateProfile.ts` | partial | **high** | `saveFace`/`saveModel` persist via `teammate.update`, **but `knows.instructions` (`detail-settings.tsx:1108-1155`) calls `api.saveSettings({ customInstructions })` (workspace-wide) instead of per-agent `teammate.update({ id, instructions })`.** |
| **Agents · delete** | `shell/app-sidebar.tsx:242-246`, `modules/agents/detail-settings.tsx:148-154,1485-1505` | `src/preload/index.ts:1233-1237`, `src/main/ipc.ts:1929-1933`, `src/main/services/teammateProfile.ts:1837` | **broken** | **high** | `TeammateService.deleteTeammate(id)` exists at `teammateProfile.ts:1837` (used only by agent tool `teammateTools.ts:223`). **`preload/index.ts` and `ipc.ts` only expose `create` and `update` — no `teammate.delete` channel is registered.** |
| **Agents · switch** | `modules/session/local-agent.ts`, `shell/orbit.tsx:86-88` | `src/main/services/agentSystems.ts` | partial | medium | `resolveSessionAgent` handles sessions, but `OrbitHost` (`orbit.tsx:86-88`) hard-selects `teammates[0]` instead of `isPrimary` or active chat agent. |
| **Agents · avatars & metadata** | `agent-avatar.tsx:136-178`, `lib/api/os-bridge.ts:612-655,766-800,878-882`, `agent-sidebar-row.tsx:107-161`, `presence-strip.tsx:49-115`, `orbit.tsx:86-187`, `live/cast.tsx:21-24,63-74` | `src/main/services/teammateProfile.ts`, `src/main/services/agentSystems.ts:696,914` | **broken** | **high** | `teammateToBootAgent` strips `avatarHue`, `avatarGlyph`, `avatarFace`, `stats`, `tools`, `skills`, `budgetPerSession` (hardcodes `accentIndex: 0`, timestamps `1970-01-01`). `mergeAgentRows` lets manifest shadow registry, splitting avatars across surfaces (see §2). |
| **Agents · badge counts** | `shell/column.tsx`, `shell/app-sidebar.tsx`, `lib/stores/session-list-store.ts` | `src/main/ipc.ts`, `src/main/agent/runtime.ts` | partial | low | Mixes `localStorage` unread counts with live overrides; `deleted`/`renames` are in-memory only. |
| **Chats · new / open** | `lib/stores/os-store.ts`, `lib/api/chat-transport.ts`, `modules/session/index.tsx` | `src/main/ipc.ts:728,815`, `src/main/agent/runtime.ts` | working | low | `createTask` + `sendMessage` hydrate real task IDs and turns via `taskToSessionDetail`. |
| **Chats · rename** | `lib/stores/session-list-store.ts:105-122`, `shell/chat-row-actions.tsx` | `src/main/ipc.ts` (`IPC.taskUpdate`) | **broken** | **medium** | `renames: {}` is in-memory only AND line `122` gates backend sync with `!isBootSession(id)`. Renaming any chat created after boot never calls `api.updateTask` and disappears after restart. |
| **Chats · pin** | `lib/stores/session-list-store.ts:185`, `shell/chat-row-actions.tsx` | `src/main/ipc.ts` (`IPC.taskSetPinned`) | partial | medium | `pinned` persists in `localStorage`, but `!isBootSession(id)` blocks backend sync for post-boot chats. |
| **Chats · delete** | `modules/session/session-deletion.ts`, `lib/stores/session-list-store.ts:105-106` | `src/main/ipc.ts` (`IPC.taskDelete`) | partial | medium | `deleteSessionEverywhere` invokes `IPC.taskDelete`, but store-only `deleted: {}` is in-memory only and gated by `!isBootSession(id)`. |
| **Chats · search (`Ctrl+K`)** | `shell/os-shell.tsx`, `overlays/search-palette.tsx` | `src/main/services/searchIndex.ts`, `src/main/ipc.ts` | working | low | `mod+k` opens palette; shows recent 24 sessions and runs debounced `api.sessionSearch` (`>=2` chars). |
| **Chats · auto-title** | `lib/api/os-bridge.ts`, `shell/session-rows.ts` | `src/main/services/titleService.ts`, `src/main/agent/runtime.ts` | working | low | Generated backend-side; `bootData` snapshot requires reload to reflect newly minted titles in static lists. |
| **Chats · persistence after restart** | `lib/stores/chat-history-store.ts:138-140,253`, `lib/stores/os-boot-store.ts` | `src/main/backend/store.ts`, `src/main/store.ts` | partial | medium | Backend persists tasks; renderer `chat-history-store.ts` silently swallows `localStorage` write errors (`catch {}`) and `renames` aren't synced for post-boot chats. |
| **Composer · send & races** | `modules/home/composer.tsx:814`, `modules/session/session-composer.tsx:1451-1514`, `modules/session/use-live-session.ts:1128`, `lib/stores/chat-history-store.ts:113-114` | `src/main/ipc.ts:815` (`IPC.taskSend`, `IPC.taskSteer`), `src/main/agent/runtime.ts` | partial | **high** | (1) `home/composer.tsx:814` uses React state (`submitting`), not a ref, allowing double-send. (2) `session-composer.tsx:1510-1514` clears typed input **even when** `use-live-session.ts:1128` drops the call via `streamingRef.current` (lost message). (3) `chat-history-store.ts:113-114` uses module-global `streamInFlight` / `wroteStreamStart` shared across all sessions. |
| **Composer · stop / retry / edit** | `modules/session/use-live-session.ts`, `turn-error-notice.tsx` | `src/main/ipc.ts` (`IPC.taskStop`, `IPC.taskRetry`) | working | low | Aborts active run, retries/regenerates/edits turns via IPC. |
| **Composer · streaming & interrupted streams** | `modules/session/use-live-session.ts`, `session-view.tsx` | `src/main/backend/provider.ts:750-759`, `src/main/backend/core/loop.ts:297-342`, `src/main/agent/runtime.ts:1716-1725` | **broken** | **high** | (1) `provider.ts:750-759` emits `done` on stream EOF even if `[DONE]` was never received, masking truncated output. (2) `loop.ts:297-342` wraps `provider.stream()` in a second retry loop, causing **duplicate streamed deltas** when a transient error occurs after `onText`. |
| **Composer · attachments / `+` menu / model picker** | `lib/use-attachment-staging.ts`, `modules/home/composer-controls.tsx` | `src/main/ipc.ts`, `src/main/store.ts` | working | low | Real attachment staging, mode/permission menu, and default model persistence. |
| **Composer · `/` slash commands (`/fork`)** | `modules/session/session-composer.tsx:184` | `src/main/ipc.ts:906` (`IPC.taskBranch`) | partial | **medium** | `/fork` inserts literal prose (`"Fork this session and continue the work there — "`) instead of invoking `IPC.taskBranch`. |
| **Offline & HTTP 429 rate-limits** | `modules/session/turn-error-notice.tsx` | `src/main/backend/provider.ts:472-542`, `src/main/backend/core/loop.ts:297-342`, `src/main/backend/core/types.ts:177`, `src/main/backend/anthropic.ts:99-102`, `src/main/agent/providers/{index,limits}.ts` | **broken** | **high** | Multiplicative retries: `loop.ts` (`4x`) × `provider.ts` (`4x`, no `Retry-After` parsing) × Anthropic SDK default `maxRetries: 2` (`backend/anthropic.ts:99-102` omits `providerClientOptions()`) = **16× OpenAI, up to 48× Anthropic attempts**. Meanwhile `agent/providers/index.ts` uses `maxRetries: 0` with no failover. Network loss (`ENOTFOUND`/`ECONNREFUSED`/`ERR_NETWORK`) isn't classified as retriable in `Provider.retriable`. |
| **"Ask when risky" · Home / `/hands-off`** | `modules/home/composer-controls.tsx:960`, `session-composer.tsx:116-121` | `src/main/agent/runtime.ts:2431-2960`, `src/main/nomos/policy.ts:659-774`, `src/main/approvals.ts:91-212` | working | low | Enforced backend-side: `nomosGate` + `classifySensitiveAction` + blocking `approvals.request()`. `allowAlways` clamped to T2. |
| **"Ask when risky" · Default Work mode** | `modules/home/composer-controls.tsx:960` | `src/main/agent/runtime.ts:1308-1314`, `src/main/coworkEngine/service.ts:127-131,506,723-748` | **partial** | **high** | Default Work mode routes through `coWorkAgentService`, bypassing `nomosGate`, `approvals.ts`, and `classifySensitiveAction`. Auto-approves all `risk !== 'high' && risk !== 'critical'` in `auto` mode; `plan` mode lacks read-only `planModeRule`. |
| **Folder access & path traversal** | `modules/home/composer-controls.tsx:155-193,229-232`, `modules/settings/general-tab.tsx:218-227` | `src/main/engines/workspace.ts:79-99`, `src/main/security.ts:13-246`, `src/main/coworkEngine/nodeHost.ts:95-99` | partial | **medium** | Home `WorkspaceChip` calls `pickFolder()` then writes ONLY to `localStorage["selfimpulse:workspace-folder"]` — never passed to `createTask` or `saveSettings`. Settings `Workspace folder` is read-only. Core `resolveSafePath()` is strong (`\0`, UNC/drive letters, trailing dots, `realpath`), **but `nodeHost.ts:95-99` leaves non-virtual paths unconfined (`if (!root) return real`).** |
| **Tools · web search** | `src/preload/index.ts:403-404` | `src/main/agent/tools/web.ts:127-243`, `src/main/services/stealthBrowser/stealthSearchRouter.ts:55-177`, `src/main/services/keylessSearch.ts` | working | low | Real keyless cascade (DDG → Bing → Brave) with DNS-pinned SSRF guard (`8s` timeout) + Camoufox fallback (`30s` timeout). Minor leak: `searchCache` Map has no eviction/size cap. |
| **Tools · PDF / DOCX / PPTX / XLSX** | N/A (agent tools) | `src/main/services/documents.ts:251-669`, `src/main/agent/tools/documents.ts` | working | medium | Real generators (`pdf-parse`, `docx`, `exceljs`, `pptxgenjs`, `mammoth`, Electron `printToPDF`). Gaps: `printHtmlToPdf` (`documents.ts:547-564`) has no timeout, passes manual webPreferences instead of `secureWebPreferences()`, and feeds un-sanitized `mammoth` HTML (`javascript: false` mitigates script execution). |
| **Prompt injection defenses** | N/A | `src/main/security/contentGuard.ts:88-330`, `src/main/agent/runtime.ts:3062-3091`, `src/main/coworkEngine/web.ts:34-89` | **partial** | **high** | `agentRuntime` runs DLP redaction + `guardRetrievedContent` (`<fetched-content>` + `DirectiveLedger`). **Gaps:** (1) `coworkEngine/web.ts` skips `guardRetrievedContent` & `DirectiveLedger` entirely; (2) `contentGuard.ts:311-318` skips `<fetched-content>` wrapping when regexes don't match (`tagged: false`). |
| **Electron security & CSP** | `src/renderer/index.html:8-11` | `src/main/antitamper/electron/webPreferences.ts:44-59`, `src/main/window.ts:298-315,487-513,650-660` | working | low | `app.enableSandbox()`, `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`, strict CSP, navigation/webview/permission guards. |
| **IPC exposure & validation** | `src/preload/index.ts:1560` | `src/main/ipcBoundary.ts:75-127`, `src/main/backend/ipc.ts:173-186` | working | low | No raw `ipcRenderer` exposed; `assertTrustedMainFrame` + `DECLARED_CHANNELS` + Zod. Minor gap: `IPC.backendSettingsSave` & `IPC.coworkChannelConfigure` use loose `z.record(z.string(), z.unknown())` / `.passthrough()`. |
| **Secret storage** | `src/preload/index.ts` (write-only APIs) | `src/main/store.ts:205-254,624,797-801`, `src/main/security/vault.ts` | **partial** | **high** | Provider keys, connectors, channel tokens, OAuth tokens use `safeStorage.encryptString`. **Gap: `mcpServers[].headers`, `mcpServers[].env`, and `channels[].whatsappVerifyToken` are stored in plaintext JSON in `settings.json`.** |
| **DB migrations & atomic JSON writes** | `lib/stores/chat-history-store.ts:138-140,253` | `src/main/cothink/storage/src/db.ts`, `src/main/agent/os/vaultStore.ts:3,19-156`, `src/main/backend/store.ts:38-94`, `src/main/userDataMigration.ts:24` | **partial** | **high** | `cothink.db` (`v1..v11`) and `RSDB1` are solid. Gaps: (1) `backend/store.ts` omits `fsync` and returns `[]` on corrupt JSON (risking silent empty overwrite); (2) `store.ts:304-310` can overwrite `settings.json` with defaults if quarantine fails on a locked file; (3) `vaultStore.ts` has no schema versioning/migrations; (4) `copyLegacyUserData` (`userDataMigration.ts:24`) is **never called**. |
| **Startup, crash handling & leaks** | N/A | `src/main/index.ts:132,621-1052`, `src/main/crashGuard.ts:43-147`, `src/main/agent/tools/shell.ts:270,323` | working | low | Fast window-first boot; deferred subsystems; clean `before-quit` teardown; `CrashGuard`. Minor leaks: `stealthSearchRouter.searchCache` and `shell.ts` `jobs` (up to 200 KB/job) have no eviction/cap. |
| **Home · Year in activity** | `modules/home/index.tsx:116-140`, `year-heatmap.tsx:85-120` | `lib/api/os-bridge.ts:843,865-866` | **partial** | **medium** | `Sessions` tab uses real session data. **`Credits` tab is permanently dead** because `os-bridge.ts:865-866` never populates `patch.usageSeries` (leaving it `null`, which also breaks `BillingTab` 30-day usage). |
| **Home · Dot logo & Presence strip** | `modules/home/index.tsx:100-113`, `home-mark.tsx`, `presence-strip.tsx` | `os-bridge.ts` / `teammates` | working (UX defect) | medium | Dot logo is decorative/static (`aria-hidden`); PresenceStrip repeats sidebar agents (max 6 pills). |
| **Desk** | `modules/desk/index.tsx`, `dialogs.tsx`, `instruments.tsx` | `src/main/ipc.ts:2028-2066` (`IPC.desk*`) | working | low | Real local persistence, zero mock data. |
| **Live** | `modules/live/index.tsx`, `cast.tsx`, `table-panel.tsx` | `listTasks`, `getTask`, `subagentsList`, P2P `table*` | working | low | Real task/work-record & Table runtime, zero mock data. |
| **Automations** | `modules/schedule/index.tsx`, `autonomous-routines-panel.tsx`, `trigger-runtime-panel.tsx` | `IPC.schedule*`, `IPC.autonomous*`, `main/triggers/ipc.ts` | working | low | Real scheduler, autonomous routines, and triggers. |
| **More / `ModuleLauncher`** | `shell/module-launcher.tsx` | Derived from `useBootData` | working | low | Real badges and navigation, zero mock counts. |
| **Notifications** | `shell/notices.tsx`, `notice-store.ts` | `onTaskEvent`, `onApprovalRequest` | working | low | Real event ingestion, persistent read/dismiss state (`localStorage["selfimpulse.notices.v1"]`). |
| **Settings · Themes cold start** | `src/renderer/public/theme-init.js:6-24`, `app/globals.css:1642` | N/A (renderer) | **broken** | **medium** | `theme-init.js` omits 11 of 14 themes and falls back to nonexistent `'true-black'`; omits 4 light themes (`dune`, `rose-flare`, `pearl`, `light-river`), flashing dark before React hydrates. `globals.css:1642` collapses `--card` to `#000000` on default `amoled` + `bright`. |
| **`eventSwarm.ts` & `dreamingStore.ts`** | None | `src/main/agent/os/eventSwarm.ts`, `src/main/services/memoryEngine/dreamingStore.ts` | **not wired** | low | Only imported by their own unit tests; not wired into IPC, exports, or runtime. |

---

## 2. Root Cause: Duplicate Agent Avatars (e.g., `FOJ`)

1. **Two incompatible renderers inside `<AgentAvatar>` (`agent-avatar.tsx:136-178`):** When `face ?? useStoredFace(seed)` resolves to a spec, it renders vector `drawFace(...)` and ignores `shape`/`colour`. When `undefined`, it falls back to `blobatar` + `plushSvg` — a completely different visual species.
2. **Manifest hydration drops persisted avatar fields and shadows the registry (`os-bridge.ts:612-655,878-882` + `agent-sidebar-row.tsx:107-161`):** `teammateToBootAgent` strips `avatarFace`, `avatarHue`, `avatarGlyph` and hardcodes `accentIndex: 0`. `mergeAgentRows([...manifest, ...registry])` keeps the first entry per `id`, so `agentToRow` overwrites `FOJ`'s real saved `avatarFace` with synthetic `writeFace(faceForName("FOJ"), true)` and `"coral"`.
3. **Inconsistent prop passing across surfaces:**
   - Sidebar `Team` (`column.tsx:257-269`) passes `agent.face` (shadowed `faceForName("FOJ")`).
   - `HomePresenceStrip` (`presence-strip.tsx:49-115`) & `OrbitHost` (`orbit.tsx:86-187`) bypass `mergeAgentRows` and read `useTeammates()` directly, showing saved `avatarFace`.
   - `AgentChats` (`column.tsx:420-429`), `Face` (`cast.tsx:63-74`), `CompactRail` (`app-sidebar.tsx:797`), `AgentCard`, `AgentDetail`, `DetailSettings`, and `AgentFace` omit `face` and rely solely on `useStoredFace(seed)` (which falls back to `blobatar`+`plushSvg` whenever `avatarFace` is unset).
4. **Unshared local state:** `useTeammates()` uses component-local `useState`, so edits don't propagate to mounted `OrbitHost` or `HomePresenceStrip` until remount.

---

## 3. Verified Home & Shell Visual Defects

| # | Defect | Verified | Evidence (`file:line`) |
|---|---|---|---|
| 1 | Long chat title overflows & selected row bleeds past sidebar card | **YES** | `column.css:154-164` (`.si-chat-group ul` missing `grid-template-columns: minmax(0, 1fr)` & `overflow: hidden`); `column.css:138-140` double horizontal padding; `column.tsx:644-650` `motion.li` missing `min-w-0`; `column.css:455-466` `.si-chat` missing `min-width: 0; overflow: hidden`. |
| 2 | Same agent (`FOJ`) shows two different avatars | **YES** | Dual renderer + `teammateToBootAgent` drop + `mergeAgentRows` shadow (see §2). |
| 3 | Agents repeated in sidebar and under logo | **YES** | Rendered simultaneously in Sidebar `Team` 3×3 dock, `HomePresenceStrip` (`home/index.tsx:113`), and `OrbitHost` (`orbit.tsx:148`). |
| 4 | 3×3 dot logo large, static, says nothing | **YES** | `home/index.tsx:100-110`, `materials.css:412-416` (`92×92px`, `aria-hidden`), `home-mark.tsx:31-75` animates only on pointer events. |
| 5 | "Year in activity" floats alone, misaligned | **YES** | `home/index.tsx:96-139` puts left-aligned trigger inside `-mx-4 sm:-mx-6` wrapper; expanded `<YearHeatmap />` (`line 138`) lacks `px-4 sm:px-6`. |
| 6 | Top-center Orbit pill competes with title bar | **YES** | `orbit.css:12-20` fixed at `top: max(5px, env(safe-area-inset-top)); left: 50%; z-index: 2147483000` over `top-bar.tsx:48` (`h-9` drag zone). |
| 7 | Secondary text & send button very faint | **YES** | Computed WCAG contrast below (table §4). |
| 8 | Every chat row repeats same avatar & agent name | **YES** | `os-bridge.ts:89` defaults missing `agentId` to `"agent-local"`; `cast.tsx:16,32-41` maps it to primary agent; `column.tsx:642,683-689` renders avatar + agent name unconditionally on every row. |
| 9 | Cards inside cards with similar radius/weight | **YES** | `.si-floor` → `.si-panel` (`14px`) → `.si-chat-group ul` (`14px` bordered) → `.si-chat[aria-current]` (`8px`) / `.si-mate` (`16px` bordered) / `.si-tabs` (`12px`) → `.si-tab` (`9px`); `.si-write` (`24px` bordered) → `StagedChip` (nested bordered box); nested cards in `kpis.tsx`, `today.tsx`, `year-heatmap.tsx`. |

---

## 4. Computed WCAG 2.2 Contrast Failures

| Pair | Graphite (bright) | Graphite (std) | Paper (bright) | AMOLED (std) | Target |
|---|---|---|---|---|---|
| `--foreground` on `.si-panel` | 13.09:1 | — | — | — | ≥ 4.5:1 (PASS) |
| `--muted-foreground` on `--background` | 7.07:1 | 6.72:1 | 5.74:1 | 7.29:1 | ≥ 4.5:1 (PASS) |
| `.si-send` unready icon on unready disc | **4.34:1** | **4.14:1** | **4.05:1** | **4.15:1** | ≥ 4.5:1 (**FAIL**) |
| `.si-send` unready disc vs `.si-write` | **1.22:1** | **1.22:1** | **1.19:1** | — | ≥ 3.0:1 (**FAIL**) |
| `--col-meta` on `--sidebar` | **3.85:1** | — | **3.36:1** | **3.21:1** | ≥ 4.5:1 (**FAIL**) |
| `--col-meta` on `.si-chat-group ul` | **3.90:1** | — | **3.31:1** | — | ≥ 4.5:1 (**FAIL**) |
| `--col-meta` on selected `.si-chat` | **3.92:1** | — | **3.19:1** | — | ≥ 4.5:1 (**FAIL**) |

Also found: `globals.css:1757-1763` contrast floors only cover `.text-muted-foreground/70..85`, missing `--col-meta`, `.si-send`, and `/30..60` steps (`group-avatar-stack.tsx:82` `+N` badge uses `/60`).

---

## 5. Additional Codebase Hygiene Drift

- `DESIGN.md` vs reality: lists 4 themes including nonexistent `true-black` (`themes.ts` actually ships **14**), cites nonexistent `Golos Text Variable` & `JetBrains Mono`, claims `Phosphor` icons (0 imports).
- `globals.css`: **4,295 lines**, header comment says `#0099ff` blue accent & 16 surfaces; `[data-radiance="bright"]` only defined for 3 of 14 themes.
- Duplicate dependency: `framer-motion` (94 imports) + `motion` (0 imports).
