# Pulsidian Type System v2.0.0

The product's own typeface pair — warm editorial serif, precise interface sans,
drawn from scratch for this product. Original outlines (see FONTLOG.md).

## The system (3 roles — nothing more)
| Role | Font | Used for |
|---|---|---|
| Display | Pulsidian Serif Display 600 | Hero headlines, brand statements, deck covers |
| Reading | Pulsidian Serif 400/500/600 + Italic | AI answers, reports, documents, article text |
| Product UI | Pulsidian Sans 400/500/600/700 | Buttons, nav, dashboards, tables, labels |

## Install in your app
```html
<link rel="stylesheet" href="brand-fonts/fonts.css">
<h1 class="font-display">Agents that do the work.</h1>
<p class="font-serif-body">Long-form agent output reads like a book...</p>
<button class="font-ui">Deploy agent</button>
```
React: import `brand-fonts/fonts.css` once at the renderer root, then use
`var(--font-display)`, `var(--font-serif)`, `var(--font-sans)` anywhere.
Tokens for code: `typography.tokens.json`. Desktop/design tools: install the
`.ttf` files in `fonts/`.

## Files
- `fonts/` — 9 styles × (TTF + WOFF2)
- `fonts.css` — @font-face + type scale + utility classes
- `FONTLOG.md` — provenance, licence, style record
- `licenses/Pulsidian-OFL.txt` — SIL OFL 1.1
- rebuild: `scripts/fonts/build-fonts.py` in the app repo
