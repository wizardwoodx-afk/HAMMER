# SelfImpulse Security & Local Data Posture

## Local Data at Rest (M5)
- **Credentials & API keys:** Encrypted via the OS keychain (`electron.safeStorage`). Plaintext credentials are never persisted to disk.
- **Settings, tasks, memories, and SQLite/JSON stores:** Stored locally under `%APPDATA%\SelfImpulse` (or `D:\SELFIMPULSE\data` in portable mode) in plaintext SQLite/JSON for local-first inspectability, backup, and user ownership.
- **Shared machines:** Enable OS-level full-disk encryption (BitLocker on Windows, FileVault on macOS) to protect local profile directories at rest.

## Electron Hardening & Fuses
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webviewTag: false`.
- Strict renderer CSP (`default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'`).
- Hardening fuses: `RunAsNode` disabled, `EnableNodeOptionsEnvironmentVariable` disabled, `EnableNodeCliInspectArguments` disabled, `OnlyLoadAppFromAsar` enabled, `EnableEmbeddedAsarIntegrityValidation` enabled, `EnableCookieEncryption` enabled.

## Governance & Receipts
- Every consequential specialist action routes through `GovernedAction` and emits an Ed25519-signed Sphragis receipt.
- Receipt verification pins trusted keychain key IDs (`trustedKeyIds`) by default.
- External URLs opened from the shell require `https:` and a valid public hostname.

## Crash Reporting & Updates
- Local-only Crashpad dumps are written to `<userData>/logs/crash-dumps` (`uploadToServer: false`).
- Updates use an explicit, user-initiated HTTPS release-manifest check with Ed25519 signature verification (`src/main/services/updater.ts`).
