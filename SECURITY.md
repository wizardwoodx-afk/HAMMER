# SelfImpulse Security & Local Data Posture

## Local Data at Rest
- **Credentials & Secrets:** Provider API keys, connector keys, channel tokens, OAuth tokens, **`mcpServers[].headers`**, **`mcpServers[].env`**, and **`channels[].whatsappVerifyToken`** are encrypted via the OS keychain (`electron.safeStorage`). Backwards-compatible migration (`migratePlainSecrets()` in `src/main/store.ts`) seals any legacy plaintext values on startup.
- **Settings, tasks, memories & SQLite/JSON stores:** Stored locally under `%APPDATA%\SelfImpulse` (or `D:\SELFIMPULSE\data` in portable mode). `vault.db` uses AES-256-GCM payload encryption (`PRAGMA user_version = 1`, WAL, `synchronous = FULL`). JSON collections (`src/main/backend/store.ts`) flush with `fsyncSync` before atomic `renameSync` and refuse to overwrite un-quarantined corrupt files.
- **Legacy migration:** `copyLegacyUserData` runs safely at startup only when the legacy directory exists and differs from the active `userData` root.
- **Shared machines:** Enable OS-level full-disk encryption (BitLocker on Windows, FileVault on macOS).

## Electron Hardening & Fuses
- `app.enableSandbox()`, `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `webviewTag: false`.
- Strict renderer CSP (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'`).
- Preload bridge exposes fixed typed wrappers only (`window.selfimpulse.*`, never raw `ipcRenderer`). Every handler enforces `assertTrustedMainFrame`, `DECLARED_CHANNELS`, and Zod validation (including `IPC.teammateDelete`).
- Hardening fuses: `RunAsNode=off`, `EnableNodeOptionsEnvironmentVariable=off`, `EnableNodeCliInspectArguments=off`, `OnlyLoadAppFromAsar=on`, `EnableEmbeddedAsarIntegrityValidation=on`, `EnableCookieEncryption=on`.

## Execution Guards & Prompt-Injection Defense
- **Default WorkSpace & Plan mode:** Mutating, shell, write, delete, send, and high-risk permissions align with `classifySensitiveAction()` in `src/main/coworkEngine/service.ts` — automatically denied in `plan` mode and gated on approval in `auto` mode.
- **Path confinement:** `resolveSafePath()` validates null bytes, Windows drive letters, UNC paths, trailing dots, and `realpath` symlinks. `nodeHost.confine()` fails closed on non-virtual paths outside granted workspace roots.
- **Prompt-injection boundary:** External web pages and search results are always framed in `<fetched-content>` tags via `guardRetrievedContent(..., { alwaysTag: true })` in both standard runtime and `coWorkWebSearch` / `coWorkPageReader`.
- **PDF rendering:** `printHtmlToPdf()` uses `secureWebPreferences()` with `javascript: false`, a 30s timeout, and HTML sanitization for `mammoth` conversions.
- **Stream & retry hardening:** Anthropic SDK retries disabled (`providerClientOptions()`), `Retry-After` respected, network errors (`ENOTFOUND`/`ECONNREFUSED`/`ERR_NETWORK`) handled cleanly, retries blocked after partial text deltas, and EOF without `[DONE]` / finish reason raises a truncation error instead of silent completion.

## Crash Reporting & Updates
- Local-only Crashpad dumps under `<userData>/logs/crash-dumps` (`uploadToServer: false`).
- Explicit user-initiated HTTPS release-manifest checks with Ed25519 signature verification (`src/main/services/updater.ts`).
