# SELFIMPULSE — App Icon & Brand Mark Specification

> **Current mark: THE IMPULSE MARK** (2026-12-28). A machined matte-obsidian continuous superellipse tile (`n = 5`) bearing a precision 3×3 agent matrix connected by a diagonal brass-ivory conduit from the anchor core to a single brushed-brass active impulse beacon (`#E7B34B`).
> Zero purple/blue gradients, zero generic lamp/robot/sparkle clichés. Generated strictly by code via `npm run brand`.

| Tier / Output | Source SVG | What is drawn |
|---|---|---|
| ≥ 48px (`icon.png`, `icon.ico`) | `resources/brand/impulse/impulse-master.svg` | Machined obsidian tile (`#1E2024 → #090A0C`), hairline optical rim, recessed slate 3×3 wells, ivory anchor/core nodes, diagonal conduit, brushed-brass active beacon with soft radial sheen. |
| 16–32px (`icon.ico`) | `resources/brand/impulse/impulse-small.svg` | High-contrast simplified 3×3 matrix + diagonal bar + solid amber dot (zero tiny shadows or dirt pixels). |
| System tray (`tray.png`, 32px) | `resources/brand/impulse/impulse-tray.svg` | Monochrome white silhouette on transparency, no plate. |

## Generators
- `scripts/icon/draw-impulse-master.mjs` — writes `impulse-master.svg`, `impulse-small.svg`, and `impulse-tray.svg`.
- `scripts/icon/generate-icon.mjs` — rasterizes via headless Chromium/Edge into `resources/icon.png` (1024×1024), multi-size `resources/icon.ico` (`16, 24, 32, 48, 64, 128, 256`), and `resources/tray.png` (32×32).

```powershell
# Regenerate all shipped icon assets (using installed Edge)
$env:CHROMIUM="C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
node scripts/icon/draw-impulse-master.mjs
node scripts/icon/generate-icon.mjs
```

*(Earlier archived generators — `lamp`, `Resonant Impulse`, `Kupalo Wheel`, `Tangential` — remain in history/tree unused; only `impulse-*` drives shipped assets.)*
