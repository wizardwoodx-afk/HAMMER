export interface NativeCatalogDefinition {
  id: string
  name: string
  description: string
  version: string
  design: string
  sample?: {
    eyebrow: string
    heading: string
    caption: string
    accent: string
    items: string[]
  }
}

/**
 * Small reviewed entries shipped with SelfImpulse. They are data, not plugins:
 * no install scripts, provider hooks, tools, or network callbacks are present.
 */
export const NATIVE_CATALOG: NativeCatalogDefinition[] = [
  {
    id: 'moonlight-product',
    name: 'Moonlight Product',
    description: 'A focused product surface for agent workflows, with clear hierarchy and accessible states.',
    version: '1.0.0',
    design: `# Moonlight Product

## Intent
Use a quiet dark surface for focused agent work. Let content and action state carry the hierarchy; do not add decorative noise.

## Tokens
- Canvas: #0a0a0c; raised surface: #171719; border: #27272b.
- Primary text: #e4e4e7; secondary text: #ceced1; metadata: #c1c1c4.
- Accent: #a5a5b3. Reserve stronger color for success, warning, and error states.
- Radius: 12px for cards, 8px for controls. Use a 4/8px spacing rhythm.

## Components
- Page header: one concise title, one supporting sentence, one primary action.
- Cards: 1px borders, restrained elevation, no gratuitous gradients.
- Controls: visible keyboard focus, 44px minimum pointer target where space allows.
- Status: pair color with text or an icon; never use color alone.
- Motion: 160–220ms opacity/transform transitions; honor reduced-motion preferences.

## Accessibility and content
Keep body text at least 14px in production surfaces. Maintain WCAG AA contrast, descriptive labels, and a logical heading order. Empty states explain the next useful action.

## Agent handoff
Create semantic HTML/CSS or the requested native UI equivalent. Keep design tokens in one place and verify keyboard, responsive, loading, empty, and error states.`,
    sample: {
      eyebrow: 'SELFIMPULSE / WORKSPACE',
      heading: 'A clearer next action',
      caption: 'Focused surfaces for work that needs a human decision.',
      accent: '#a5a5b3',
      items: ['Review plan', 'Inspect evidence', 'Approve handoff']
    }
  },
  {
    id: 'editorial-signal',
    name: 'Editorial Signal',
    description: 'A measured editorial system for briefs, reports, and decision-ready narratives.',
    version: '1.0.0',
    design: `# Editorial Signal

## Intent
Make complex information feel calm and readable. Use editorial typography and generous whitespace to guide attention from the central claim to supporting evidence.

## Tokens
- Paper: #f7f5ef; ink: #24231f; muted ink: #625e55; rule: #ddd8cc.
- Accent: #8a6b45, used sparingly for links, markers, and one key action.
- Display: Georgia or a local serif; body: a local sans-serif; measure: 62–72 characters.

## Composition
Lead with a specific headline and a short deck. Use a single-column reading flow for narrative and a two-column layout only when comparison adds meaning. Pull quotes must not repeat body copy.

## Evidence
Cite the source beside the claim, distinguish observed facts from interpretation, and label dates. Tables get headers and a readable mobile fallback.

## Agent handoff
Deliver a real document or artifact with a title, summary, evidence section, and explicit next decision. Check long headings, footnotes, print layout, and reduced-motion behavior.`,
    sample: {
      eyebrow: 'FIELD NOTE / 025',
      heading: 'Make the evidence legible',
      caption: 'A decision brief with a point of view and room to verify it.',
      accent: '#8a6b45',
      items: ['The central claim', 'What we observed', 'The next decision']
    }
  },
  {
    id: 'calm-data',
    name: 'Calm Data',
    description: 'A legible dashboard language for operational metrics, comparisons, and exceptions.',
    version: '1.0.0',
    design: `# Calm Data

## Intent
Help a person understand what changed, why it matters, and where to look next. Do not turn every metric into a competing visual alarm.

## Tokens
- Canvas: #f3f5f2; surface: #ffffff; ink: #1d2823; muted: #5e6b63; grid: #d9e0da.
- Accent: #3d7067; positive: #377440; warning: #986b00; danger: #a63a2a.
- Use tabular numerals and consistent units. Keep chart colors distinguishable without relying on hue alone.

## Components
Every metric has a label, value, time range, and comparison basis. Every chart has a title, axis or legend, and a text summary. Exceptions include an owner or next action.

## Behavior
Show loading and empty states without layout jumps. Preserve filters in the URL or artifact state when appropriate. Provide a table alternative for dense charts and never animate values on initial load.

## Agent handoff
Use realistic but clearly labelled sample data when no source is supplied. Verify keyboard access, small screens, overflow, and that the summary agrees with the displayed values.`,
    sample: {
      eyebrow: 'OPERATIONS / THIS WEEK',
      heading: 'The signal behind the metric',
      caption: 'A compact view of change, context, and the exception that needs attention.',
      accent: '#3d7067',
      items: ['98.2% successful runs', '4 approvals waiting', '1 exception to review']
    }
  },
  {
    id: 'gstack',
    name: 'GStack',
    description: 'Ready-made build stack: spec → plan → implement → verify, one-click.',
    version: '1.0.0',
    design: `# GStack

## Intent
One-click production build stack. Every task leaves a verifiable chain: spec, plan, patch, tests, receipts.

## Flow
1. Spec first: objective, scope, non-goals, acceptance criteria.
2. Plan: ordered tasks with file owners and test gates.
3. Implement in thin slices; each slice runs typecheck + targeted tests before the next.
4. Verify: full typecheck, build, and the affected test files. Record results in ISSUES.md.
5. Receipt: Sphragis-signed action log + artifact list.

## Agent handoff
Design tokens never invented per task — reuse Moonlight/Calm Data. If a step fails, stop, localize, fix, re-verify. No "fix later".

## Anti-slop
No gradient text, no glow, no purple-blue aurora. One primary action per view.`
  },
  {
    id: 'ui-ux-review',
    name: 'UI/UX Review',
    description: 'Ready-made accessibility + hierarchy review with WCAG AA gates.',
    version: '1.0.0',
    design: `# UI/UX Review

## Intent
Every screen passes hierarchy, labels, keyboard, and contrast before ship.

## Checks
- Labels programmatically linked (htmlFor/id), icon buttons named, focus trapped in dialogs.
- Targets ≥44px, contrast ≥4.5:1, reduced-motion honored, 200% zoom usable.
- One primary action per view; numbers right-aligned where compared.

## Agent handoff
Run audit checklist, fix P1 before P2 before Polish. Re-run tests after each fix.`
  },
  {
    id: 'security-review',
    name: 'Security Review',
    description: 'Ready-made OWASP + IPC + supply-chain review.',
    version: '1.0.0',
    design: `# Security Review

## Intent
Treat renderer, tool output, and file input as hostile. Validate at the boundary.

## Checks
- IPC: Zod schema + main-frame assert on every privileged handler.
- Paths: realpath containment, no traversal, deny-listed roots.
- Egress: assertPublicHttpTarget on every outbound URL (allowLoopback only for local models).
- Secrets: safeStorage fail-closed, no plaintext fallback; signed skills + SBOM.
- Deps: npm audit clean for high/critical before release.

## Agent handoff
Threat-model first (STRIDE per boundary), abuse cases as tests, least privilege by default.`
  },
  {
    id: 'builder',
    name: 'Builder',
    description: 'Ready-made incremental build loop: thin slices, test each.',
    version: '1.0.0',
    design: `# Builder

## Intent
Ship small, verifiable increments. Never land a 1,000-line chunk without intermediate green.

## Loop
Spec → smallest slice → typecheck → targeted tests → next slice → full suite at the end.

## Agent handoff
Update ISSUES.md per slice. Revert any change that does not move the measured metric.`
  },
  {
    id: 'anti-ai-slop',
    name: 'Anti AI-Slop',
    description: 'Ready-made design discipline that kills generic AI look.',
    version: '1.0.0',
    design: `# Anti AI-Slop

## Banned
Gradient text, aurora gradients, purple-blue glow, glassmorphism, emoji labels,
generic hero metrics, nested cards, bounce easing, "New ✨" badges.

## Required
Token-driven color/radius/elevation, one accent, flat surfaces, editorial type,
real content over filler, 44px targets, visible focus, reduced-motion.

## Agent handoff
If it looks AI-generated in 2 seconds, it fails. Use the audit anti-pattern checks.`
  }
]
