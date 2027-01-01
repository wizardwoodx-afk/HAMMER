# Atelier — round seventeen

The beast layer, kept in one folder so anything loud can be found, tuned,
or removed in one place.

| File | Owns |
| --- | --- |
| `depth.css` | The 3D material law: four-light shadows, bevels, floor light pools, panel/card/key thickness |
| `motion.css` | The choreography law: page arrivals, cascades, staggered reveals, press physics, reduced-motion stillness |
| `components.css` | Component surfaces: tilt glare, magnetic lean, hero orbit, hero word, presence pills, person tiles, quick dock, mini bars, progress orbit |
| `atelier.css` | Load order for the three sheets above (imported once by the shell) |
| `motion.tsx` | `AtelierReveal`, `TiltSurface`, `Magnetic`, `HeroOrbit` |
| `data-viz.tsx` | `MiniBars`, `ProgressOrbit` — real numbers only, always with a spoken summary |
| `quick-dock.tsx` | `QuickDock` — New chat / Agents / Desk / Live, wired to the real store |

Rules the folder keeps:

- Motion animates `transform` and `opacity` only. Shadows do not animate;
  opacity cross-fades between resting and raised shadows instead.
- Reduced motion (app setting or OS) stills every animation here.
- No component invents data. Charts render the series the caller already has.
- Global classes (`panel-surface`, `si-panel`, …) are thickened in
  `depth.css`, never forked — modules keep speaking their old vocabulary.
