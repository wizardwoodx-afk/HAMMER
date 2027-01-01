/**
 * Reading the profile back out — two audiences, two framings.
 *
 * The agent gets only what the rules currently allow, always worded as the app's
 * own guess rather than as a fact about the person. The person gets everything,
 * including what the app is not yet willing to believe, so there is no shadow
 * version of them the app acts on but never shows.
 */
import { attendantUsable, type AttendantObservation, type AttendantProfile, type AttendantRules } from '@shared/attendant'
import { DAY_MS, isStale } from './store'

export type AttendantStatus = 'active' | 'forming' | 'stale' | 'superseded'

export interface AttendantView {
  observation: AttendantObservation
  status: AttendantStatus
  /** Only `active` lines reach the model. */
  usable: boolean
  /** Plain reason for the status, shown to the person. */
  reason: string
  ageDays: number
}

const MAX_PROMPT_CHARS = 2600

function daysSince(iso: string, nowMs: number): number {
  return Math.max(0, Math.floor((nowMs - Date.parse(iso)) / DAY_MS))
}

function agoLabel(days: number): string {
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 31) return `${days} days ago`
  if (days < 365) return `${Math.round(days / 30)} months ago`
  return `${Math.round(days / 365)} years ago`
}

function formingReason(observation: AttendantObservation, rules: AttendantRules): string {
  if (observation.sightings < rules.minSightings) {
    return `Seen ${observation.sightings} of the ${rules.minSightings} times it takes before this app believes it.`
  }
  return `Confidence ${observation.confidence.toFixed(2)} is under the ${rules.minConfidence.toFixed(2)} floor.`
}

export function attendantView(profile: AttendantProfile, observation: AttendantObservation, nowMs: number): AttendantView {
  const ageDays = daysSince(observation.lastSeenAt, nowMs)
  if (observation.supersededById) {
    return { observation, status: 'superseded', usable: false, reason: 'Replaced by a later correction.', ageDays }
  }
  if (!attendantUsable(observation, profile.rules)) {
    return { observation, status: 'forming', usable: false, reason: formingReason(observation, profile.rules), ageDays }
  }
  if (observation.source === 'inferred' && isStale(observation, profile.rules, nowMs)) {
    return {
      observation,
      status: 'stale',
      usable: false,
      reason: `Nothing has supported this for ${ageDays} days, so this app stopped acting on it.`,
      ageDays
    }
  }
  // A thing the person said outright does not decay into a guess; it just gets old.
  const reason = isStale(observation, profile.rules, nowMs)
    ? `Said ${agoLabel(ageDays)} and nothing since, so it may no longer hold.`
    : observation.source === 'inferred'
      ? `Inferred from ${observation.evidence.length} piece${observation.evidence.length === 1 ? '' : 's'} of evidence across ${observation.sightings} sightings.`
      : 'This came from the person in their own words.'
  return { observation, status: 'active', usable: true, reason, ageDays }
}

export function attendantViews(profile: AttendantProfile | null, nowMs: number = Date.now()): AttendantView[] {
  if (!profile) return []
  return profile.observations
    .map((observation) => attendantView(profile, observation, nowMs))
    .sort((a, b) => Number(b.usable) - Number(a.usable) || b.observation.lastSeenAt.localeCompare(a.observation.lastSeenAt))
}

export function promptReadyViews(profile: AttendantProfile | null, nowMs: number = Date.now()): AttendantView[] {
  return attendantViews(profile, nowMs).filter((view) => view.usable)
}

function line(view: AttendantView): string {
  const { observation } = view
  const how =
    observation.source === 'stated'
      ? `they said this themselves, ${agoLabel(view.ageDays)}`
      : observation.source === 'corrected'
        ? `they corrected this, ${agoLabel(view.ageDays)}`
        : `inferred from ${observation.evidence.length} evidence id${observation.evidence.length === 1 ? '' : 's'} over ${observation.sightings} sightings, last seen ${agoLabel(view.ageDays)}`
  return `- [${observation.category}] ${observation.claim} (${how})`
}

/** The prompt section. Empty means the app genuinely has nothing it is willing
 *  to stand on, and then it says nothing rather than padding. */
export function attendantPromptBlock(profile: AttendantProfile | null, nowMs: number = Date.now()): string {
  const views = attendantViews(profile, nowMs)
  if (!views.length || !profile) return ''
  const ready = views.filter((view) => view.usable)
  if (!ready.length) return ''
  const held = views.length - ready.length
  const header = [
    '# What this app understands about the person',
    'This is a read built from evidence and filtered by rules, not a fact file. Any of it can be wrong, partial,',
    'or true only in the situation it came from. Use it to shape defaults and tone, never as proof of what they',
    'want right now, and never tell them a line here is a fact about themselves.',
    profile.purpose ? `Their own words about what they want from this app: ${profile.purpose}` : '',
    held
      ? `${held} further observation${held === 1 ? '' : 's'} exist${held === 1 ? 's' : ''} but the rules will not let this app act on them yet.`
      : ''
  ].filter(Boolean)
  const footer = [
    'If a line would change what you do and its evidence is thin, ask one short question instead of assuming.',
    'If the person says a line is wrong, or tells you something about themselves, fix it with attendant_record;',
    'if they ask you to stop holding something, use attendant_forget. Show the whole profile on request with attendant_review.'
  ]
  const budget = MAX_PROMPT_CHARS - header.join('\n').length - footer.join('\n').length
  let used = 0
  const lines: string[] = []
  for (const view of ready) {
    const text = line(view)
    if (used + text.length > budget) {
      lines.push(`- (${ready.length - lines.length} more observations left unlisted for space — call attendant_review)`)
      break
    }
    used += text.length
    lines.push(text)
  }
  return [...header, ...lines, ...footer].join('\n')
}

/** The person-facing view: one line each, with what the app will and will not act on. */
export function attendantForPerson(profile: AttendantProfile | null, nowMs: number = Date.now()): string {
  const views = attendantViews(profile, nowMs)
  if (!views.length) return 'Nothing yet. This app has not formed any view of you, and it shows you every one it forms.'
  const acted = views.filter((view) => view.usable).length
  return [
    `${views.length} observation${views.length === 1 ? '' : 's'} — this app acts on ${acted} of them. The rest are kept but never used`,
    ...views.map((view) =>
      `- (${view.status}) ${view.observation.claim}\n` +
      `  why: ${view.reason}\n` +
      `  evidence: ${view.observation.evidence.join(', ')}\n` +
      `  id: ${view.observation.id} · seen ${view.observation.sightings}× · last ${view.ageDays === 0 ? 'today' : `${view.ageDays} days ago`}`
    ),
    'Any of these can be deleted on request; deleting is final, not hidden.'
  ].join('\n').slice(0, 6000)
}
