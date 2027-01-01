# Agent faces

Agent avatars are generated, not uploaded. Every face is a small stored spec
written as one string — `body.coat.eyes.mouth.ears.wear.colour` — and drawn as
SVG from that spec alone. A leading `~` means the face follows the agent's name
(rename the agent and it changes with it); without the mark it was picked by
hand and stays.

## Where it lives

| File | Role |
|---|---|
| `src/renderer/src/app/components/os/modules/agents/faces/spec.ts` | Face vocabulary (`BODIES`, `COATS`, `EYES`, `MOUTHS`, `EARS`, `WEARS`, `DYES`, `HATS`), read/write, `faceForName` |
| `faces/draw.ts` | Pure SVG renderer (`drawFace`, full and short cuts) |
| `faces/cast.ts` | The built-in cast: 13 rooms of ready faces, all distinct |
| `faces/rooms/cast-room-*.ts` | The five round-five rooms: `studio`, `garden`, `harbor`, `kitchen`, `cosmos` |
| `faces/face-store.ts` | One zustand store recording which stored face each agent wears |
| `faces/face-picker.tsx` | Picker UI: let the name grow a face, take a ready one, or change one part at a time |
| `session/agent-face.tsx` | Renders an agent's face in session surfaces |
| `agents/agent-avatar.tsx` | Agent avatar wrapper used by the agents module |

## Cast rooms

The built-in cast is grouped into rooms by mood. The base rooms are `desk`,
`plush`, `inflated`, `fleece`, `animals`, `knit`, `kiln` and `night`; the five
ready-made rooms added in UI round five are:

| Room | Label | Note |
|---|---|---|
| `studio` | Studio | Paint on their hands, colour in their eyes |
| `garden` | Garden | Things that grow, crawl and bloom |
| `harbor` | Harbor | Salt air, lamp light and the turn of the tide |
| `kitchen` | Kitchen | Flour on the counter, something sweet in the oven |
| `cosmos` | Cosmos | Worlds, wanderers and watchers of the night sky |

Each round-five room contributes 24 faces (120 new faces in total).
`cast.test.ts` holds that no two cast faces share body, coat, eyes, ears and
wear, that every face draws at both cuts without `NaN`/`undefined`, and that
hand-picked faces round-trip through `writeFace`/`readFace`.

## Rules

- A hat takes the ears off; changing ears on a hat clears the hat (`withPart`).
- Colours are the named `DYES` in `spec.ts`; the `hue` value is what the app
  tints an agent's room with.
- Picker groups use roving arrow-key focus; a swatch is chosen with Enter or
  Space.
