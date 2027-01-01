import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { credentialTextKind } from './handsGuard'

/* ============================================================================
   GLASS MEMORY (round twenty-six) — governed memory you can see through.

   Every other agent platform stores memory you cannot inspect item by
   item (OpenAI's dots cannot even delete single memories). Ours is a
   governed layer on local files: each record carries its scope (which
   vault, or this chat only), its provenance, and its expiry. Reads
   sweep expired records. Forgetting is *verified*: the record is
   removed, the sidecar re-read, and absence confirmed before success
   is reported. Carrying a memory across vaults (the Bridge) redacts
   credential-shaped text first — the crossing is never silent.

   Stored in memory-governor.json in the profile root (the established
   sidecar pattern). Records are plain files: visible, editable,
   exportable by construction.
   ============================================================================ */

export type MemoryScope = 'personal' | 'work' | 'chat'

export interface GlassMemory {
  id: string
  scope: MemoryScope
  text: string
  /** Where it was learned: "Morning brief, Tue" / "You said" / "Bridge from Home". */
  provenance: string
  createdAt: string
  updatedAt: string
  /** ISO instant, or null for "kept until deleted". Expired records never read back. */
  expiresAt: string | null
  pinned: boolean
  /** Set when this record arrived via a vault Bridge carry. */
  carriedFrom?: { scope: MemoryScope; at: string }
}

export interface RememberInput {
  scope: MemoryScope
  text: string
  provenance?: string
  expiresAt?: string | null
  pinned?: boolean
}

const CARDISH = /\b(?:\d[ -]?){13,19}\b/g
const SECRET_PHRASE = /\b(password|passcode|pin|cvv|cvc)\b(\s*[:=]\s*)\S+/gi

/** Redact credential-shaped spans from text crossing a boundary. */
export function redactSecrets(text: string): string {
  let out = text.replace(CARDISH, '[card redacted]')
  out = out.replace(SECRET_PHRASE, (_m, word, sep) => `${word}${sep}[redacted]`)
  return out
}

function isScope(v: unknown): v is MemoryScope {
  return v === 'personal' || v === 'work' || v === 'chat'
}

export class MemoryGovernor {
  constructor(private readonly rootDir: string) {}

  private sidecarPath(): string {
    return join(this.rootDir, 'memory-governor.json')
  }

  private readAll(): GlassMemory[] {
    try {
      const raw = readFileSync(this.sidecarPath(), 'utf8')
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) return []
      return parsed.filter(
        (r): r is GlassMemory =>
          typeof r === 'object' && r !== null &&
          typeof (r as GlassMemory).id === 'string' &&
          isScope((r as GlassMemory).scope) &&
          typeof (r as GlassMemory).text === 'string',
      )
    } catch {
      return []
    }
  }

  private writeAll(records: GlassMemory[]): void {
    mkdirSync(this.rootDir, { recursive: true })
    writeFileSync(this.sidecarPath(), JSON.stringify(records, null, 2), 'utf8')
  }

  private isExpired(record: GlassMemory, now: Date): boolean {
    return record.expiresAt !== null && new Date(record.expiresAt).getTime() <= now.getTime()
  }

  /** Drop expired records from storage; returns how many were swept. */
  sweepExpired(now: Date = new Date()): number {
    const all = this.readAll()
    const kept = all.filter((r) => !this.isExpired(r, now))
    if (kept.length !== all.length) this.writeAll(kept)
    return all.length - kept.length
  }

  /** Live records, newest first; optionally one scope only. */
  list(scope?: MemoryScope): GlassMemory[] {
    this.sweepExpired()
    const all = this.readAll()
    const filtered = scope ? all.filter((r) => r.scope === scope) : all
    /* Newest first; same-millisecond writes keep insertion order reversed. */
    return filtered
      .map((r, i) => ({ r, i }))
      .sort((a, b) => b.r.createdAt.localeCompare(a.r.createdAt) || b.i - a.i)
      .map(({ r }) => r)
  }

  remember(input: RememberInput): GlassMemory {
    const text = input.text.trim()
    if (!text) throw new Error('A memory needs some words.')
    const now = new Date().toISOString()
    const record: GlassMemory = {
      id: randomUUID(),
      scope: input.scope,
      text,
      provenance: input.provenance?.trim() || 'You asked me to remember',
      createdAt: now,
      updatedAt: now,
      expiresAt: input.expiresAt ?? null,
      pinned: input.pinned ?? false,
    }
    const all = this.readAll()
    all.push(record)
    this.writeAll(all)
    return record
  }

  edit(id: string, text: string): GlassMemory {
    const next = text.trim()
    if (!next) throw new Error('A memory needs some words.')
    const all = this.readAll()
    const record = all.find((r) => r.id === id)
    if (!record) throw new Error('That memory is already gone.')
    record.text = next
    record.updatedAt = new Date().toISOString()
    this.writeAll(all)
    return record
  }

  /**
   * Forget one memory — and prove it. The record is removed, the sidecar
   * re-read from disk, and absence confirmed before this reports success.
   */
  forget(id: string): { forgotten: boolean; verified: boolean } {
    const all = this.readAll()
    const kept = all.filter((r) => r.id !== id)
    if (kept.length === all.length) return { forgotten: false, verified: false }
    this.writeAll(kept)
    const after = this.readAll()
    return { forgotten: true, verified: !after.some((r) => r.id === id) }
  }

  /**
   * The Bridge: carry a memory into another scope. Credential-shaped
   * text is redacted before it crosses; the copy carries its origin.
   */
  carry(id: string, toScope: MemoryScope): GlassMemory {
    const all = this.readAll()
    const source = all.find((r) => r.id === id)
    if (!source) throw new Error('That memory is already gone.')
    if (toScope === source.scope) throw new Error('It is already in that home.')
    const redacted = redactSecrets(source.text)
    const now = new Date().toISOString()
    const copy: GlassMemory = {
      id: randomUUID(),
      scope: toScope,
      text: redacted,
      provenance: `Carried across the Bridge from ${source.scope === 'personal' ? 'Home' : source.scope === 'work' ? 'Work' : 'a chat'}`,
      createdAt: now,
      updatedAt: now,
      expiresAt: source.expiresAt,
      pinned: source.pinned,
      carriedFrom: { scope: source.scope, at: now },
    }
    all.push(copy)
    this.writeAll(all)
    return copy
  }

  /** Preview what a carry would redact, without writing anything. */
  previewCarry(id: string): { redactedText: string; changed: boolean; kinds: string[] } {
    const source = this.readAll().find((r) => r.id === id)
    if (!source) throw new Error('That memory is already gone.')
    const redactedText = redactSecrets(source.text)
    const kinds: string[] = []
    const kind = credentialTextKind(source.text)
    if (kind) kinds.push(kind)
    return { redactedText, changed: redactedText !== source.text, kinds }
  }
}
