# SELFIMPULSE: app icon and mark

> **Current mark: THE LAMP** (2026-12-24, chosen by the owner). A small mushroom
> lamp that looks back at you, lit from under its own hood, on a plum ground.
> It is the one shipped mark. It is generated, never edited by hand:
> `scripts/icon/generate-icon.mjs` (wired as `npm run brand`).

| Where | Source | What is drawn |
|---|---|---|
| 48px and up, `icon.png`, `icon.ico` | `resources/brand/lamp/lamp-1024.png` | The painted lamp with its face. |
| 16 to 32px, `icon.ico` | `resources/brand/lamp/lamp-small.svg` | Hood, stem and light. No face: at this size two eyes are two dirty pixels. |
| Tray and notifications, `tray.png` | `resources/brand/lamp/lamp-tray.svg` | The silhouette in one colour, no ground. |

Rules: the lamp always leans to the left and is always lit from below. Do not put
it on another ground, recolour the hood, or add a letter to it.

---

# Archive: the Resonant Impulse

Everything below describes the mark before the lamp and is kept for the record.
Where it disagrees with the section above, the section above is right.


> The asset face of `resources/brand/SELFIMPULSE_BRAND.md`. Read that file for the
> colour law; this file is what the colour law requires of the icon, the tray
> glyph and the notification mark.
> Palette revision: 2026-11-02 (Impulse Crimson introduced). Mark revision
> 2026-12-19: the icon is **THE RESONANT IMPULSE** — two exact 180°-symmetric
> folded geometric ribbons forming an architectural "S" / dual-engine aperture
> on a deep obsidian continuous squircle (`n = 4.6`) with a subtle studio
> gradient rim. The Bone ribbons represent the dual immutable engines
> (Personal Space and Work Space); a single
> restrained **Impulse Crimson (`#B32048`–`#DF3B66`)** diamond node sits cleanly
> in the open central aperture at ≥48px. Below 48px and in the tray glyph, the
> crimson node drops out so small sizes stay razor-sharp monochrome. It is
> generated, never hand-edited: `scripts/icon/generate-icon.mjs`.
> This is the **one current mark**. The shipped assets come only from
> `scripts/icon/generate-icon.mjs` (wired as `npm run brand` through
> `scripts/brand-assets.mjs`). The Kupalo Wheel (`scripts/kupalo-icon.mjs`) and
> the Tangential mark (`tools/icon-render.mjs`) are archived generators — see §7.

---

## 1. The two tiers, and why there are two

| Tier | What is drawn | Why |
|---|---|---|
| **≥ 48px** | The folded twin-ribbon "S" in Bone platinum, with the single Impulse Crimson diamond node in the central aperture, on the obsidian squircle | The crimson node is the identity at desktop sizes. |
| **16–32px** | The same ribbons in Bone only (no crimson), optically weight-boosted, on the plate for `.ico`; the tray glyph is the ribbons alone on transparency | A sub-pixel crimson node reads as dirt at tray size; the silhouette survives. |

`resources/icon.png` (1024) is the plated mark; `resources/tray.png` (32) is the
unplated monochrome glyph. It is one shape at every size — only the crimson node
and the plate change with the tier.

There is no on-screen emblem: the home hero mark was retired with the home
declutter (owner decision) and its absence is asserted by
`home.layout.test.ts`. The icon artwork stands alone.

---

## 2. Palette mapping per surface

Every colour decision below follows the brand ledger
(`styles/token-sets/brand/tokens.css`). None of it is a theme token, and none of it may be
written into `lib/themes.ts` or `styles.css`.

| Asset | Ground | Ink | Brand pigment |
|---|---|---|---|
| `resources/icon.png` (1024) | Obsidian continuous squircle plate (4.8% inset, `n = 4.6`) from the brand ground family, studio gradient rim | Bone `#F2F1EE` folded ribbons | **Impulse Crimson `#C42B54`** diamond node in the central aperture (`#B32048`–`#DF3B66` across its own gradient). The node, nothing else. |
| `resources/icon.ico` ≥ 48px | Obsidian squircle | Bone ribbons | Crimson aperture node exactly as above, rendered at each size. |
| `resources/icon.ico` 16–32px | Obsidian squircle | Bone ribbons, optically weight-boosted | **No hue.** Monochrome. |
| `resources/tray.png` (32px) | Transparent | Bone ribbons | **No hue.** The tray is a UI slot in someone else's chrome; it carries the shape, not the colour. |
| Notification mark | Transparent | Bone ribbons | No hue. |
| macOS / Linux icon | Obsidian squircle | Bone ribbons | Crimson aperture node, per the ≥48px tier. |

Measured, so the choice is not a vibe: Impulse Crimson sits at **3.61:1 against Jet**.
That clears 3:1 (WCAG non-text/graphics) and fails 4.5:1 (body text). On an icon the
crimson is a graphic, so it is legal — and it is why crimson is confined to the
aperture node, a solid diamond roughly 0.09 of the icon wide, still legible after
downsampling to 48.

On light grounds (a white document, a print sheet) the same pigment is 5.36:1 against
Chalk `#FCFCFC` and 4.87:1 against Bone `#F2F1EE`, so it may carry small text there.
On Jet it never carries text below 28px.

---

## 3. Rules the artwork obeys

- **One crimson element per asset.** The aperture node is the single crimson
  element. A second crimson object in an icon is out.
- **Bone is the only ink on a brand fill.** Bone-on-crimson is 4.87:1; Jet-on-crimson is
  3.61:1 and is banned, including on favicon tiles where it is tempting.
- **No gradient that crosses hue.** A crimson→jade ramp does not exist here. If depth is
  needed, it is the same pigment moved in lightness (`color-mix(in oklab, #C42B54,
  #0C090A)`) at ≤45% for a hairline, ≤12% for a field.
- **No glassmorphism, no tinted drop shadow, no bevel, no emoji.** The icon is flat ink
  on a ground, which is also what makes it survive a 1x display and a downsampler.
- **No third hue.** Ultramarine is the only rare permitted in artwork, and only as a flat
  field behind a document cover or a release banner — never in the icon, never beside the
  crimson in the same asset (the 24px air rule).
- **Vendor names never appear in artwork or in the file names of brand assets.** The
  engines behind the interface are the product's own first-party Personal Space and
  Work Space engines (`docs/ENGINES.md`); the product is SelfImpulse.

---

## 4. Contrast and legibility checks to run before shipping an icon

1. 1024 → 48 → 32 → 16: the folded ribbons must stay legible at 48 (two separate arms
   with a clear diagonal aperture, not one smear); crimson is dropped at 32 and below,
   where the Bone-only tier takes over.
2. The delete test: repaint every crimson pixel Bone. The icon must still read as
   the ribbon "S". If it does not, the crimson was carrying geometry it has no business carrying.
3. Both grounds: the icon on Jet and on white paper. The ribbons need a hairline of the
   ground's own ink where they cross pure white — never a shadow.
4. Taskbar at 100% and 150% DPI: the packaged executable must show this icon, never
   Electron's. `npm run dev` runs under Electron's own binary and shows Electron's icon
   by design; the packaged build is the supported path.

---

## 5. Master artwork

There is no raster master. The mark is two exact 180°-symmetric folded ribbon
polygons in unit coordinates (`upperMarkSDF`, mirrored by `lowerMarkSDF`) plus a
centred diamond node (`centerNodeSDF`), in `scripts/icon/generate-icon.mjs`,
rasterised through signed polygon distances, so the 16px entry is drawn at 16px
rather than shrunk from 1024. A separate superellipse signed distance (`n = 4.6`)
gives the plate its continuous edge.

`resources/brand/moon-mark-square.png` and `resources/brand/wordmark-wide.png` are
historical plates from the retired orbit glyph and raster wordmark. Nothing in the
pipeline reads them; the wordmark on screen is live type
(`src/renderer/src/app/components/os/shell/os-brand.tsx`).

---

## 6. Regeneration

Derived files are generated, never hand-edited:

```
npm run brand          # → node scripts/icon/generate-icon.mjs
```

It produces:

- `resources/icon.png` — 1024px
- `resources/icon.ico` — sizes `[16, 24, 32, 48, 64, 128, 256]`; BMP entries for
  sizes below 256 (Explorer's icon extraction is unreliable with PNG entries
  there), PNG entry for 256
- `resources/tray.png` — the ribbons alone, 32px, no plate and no hue

`scripts/brand-assets.mjs` is the shared codec (PNG/.ico encoding and a box resampler,
`node:zlib` only) and, run on its own, simply runs the generator above so no second
artwork can overwrite the shipped icon.

Wiring in packaging: `electron-builder.yml` ships `resources/icon.png` and
`resources/tray.png` as `extraResources` and points `win.icon` at `resources/icon.ico`.

---

## 7. Archived mark generators

Two earlier marks remain in the tree for their history and are **archived**. They are
not the brand, nothing in the pipeline reads their output, and they must not be used to
regenerate the shipped icon:

- **Kupalo Wheel** — `scripts/kupalo-icon.mjs` (also `npm run icon:kupalo`) writes
  `resources/kupalo-icon.png` / `.ico`. The sun-wheel emblem described in that file's
  header; a separate artwork, not a variant of the Resonant Impulse.
- **Tangential** — `tools/icon-render.mjs` renders the 240° sweep with a core dot. Its
  `--write` flag can replace the shipped assets, which is exactly why it is archived.

Only `scripts/icon/generate-icon.mjs` (via `npm run brand`) writes
`resources/icon.png`, `resources/icon.ico` and `resources/tray.png`. The archived
assets stay where they are; nothing is deleted.
