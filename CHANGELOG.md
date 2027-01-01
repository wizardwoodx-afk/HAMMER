# Changelog

All notable changes to SelfImpulse are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
semantic versioning while it is in the 0.x range.

The release process is manual: a release is published by attaching the
installer and this file's section for the version to a GitHub release. There is
no auto-updater. Installers are currently UNSIGNED by explicit owner decision
(signing was waived pending a release certificate kept outside the repo), so
Windows SmartScreen will warn on first launch — this is known and accepted
until a certificate is provisioned. See `docs/build-and-release.md`.

## [0.4.0] — 2026-12-24

### Security

- Upgraded `vite` to >=8.3.7 (critical dev-server RCE advisory), `axios` to
  >=1.22.0, `hono` to >=4.13.26, and overrode `semver` to >=7.8.6 to resolve
  the electron-builder ReDoS advisories. `npm audit` now reports 0
  vulnerabilities.

### Changed

- Declared the supported runtime with `engines.node >=22.12.0` and added
  `.nvmrc` pinned to Node 22.12.0.
- Aligned the package, lockfile, and `APP_VERSION` on 0.4.0 so release status
  no longer reports a version regression against the released 0.3.0 entry.

## [Unreleased]

### 2026-12-19 — documentation

Documentation pass over the engine, security and agent surfaces; no runtime
behavior changed.

#### Added

- `docs/ARCHITECTURE.md`: the process layout (main, preload, renderer,
  shared) and the main-process domains.
- `docs/SECURITY.md`: the security layers that exist (dispatch gates, harness
  walls, sentinel, protocol stack, vaults, anti-tamper, audit) and which are
  actually wired into the app.
- `docs/agent/`: short task guides for adding a tool, adding an engine or
  writing a migration, plus the verified command list.

#### Changed

- `docs/ENGINES.md` now matches the shipped engine model: Personal Space and
  Work Space, the engine binding that is immutable after creation, the
  per-coworker data boundary, effective-tool resolution, settings scope and
  the engine migration.
- `AGENTS.md` records the engine model and a documentation map.

### 2026-12-14 — agent systems, browser, Settings surfaces

Shipped work on `feat/mission-premium-upgrade`, recorded here on 2026-12-14.
The 0.0.1 section below is unchanged.

#### Added

- **Rewind Guard.** Every dispatched action is classified before it runs
  (read-only / reversible with a snapshot target / compensable with a
  registered inverse / irreversible), the runtime records each dispatch to a
  per-task timeline, and `plan_revert` produces an honest rollback plan
  (restore, compensate, or plainly cannot-undo). An irreversible
  classification on a tool that never asks for approval is denied rather
  than run unchecked.
- **Agent Authority.** Per-agent identity (owner, purpose, scoped
  permissions, least privilege by default), short-lived task-scoped intent
  grants, a human approval queue (one-use, five-minute approvals), and
  per-agent plus global kill switches checked before every dispatch. The
  dispatch seam checks the global kill switch for every caller and applies
  per-agent checks fail-closed to registered agents.
- **Portable Memory.** Local memory exports as an open, model-neutral
  bundle (NDJSON records plus a checksummed manifest): import validates
  every record before retaining anything, refuses the whole bundle on a
  checksum mismatch, dedupes on normalized content, and lands accepted
  records with honest `import` provenance in the chosen vault only.
- **Sensitivity Routing.** A local classifier tiers content S0–S3 and
  decides where inference may run: S3 (credentials/financial/regulated)
  stays local and fails closed, S2 reaches the cloud only redacted, and
  hard reasoning uses the person's own cloud key only when the tier
  allows. Every decision is ledgered with tier, destination, categories,
  and byte length only — never content. At the dispatch seam, outbound
  tool arguments carrying S3 credential/financial material are blocked.
- **Flight Recorder & Cost Guard.** Runs seal into a hash-chained,
  tamper-evident timeline (exportable for auditors, verifiable offline or
  via `verify_export`). Per-run cost guards enforce ceilings on steps,
  time, tokens, and spend with sticky, typed breach reasons; the dispatch
  seam halts a run at the step ceiling (aligned with the Policy
  Gateway's 512-tool-call cap) before any recording runs.
- **Cowork Orchestrator.** A goal decomposes into a modality-routed
  teammate plan (research/browser, computer, file, shell, text) with
  dependencies; computer-use steps require human approval to claim and
  screenshot evidence to complete, and failures retry under the primary
  or block honestly.
- These six join the earlier native agent systems (Durable Step Journal,
  Run Control, Goal Graph & Task Leases, Wake Queue & Spend Budgets,
  Credential Proxy, Agent Identity & Access, Policy Gateway, Tool Trust
  Scanner, Teammate Profiles, Teach-to-Skill Routines) as sixteen
  deterministic, unit-tested mechanism services. Fifteen are shared
  singletons in `src/main/services/agentSystems.ts`; Portable Memory is a
  pure stateless module and CostGuards are created per run. Every service
  is reachable through a typed agent tool registered in both mode lists,
  and the dispatch seam plus sub-agent leaf runs enforce the same gates.
- **In-built browser.** A real tabbed browser is built in: tab strip above
  the address bar with favicons and loading state, secure address bar
  with bookmark toggle and bookmarks bar, Home/Back/Forward/Reload/Stop,
  find-in-page with match counts, zoom (including reset), persistent
  searchable history, and a downloads panel with progress and reveal
  (files save under the app's downloads folder). Chrome was enlarged
  (20px icons in 36px targets, larger address text). Home opens the
  built-in start page instead of an external homepage.
- **Settings surfaces.** The Policies tab now surfaces the dual-vault wall
  (active Personal/Work compartment, explicit vault switching, airgap
  toggle, receipt-ledger state), a Kill switch card (engage with a
  reason; release only after re-authentication with the Secured Memory
  password, whose unlock is the fresh proof the gate mints from), and the
  Agent Systems card with guardian counts (rewind classifications, Agent
  Authority state, sensitivity-routed dispatches, flight-timeline chain
  verification, live cowork plans). The Models page's Add model door
  opens the full provider dialog (kind, base URL, key sealing, model
  ids, enable); Providers covers add/edit/enable/test/sync/remove with
  the sealed key deleted on removal.
- **Channels.** Telegram direct polling is restored in the channel
  service (sealed bot token required to create/enable, deny-by-default
  chat allowlist, explicit pairing) with a Settings form. WhatsApp and
  email have no direct transport in this build and ride the unified
  gateway webhook plane; the app says so instead of showing a fake
  direct connection.
- **Proactive attention posture.** Each mode carries its own watcher
  budget and quiet window in `src/shared/modes.ts` (CO-THINK 12 unprompted
  wakes/day, 22:00–07:00 quiet; CO-WORK 24/day, 22:00–06:00 quiet). Only
  urgent signals break through quiet hours, low-score event batches defer
  to the daily brief, the events debounce widens as the day's budget fills
  (×2 at 75%, ×4 at 90%), and the person's own persisted quiet-hours
  setting outranks the mode posture default.
- **Sub-agent seam parity and harness gate.** Leaf sub-agent tool calls
  now cross the same pre-dispatch gates as the main agent (Policy Gateway
  fail-closed verdict, Agent Authority kill switch and registered-agent
  check, sensitivity S3 block, rewind classification, journal and flight
  recording) with read-only governed tools only. The turn engine now
  refuses gate results that report intent drift without executing.

#### Fixed

- Verified criticals from the fresh deep audit, each verified in code
  before fixing: credential fetch is now host-bound at registration and
  the egress guard runs before any secret is attached (redirects never
  carry the credential); secret-named keys and credential-shaped values
  are redacted from display copies of tool arguments; the update
  manifest's signed payload must match its offer fields exactly or it
  fails closed; the dispatch seam's hard gates decide in a fail-closed
  try before observational recording, so a full flight timeline can no
  longer swallow a denial; passport authority checks run full
  verification on the hot path; tagged content frames must match their
  claimed provenance or are re-wrapped as data; the CO-WORK host dropped
  blanket shell permits, allowlists its spawn environment, and confines
  filesystem access to the realpath of each workspace.

## [0.0.1] - 2026-12-11

Production hardening, security audit fixes, and the mature frontend pass
(sidebar/rail redesign, container-driven session layout, clean
single-page navigation with opt-in Panes mode, cold-launch React #185
loop eliminated and circuit-broken). Supersedes all 0.3.0 builds; those
installers were removed.

Security, release-engineering and robustness work from the 2026-11-12 audit and
its follow-up passes. Every item below is covered by a test in `src/` or
`scripts/`.

### CO-THINK engine foundation

- The CO-THINK agent engine lives under `src/main/cothink/` as first-party
  packages built for SelfImpulse, with an in-process routing seam.
- In-process routing seam: `createRouter` dispatches user messages to a turn
  runner and emits events to subscribers — no network hop. `createAgentTurnRunner`
  streams assistant text through the completion seam.
- `createProviderCompletion` adapts hosted (anthropic) and local
  (openai-compatible) endpoints to the completion seam; the transport is
  injectable so tests never touch the network.
- `npm run verify:no-ports` fails on new listener calls in main-process code,
  freezing the existing loopback surfaces (OAuth callback, gateway, channel
  webhooks) behind a reviewed allowlist.

### Co-Work engine

- CO-WORK mode now runs the Co-Work agent engine itself: the pure
  TypeScript planner/executor, typed tool layer, governance, permissions,
  checkpoints, verifier and event ledger in `src/main/coworkAgent/engine`.
- Desktop adapters bind it to SelfImpulse: a Node host, durable JSON/NDJSON
  storage, model calls through the
  existing provider layer, page reads through the egress guard and search
  through the stealth search router. There is no second HTTP service and no
  Bun/Prisma dependency.
- A Windows path namespace (`/co-work/<taskId>`) is mapped onto each task
  workspace, so the engine's POSIX confinement checks run unchanged while the
  files it reads and writes are the same task files the rest of the app sees.
- CO-WORK conversations gain live plan review, just-in-time permission cards
  with the engine's four choices, a run ledger ("trace") with readable event
  summaries, step rows, artifacts for files written during the run, and real
  completion/failure answers. A missing or rejected model surfaces the
  provider's own error; nothing is fabricated.
- IPC is argument-validated at the main boundary, and the renderer receives
  serialized run views and redacted previews only.

### Craft Apps expansion (PDF and images)

- Bundled the official headless CLIs for **all 17 Craft apps**, including
  DeckCraft, WordCraft, PdfCraft and PhotoCraft, with their licence/NOTICE files.
- Added native `craft_pdf` / `craft.pdf` tools for info, text, page render,
  rotate/delete/move, combine, extract, split and redaction audit.
- Added `craft_image` / `craft.image` tools for image/PSD inspection and format
  conversion; richer edits use PhotoCraft's own command registry.
- Per-app procedures are now returned with the tool result (so the skill loads
  at the moment of the call) and installed as hidden Co-Work skills for
  retrieval. The five app briefs cover DeckCraft, WordCraft, PdfCraft,
  PhotoCraft and GridCraft.

### Enterprise control plane for CO-WORK

- Added a real organisation layer around the engine: tenant/workspace identity,
  data classification, concurrency and daily cost/token ceilings, retention and
  approver roles. Quotas are enforced before a run starts; they are not
  dashboard-only values.
- Added five built-in **policy packs** (least privilege, production change
  control, data protection, external tool control, audit backstop). Applying a
  pack validates real policy DSL documents and writes them into the engine's
  policy store.
- Added **signed evidence bundles**: per-run exports containing the run record,
  full event ledger, approvals, budget entries, artifact digests, policy
  versions and a SHA-256 + HMAC signature written beside the bundle. Retention
  is enforced when enterprise state loads.
- Added an Enterprise surface in the v5 shell: readiness score and check list,
  live quota meters, policy-pack application, recent runs and one-click evidence
  export.
- Health now includes enterprise readiness, so a missing pack, audit key or
  isolation rule is visible to the operator.

### Frontend (v5)

- A new presentation layer now boots from `src/renderer/src/v5/main.tsx`: a
  60px rail, a 248px context navigator, a flexible work surface and a 360px
  contextual inspector, with the inspector overlaying below 1100px.
- The planetary theme engine ships all **14 exact variants** (7 themes × dark
  and light) from `v5/styles/themes.css`, driven by `data-theme` / `data-mode`
  on `<html>`. Button foregrounds follow the corrected §32.2 contrast table, and
  `v5/tokens.test.ts` fails the build if any variant drops below 4.5:1 or if a
  palette literal appears outside the theme registry.
- Zero-FOUC boot is an external blocking script (`public/theme-init.js`), not an
  inline script: the strict CSP is unchanged and the stored theme is on `<html>`
  before first paint.
- The composer is rebuilt as the signature surface: compact (156px), expanded
  (440px) and canvas (`min(64vh, 720px)`) states, a draggable top handle,
  `Ctrl+Shift+E` expansion, per-task drafts, real attachments (picker, folder,
  drag-and-drop, removable chips), plain-language permission modes, CO-THINK /
  CO-WORK switching, and a send that keeps the draft when the runtime rejects it.
- Rebuilt screens: Home, Task inbox, Session (plan surface, activity timeline,
  messages, artifacts, resume/retry), Files (governed directory browser) and
  Appearance.
- Every legacy module — full Settings, Schedules, Briefs, Library, CO-WORK and
  the rest — remains reachable through the Classic destination, which takes over
  the window and lazy-loads the previous shell in its own chunk. A floating
  **Back to v5** control restores the v5 theme and removes the legacy stylesheet.
- `docs/frontend-v5.md` records the entry points, the rebuilt/preserved split and
  the honest gap list (command palette, voice, inspector preview modes, URL
  state, drag-to-move).

### Frontend (v5.1)

- Signature identity shipped: the **Impulse** mark (rail, running loader, send
  acknowledgement, Needs Me marker, empty states, theme switcher), seven
  planetary loader gestures driven by `--orbit-speed`, deterministic 5×5
  agent/workspace sigils, and the “Choose your orbit” first-run dialog.
- The app now draws from its own icon sprite
  (`v5/assets/selfimpulse-icons.svg`): 24×24 grid, 1.5 stroke, chamfered
  container corners, one accent node per glyph, 50 symbols. v5 draws every
  icon from that sprite.
- Layout corrections from v5.1: session tabs directly under the toolbar, the
  workspace picker moved to a binding row under the composer card, stacking
  tokens (`--z-composer` … `--z-toast`), and the settings sub-navigation living
  in the context navigator slot.
- Command palette: `Ctrl+K` or the toolbar search control, grouped results,
  arrow-key navigation, Escape to close.
- Type roles separated: `--font-display` (Pulsidian Serif), `--font-sans`
  (Pulsidian Sans), `--font-mono`; display face limited to greeting/page/empty
  headlines.
- Build hygiene: the stale Nov-11 `D:\selfimpulse\app` build was deleted (its
  profile preserved as `old-app-data-backup`), the Nov-13 `release/win-unpacked`
  was removed, a dead “SelfImpulse Dev” shortcut was deleted, and the Start Menu
  shortcut now opens the freshly packaged v5.1 build.

### Frontend (v5.2 visual correction)

- Window chrome completed: the toolbar is a drag region and carries real
  minimize, maximize and close buttons wired to the main process.
- The application menu (three-line control) now holds New task, Appearance,
  Classic, recent tasks and window actions.
- The composer is anchored at the bottom of Home and Session, expands from
  156px to 440px by its top handle, and uses a CO-THINK / CO-WORK segmented
  control plus the live model selector.
- The right inspector now follows the reference order: Progress, Subagents,
  Skills &amp; MCP, Artifacts, Sources — every row backed by real state, with an
  honest empty line per section.
- Appearance is rebuilt as a settings surface: theme mode, seven palette
  preview cards, text size and content width, all applied live; the smaller
  preferences are applied at boot so they survive a restart.
- Toasts follow the active theme instead of the library's white default.
- The rail mark is the product initial; navigation glyphs no longer carry
  accent nodes, and the redundant Classic rail button moved into the menu.

### Frontend (v5.3 polish)

- The composer is now freely resizable between 120px and 720px; the dragged
  height is kept on release and persisted per task. The click toggle still snaps
  between compact and expanded. The focus ring and accent halo around the
  composer are gone.
- Permission is a plain-language popover: Plan only, Ask every time, Review
  risky actions, Full access, each with a one-line explanation for a
  non-technical reader.
- The model control lists only providers that are actually configured; when
  none is, it says “No model configured” instead of showing a placeholder id.
- The send control is a raised, tactile circle with an inset highlight and a
  pressed state.
- The title bar keeps only search and the Windows buttons; theme and inspector
  moved into the menu.
- The application menu uses disclosing sections (File, View, Window) with a
  chevron that turns as it opens, matching the reference desktop shells.
- Fraunces (OFL) is bundled as the display face — the open-source serif
  alternative for greetings, page titles and empty-state headlines.
- The app icon is redrawn: the Fraunces “S” on the darkest plate with one accent
  node, at 1024px, in the .ico bundle and the tray.
- Loading states: task lists and recent work show layout-matched skeletons until
  bootstrap finishes, and the session keeps the Impulse loader for a live run.

### Frontend (v5.4 sidebar)

- The left sidebar now matches a desktop session browser: search, New task,
  pinned rows, Needs you / Running / Finished / Failed groups, relative times,
  and an Archived section with a count.
- Every task row has a real action menu (hover ellipsis, right-click, or the
  keyboard context-menu key): Open, Rename (inline), Pin / Unpin, Export
  transcript, Archive / Restore, Delete with confirmation.
- Archived tasks were previously invisible because the rail list filters them;
  `tasks:archived` now exposes them so Restore exists. Two preload calls
  (`setTaskPinned`, `setTaskArchived`) sent positional arguments while their
  handlers expected an object — both now send the object the schema validates.
- The destructive confirmation is a native, themed dialog; the legacy confirm
  sheet rendered a white footer inside the dark v5 shell.
- Sidebar spacing uses the shared 4px scale, with hover/focus states and no
  accent dots on rail icons.

### Frontend (v5.5 sidebar identity)

- The sidebar is rebuilt around an **orbit spine**: a single hairline runs through
  each task group and every status sits on it as a node (queued, running,
  waiting, done, failed). Active rows carry an accent rail; the pinned row shows
  its pin. It is the section’s one signature, not decoration repeated everywhere.
- Brand block: Fraunces “SelfImpulse” wordmark with a companion caption and a
  single accent node; New task and Search are crafted controls with keyboard
  hints (Ctrl N / Ctrl K), not generic full-width buttons.
- Section headers carry live counts; the footer holds the current orbit
  (theme · mode) and the attention summary.
- Row menus, renaming, archive/restore and delete remain as before, now inside
  the new row geometry.
- The app icon is confirmed inside the packaged executable; Windows was serving
  a cached icon, so the cache is cleared and the Start Menu shortcut is rewritten
  to the rebuilt binary.
- Window controls are verified end to end: clicking Maximize flips
  `window.selfimpulse.windowState().maximized` to true and back.

### Frontend (v5.6 motion and controls)

- Mock model ids are gone. The seeded cloud backbone has no key, so the composer
  now shows “No model configured” until a provider is actually usable. Local
  OpenAI-compatible endpoints (loopback) stay eligible without a key.
- Motion system: route changes rise 180ms, task rows enter with an 18ms stagger
  capped at six, menus and permission popovers pop from their trigger, buttons
  press to 0.97, messages fade up, and theme changes crossfade through the View
  Transitions API. Everything is transform/opacity and collapses under the app’s
  reduced-motion setting.
- Skeletons: task list (before bootstrap), Home recent list, and the task session
  now show layout-matched shimmer instead of blank space or an “opening” label.
- Controls: CO-THINK/CO-WORK is a sliding pill with a solid active state; the
  model is a bordered chip with a live provider dot; sending shows a spinner in
  the send button; window buttons widened for a comfortable hit area.

### Frontend (v5.7 model setup and empty states)

- A real **Set up model** flow exists in three places: the composer’s model
  control, the sidebar footer, and File → Set up model. It lists the provider
  presets (hosted and local), takes the key, model id and base URL, and saves
  through the existing settings API. A loopback endpoint may be saved without a
  key. After saving, the composer switches to the new model.
- The sidebar no longer reads as an empty mock: a designed starter block invites
  the first task, and the footer switches to “Set up model” until a provider is
  usable.
- Model ids from the seeded cloud backbone are gone from the picker; the
  composer says “No model configured” rather than showing a placeholder.

### Accessibility (contrast, landmarks and dialogs)

- Muted informational text was raised to a contrast floor that clears WCAG AA on
  every surface: all `text-muted-foreground` opacities between 30% and 75% are
  now 80% (406 occurrences across 147 renderer files). Decorative, disabled and
  `aria-hidden` text keeps its intentionally faint treatment.
- The command palette's screen-reader title and description moved inside
  `DialogContent` (`ui/command.tsx`), so closed dialogs no longer leave content
  outside a landmark; the axe `region` violation is gone on every screen.
- Verified with axe-core over 11 screens of the built app: zero violations
  (previously color-contrast, region, landmark-no-duplicate-main,
  landmark-main-is-top-level and aria-progressbar-name findings).

### Packaging

- The proprietary `LICENSE` notice is packaged inside the
  asar (`electron-builder.yml`), so every distributed copy carries the terms it
  is distributed under.

### Security

- Every Electron session now starts deny-by-default (`src/main/security/sessionPolicy.ts`).
  Camera, microphone, geolocation, notifications, MIDI, USB, HID, serial and
  Bluetooth are refused before any UI can ask; the only grant is the clipboard
  write the copy buttons use. The policy follows `session-created`, so the
  connector sign-in partition inherits it, and `<webview>` attachment is refused
  on every web contents.
- The renderer CSP is closed further: `object-src`, `base-uri`, `form-action`
  and `frame-ancestors` are `'none'`, `worker-src` is `'self'`, and `img-src` no
  longer allows `https:`. Model output can name an image URL, so remote images
  are a beacon; `Markdown` now only renders `data:`, `blob:` and
  `selfimpulse-file:` sources and keeps alt text otherwise.
- The DevTools hotkey is compiled out of packaged builds. The inspector exposes
  every message, attachment and provider value the window holds.
- Child processes get a scrubbed environment by name, not by vendor: any
  variable matching `KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|COOKIE|PRIVATE|AUTH|
  BEARER|SIGNATURE` is dropped, so an `AWS_SECRET_ACCESS_KEY` no longer travels
  into a spawned shell. Environment plumbing (`SSH_AUTH_SOCK`,
  `DBUS_SESSION_BUS_ADDRESS`, …) is explicitly kept.
- The sealed-secret file is written through a temporary and renamed, at mode
  `0600`. A crash during the old `writeFileSync` left truncated JSON that read
  back as `{}` and silently discarded every sealed secret.
- `window.ts` states its denials explicitly (`webviewTag`,
  `nodeIntegrationInWorker`, `nodeIntegrationInSubFrames`, `safeDialogs`,
  `navigateOnDragDrop`) instead of relying on defaults.
- The high-severity `whatsapp-web.js` dependency chain is closed. Its pinned
  `puppeteer` 24.x pulled `extract-zip`, `basic-ftp`, `get-uri`, `proxy-agent`
  and a `zod` 3.x copy; a scoped override to `puppeteer` 25.17.0 replaces that
  with `@puppeteer/browsers` 3.x and `chromium-bidi` 157 (`zod` 4.x).
  `npm audit --omit=dev` is now **0 critical, 0 high, 7 moderate**, and the
  removed modules are absent from the lockfile.
- The WhatsApp SDK is loaded only when a connection is attempted. Importing the
  channel plugin — which the registry does at startup — no longer loads
  `puppeteer`, `archiver`, `glob` or `minimatch`. A failed load clears the
  connecting state and rethrows.
- The remaining moderate advisories are denial-of-service only and were
  reachability-checked: the `archiver` chain is used only by `RemoteAuth`, and
  this app always uses `LocalAuth`; `camoufox-js` declares `glob` but never
  imports it in its shipped `dist`. They are accepted as documented residual
  risk; a global `glob`/`minimatch` override was tested and rejected because it
  breaks `glob@7` consumers (`exceljs`, `rimraf`).

### Fixed

- Confirmation prompts work again. `ConfirmHost` was never mounted, so every
  `confirmDialog` call resolved `false` and destructive actions — deleting a
  message, disconnecting a channel, shutting down the engine — silently refused.
  The host is mounted once at the app root, and the three remaining bare
  `window.confirm()` calls (which Electron always resolves to `undefined`) now
  use the in-app dialog. `confirmMount.test.ts` fails if the host is unmounted or
  a bare `confirm(` returns.

- The renderer has one type scale with an 11 px floor (`--t-11` … `--t-32`).
  1,418 raw size literals across 134 files, including half-pixel variants, now
  resolve through it; the xterm control keeps its numeric API value.
- Short and zoomed viewports scroll instead of clipping the shell. Below 560 px
  of height the page is released to normal document scrolling.
- The task panel, library sidebar and five popovers use `clamp()`/`min()` widths
  instead of fixed pixel containers, so they shrink at 1024 px and narrow
  windows.
- Reduced motion has one contract: the app's resolved mode on
  `html[data-motion-mode]`, not the operating system's media query. Four
  stylesheets that still asked the OS were removed.
- ERPNext requests no longer answer with fabricated customers, invoices or
  ledger entries. An unconfigured client fails with `ERPNext_NOT_CONFIGURED`,
  and the agent surfaces that as a tool error. Mock data is now an explicit
  test fixture (`enableMockStore()`), never a production default.
- The durable action journal records autonomous engine events as `observed`
  instead of `executed`, so a journal line can no longer claim a tool ran when
  only an event was seen.
- The main process now installs `unhandledRejection` and `uncaughtException`
  handlers before any subsystem starts: rejections are recorded and the app
  keeps running, uncaught exceptions flush state and quit, and a crash loop is
  refused after three crashes in a minute.
- The kill switch, receipt-signing key, receipt anchors, credential vault and
  auth secret store are written atomically (temp + fsync + rename), so a crash
  can no longer leave a truncated security file that reads as disengaged,
  unsigned or empty.
- Bundled resources, MCP child working directories, Rook's default workspace and
  crash logs no longer depend on the directory the app was launched from. A
  shortcut that starts SelfImpulse in `C:\Windows\System32` cannot make the app
  read or write the wrong tree.
- The approval dialog is now a real modal: `role="dialog"`, `aria-modal`, a
  keyboard focus trap, Escape to deny, and focus restored to the opener. It is
  rendered on every view, not only the home shell.
- A failed bootstrap now shows what failed and offers a retry instead of an
  empty shell.
- A failed schedule or MCP read shows an error state with a retry instead of
  "Nothing scheduled" / "No MCP servers installed".
- File cards, retry controls, agent rows and menu submenus are keyboard
  operable, and the two overlays that claimed `aria-modal` now trap focus.
- Retries are bounded and classified in one place (`src/main/retry.ts`): every
  loop has an attempt ceiling and a delay cap, an unrecognised failure is
  terminal, and abort wakes an in-flight backoff. The atomic-write, provider
  turn-loop, hands-off retry, durable workflow and workflow-step paths now share
  that policy.
- A dialog that mounts already open now captures its opener, so Escape and close
  return focus to the control that opened it.
- The configured provider is tried first whether or not it has a key, so a local
  endpoint is no longer skipped in favour of an ambient cloud key.
- A request that dies before producing output is retried on the same endpoint,
  bounded and abortable; a request that already streamed text is never repeated.
- A client-side read timeout is terminal for the turn. It is no longer treated as
  a transient provider message, so an unresponsive endpoint fails at the 180 s
  ceiling instead of starting another full timeout.

### Changed

- The two agent modes are named **CO-THINK** and **CO-WORK** everywhere the
  person sees them: the composer's mode switch, the settings mode cards, the
  navigation, the tour, the menu bar, the sidebar, the co-work surface header
  and the agent's own system prompt. The internal mode ids (`chat`, `cowork`)
  and everything persisted with them are unchanged, so existing tasks, settings
  and journals keep working; only the presentation layer moved, and it moved
  through the single `MODE_PRESENTATION` table in `src/shared/modes.ts` so the
  renderer and the prompt cannot drift apart again.
- Dead code removed. The scan (import-graph reachability from the four entry
  points, plus a stub/fabrication grep over all of `src/`) found and deleted:
  the stub `Autopilot` engine (`src/main/selfimpulse/engine/autopilot-engine.ts`)
  whose `run()` returned a fabricated `Executed: …` string and which nothing
  could ever call, together with its wiring, its `autopilot:sessions` IPC door
  and the always-empty session list it fed; the unwired office-view feature
  (renderer `features/officeview/` and `features/office/`, its surfaces and its
  session polling); the old shell superseded by `oc/shell` (rail, ledger,
  command sheet, task panel tree, old chat turn components, tour, oversight,
  and their tests); eleven barrel `index.ts` files that only re-exported
  modules imported directly elsewhere; the superseded `services/skillHub`
  registry (the live one is `backend/external-agent`); the duplicate
  `agent/failover.ts` retry policy (the live policy is `src/main/retry.ts` +
  `Provider`); and 812 lines of dead CSS whose classes no live component
  references (blobatar avatar overrides, old rail, loaders, matrix/trace
  ornaments). The Library view, previously built but wired to nothing, is now
  rendered by the Library surface. Typecheck, the full test suite and the
  production build pass after the removals.
- `@browserbasehq/stagehand` updated from 4.3.0 to 4.4.0, which replaces its
  nested `zod` 4.4.3 with 4.6.6. The dynamic import used by the automation
  engine is unchanged.
- The packaged renderer no longer ships `Inter.ttf` (874 KB). Inter was only a
  fallback behind Pulsidian Sans; the stack now falls through to the system UI
  font, which is already present on every Windows machine.
- The packaged app is smaller: main-process minification is enabled and the
  unused TTF font fallbacks are gone. Main 4.46 MB → 2.21 MB, renderer assets
  7.26 MB → 5.04 MB, total 11.18 MB → 7.24 MB (−35%). The dead-code removal
  above takes the renderer stylesheet from 473 KB to 368 KB.
- Release engineering is scripted: `release:status` checks version consistency
  and changelog state, `release:notes` extracts a version's notes,
  `release:bump` updates all three version strings, and the Windows build writes
  `release/release-manifest.json` plus `SHA256SUMS.txt` and verifies the
  Authenticode signer when a certificate is present. `--require-signed` makes an
  unsigned build fail.
- Built-in tools no longer appear in Settings. The Browsers pane (which only
  ever rendered "the catalogue is not reachable from this build yet"), the
  Computer use pane and the Work files pane are gone, together with their
  navigation entries, icons and search keywords. The capabilities still work
  autonomously inside tasks; they are mechanisms, not preferences.
  `settingsNav.test.ts` now fails if a tool name reaches the rail.
- A dedicated built-in tool space (`src/main/inbuiltTools/`) declares every
  capability group with `userVisible: false` as a literal, and the agent's
  `request_capability` description is generated from it. Adding a tool means a
  registry entry and a module, never a settings pane.
- `scripts/file-classifier.mjs` (`npm run verify:files`) classifies all 934
  source files as reachable, test, or exempt-with-a-reason. It fails on any file
  nothing imports and no exemption covers, so the tree cannot drift back into an
  archive. The 25 remaining unreachable modules from the earlier sweep were
  reduced to 11 documented exemptions (the first-party engine surface and one
  test-only client) by deleting `audit/obsigna`, `cowork/dependencies`,
  `fileSniff`, `coworker/navigation`, `mission/enterpriseAdmission`,
  `operations/earnedAutonomy`, four `team/` modules, three `trust/` modules and
  the `activeself` barrel. The `team/` and `trust/` suites were trimmed to the
  modules that still ship; the credential vault, previously built with no
  reachable surface, is now rendered inside Protection.
- The app's shipped documentation set is the six product documents plus
  `docs/{build-and-release,recovery,house-style,co-work/*,enterprise-layers,
  channels-consolidation}.md`. The audit
  ledger, production ledger, bug archive, research notes, design briefs and
  agent hand-off folder are removed; they described a project mid-repair, not a
  product.

### Known limitations

- Seven moderate, denial-of-service-only advisories remain in the production
  tree. They are reachable only through `RemoteAuth` (unused; the app uses
  `LocalAuth`) or through `camoufox-js`'s declared-but-unimported `glob`. There
  is no safe upgrade; the reachability analysis is recorded in `CHANGELOG.md`
  history and enforced by `src/main/dependency-security.test.ts`.
- Installers are unsigned until a certificate is supplied through
  `CSC_KEY_PASSWORD` at build time. Windows SmartScreen will warn on first run,
  and `release:win` refuses to finish without a signature.

## [0.3.0] — 2026-11-12

First version recorded in this changelog. Establishes the Windows x64 NSIS
installer as the distribution artifact and documents that releases are manual.