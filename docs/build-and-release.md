# Build and release

## Prerequisites

- Node.js 22.12.0 (`.nvmrc`) or newer.
- `npm install` once after cloning, and again after any dependency change.

## Commands

- `npm run brand` — regenerates the **Resonant Impulse** app icon assets
  (`scripts/icon/generate-icon.mjs` → `resources/icon.png` 1024×1024,
  multi-resolution `resources/icon.ico` `[16,24,32,48,64,128,256]`, and 32×32
  monochrome transparent `resources/tray.png`).
- `npm run verify:no-ports` — fails if the runtime opens or hard-codes
  unexpected local server ports (desktop UI ships strictly over `app://`).
- `npm run verify:craft-apps` — validates bundled headless Craft app CLIs.
- `npm run build` — compiles main, preload and renderer into `out/`. This is the
  step that produces the code electron-builder packages.
- `npm run typecheck` — runs the sharded typecheck (`scripts/typecheck-sharded.mjs`,
  the TypeScript native preview over per-area shards plus the web tsconfig).
  Run it before releasing; the build itself does not type-check.
- `npm test` — runs the vitest suite.
- `npm run verify:files` — classifies every source file as reachable, test, or
  exempt-with-a-reason; fails on a file nothing imports. Run it before releasing
  so dead modules cannot ship.
- `npm run dist:win` — `npm run build` followed by
  `node scripts/dist.mjs --win nsis` (signing when a certificate password is
  in the environment, plus release-manifest and hash output). Produces the
  Windows installer.

## Build script note

`scripts/build.mjs` builds main and renderer in two separate processes. A
single-process `electron-vite build` peaks above this machine's memory commit
limit once the first-party Personal Space and Work Space engines are part of the main bundle, and fails with a
native out-of-memory instead of a useful error. Two processes release the first
target's memory before the second starts. For the same reason the script sets
`RAYON_NUM_THREADS=2`, because Rolldown's thread pool is the allocation that
fails first on a full page file. Do not raise it without checking free commit.

## Output

Everything is written to `release/`:

- `release/SelfImpulse-Setup-<version>.exe` — the NSIS installer to ship.
- `release/win-unpacked/` — the unpacked application directory.
- `release/app.asar` and build metadata.

## Release integrity tooling

Three scripts make the release mechanical checks repeatable:

| Command | What it does |
|---|---|
| `npm run release:status` | Checks that `package.json`, `package-lock.json` and `src/shared/constants.ts` agree on the version; validates the channel and minimum version; reports whether `CHANGELOG.md` has a released section for the version and an `Unreleased` section. `--strict` is built in. |
| `npm run release:notes` | Prints the changelog section to publish as the release body. Pass a version (`node scripts/release.mjs notes 0.4.0`) to extract an already-dated section instead of `Unreleased`. |
| `npm run release:bump -- 0.4.0` | Updates all three version strings. It never edits the changelog: moving `Unreleased` under a dated heading is a human edit. |
| `npm run release:channel -- beta` | Sets `release.config.json`'s channel (`stable` or `beta`) and is validated against the release version. |

`release.config.json` is the release policy: channel, minimum supported version,
and the publisher name the signature must match. Keep `publisherName` equal to
the certificate's subject common name, or verification will fail closed.

## Signing and verification

`scripts/dist.mjs` signs only when a certificate password is in the environment:

```powershell
$env:CSC_KEY_PASSWORD = '<password>'
$env:CSC_LINK = 'D:\path\to\selfimpulse.pfx'   # optional if the PFX is at resources/selfimpulse.pfx
npm run release:win                            # dist:win + --require-signed
```

- With no password the build still runs unsigned, and prints that it did.
  `release:win` (and `dist:win -- --require-signed`) turns that into an error.
- A password without a certificate is an error; the build refuses rather than
  producing an unsigned package while appearing configured.
- The signing configuration pins SHA-256 and an RFC 3161 timestamp
  (`electron-builder.yml`, `win.signtoolOptions`). The timestamp is what keeps an
  old installer verifiable after the certificate expires.
- The certificate itself is never committed. `*.pfx` is in `.gitignore`, and the
  path comes from `CSC_LINK` or `release.config.json`, not from the repository.

After the installer is written, the build verifies it against the publisher in
`release.config.json` and writes the manifest below. To verify an existing file
independently:

```powershell
node scripts/verify-signature.mjs release\SelfImpulse-Setup-<version>.exe --require-signed --publisher SelfImpulse
```

It reads the signature Windows reports (`Get-AuthenticodeSignature`), fails on
`NotSigned`, `HashMismatch`, `NotTrusted` or an unexpected status, and fails when
the signer does not match the configured publisher. It never creates a
signature; without a certificate it reports `unsigned`.

## Artifact hashes

Every `dist:win` writes two files into `release/`:

- `release-manifest.json` — version, channel, git commit, generation time,
  signature verdict, and `size` + `sha256` for every published artifact (the
  installer and its `.blockmap`). electron-builder's `builder-debug.yml` is
  build diagnostics, never published, and is deliberately excluded.
- `SHA256SUMS.txt` — the same hashes in `sha256sum -c` form.

This build has `publish: null` in `electron-builder.yml`, so electron-builder
writes no `latest.yml`; it is not part of the manifest.

Verify before publishing, and again after downloading the published file:

```powershell
npm run release:manifest:check
# or, on the downloaded copy:
Get-FileHash -Algorithm SHA256 release\SelfImpulse-Setup-<version>.exe
```

The check fails on a missing artifact, a size or hash mismatch, and an artifact
present in `release/` but absent from the manifest. Clear `release/` before a new
build so a previous version's installer cannot be published by accident.

## Release checklist

1. `npm run release:status` — version, channel and changelog are coherent.
2. `npm run brand` — regenerate icon assets if brand geometry changed; verify
   `resources/icon.png`, `resources/icon.ico` (7 entries), and `resources/tray.png`.
3. Move the `Unreleased` section of `CHANGELOG.md` under the new version and
   date it. Every entry must be traceable to a change in this repository.
4. `npm run typecheck && npm run lint && npm run verify:files && npm run verify:no-ports && npm test`.
5. `npm run release:win` (sets `CSC_KEY_PASSWORD`/`CSC_LINK` first). Without a
   certificate this fails by design; use `npm run dist:win` for an unsigned
   development package.
6. Confirm the signature and hashes:
   `node scripts/verify-signature.mjs release\SelfImpulse-Setup-<version>.exe --require-signed --publisher SelfImpulse`
   and `npm run release:manifest:check`.
7. Copy the installer **and** `release-manifest.json` / `SHA256SUMS.txt` out of
   `release/`.
8. Delete `release/win-unpacked/` and any stale installer.
9. Publish a GitHub release whose body is `npm run release:notes`, and attach the
   installer and the two manifest files. This is the only update channel: the app
   does not check for updates, so the release notes are how a user learns a new
   version exists.

Step 8 matters: `win-unpacked` is a full duplicate of the installed app, about
2.0 GiB (2,105,450,458 bytes measured on the current build). Leaving it in
place means shipping the same binaries twice and inflates any archive of the
release folder.

## Rollback and recovery

There is no auto-updater, so a rollback is a reinstall of the previous version.
The installer replaces the application files; user data lives outside the install
directory in Electron's `userData` path (`%APPDATA%\SelfImpulse` on Windows) and
is not removed by the NSIS uninstaller or by reinstalling.

To roll back:

1. Keep the previous `SelfImpulse-Setup-<version>.exe` and its
   `release-manifest.json` / `SHA256SUMS.txt` with the release record. Do not
   rely on being able to rebuild an old version later.
2. Verify the retained installer against the retained manifest
   (`release-manifest.mjs --check` against a directory holding that release's
   files) before running it.
3. Run the previous installer. If the damaged version is still installed, uninstall
   it first; do not delete `%APPDATA%\SelfImpulse`.
4. Confirm the app starts and the profile is intact (the corrupt-profile check is
   `node scripts/corrupt-profile-check.mjs`).

If a profile is damaged, the app leaves the damaged file in place and falls back
to defaults for that file rather than overwriting it, so the original is
preserved for recovery. The packaged-app check for this is
`node scripts/p4-runtime/run.mjs --only corrupt-profile`; the source-tree
variant is `node scripts/corrupt-profile-check.mjs`. See `docs/recovery.md` for
the recovery points used during development.

## Caveats

- The build is unsigned unless `CSC_KEY_PASSWORD` is set. Windows SmartScreen
  will show a warning on first run until the binary earns reputation or is
  code-signed.
- There is no auto-updater. Users must download and run the installer to move
  between versions, and rollback is a reinstall of the previous version.
- The manual update check (`src/main/services/updater.ts`) fails closed until
  a release-manifest pinning key ships at `resources/release-signing-pub.pem`
  (copied beside the packaged app as `process.resourcesPath/release-signing-pub.pem`).
  No public key is committed: the repository intentionally contains no `.pem`
  file. To enable verified offers, generate the release keypair outside the
  repository, ship only the public key in `extraResources`, and publish
  manifests signed with the corresponding private key. Never commit private
  key material.
- The build is only reproducible if the same dependency tree is installed; the
  manifest records the commit but not the lockfile hash. Publish the lockfile
  with the release record if byte-for-byte reproducibility is required.
