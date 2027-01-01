/**
 * Tool pins — the person's own per-mind tool lock.
 *
 * Round 20 wires the seam ModeController always had (`toolAllowlist` on each
 * vault handle, initialized empty and never populated): each mind now carries
 * a real pin list, seeded from its vault's encrypted KV and consulted at
 * execution time by the mode gate (src/main/agent/tools/modeGate.ts).
 *
 * The law:
 *   - a pin the person set always wins (allow or block, by tool name);
 *   - otherwise the mind's default blocks apply — Home refuses shell and
 *     delete tools outright, Work refuses nothing by default (its House
 *     Rules still make dangerous calls stop and ask);
 *   - defaults are a floor the belt already respects (the Home belt never
 *     assembles shell tools), so this is a second fence, not a behaviour
 *     change: if a future belt hands Home a shell tool by mistake, the pin
 *     still refuses it at execution.
 *
 * State lives in a module cache seeded by ModeController from each vault's
 * `tool_allowlist_v1` KV entry, so the execution-time check stays a pure,
 * synchronous lookup — no store access, no Electron, testable in isolation.
 */
import type { VaultMode } from '@shared/osContracts'
import type { VaultStore } from './vaultStore'

export const TOOL_PIN_KV_KEY = 'tool_allowlist_v1'

/** Tools a mind refuses before the person has pinned anything. */
export const DEFAULT_BLOCKED_TOOLS: Record<VaultMode, readonly string[]> = {
  personal: [
    'run_command',
    'run_checks',
    'studio_commands',
    'studio_run',
    'rook_gui_actuate',
    'cowork_kinetic_actuate',
    'delete_path'
  ],
  work: []
}

const pinsByVault: Record<VaultMode, Map<string, boolean>> = {
  personal: new Map(),
  work: new Map()
}

/** Load one vault's saved pins into the cache. Called by ModeController. */
export function seedToolPinsFromStore(vault: VaultMode, store: VaultStore | null | undefined): void {
  const map = pinsByVault[vault]
  map.clear()
  if (!store) return
  try {
    const saved = store.getKv<Record<string, boolean>>(TOOL_PIN_KV_KEY)
    if (saved && typeof saved === 'object') {
      for (const [tool, allowed] of Object.entries(saved)) {
        if (typeof allowed === 'boolean' && tool.trim()) map.set(tool, allowed)
      }
    }
  } catch {
    /* a torn KV entry must not brick boot; defaults still protect the mind */
  }
}

/** Write the cache back to the vault's encrypted KV. */
export function persistToolPins(store: VaultStore, vault: VaultMode): void {
  store.setKv(TOOL_PIN_KV_KEY, Object.fromEntries(pinsByVault[vault]))
}

/** The person's saved pins for a mind, as a plain record. */
export function toolPinsFor(vault: VaultMode): Record<string, boolean> {
  return Object.fromEntries(pinsByVault[vault])
}

/** Set or clear one pin in memory. Persisting is the caller's job. */
export function setToolPinMemory(vault: VaultMode, tool: string, allowed: boolean | null): void {
  if (allowed === null) pinsByVault[vault].delete(tool)
  else pinsByVault[vault].set(tool, allowed)
}

export interface VaultToolDecision {
  allowed: boolean
  /** Plain words for the refusal, written for the person reading the result. */
  reason: string
}

/**
 * May this mind use this tool? A saved pin wins; then the mind's defaults;
 * then allow. 'personal' is Home, 'work' is Work — the engine ids and the
 * vault ids are the same two strings by design.
 */
export function decideVaultTool(vault: VaultMode, tool: string): VaultToolDecision {
  const pinned = pinsByVault[vault].get(tool)
  if (pinned === false) {
    return { allowed: false, reason: `You pinned ${tool} off in this mind.` }
  }
  if (pinned === true) {
    return { allowed: true, reason: `You pinned ${tool} on in this mind.` }
  }
  if (DEFAULT_BLOCKED_TOOLS[vault].includes(tool)) {
    return {
      allowed: false,
      reason: `This mind never runs ${tool}. It is off by default and was not pinned on.`
    }
  }
  return { allowed: true, reason: 'No pin against it.' }
}

/** Every tool this mind currently refuses: defaults, minus pins that allow, plus pins that block. */
export function blockedToolsFor(vault: VaultMode): string[] {
  const blocked = new Set<string>(DEFAULT_BLOCKED_TOOLS[vault])
  for (const [tool, allowed] of pinsByVault[vault]) {
    if (allowed) blocked.delete(tool)
    else blocked.add(tool)
  }
  return [...blocked].sort()
}
