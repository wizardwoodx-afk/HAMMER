# Dynamic Island — the complete system

The Apple Dynamic Island, faithfully rebuilt for the web as a
first-class SelfImpulse component group: the five presentation states
at the published iPhone point geometry, the ActivityKit lifecycle,
thirty-two activity kinds, deterministic simulators that make every
activity run live, and the companion surfaces (lock screen, mini,
timeline, telemetry, shortcuts, docs).

## Architecture

```
src/components/island/
  types.ts               the complete vocabulary (kinds, payloads, states)
  geometry.ts            Apple point specs + layout engine
  engine.ts              the ActivityKit lifecycle (start/update/end)
  store.ts               the zustand presentation state machine
  gestures.ts            tap / long-press / swipe / drag + rubber-band
  morph.ts               springs + device-authentic color tokens
  parts.tsx              the chrome vocabulary (labels, rings, bars…)
  IslandProvider.tsx     the surface context
  Island.tsx             the shell — the five-state choreography
  IslandDevice.tsx       the phone frame demo surface
  IslandStatusBar.tsx    the status furniture
  IslandLockScreen.tsx   the lock-screen banner surface
  IslandMini.tsx         the embedded compact-only island
  IslandTimeline.tsx     the activity history audit
  IslandShortcuts.tsx    the keyboard layer + cheat sheet
  IslandDocs.tsx         the living documentation page
  IslandPlayground.tsx   the full interactive demo
  presets.ts             reference payloads for all 32 kinds
  validators.ts          payload boundary guards
  notifications.ts       the transient banner queue
  persistence.ts         settings storage adapters
  telemetry.ts           the analytics event stream
  theme.ts               the theme accent bridge
  hooks.ts               useIslandActivity + clock + stack + commands
  use-persistence.ts     the persistence hook
  activities/            32 renderers + the registry
  simulators/            the live-driving state machines
```

## The five states (Apple's published geometry)

| State | Size (points) | Radius | Shows |
| --- | --- | --- | --- |
| idle | 125 × 37 | 18.5 | the sensor silhouette at rest |
| minimal | pill + 37pt bubble | 18.5 | one glyph datum beside the pill |
| compact | 201 × 37 | 18.5 | leading icon pair \|\| trailing label pair |
| expanded | 371 × 132 | 44 | the long-press card |
| maximal | full width − 32 | 28 | the lock-screen banner |

The island never cuts between shapes: every transition is one
spring where width leads height (the pill stretches before it grows
tall) and the radius eases on a square-root curve — the details that
make the island read as liquid.

## The activity catalog

**Apple-authentic (27):** call · audio · timer · stopwatch · maps ·
sports · flight · delivery · ride · charging · faceid · airdrop ·
applepay · privacy · recording · voice-memo · hotspot · airpods ·
focus · silent · flashlight · findmy · shareplay · weather ·
translate · wallet-key

**SelfImpulse enterprise (6):** order · agent-run · build · sync ·
print · burn

Every kind ships a `glyph` + `compact` + `expanded` renderer (most
also `minimal`), an accent table, a reference preset, and a payload
validator. Interactive controls (mute, keypad, +1 min, pause, scrub,
seek, volume) update their activity live through the ordinary
engine path.

## Simulators — the island that actually runs

Every time-based kind has a deterministic simulator
(`simulators/core.ts`): timers count down and complete, calls tick,
deliveries walk their stages, flights cross their routes, agents
land steps, builds pass. `useIslandSimulator({ intervalMs: 1000 })`
drives the whole stack on a heartbeat; completions auto-end their
activities.

## Usage

```tsx
import {
  IslandProvider, Island, useIslandActivity, useIslandSimulator
} from '@selfimpulse/ui/island'

function Screen(): React.ReactElement {
  useIslandSimulator({ intervalMs: 1000 })
  const call = useIslandActivity(
    { id: 'call-1', kind: 'call' },
    { caller: 'Maya Chen', service: 'FaceTime Audio', status: 'active',
      elapsedSeconds: 0, muted: false, video: false }
  )
  return <button onClick={(): void => call.update({ ...call.payload, muted: true })}>Mute</button>
}

export function App(): React.ReactElement {
  return (
    <IslandProvider>
      <Screen />
      <Island scale={2} />
    </IslandProvider>
  )
}
```

## Surfaces

- **`<Island />`** — the full five-state island (the shell).
- **`<IslandDevice />`** — the iPhone frame demo (wallpaper, apps, dock).
- **`<IslandLockScreen />`** — the lock-screen banner list (maximal cards).
- **`<IslandMini />`** — the embedded compact-only pill for dashboards.
- **`<IslandTimeline />`** — the activity history audit.
- **`<IslandDocs />`** — the living documentation page.
- **`<IslandPlayground />`** — the full demo: launch panel + phone + inspector.

## Engine contract (ActivityKit)

| Call | Behavior |
| --- | --- |
| `startActivity(descriptor, payload)` | register; same group replaces; same id refreshes |
| `updateActivity(id, payload)` | content update, bumps revision |
| `updateActivityState(id, payload)` | state transition (emits `state`) |
| `endActivity(id, disposition?)` | end; dismissed ids refuse restart |
| `expand / collapse / maximize` | the presentation machine |
| `cycleSelection(±1)` | swipe parity for the keyboard |

Priority scheduling: critical (400) > urgent (300) > normal (200) >
low (100) > ambient (50); relevance and recency break ties. The
8-hour ceiling and staleness windows match ActivityKit.

## Validation

Every payload is guarded at the boundary (`validators.ts`): malformed
payloads fail closed with field-level messages; the reference
presets double as the validator test corpus.

## Testing

485 tests across 20 files: the engine lifecycle, the geometry spec,
the gesture thresholds, the morph curves, every renderer in both
frames, every simulator's math, the notification queue, persistence,
telemetry, the a11y contract (keyboard parity, ARIA, live regions),
and end-to-end integration flows.
