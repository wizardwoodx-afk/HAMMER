/**
 * Assembly-time integration for reviewed behavioural principles.
 *
 * Progressive disclosure is enforced here: the registry is read read-only,
 * only approved principles that match the turn are selected (at most
 * PRINCIPLE_HINT_MAX_ITEMS), and the rendered block is capped at
 * PRINCIPLE_HINT_MAX_CHARS. The full registry never enters a prompt.
 *
 * Fail-open by contract: a missing file, a corrupt or incompatible registry,
 * bad input or an unreadable profile root all yield '' - never a throw, and
 * nothing from the registry is ever logged.
 */
import { readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { ArtifactRegistry } from './store'
import { renderPrincipleContext, selectPrinciples } from './selection'
import { PrincipleRecordSchema } from './types'
import type { PrincipleRecord } from './types'

/** Where the reviewed-principle registry lives under the profile data root. */
export const PRINCIPLES_REGISTRY_SEGMENTS = ['evidence', 'principles.json'] as const

/** The most principles a single prompt may ever carry. */
export const PRINCIPLE_HINT_MAX_ITEMS = 3

/** The character budget of the rendered principle lines. */
export const PRINCIPLE_HINT_MAX_CHARS = 600

export interface PrincipleHintInput {
  mode: 'personal' | 'work'
  /** Capability family from the mode router, when this turn has one. */
  capabilityFamily?: string
  /** Profile data root. Callers resolve it lazily (`getPaths().root`). */
  root: string
}

/** The same document shape ArtifactRegistry persists (version 1, item array). */
const documentSchema = z.object({ version: z.literal(1), items: z.array(PrincipleRecordSchema) })

function registryFile(root: string): string {
  return join(root, ...PRINCIPLES_REGISTRY_SEGMENTS)
}

function validInput(input: PrincipleHintInput): boolean {
  return (
    !!input &&
    typeof input.root === 'string' &&
    input.root.length > 0 &&
    (input.mode === 'personal' || input.mode === 'work')
  )
}

function renderHint(principles: PrincipleRecord[], input: PrincipleHintInput): string {
  const selected = selectPrinciples(principles, {
    mode: input.mode,
    ...(input.capabilityFamily ? { capabilityFamily: input.capabilityFamily } : {}),
    maxItems: PRINCIPLE_HINT_MAX_ITEMS
  })
  return renderPrincipleContext(selected, PRINCIPLE_HINT_MAX_CHARS)
}

/**
 * The approved-principle hint for one turn, or '' when there is nothing to say.
 * Reads through ArtifactRegistry, so the file is only ever read: a corrupt
 * registry is quarantined by the registry itself, never overwritten.
 */
export async function loadPrincipleHint(input: PrincipleHintInput): Promise<string> {
  try {
    if (!validInput(input)) return ''
    const registry = new ArtifactRegistry<PrincipleRecord>(registryFile(input.root), PrincipleRecordSchema)
    return renderHint(await registry.list(), input)
  } catch {
    return ''
  }
}

/**
 * Synchronous twin of {@link loadPrincipleHint} for prompt builders that are
 * synchronous by contract (the Captain prompt). Same selection, same caps,
 * same quarantine posture as the registry; every failure yields ''.
 */
export function loadPrincipleHintSync(input: PrincipleHintInput): string {
  try {
    if (!validInput(input)) return ''
    const file = registryFile(input.root)
    let raw: string
    try {
      raw = readFileSync(file, 'utf8')
    } catch {
      return ''
    }
    let principles: PrincipleRecord[]
    try {
      principles = documentSchema.parse(JSON.parse(raw)).items
    } catch {
      // Corrupt or incompatible registry: keep the bytes under a quarantine
      // name, exactly like ArtifactRegistry.list, and contribute nothing.
      try {
        renameSync(file, `${file}.corrupt-${Date.now()}`)
      } catch {
        // Another reader may have quarantined it first; the bytes are safe.
      }
      return ''
    }
    return renderHint(principles, input)
  } catch {
    return ''
  }
}

/** The labelled prompt section for a hint, or '' when the hint is empty. */
export function renderPrincipleSection(hint: string): string {
  const text = typeof hint === 'string' ? hint.trim() : ''
  return text ? `Principles:\n${text}` : ''
}
