# SelfImpulse OS — UI Contract (binding for shell + screens tasks)

App: Next.js 16 App Router, Tailwind v4 (dark theme default), shadcn kit at
`@/components/ui/*` (button card badge input textarea table tabs dialog sheet
select switch tooltip skeleton scroll-area separator avatar progress dropdown
command popover). Fonts already loaded in layout: `--font-golos` (sans),
`--font-fraunces` (serif display), `--font-jetbrains` (mono). lucide-react
icons. React Query IS available but plain fetch + useState is fine — prefer
simple hooks. Toasts: `sonner` via `@/components/ui/sonner` + `toast()`.

## Routes

```
/                     launcher (two doors + wall explainer + quick start)
/archive              existing EDAO landing moved here unchanged
/home/today /home/talk /home/journal /home/people /home/trips /home/health
/home/money /home/vault /home/reminders /home/goals /home/memory /home/activity
/desk/board /desk/chat /desk/clients /desk/projects /desk/documents /desk/sheets
/desk/code /desk/research /desk/invoices /desk/mail /desk/meetings
/desk/deadlines /desk/templates /desk/memory /desk/activity
/shared/approvals /shared/connections /shared/bridge /shared/settings
```

Each space directory gets a `layout.tsx` rendering `<SpaceShell space=…>`.

## Visual identity (must differ structurally, not just color)

HOME: calm, warm, life-shaped. Rose accent (`--space-accent` CSS var set to
oklch rose ~0.62). Generous spacing, soft rounded cards, serif display
headers (`font-[family-name:var(--font-fraunces)]`), conversational rows,
NO dense tables; timeline/journal metaphors; mood dots. Lock veil (blur +
shield notice) when share state = locked; shortcut Ctrl/Cmd+Shift+H engages.

DESK: dense, sharp, execution-shaped. Sky accent. Mono numerics
(`font-[family-name:var(--font-jetbrains)]` for all numbers), compact tables,
board columns, status chips, KPI tiles, 13px base data text.

## Shared kit — `src/components/os/kit/*` (created by the shell task; screens
import exactly these names)

- `SpacePageHeader({title, tagline?, accent?, actions?})` — serif display for
  home, mono-flat for desk via `variant:'home'|'desk'`.
- `EntityCard({title, meta?, footer?, tone?, onClick?, children?})`.
- `EntityTable({columns:{key,label,mono?,badge?}[], rows, onRow?})` — desk
  tables.
- `StatTile({label, value, sub?, tone?})`.
- `ListRow({icon?, title, subtitle?, right?, onClick?})`.
- `ApprovalCard({approval, onDecide})` — shows previewJson fields (headline,
  recipient, amountOrCount, reversible, dataDestination), approve/reject
  buttons with unlock framing for strength.
- `MemoryRow({memory, onEdit?, onPin?, onDelete?})` — summary, source badge
  (user/inferred/file/connector), sensitivity chip, expiry, pin toggle.
- `ActivityRow({entry})` — actor icon + action + objectRef + result chip.
- `SealedBadge({label?})` — small lock glyph 'sealed' badge.
- `WallBadge()` — 'wall: enforced' chip.
- `ToolTraceTimeline({events})` — tool name + status dot + latency.
- `ChatStream({messages, onSend, streaming, paused, onRedirect?})` — the chat
  surface both engines reuse: bubbles, tool trace chips inline, composer with
  mode pill (off-record toggle on home), approval pause card, wrong-space
  redirect offer chip.
- `EntitySheet({open,title,fields,onSubmit})` — drawer form for entity CRUD.
- `EmptyState({icon?,title,hint?})`, `LoadingRows({n?})` skeletons.
- `useOs(space)` hook: `get(path)`, `post(path,body)` wrappers on
  `/api/os/:space/...` with error toast; `useEntities(space, entity)` etc.
- `ShareVeil({space})` — home only; fetches share state, keyboard engage,
  full-screen lock veil.

## Data fetching rules

- Session: launcher `POST /api/os/session` per space on door click (sets
  cookie), then `router.push`. All screen fetches relative (`/api/os/home/...`).
- Never call other-port/localhost URLs. SSE via fetch streaming on
  `/api/os/:space/chat`.
- Screen states: loading skeleton -> empty state -> data; error toasts.

## Non-goals for screens: they must NOT import `src/os/**` server modules
(client components only talk HTTP). Server components may import
`@/main/os/kernel/space` for profile metadata only.
