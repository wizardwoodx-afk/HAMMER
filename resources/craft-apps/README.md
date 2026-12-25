# Bundled Craft app CLIs

These are unmodified official command-line builds redistributed with SelfImpulse
so a new installation can produce real PPTX and DOCX files without asking the
user to install a separate creative suite first.

| App | Version | Source | License |
|---|---|---|---|
| DeckCraft | 0.18.1 | https://github.com/storytold/deckcraft/releases/tag/v0.18.1 | MIT OR Apache-2.0 |
| WordCraft | 0.12.0 | https://github.com/storytold/wordcraft/releases | MIT OR Apache-2.0 |
| PdfCraft | 0.21.1 | https://github.com/storytold/pdfcraft/releases/tag/v0.21.1 | MIT OR Apache-2.0 |
| PhotoCraft | 0.23.1 | https://github.com/storytold/photocraft/releases/tag/v0.23.1 | MIT OR Apache-2.0 |
| VectorCraft | 0.24.1 | https://github.com/storytold/vectorcraft/releases/tag/v0.24.1 | MIT OR Apache-2.0 |
| GridCraft | 0.19.1 | https://github.com/storytold/gridcraft/releases/tag/v0.19.1 | MIT OR Apache-2.0 |
| FilmCraft | 0.20.1 | https://github.com/storytold/filmcraft/releases/tag/v0.20.1 | MIT OR Apache-2.0 |
| EffectCraft | 0.24.1 | https://github.com/storytold/effectcraft/releases/tag/v0.24.1 | MIT OR Apache-2.0 |
| AniCraft | 0.2.1 | https://github.com/storytold/anicraft/releases/tag/v0.2.1 | MIT OR Apache-2.0 |
| SoundCraft | 0.20.1 | https://github.com/storytold/soundcraft/releases/tag/v0.20.1 | MIT OR Apache-2.0 |
| LightCraft | 0.21.1 | https://github.com/storytold/lightcraft/releases/tag/v0.21.1 | MIT OR Apache-2.0 |
| DesignCraft | 0.20.1 | https://github.com/storytold/designcraft/releases/tag/v0.20.1 | MIT OR Apache-2.0 |
| FigCraft | 0.18.1 | https://github.com/storytold/figcraft/releases/tag/v0.18.1 | MIT OR Apache-2.0 |
| TextureCraft | 0.6.1 | https://github.com/storytold/texturecraft/releases/tag/v0.6.1 | MIT OR Apache-2.0 |
| MaterialCraft | 0.4.1 | https://github.com/storytold/materialcraft/releases/tag/v0.4.1 | MIT OR Apache-2.0 |
| CADCraft | 0.20.1 | https://github.com/storytold/cadcraft/releases/tag/v0.20.1 | MIT OR Apache-2.0 |
| Craft Anything | 0.6.1 | https://github.com/storytold/craft-anything/releases/tag/v0.6.1 | MIT OR Apache-2.0 |

Only the headless CLI is bundled. The desktop apps are not. License and NOTICE
files, plus the OFL notices for fonts embedded by the tools, are kept beside each
binary.

## Omitted CLI binaries

To keep the public source snapshot within repository limits, the large CLI
executables for these apps are **not committed** and are distributed
separately (or supplied from a local official release):

- `cadcraft/cadcraft-cli.exe`
- `deckcraft/deckcraft-cli.exe`
- `designcraft/designcraft-cli.exe`
- `effectcraft/effectcraft-cli.exe`
- `figcraft/figcraft-cli.exe`
- `filmcraft/filmcraft-cli.exe`
- `lightcraft/lightcraft-cli.exe`
- `pdfcraft/pdfcraft-cli.exe`
- `photocraft/photocraft-cli.exe`
- `vectorcraft/vectorcraft-cli.exe`
- `wordcraft/wordcraft-cli.exe`

The rest of each app (NOTICE/OFL text and assets) still ships. The smaller
CLIs (AniCraft, Craft Anything, GridCraft, MaterialCraft, SoundCraft,
TextureCraft) are committed in full.

`scripts/verify-craft-apps.mjs` treats the executables above as optional:
a fresh clone without them warns with a summary and passes; if one is present
locally, its SHA-256 is verified against `SHA256SUMS.txt` exactly like any
other file. Missing required files, corrupted binaries, and unexpected
unlisted files still fail the build. Text files (`NOTICE`, `OFL-*.txt`,
`*.md`) are hashed with LF line endings normalized, so Windows checkouts with
CRLF do not cause false mismatches; `.gitattributes` also pins these files to
LF.

SelfImpulse discovers these first, then a user-installed copy (ArtCraft
Launcher, PATH or SELFIMPULSE_CRAFT_CLI_<APP>), so a newer external install
takes priority when present. The remaining Craft apps are discovered when the
user installs them; no other binaries are bundled.

These files are build inputs, not application source. To update, replace the
executable with the matching official release and update the version table.

Integrity: `SHA256SUMS.txt` pins every file in this directory. The build
verifies it before packaging (`scripts/build.mjs` →
`scripts/verify-craft-apps.mjs`); run `npm run verify:craft-apps` any time.
After an intentional binary replacement, regenerate and review the diff:
`node scripts/verify-craft-apps.mjs --write`.

