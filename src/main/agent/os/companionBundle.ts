import { Buffer } from 'node:buffer'

/* ============================================================================
   ADOPT-A-COMPANION BUNDLES (round twenty-six) — faces you can hand over.

   A companion is data: a name and a face-spec string (the same gentle
   strings the Cast Room uses). A bundle encodes that as one shareable
   code — `SI-COMPANION.<base64url>` — sized for a message or a sticky
   note. Decoding is strict: version, charset, length and control
   characters are all checked, and anything malformed is refused with a
   plain reason. Adopting a bundle never overwrites existing companions;
   it hands the person a new face to name as their own.
   ============================================================================ */

export type CompanionMode = 'home' | 'work' | 'shared'

export interface CompanionBundle {
  v: 1
  name: string
  /** Gentle face-spec string (spec.ts grammar). */
  face: string
  mode: CompanionMode
}

const PREFIX = 'SI-COMPANION_'
/* The real face grammar (TEAMMATE_AVATAR_FACE): seven dotted tokens. */
const FACE_RE = /^~?[a-z]{2,12}(\.[a-z]{2,12}){6}$/
const MODES: readonly CompanionMode[] = ['home', 'work', 'shared']

function cleanName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40)
}

export function encodeCompanionBundle(input: { name: string; face: string; mode: CompanionMode }): string {
  const bundle: CompanionBundle = { v: 1, name: cleanName(input.name), face: input.face.trim(), mode: input.mode }
  if (!bundle.name) throw new Error('A companion needs a name.')
  if (!FACE_RE.test(bundle.face) || bundle.face.length > 96) throw new Error('That face string is not a gentle spec.')
  return PREFIX + Buffer.from(JSON.stringify(bundle), 'utf8').toString('base64url')
}

export function decodeCompanionBundle(code: string): { ok: true; bundle: CompanionBundle } | { ok: false; error: string } {
  const trimmed = code.trim()
  if (!trimmed.startsWith(PREFIX)) return { ok: false, error: 'That is not a SelfImpulse companion code.' }
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(trimmed.slice(PREFIX.length), 'base64url').toString('utf8'))
  } catch {
    return { ok: false, error: 'The code could not be read — it may have been cut off in transit.' }
  }
  if (typeof parsed !== 'object' || parsed === null) return { ok: false, error: 'The code held no companion.' }
  const b = parsed as Partial<CompanionBundle>
  if (b.v !== 1) return { ok: false, error: 'That code is from a different edition of companions.' }
  const name = typeof b.name === 'string' ? cleanName(b.name) : ''
  if (!name) return { ok: false, error: 'The companion in that code has no name.' }
  if (typeof b.face !== 'string' || !FACE_RE.test(b.face) || b.face.length > 96) {
    return { ok: false, error: 'The face in that code is not a gentle spec we can wear.' }
  }
  if (!MODES.includes(b.mode as CompanionMode)) return { ok: false, error: 'The code does not say which home it belongs to.' }
  return { ok: true, bundle: { v: 1, name, face: b.face, mode: b.mode as CompanionMode } }
}
