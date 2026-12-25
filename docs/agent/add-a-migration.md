# Add a migration

Two migration families exist; both follow the same rules.

## Engine migration (data written before engines existed)

`src/main/engines/migration.ts` upgrades `teammates/teammates.json` in place:

- `migrateToEngines(root)` is **idempotent**: `engines/migration-marker.json`
  makes a second run a no-op (`ran: false`).
- It writes a timestamped backup of every file it changes to
  `engines/backups/<stamp>/` **before** changing it, then writes atomically.
- A record that already carries an `engineId` is never rewritten - even an
  unknown id - because coercing it would silently move the data boundary.
  A record without one gets `engineForMode(mode)` (`cowork` → `work`, else
  `personal`).
- `rollbackEngineMigration(root)` restores the backups byte-for-byte and
  removes the marker. It refuses any marker entry that resolves outside the
  data root.

## Profile/data migration (old profile → new profile location)

`src/main/userDataMigration.ts` `copyLegacyUserData(legacy, next)` copies a
fixed allowlist of entries only when the destination has no `settings.json`
(so an existing profile is never merged or overwritten); unreadable entries are
skipped and reported, and boot continues. Similar one-way upgrades live beside
their stores (for example the connector marketplace's legacy credential
migration, and the audit keychain's legacy seal record).

## Rules for a new one

1. **Back up before writing**, and keep the backup path in a marker you can
   roll back from.
2. **Idempotent by marker**, never by guesswork; a re-run must not double-apply.
3. **Tolerant read, strict write**: a corrupt/missing input falls back to a safe
   default; a write is atomic (`atomicWriteFile` / `atomicWriteFileSync`).
4. **Never rewrite a field you did not have to** - especially an engine id, a
   vault key or anything naming a data boundary.
5. **Validate every path from a marker or stored file** before writing: a
   tampered marker must not escape the data root.
6. Test both directions (apply, re-apply, rollback) with a temp directory.
