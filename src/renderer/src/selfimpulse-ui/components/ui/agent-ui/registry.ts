import type { ReactNode } from 'react'

/**
 * SelfImpulse — the agent-action registry.
 *
 * The module-level store behind the Agent-UI layer: renderers are
 * registered once per tool name (usually at module scope next to the
 * feature that owns the tool) and every `<AgentUiRenderer>` in the
 * transcript resolves against the same store. The store is intentionally
 * dependency-free — a `Map`, an incrementing id, and a listener set —
 * so it can live outside React and still drive React through
 * `useSyncExternalStore` (tearing-safe, no global state manager).
 *
 * Design ancestor: CopilotKit's `useCopilotAction` render-prop pattern,
 * where a hook registers a tool name plus a `render` function and the
 * chat then renders live components for that tool's calls. Here the
 * registration is a plain function (no hook lifecycle required) with an
 * id return so callers can also register from effects and clean up
 * with `undefineAgentAction`.
 */

/** Lifecycle of a tool call, shared across the Agent-UI layer. */
export type AgentActionStatus = 'running' | 'succeeded' | 'failed'

/**
 * The renderer contract: receives the call's arguments, its lifecycle
 * status and (once terminal) its result payload.
 */
export type AgentActionRenderer<TArgs = unknown> = (
  args: TArgs,
  status: AgentActionStatus,
  result: unknown
) => ReactNode

/** What a caller hands to `defineAgentAction`. */
export interface AgentActionDefinition<TArgs = unknown> {
  /** Tool name the renderer matches — e.g. `'fs.search'`. */
  tool: string
  /** Human title for the action (labels, a11y contexts, tooling). */
  title: string
  /** Renders the live component for a matching tool call. */
  render: AgentActionRenderer<TArgs>
}

/** What the registry stores per tool, including its registration id. */
export interface AgentActionEntry<TArgs = unknown> {
  /** Unique registration id (the value `defineAgentAction` returned). */
  id: string
  /** Tool name this entry matches. */
  tool: string
  /** Human title for the action. */
  title: string
  /** Renders the live component for a matching tool call. */
  render: AgentActionRenderer<TArgs>
}

/**
 * The `any`-args entry used for heterogeneous collections (the store
 * itself, provider arrays). A render declared for concrete args is not
 * assignable to `AgentActionRenderer<unknown>` (contravariance), so the
 * store is typed at the only level where every entry legitimately
 * coexists.
 */
export type AnyAgentActionEntry = AgentActionEntry<any>
export type AnyAgentActionDefinition = AgentActionDefinition<any>

/** Registration id counter — ids are unique for the module lifetime. */
let counter = 0

/** Live registrations, keyed by tool name (last registration wins). */
const registrations = new Map<string, AnyAgentActionEntry>()

/** id → tool, so `undefineAgentAction` can resolve stale ids. */
const ids = new Map<string, string>()

/** Immutable snapshot published to subscribers on every mutation. */
let snapshot: ReadonlyMap<string, AnyAgentActionEntry> = new Map()

/** Change listeners — `useSyncExternalStore` and manual subscribers. */
const listeners = new Set<() => void>()

/** Rebuilds the snapshot and notifies every listener. */
function publish(): void {
  snapshot = new Map(registrations)
  for (const listener of listeners) listener()
}

/**
 * Registers a renderer for a tool call family. Re-registering the same
 * tool name replaces the previous entry (the newest renderer wins),
 * mirroring how CopilotKit actions replace by name.
 *
 * @returns the registration id — pass it to `undefineAgentAction` to
 *   tear the renderer down (effect-scoped registrations).
 */
export function defineAgentAction<TArgs>(definition: AgentActionDefinition<TArgs>): string {
  if (typeof definition.tool !== 'string' || definition.tool.length === 0) {
    throw new Error('defineAgentAction: "tool" must be a non-empty string.')
  }
  if (typeof definition.render !== 'function') {
    throw new Error('defineAgentAction: "render" must be a function.')
  }
  const id = `si-agent-action-${++counter}`
  const entry: AgentActionEntry<TArgs> = {
    id,
    tool: definition.tool,
    title: definition.title,
    render: definition.render
  }
  registrations.set(entry.tool, entry as AnyAgentActionEntry)
  ids.set(id, entry.tool)
  publish()
  return id
}

/**
 * Removes a registration by id. A stale id (already replaced by a newer
 * registration of the same tool) is a no-op — replacement entries are
 * never evicted by the id that lost the race.
 */
export function undefineAgentAction(id: string): void {
  const tool = ids.get(id)
  if (tool === undefined) return
  ids.delete(id)
  const current = registrations.get(tool)
  if (current !== undefined && current.id === id) registrations.delete(tool)
  publish()
}

/** The current registry snapshot — a fresh identity per mutation. */
export function getAgentActions(): ReadonlyMap<string, AnyAgentActionEntry> {
  return snapshot
}

/** Single-entry lookup by tool name. */
export function getAgentAction(tool: string): AnyAgentActionEntry | undefined {
  return snapshot.get(tool)
}

/**
 * Subscribes to registry mutations. The listener receives no payload —
 * read the fresh state through `getAgentActions()`. Returns the
 * unsubscribe function (the exact shape `useSyncExternalStore` wants).
 */
export function subscribeAgentActions(listener: () => void): () => void {
  listeners.add(listener)
  return (): void => {
    listeners.delete(listener)
  }
}

/** Empties the registry — test hygiene and embedding resets. */
export function clearAgentActions(): void {
  registrations.clear()
  ids.clear()
  publish()
}
