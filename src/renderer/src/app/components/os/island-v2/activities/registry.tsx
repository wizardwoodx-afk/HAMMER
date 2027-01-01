/**
 * SelfImpulse — Dynamic Island renderer registry.
 *
 * The contract every activity module fulfills and the map from
 * ActivityKind → renderer. The shell never imports an activity
 * module directly — it looks the kind up here — which keeps the
 * shell small enough to hold the whole morph choreography while
 * activities stay independent files.
 *
 * A renderer is one object per activity kind with four slots:
 *
 *   glyph     — the symbol node for minimal bubbles
 *   minimal   — bubble content (glyph + one datum)   [optional]
 *   compact   — the pill's leading/trailing pair
 *   expanded  — the long-press card
 *
 * Authors write typed slots against their payload (e.g. `CallPayload`)
 * and pass them to `defineRenderer`, which adapts each into the
 * untyped slot shape the registry stores. Renderers never touch the
 * store — interactive controls call `actions.update / end / pulse`
 * and the engine does the rest.
 */

import type {
  ActivityKind,
  ActivityPayload,
  ActivityRecord,
  IslandHaptic
} from '../types'

/* ---------------------------------------------------------- untyped --- */

/** Commands an activity's interactive controls may invoke. */
export interface RendererActions {
  /** Replace the payload (engine update, bumps revision). */
  update: (payload: unknown) => void
  /** End this activity. */
  end: () => void
  /** Fire a visual haptic pulse. */
  pulse: (kind: IslandHaptic) => void
}

/** What the shell passes into any slot, payload still opaque. */
export interface RendererSlotProps {
  /** Current payload of the activity. */
  payload: unknown
  /** The full record (priority, staleness, timings). */
  record: ActivityRecord
  /** Commands for interactive controls. */
  actions: RendererActions
  /** Reduced motion is on — skip decorative animation. */
  reduced: boolean
}

/** The untyped slot shapes the registry stores. */
export interface UntypedRenderer {
  readonly kind: ActivityKind
  readonly title: string
  readonly Glyph: React.ComponentType<{ payload: unknown }>
  readonly Minimal?: React.ComponentType<RendererSlotProps>
  readonly Compact: React.ComponentType<RendererSlotProps>
  readonly Expanded: React.ComponentType<RendererSlotProps>
  readonly accent?: (payload: unknown) => string
}

/* ------------------------------------------------------------ typed --- */

export interface TypedSlotProps<P extends ActivityKind> {
  payload: ActivityPayload<P>
  record: ActivityRecord<ActivityPayload<P>>
  actions: RendererActions
  reduced: boolean
}

/** A renderer authored against a concrete payload. */
export interface TypedRenderer<P extends ActivityKind> {
  readonly title: string
  readonly Glyph: React.ComponentType<{ payload: ActivityPayload<P> }>
  readonly Minimal?: React.ComponentType<TypedSlotProps<P>>
  readonly Compact: React.ComponentType<TypedSlotProps<P>>
  readonly Expanded: React.ComponentType<TypedSlotProps<P>>
  readonly accent?: (payload: ActivityPayload<P>) => string
}

/* ------------------------------------------------------- definition --- */

/**
 * Author a renderer against a concrete payload; returns the untyped
 * renderer the registry stores. This is the *only* sanctioned cast in
 * the island system: it happens once, here, behind a wrapper that
 * forwards real props.
 */
export function defineRenderer<P extends ActivityKind>(
  kind: P,
  definition: TypedRenderer<P>
): UntypedRenderer {
  const adaptSlot = (
    Slot: React.ComponentType<TypedSlotProps<P>> | undefined
  ): React.ComponentType<RendererSlotProps> | undefined => {
    if (Slot === undefined) return undefined
    const Adapter = (props: RendererSlotProps): React.ReactElement => (
      <Slot
        payload={props.payload as ActivityPayload<P>}
        record={props.record as unknown as ActivityRecord<ActivityPayload<P>>}
        actions={props.actions}
        reduced={props.reduced}
      />
    )
    Adapter.displayName = `Island(${kind})`
    return Adapter
  }

  const TypedGlyph = definition.Glyph
  const GlyphAdapter = (props: { payload: unknown }): React.ReactElement => (
    <TypedGlyph payload={props.payload as ActivityPayload<P>} />
  )
  GlyphAdapter.displayName = `IslandGlyph(${kind})`

  return {
    kind,
    title: definition.title,
    Glyph: GlyphAdapter,
    Minimal: adaptSlot(definition.Minimal),
    Compact: adaptSlot(definition.Compact) ?? (() => null),
    Expanded: adaptSlot(definition.Expanded) ?? (() => null),
    accent:
      definition.accent !== undefined
        ? (payload: unknown): string => (definition.accent as (p: ActivityPayload<P>) => string)(payload as ActivityPayload<P>)
        : undefined
  }
}

/* ---------------------------------------------------------- registry -- */

const registry = new Map<ActivityKind, UntypedRenderer>()

/** Register a renderer for a kind. Last registration wins. */
export function registerActivityRenderer(renderer: UntypedRenderer): void {
  registry.set(renderer.kind, renderer)
}

/** Look up the renderer for a kind. Always defined for shipped kinds. */
export function getRenderer(kind: ActivityKind): UntypedRenderer | undefined {
  return registry.get(kind)
}

/** All registered kinds (playground + docs iterate). */
export function registeredKinds(): ActivityKind[] {
  return [...registry.keys()]
}

/** Whether a kind has a renderer yet. */
export function isRegistered(kind: ActivityKind): boolean {
  return registry.has(kind)
}
