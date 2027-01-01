/**
 * The Attendant store — the picture of the *person*, kept in its own file and
 * deliberately apart from the note ledger. Notes are things the app was told;
 * this is what the app has come to understand about who it works with, and the
 * two are never blended into one list.
 *
 * Every write goes through the rules in `@shared/attendant`: no evidence, no
 * entry; an inference that has not repeated often enough is stored but never
 * believed; and `role` / `goal` are only ever written from the person's own words.
 */
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ATTENDANT_MIN_OBSERVATIONS,
  DEFAULT_ATTENDANT_RULES,
  attendantMarkedStale,
  type AttendantCategory,
  type AttendantCorrectOutcome,
  type AttendantObservation,
  type AttendantProfile,
  type AttendantRules
} from '@shared/attendant'
import { getPaths } from '../paths'
import { atomicWriteJson, newId, nowIso } from '../util'

export { DAY_MS, isStale } from '@shared/attendant'

const CATEGORIES: readonly AttendantCategory[] = ['role', 'domain', 'habit', 'preference', 'decision', 'goal']
const SOURCES: readonly AttendantObservation['source'][] = ['inferred', 'stated', 'corrected']

export const MAX_CLAIM = 300
const MIN_CLAIM = 8
const MAX_EVIDENCE = 24
const MAX_EVIDENCE_ID = 120

/** What an extraction pass proposes. `at` lets a caller credit a sighting that
 *  already happened, so replaying old tasks cannot fake a fresh pattern. */
export interface ObservationCandidate {
  category: AttendantCategory
  claim: string
  source: 'stated' | 'inferred'
  evidence: string[]
  at?: string
}

export type RecordOutcome =
  | { action: 'recorded'; observation: AttendantObservation }
  | { action: 'seen'; observation: AttendantObservation }
  | { action: 'rejected'; reason: string }

export interface RecordSummary {
  recorded: number
  seen: number
  rejected: number
  reasons: string[]
  observations: AttendantObservation[]
}

export function attendantFile(): string {
  try {
    return join(getPaths().root, 'attendant.json')
  } catch {
    /* getPaths() throws before Electron reports a usable userData directory, and
       a test that mocks it partially can return an object with no `root`. The
       fallback used to be `process.cwd()`, which silently wrote a real
       attendant.json (and its `.tmp` sibling) into the repo root on every test
       run — visible as untracked clutter, and worse, a test that asserted on disk
       state could read a stale file from a previous run.

       The OS temp directory is the safe destination: it is writable in every
       context, it is outside the working tree, and a leftover file there is
       inert. Never fall back to the repo. */
    return join(tmpdir(), 'selfimpulse-attendant', 'attendant.json')
  }
}

export function normalizedClaim(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

function cleanClaim(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/[\u0000-\u001f]/g, '').trim().slice(0, MAX_CLAIM)
}

function cleanEvidence(value: unknown[]): string[] {
  return [
    ...new Set(
      value
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim().slice(0, MAX_EVIDENCE_ID))
        .filter(Boolean)
    )
  ].slice(0, MAX_EVIDENCE)
}

/** An inference earns belief by repeating, never by one confident reading. */
export function confidenceFor(source: AttendantObservation['source'], sightings: number): number {
  if (source !== 'inferred') return 0.9
  return Math.min(0.85, 0.35 + 0.12 * Math.max(1, sightings))
}

export function emptyProfile(rules: AttendantRules = DEFAULT_ATTENDANT_RULES): AttendantProfile {
  const now = nowIso()
  return { version: 1, observations: [], rules: { ...rules }, updatedAt: now }
}

function validRules(value: unknown): AttendantRules {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...DEFAULT_ATTENDANT_RULES }
  const input = value as Partial<AttendantRules>
  const whole = (candidate: unknown, fallback: number, min: number, max: number): number =>
    typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= min && candidate <= max ? candidate : fallback
  const categories = Array.isArray(input.statedOnly)
    ? CATEGORIES.filter((category) => (input.statedOnly as unknown[]).includes(category))
    : [...DEFAULT_ATTENDANT_RULES.statedOnly]
  return {
    minSightings: whole(input.minSightings, DEFAULT_ATTENDANT_RULES.minSightings, 1, 20),
    minConfidence:
      typeof input.minConfidence === 'number' && input.minConfidence >= 0 && input.minConfidence <= 1
        ? input.minConfidence
        : DEFAULT_ATTENDANT_RULES.minConfidence,
    staleAfterDays: whole(input.staleAfterDays, DEFAULT_ATTENDANT_RULES.staleAfterDays, 1, 3650),
    statedOnly: categories.length ? categories : [...DEFAULT_ATTENDANT_RULES.statedOnly]
  }
}

function validDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function validObservation(value: unknown): value is AttendantObservation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const obs = value as AttendantObservation
  return (
    typeof obs.id === 'string' && obs.id.trim().length > 0 &&
    CATEGORIES.includes(obs.category) &&
    typeof obs.claim === 'string' && obs.claim.trim().length > 0 && obs.claim.length <= MAX_CLAIM &&
    Array.isArray(obs.evidence) && obs.evidence.length > 0 && obs.evidence.every((id) => typeof id === 'string' && id.trim().length > 0) &&
    typeof obs.confidence === 'number' && obs.confidence >= 0 && obs.confidence <= 1 &&
    Number.isInteger(obs.sightings) && obs.sightings >= 1 &&
    validDate(obs.firstSeenAt) && validDate(obs.lastSeenAt) &&
    SOURCES.includes(obs.source) &&
    (obs.supersededById === undefined || typeof obs.supersededById === 'string')
  )
}

function validProfile(value: unknown): value is AttendantProfile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const profile = value as AttendantProfile
  return (
    profile.version === 1 &&
    Array.isArray(profile.observations) &&
    profile.observations.every(validObservation) &&
    new Set(profile.observations.map((obs) => obs.id)).size === profile.observations.length &&
    (profile.purpose === undefined || typeof profile.purpose === 'string')
  )
}

function evictable(observations: AttendantObservation[], rules: AttendantRules): AttendantObservation | undefined {
  const dead = observations.filter((obs) => obs.supersededById)
  if (dead.length) return dead.sort((a, b) => a.lastSeenAt.localeCompare(b.lastSeenAt))[0]
  const weak = observations
    .filter((obs) => obs.source === 'inferred' && (obs.sightings < rules.minSightings || obs.confidence < rules.minConfidence))
    .sort((a, b) => a.lastSeenAt.localeCompare(b.lastSeenAt))
  return weak[0]
}

/** The whole rulebook, applied to one proposal, with no I/O in the way. */
export function applyCandidate(
  profile: AttendantProfile,
  candidate: ObservationCandidate,
  nowMs: number = Date.now()
): { profile: AttendantProfile; outcome: RecordOutcome } {
  const claim = cleanClaim(candidate.claim ?? '')
  if (claim.length < MIN_CLAIM) {
    return { profile, outcome: { action: 'rejected', reason: 'Too vague to be worth telling the person about.' } }
  }
  const evidence = cleanEvidence(candidate.evidence ?? [])
  if (!evidence.length) {
    return { profile, outcome: { action: 'rejected', reason: 'Nothing enters the profile without evidence.' } }
  }
  if (!CATEGORIES.includes(candidate.category)) {
    return { profile, outcome: { action: 'rejected', reason: 'Unknown observation category.' } }
  }
  const source = candidate.source === 'stated' ? 'stated' : candidate.source === 'inferred' ? 'inferred' : null
  if (!source) return { profile, outcome: { action: 'rejected', reason: 'An observation is either inferred or stated.' } }
  // The off switch stops the app from forming views on its own; it never stops
  // the person from saying something about themselves.
  if (source === 'inferred' && profile.recordingEnabled === false) {
    return { profile, outcome: { action: 'rejected', reason: 'Recording is switched off.' } }
  }
  if (source === 'inferred' && profile.rules.statedOnly.includes(candidate.category)) {
    return {
      profile,
      outcome: { action: 'rejected', reason: `${candidate.category} is only ever written from what the person said.` }
    }
  }

  const at = validDate(candidate.at) ? new Date(Date.parse(candidate.at)).toISOString() : new Date(nowMs).toISOString()
  const key = normalizedClaim(claim)
  const live = profile.observations.filter((obs) => !obs.supersededById)
  const existing = live.find((obs) => obs.category === candidate.category && normalizedClaim(obs.claim) === key)

  if (existing) {
    const fresh = evidence.filter((id) => !existing.evidence.includes(id))
    if (!fresh.length) {
      return { profile, outcome: { action: 'seen', observation: existing } }
    }
    // A correction outranks a fresh restatement; a stated fact outranks a guess.
    const nextSource: AttendantObservation['source'] =
      existing.source === 'corrected' ? 'corrected' : source === 'stated' ? 'stated' : existing.source
    const sightings = Math.max(1, existing.sightings + 1)
    const updated: AttendantObservation = {
      ...existing,
      source: nextSource,
      evidence: cleanEvidence([...existing.evidence, ...fresh]),
      sightings: nextSource === 'inferred' ? sightings : Math.max(existing.sightings, 1),
      confidence: confidenceFor(nextSource, sightings),
      firstSeenAt: existing.firstSeenAt < at ? existing.firstSeenAt : at,
      lastSeenAt: existing.lastSeenAt > at ? existing.lastSeenAt : at
    }
    return {
      profile: { ...profile, observations: profile.observations.map((obs) => (obs.id === updated.id ? updated : obs)) },
      outcome: { action: 'recorded', observation: updated }
    }
  }

  if (profile.observations.length >= ATTENDANT_MIN_OBSERVATIONS) {
    const doomed = evictable(profile.observations, profile.rules)
    if (!doomed) {
      return { profile, outcome: { action: 'rejected', reason: 'The profile is full of claims the person themselves made.' } }
    }
    profile = { ...profile, observations: profile.observations.filter((obs) => obs.id !== doomed.id) }
  }

  const created: AttendantObservation = {
    id: newId('att'),
    category: candidate.category,
    claim,
    evidence,
    confidence: confidenceFor(source, 1),
    sightings: 1,
    firstSeenAt: at,
    lastSeenAt: at,
    source
  }
  return {
    profile: { ...profile, observations: [...profile.observations, created] },
    outcome: { action: 'recorded', observation: created }
  }
}

export class AttendantStore {
  private profile: AttendantProfile | null = null
  private loading: Promise<AttendantProfile> | null = null
  private mutations: Promise<void> = Promise.resolve()

  private async load(): Promise<AttendantProfile> {
    if (this.profile) return this.profile
    if (!this.loading) {
      this.loading = (async () => {
        let raw: string
        try {
          raw = await fs.readFile(attendantFile(), 'utf8')
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
          this.profile = emptyProfile()
          return this.profile
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(raw)
        } catch {
          throw new Error('The attendant file is not readable JSON. Repair or remove it before saving.')
        }
        if (!validProfile(parsed)) {
          throw new Error('The attendant file holds invalid observations. Repair or remove it before saving.')
        }
        this.profile = { ...parsed, rules: validRules(parsed.rules) }
        return this.profile
      })().finally(() => {
        this.loading = null
      })
    }
    return this.loading
  }

  private mutate(change: (profile: AttendantProfile) => AttendantProfile): Promise<AttendantProfile> {
    const result = this.mutations.then(async () => {
      const proposed = { ...change(await this.load()), updatedAt: nowIso() }
      await atomicWriteJson(attendantFile(), proposed)
      this.profile = proposed
      return structuredClone(proposed)
    })
    this.mutations = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  async get(): Promise<AttendantProfile> {
    await this.mutations
    return structuredClone(await this.load())
  }

  /** Never throws: a damaged profile must cost the agent its read of the person,
   *  not the whole turn. */
  async getQuietly(): Promise<AttendantProfile | null> {
    try {
      return await this.get()
    } catch {
      return null
    }
  }

  async recordAll(candidates: ObservationCandidate[], nowMs: number = Date.now()): Promise<RecordSummary> {
    const reasons: string[] = []
    const observations: AttendantObservation[] = []
    let recorded = 0
    let seen = 0
    await this.mutate((profile) => {
      let next = profile
      for (const candidate of candidates) {
        const applied = applyCandidate(next, candidate, nowMs)
        next = applied.profile
        if (applied.outcome.action === 'recorded') {
          recorded += 1
          observations.push(applied.outcome.observation)
        } else if (applied.outcome.action === 'seen') {
          seen += 1
        } else {
          reasons.push(applied.outcome.reason)
        }
      }
      return next
    })
    return { recorded, seen, rejected: reasons.length, reasons, observations }
  }

  async record(candidate: ObservationCandidate, nowMs: number = Date.now()): Promise<RecordOutcome> {
    let outcome: RecordOutcome = { action: 'rejected', reason: 'Not written.' }
    await this.mutate((profile) => {
      const applied = applyCandidate(profile, candidate, nowMs)
      outcome = applied.outcome
      return applied.profile
    })
    return outcome
  }

  /** The person (or the agent quoting them) says a claim is wrong. The old one is
   *  never edited in place: it stays on disk, marked superseded, and the
   *  replacement carries both chains of evidence. */
  async correct(id: string, input: { claim: string; evidence: string[]; category?: AttendantCategory; at?: string }): Promise<AttendantCorrectOutcome> {
    const claim = cleanClaim(input.claim ?? '')
    if (claim.length < MIN_CLAIM) return { action: 'rejected', reason: 'Say what is actually true instead.' }
    const evidence = cleanEvidence(input.evidence ?? [])
    if (!evidence.length) return { action: 'rejected', reason: 'A correction needs the message it came from.' }
    const current = await this.get()
    const prior = current.observations.find((obs) => obs.id === id)
    if (!prior) return { action: 'rejected', reason: 'No such observation in the profile.' }
    const at = validDate(input.at) ? new Date(Date.parse(input.at)).toISOString() : nowIso()
    const replacement: AttendantObservation = {
      id: newId('att'),
      category: input.category && CATEGORIES.includes(input.category) ? input.category : prior.category,
      claim,
      evidence: cleanEvidence([...prior.evidence, ...evidence]),
      confidence: confidenceFor('corrected', prior.sightings),
      sightings: Math.max(1, prior.sightings),
      firstSeenAt: prior.firstSeenAt < at ? prior.firstSeenAt : at,
      lastSeenAt: at,
      source: 'corrected'
    }
    const updated = await this.mutate((profile) => ({
      ...profile,
      observations: profile.observations.map((obs) =>
        obs.id === prior.id
          ? { ...obs, supersededById: replacement.id, lastSeenAt: obs.lastSeenAt > at ? obs.lastSeenAt : at }
          : obs
      ).concat(replacement)
    }))
    return { action: 'corrected', observation: updated.observations[updated.observations.length - 1] }
  }

  async remove(id: string): Promise<boolean> {
    if (typeof id !== 'string' || !id.trim()) throw new Error('An observation id is required.')
    let existed = false
    await this.mutate((profile) => {
      const kept = profile.observations.filter((obs) => obs.id !== id)
      existed = kept.length !== profile.observations.length
      return { ...profile, observations: kept }
    })
    return existed
  }

  async setPurpose(purpose: string): Promise<AttendantProfile> {
    const text = String(purpose ?? '').replace(/\s+/g, ' ').trim().slice(0, 600)
    if (!text) throw new Error('There is nothing to record as the purpose.')
    return this.mutate((profile) => ({ ...profile, purpose: text }))
  }

  /** "Stop following me around": the whole read of the person, gone. */
  async clearAll(): Promise<AttendantProfile> {
    return this.mutate((profile) => ({ ...emptyProfile(profile.rules), purpose: profile.purpose }))
  }

  async setRecording(enabled: boolean): Promise<AttendantProfile> {
    return this.mutate((profile) => ({ ...profile, recordingEnabled: enabled }))
  }

  /** Deletes exactly what the surface marks stale — no silent extra removal. */
  async clearStale(nowMs: number = Date.now()): Promise<AttendantProfile> {
    return this.mutate((profile) => ({
      ...profile,
      observations: profile.observations.filter((obs) => !attendantMarkedStale(obs, profile.rules, nowMs))
    }))
  }

  async setRules(next: Partial<AttendantRules>): Promise<AttendantRules> {
    const updated = await this.mutate((profile) => ({ ...profile, rules: validRules({ ...profile.rules, ...next }) }))
    return updated.rules
  }
}

export const attendantStore = new AttendantStore()
