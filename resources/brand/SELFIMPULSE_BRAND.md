# SELFIMPULSE — Brand Identity System

> The SelfImpulse Palette: four pigments, one of them ours alone.
> Status: authoritative for brand surfaces. `resources/brand/ICON_SPEC.md` is its asset
> mirror; `src/renderer/src/styles/token-sets/brand/tokens.css` is its token registration.
> Revised: 2026-11-02.

---

## 0. The first law: identity speaks only where it is allowed to

The application interface is **achromatic**. That is the owner's pinned law and this
system does not amend it — it is the reason the system can exist at all.

- The UI ledger (`src/renderer/src/lib/themes.ts`, `src/renderer/src/styles.css`) is
  untouched by this document and may never receive a value from it: the neutral graphite
  ladder, the ocean marks `#57AEDD` / `#14677C`, and verdict-red **only** for destructive.
- The six themes — `jet`, `eclipse`, `onyx`, `salt`, `mist`, `chalk` — are locked. No brand
  pigment is written into a theme token, a Tailwind colour alias, or any rule a button,
  link, input, chart, focus ring, status pill or table row can reach.
- **Brand pigment lives on brand surfaces only:** the boot loader, the wordmark's stop, the
  greeting hero moment, the About statement, help/marketing/docs surfaces inside the app,
  icon and tray artwork, and this document.

The split is the design. A colour that appears everywhere is decoration; a colour that
appears twice a session is a signature. Keeping the interface achromatic is precisely what
buys the crimson its authority — the moment it appears, it means *SelfImpulse is speaking*,
and nothing else.

**The delete test.** Remove every brand pigment from a brand surface. If the surface is
still readable and still composed, the pigment was honest. If it collapses, the pigment was
doing layout's job and the surface is wrong.

---

## 1. The palette

Four pigments. The budget is closed: a fifth is the owner's decision, not a designer's.

| # | Name | Hex | OKLCH | sRGB HSL | Role |
|---|------|-----|-------|----------|------|
| 1 | **Impulse Crimson** | `#C42B54` | L 54.5 · C 0.188 · H 11.1° | 343.9° · 64% · 46.9% | **The blade.** Exclusive. One element per surface. |
| 2 | **Imperial Jade** | `#0E7C6B` | L 52.6 · C 0.094 · H 178.3° | 170.7° · 79.7% · 27.1% | Rare. Craft, growth, provenance. |
| 3 | **Midnight Ultramarine** | `#2E4A7D` | L 41.3 · C 0.092 · H 261.5° | 218.7° · 46.2% · 33.5% | Rare. Depth, the machine, the boundary. |
| 4 | **Meteorite Mauve** | `#7A5C86` | L 52.1 · C 0.074 · H 316.1° | 282.9° · 18.6% · 44.3% | Rare. Trace, time, what fell. |

Contrast by relative luminance (computed from sRGB, not eyeballed):

| Pigment | on Jet `#0C090A` | on Bone `#F2F1EE` | on Chalk `#FCFCFC` | on Salt `#F4F5F5` |
|---|---|---|---|---|
| Impulse Crimson | **3.61** | **4.87** | **5.36** | **5.03** |
| Imperial Jade | **3.88** | **4.52** | **4.98** | 4.67 |
| Midnight Ultramarine | 2.26 | **7.77** | **8.56** | **8.04** |
| Meteorite Mauve | **3.50** | **5.02** | **5.53** | 5.19 |

### Grounds and ink

The brand is presented on jet black with bone ink — the same two values the UI ledger
already counts, restated in the brand sheet so a poster, an icon or a PDF stands on its own
without importing a theme token (a printed sheet has no theme to inherit).

- `--brand-ground` `#0C090A` · `--brand-ground-deep` `#070607` · `--brand-ground-raised` `#121112`
- `--brand-ink` `#F2F1EE` · `--brand-ink-2` `#D5D4D1` · `--brand-ink-muted` `#AEAEAB`

**Bone is the only ink permitted on a brand fill:** 4.87 on crimson, 4.52 on jade, 7.77 on
ultramarine, 5.02 on mauve — all AA at body size. Jet as ink on a brand fill lands at
2.26–3.88, so jet-on-brand-fill text is banned at every size, on every surface.

---

## 2. Why this red, and not the common red

The brief was explicit: red-shaded, and *not* the common red. Cool reds carry a blue-violet
undertone, which is what makes a red read as pigment and lacquer rather than as signage;
fire-engine red sits on the warm side and is the single most occupied coordinate in
branding. Measured, ours is the coolest and least shouting of the family at the same
lightness:

| Red | OKLCH | Reading |
|---|---|---|
| Fire-engine `#CE2029` | L 54.8 · C 0.206 · H 25.5° | warm, municipal, alarm |
| Utility red-500 `#EF4444` | L 63.7 · C 0.208 · H 25.3° | the default every framework ships |
| Web "Crimson" `#DC143C` | L 57.1 · C 0.222 · H 20.1° | bright, still warm |
| Seal/house red `#B01E29` | L 49.1 · C 0.180 · H 23.9° | warm, ceremonial |
| **Impulse Crimson `#C42B54`** | **L 54.5 · C 0.188 · H 11.1°** | **14° bluer than fire-engine; blue-violet undertone** |

Two consequences are load-bearing:

1. **Exclusivity.** At H 11.1° the pigment sits on the magenta side of the red axis — nearly
   unoccupied in product branding, the coordinate a house registers rather than the one a
   framework defaults to. It is defensible as *ours*.
2. **It is not the app's verdict.** The UI's destructive red is a light clay: `#CF7D6E`
   (L 67.4 · C 0.105 · H 31.1°) on dark grounds, `#A4564A` (L 54.4 · C 0.105 · H 30°) on
   light. Impulse Crimson is 13–16 lightness points darker and roughly 80% more chromatic,
   so the two are visibly different families — and §5 keeps them 24px apart anyway. Brand
   red must never be misread as "this will destroy something"; verdict red must never be
   misread as identity.

---

## 3. The ratio law — 95 / 3 / 2

Colour **area** on the surface, counted where it is seen, not on the swatch sheet.

| Share | Who | What it means |
|---|---|---|
| **≥ 95%** | Achromatic | Jet ground, Bone ink, the graphite ladder. A surface is built from lightness, not hue. |
| **≤ 3%** | Impulse Crimson | The blade. **Exactly one element per surface**, and it is always the smallest thing on that surface that still reads: a stop, a hairline, a dot, an arc terminus. |
| **≤ 2%** | One rare | At most **one** of jade / ultramarine / mauve per surface, in the context that owns it (§4). |
| **≤ 5% total** | All hue | Hard ceiling. A surface needing more hue than this is a poster, not a brand surface, and gets re-cut. |

Corollaries:

- **One blade per frame.** Crimson never appears twice in one view; never as a fill behind
  body text; never as a hover, active or focus state; never as a card's border.
- **One rare per context.** Two rares in one view cancel each other out. The count is zero
  or one. A surface carrying a rare may still carry the one crimson stop; it may never carry
  a second rare.
- **The air rule.** No brand pigment within 24px of an ocean accent mark (`--c-accent`), of a
  verdict/ok/warn dot, or of another brand pigment. Each colour needs its own ground to read
  as intentional — this is also the practical defence against the measured 18.9–26.8° hue
  gaps between the brand's pigments and the UI's functional ones (§8). The tightest pair
  inside the brand itself is ultramarine↔mauve at 54.6°, which is why the rule is written as
  air and not as a colour-mixing allowance.
- **The scarcity test.** If a reader can spot the brand colour instantly in a full-screen
  screenshot, there is too much of it.
- **One ink on brand fills.** Bone, always, per §1. Never jet, never a pigment on a pigment.

---

## 4. Which rare, where

Context decides the pigment — not mood, not the page's emptiness.

| Rare | Owns | Appears on | Never on |
|---|---|---|---|
| **Imperial Jade** `#0E7C6B` | work that grew: craft, mastery, provenance ("made on this machine") | learning & memory surfaces in docs, help about progress, the provenance rule in marketing | status/ok indicators — the UI already owns a sage green for a completed truth |
| **Midnight Ultramarine** `#2E4A7D` | depth and the boundary: local-first, the engine, the machine, security | architecture and enterprise/security pages, docs on the engine and the data boundary | thin strokes or small text on Jet (2.26 — it goes muddy). On a dark ground it is a solid **shape** with Bone ink on it (7.77) |
| **Meteorite Mauve** `#7A5C86` | trace and time: what was recorded, what fell, what can be rewound | audit/ledger and history/archive surfaces, help and support | anything reading as a violet gradient (see §7) — its chroma (0.074) is what keeps it a stone |

**Impulse Crimson is not a rare.** It is the constant of the system and the only pigment
permitted in the identity core: the loader, the wordmark's stop, the lockups, the icon.

**The one sanctioned exception.** The palette statement itself — this file, the About pane's
swatch list, the icon spec — is the only place all four appear together, and only as
swatches with their names. Showing the palette is not spending it.

---

## 5. Where each pigment may appear

**Impulse Crimson**
- The full stop that closes the wordmark (`BrandWordmark`) — the brand's fingerprint.
- The boot loader's mark moment (`AppLoader`) — one element, one shot, never a loop.
- The greeting hero: one closing stop, echoing the wordmark's grammar.
- A 1px hairline, or the terminus of a headline rule, on a marketing surface.
- The impulse arc's terminal in icon artwork at ≥48px (`ICON_SPEC.md`).
- Legality: as ink on the light grounds (4.87–5.36 → AA). On Jet it measures **3.61**, which
  clears the 3:1 graphics threshold and not the 4.5 text one — so on dark grounds crimson
  carries marks, rules and display type at 28px+ only. Body copy is Bone, always.

**Never brand colour, anywhere in the app** (not negotiable, and this is the list the brand
is *excluded* from): buttons, links, focus rings, text selection, sliders, toggles, tabs,
badges, chips, charts and sparklines, tables, code syntax, streaming carets, toasts,
skeleton shimmer, scrollbars, error text, rail ticks, and every surface under `shell/**`.
Functional state belongs to the UI ledger; identity belongs to the brand surface. Brand
crimson additionally never occupies a functional status slot, and never appears in the same
view as a destructive affordance the person is being asked to confirm.

---

## 6. Derivations, and the only two allowed

No fifth pigment and no hand-picked shade of one. Anything lighter or quieter than a base
pigment is derived at the point of use, in the same hue, with `color-mix` — so the pigment
count stays four:

```css
/* veil — a brand-tinted field behind a hero, ≤ 12% */
color-mix(in oklab, var(--brand-crimson) 10%, transparent)

/* hairline — brand, but not the blade */
color-mix(in oklab, var(--brand-jade) 40%, var(--brand-ground))
```

Veils ≤ 12%. Hairlines ≤ 45%. Above that a mix is the pigment itself and should be written
as the pigment. Never mix two brand pigments together: that is a fifth colour wearing a
compound name.

---

## 7. Banned outright

- **Gradients that cross hue families.** Any ramp whose endpoints differ in hue is out. A
  ramp is legal only as one pigment moving in lightness, and is rarely worth it.
- **Glassmorphism**, blur-as-decoration, drop shadows tinted with a brand hue.
- **Emoji** in any brand surface, copy, label or asset name.
- **Two pigments touching**, or a brand pigment drawing a UI affordance.
- **Vendor names on brand surfaces.** Nothing user-visible may name a vendor, a library or
  an upstream project. The product is **SelfImpulse**; its engines are its own first-party
  **Personal Space** and **Work Space** engines (`docs/ENGINES.md`).
- A rare painted at full opacity over a photograph or over the graphite ladder.
- Brand pigment on a person, a screenshot, or real-world data in a chart.

---

## 8. Why the separation is enforced by rules, not by hope

Measured in OKLCH, the brand's pigments are comfortably distinct from **each other** — the
tightest pair inside the family is ultramarine↔mauve at 54.6°, then crimson↔mauve at 55.0° —
but they sit only 18.9–26.8° from some of the UI's functional pigments: crimson 18.9° from
the verdict clay, jade 22.7° from the ok-green, ultramarine 26.8° from the ocean accent. Hue
alone would not keep those apart at 11px.

So the law does the work the numbers cannot: brand pigment never occupies a functional slot,
never appears within 24px of a status or accent mark, and appears on surfaces where no
verdict is being asked of the person. Lightness and chroma do the rest — crimson is darker
and far more chromatic than any verdict in the app.

---

## 9. Motion on brand surfaces

Brand motion inherits the owner's motion sheet (`src/renderer/src/styles.css`, timed by
`src/renderer/src/motion/timing.ts`) without editing it:

- Transitions **120–320ms**, then they stop. A brand mark never loops unless the app
  genuinely reports work in flight.
- `transform`, `opacity`, and — for drawn marks only — `stroke-dashoffset`. Never width,
  height, margin or padding, and never `color`: a hue is not animated, it is decided.
- **One axis per element.** One property family, one direction.
- **Co-prime periods.** A brand one-shot lives inside the transition band, so it has no
  period to beat against the boot ring's 2.1s. If a brand surface ever needs a loop, its
  period comes from the sheet ledger: 1.05 · 1.19 · 1.35 · 1.6 · 1.9 · 2.1 · 2.4 · 2.6 · 2.7.
- **Reduced motion is handled at the root**, keyed to `html[data-motion-mode='reduced']` —
  never `@media (prefers-reduced-motion)`, which the app's own timing authority forbids
  (`motion/timing.test.ts`). A brand mark under reduced motion parks **visible**: opacity 1,
  no displacement. A mark that parks at zero tells the opposite of the truth.

---

## 10. Lockups

One type family — the brand serif (`Pulsidian Serif`, `Pulsidian Serif Display`) — and one
accent, the crimson stop. The marks are set, never printed:
`src/renderer/src/app/components/os/shell/os-brand.tsx` renders live type and drawn
geometry (`SelfImpulseWordmark`, `SelfImpulseMark`) so one asset serves all six themes.

1. **Wordmark** — `SelfImpulse` closed by the crimson full stop (`SelfImpulseWordmark`). The stop
   is mandatory whenever the wordmark stands alone on a brand surface; it *is* the identity,
   not an underline.
2. **Horizontal lockup** — the sigil, a 0.42 em gap, then the wordmark
   (composed from `SelfImpulseMark` + `SelfImpulseWordmark`). Loaders, splashes, page
   headers, document covers.
3. **Stacked lockup** — the sigil over the wordmark on one shared centre axis (the same
   two exports, stacked). Square formats: the app icon above 32px, posters, avatars.
4. **Sigil alone** — the impulse arc (`SelfImpulseMark`). Below roughly 28px the
   word's letterforms collapse, so the arc takes the space. It is a different shape from the
   stop and never replaces it.
5. **One-colour lockup** — everything in ground or ink, stop included. A print concept,
   not an exported component: for engraving, embossing, etched metal, one-plate print.

Minimum size: the stop must stay a visible dot. Below `height={15}` use the sigil. The stop
never takes another hue, never animates its hue, and never appears beside a second stop.

---

## 11. Token registration

`src/renderer/src/styles/token-sets/brand/tokens.css` declares `:root { --brand-* }`
**only** — no selectors, no component rules, no `--c-*` override, no theme. Until a surface
imports it, every consuming brand mark asks for a token with a `currentColor` fallback:

```css
color: var(--brand-crimson, currentColor)   /* unwired: honest neutral ink */
                                            /* wired:   the brand speaks   */
```

The name contract:

```
--brand-crimson   --brand-jade   --brand-ultramarine   --brand-mauve
--brand-ground    --brand-ground-deep    --brand-ground-raised
--brand-ink       --brand-ink-2          --brand-ink-muted
```

No brand hex is ever typed into `lib/themes.ts`, `styles.css`, or a component's style. If a
value is not in `token-sets/brand/tokens.css`, it is not in the palette. The ledger's
name/hex/token/role triples live in §1 of this sheet and in that file; no test pins them
against each other yet.

---

## 12. Assets

`resources/brand/ICON_SPEC.md` carries the palette mapping for the app icon, the tray glyph
and the notification mark: the Resonant Impulse drawn on the obsidian ground, bone ink,
crimson reserved for the aperture node at ≥48px, and no hue at all at 16–32px. Derived
files come from `scripts/icon/generate-icon.mjs` (`npm run brand`) and are regenerated,
never hand-edited. The Kupalo Wheel and Tangential generators are archived (ICON_SPEC §7);
their assets stay in the tree.

---

## 13. Sources

Restraint-as-luxury, signature-colour ownership, brand-colour-versus-UI-colour separation,
cool-versus-warm red, and the dominance-ratio baseline this law is written against:

- Luxury Brand Identity Design: The Visual Codes — https://www.sukaradesign.com/luxury-brand-identity-design/
- The Luxury Brand Identity System Guide — https://www.mariya.design/luxury-brand-guide
- How to Stay on Brand Without Messing Up Your UI (Buildo) — https://www.buildo.com/blog-posts/how-to-stay-on-brand-without-messing-up-your-ui
- Red in UI Design: Guidelines, Limits, and Smart UX Decisions — https://medium.com/design-bootcamp/red-in-ui-design-guidelines-limits-and-smart-ux-decisions-0dd94cf2667d
- Color Theory for Brand Design: The Complete 2026 Guide — https://www.digitalpolo.com/color-theory-for-brand-design/
- Brand Guidelines Color Palette: How to Build One — https://whatifdesign.co/feeds/blog/brand-guidelines-color-palette
- Using Color to Enhance Your Design (Nielsen Norman Group, 60-30-10 baseline) — https://www.nngroup.com/articles/color-enhance-design/
- Tiffany Blue. Hermès Orange. Cartier Red. — https://fromafriend.substack.com/p/tiffany-blue-hermes-orange-cartier
- The Iconic Colors of Luxury Brands — https://legitapp.com/blog/the-iconic-colors-of-luxury-brands-and-the-stories-behind
- Shades of red (cool reds carry blue/violet undertone) — https://en.wikipedia.org/wiki/Shades_of_red
- 25 Shades of Red in Design — https://www.figma.com/resource-library/shades-of-red/
- Fire Engine Red: hex, RGB, HSL and warmth — https://moda.app/resources/colors/fire-engine-red
