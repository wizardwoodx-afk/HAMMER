# FONTLOG — Pulsidian Serif / Pulsidian Serif Display / Pulsidian Sans v2.0.0

Original typeface pair drawn from scratch for this product. Every outline is
parametric geometry — no renamed vendor instances, no glyphs from any other
foundry or product.

## Provenance
- Source of truth: `scripts/fonts/build-fonts.py` (parametric builder:
  FontBuilder + TTGlyphPen; primitives for stems, bowls, arcs, slabs).
- v1.0.0 (2026-11): renamed vendor instances. Superseded and replaced.
- v2.0.0 (2026-12): fully original outlines. Nine styles rebuilt to the same
  family/weight contract so `fonts.css` is unchanged in shape.

## Styles
| File | Weight | Notes |
|---|---|---|
| PulsidianSans-Regular / Medium / SemiBold / Bold | 400 / 500 / 600 / 700 | UI voice. Stem 82 → 122. |
| PulsidianSerif-Regular / Medium / SemiBold | 400 / 500 / 600 | Reading voice. Bracketed slabs. |
| PulsidianSerif-Italic | 400 | 10° oblique shear of the serif skeleton. |
| PulsidianSerifDisplay-SemiBold | 600 | Headline cut; distinct family name. |

Metrics: UPM 1000 · cap 700 · x-height 500 · ascender 720 · descender −200 ·
overshoot 15. Charset: ASCII, Latin-1 accents, and the operational symbols
the UI actually sets (· → … × ≥ ≤ ≠ ✓ ◇ and friends).

## Licence
SIL Open Font License 1.1, no Reserved Font Name.
Full text: `licenses/Pulsidian-OFL.txt`. Embedded in every font file's name
table (licenseDescription / copyright).

## Rebuild
`python scripts/fonts/build-fonts.py` regenerates all 18 binaries; copy the
outputs over `fonts/`. Never hand-edit a binary.
