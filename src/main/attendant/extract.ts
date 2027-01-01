/**
 * The extraction pass: finished tasks in, evidence-backed observations out.
 *
 * Deliberately conservative. Stated claims need the person's own words, locatable
 * in a message that actually exists; inferred claims are only ever about something
 * that repeated. Nothing here paraphrases a hunch into a profile entry — the store
 * re-checks every rule on the way in, so a caller that skips this pass cannot
 * smuggle anything past the rules either.
 */
import type { Task } from '@shared/types'
import { DEFAULT_ATTENDANT_RULES, type AttendantCategory, type AttendantRules } from '@shared/attendant'
import { buildAttendantReviewPrompt, transcriptExcerpt } from '../backend/core/learning'
import { attendantStore, type ObservationCandidate, type RecordSummary } from './store'
import { truncate } from '../util'

/** Cadence for the model-driven review: only every Nth finished task gets a
 *  provider call. An inferred entry needs `minSightings` (3) sightings before
 *  the rules believe it, so reviewing every task would spend calls the rules
 *  could not bank for two of the three anyway. */
export const MODEL_REVIEW_EVERY = 3

/** Quoted so a stated claim stays the person's words, not this app's summary of them. */
function said(match: string): string {
  return `“${match.replace(/\s+/g, ' ').trim().slice(0, 220)}”`
}

const ROLE_LEAD = /\bi(?:\s+am|'m|’m)\s+(?:a|an)\s+([a-z][a-z -]{2,32}?)(?=[,.'’\s!?)\n])/i
/** The first word decides whether "I'm a ___" names a job or a mood. */
const NOT_A_ROLE = new Set([
  'not', 'sorry', 'still', 'just', 'going', 'trying', 'about', 'almost', 'afraid', 'sure', 'happy', 'ready',
  'curious', 'glad', 'stuck', 'confused', 'interested', 'looking', 'heading', 'working', 'done', 'finished',
  'unsure', 'unclear', 'never', 'always', 'probably', 'mostly', 'kind', 'sort', 'bit', 'little', 'kid', 'fan',
  'aware', 'conscious', 'determined', 'hoping', 'waiting', 'learning', 'starting', 'planning', 'convinced',
  'pretty', 'really', 'only', 'both', 'either', 'neither', 'one', 'the', 'huge', 'massive'
])

const GOAL_LEAD = new RegExp(
  String.raw`(?:my\s+(?:main\s+|biggest\s+|current\s+|only\s+)?(?:goal|aim|priority)\s+(?:is|are)` +
    // "trying to" alone is a one-off instruction; only an intensifier makes it a goal.
    String.raw`|(?:i\s+am|i(?:'|’)?m)\s+(?:trying|aiming|hoping)\s+(?:to\s+do\s+is|to\s+(?:finally|actually|really))` +
    String.raw`|i\s+(?:want|need)\s+to\s+(?:finally|actually|really))\s*([^.!?\n]{6,90})`,
  'i'
)
const DECISION_LEAD =
  /(?:we(?:'|’)?\s+(?:decided|settled|landed)|i(?:'|’)?ve\s+decided|the\s+(?:call|decision)\s+(?:is|was)|let(?:'|’)?s\s+(?:go\s+with|make\s+it))\s+(?:to\s+|on\s+|that\s+)?([^.!?\n]{6,90})/i
const PREFERENCE_LEAD =
  /((?:i\s+prefer|please\s+always|always\s+use|never\s+use|from\s+now\s+on\s+(?:use|keep|send|make)|i\s+like\s+it\s+when\s+you|stop\s+(?:using|sending\s+me))\s+[^.!?\n]{4,90})/i

/** Words too general to describe anyone's domain. */
const NOT_A_DOMAIN = new Set([
  'this', 'that', 'with', 'from', 'into', 'onto', 'your', 'their', 'them', 'please', 'could', 'would', 'should',
  'make', 'made', 'want', 'need', 'help', 'task', 'tasks', 'file', 'files', 'code', 'app', 'apps', 'using', 'work',
  'working', 'create', 'created', 'new', 'good', 'great', 'done', 'still', 'about', 'because', 'maybe', 'know',
  'think', 'like', 'look', 'take', 'give', 'call', 'thing', 'things', 'way', 'ways', 'time', 'times',
  'day', 'week', 'month', 'year', 'today', 'tomorrow', 'yesterday', 'here', 'there', 'what', 'when', 'where',
  'which', 'while', 'than', 'then', 'they', 'have', 'has', 'had', 'will', 'cant', 'dont', 'does'
])

/** Only the output formats that say something about how this person works; a
 *  generated image or clip is the studio's doing, not a habit. */
const KIND_LABEL: Record<string, string> = {
  document: 'documents',
  spreadsheet: 'spreadsheets',
  presentation: 'decks',
  pdf: 'PDFs'
}

function userMessages(task: Task) {
  return (task.messages ?? []).filter((message) => message.role === 'user' && !message.hidden && typeof message.content === 'string')
}

function domainToken(text: string): string | null {
  const counts = new Map<string, number>()
  for (const word of text.toLowerCase().split(/[^a-z]+/)) {
    if (word.length < 4 || NOT_A_DOMAIN.has(word)) continue
    counts.set(word, (counts.get(word) ?? 0) + 1)
  }
  let best: string | null = null
  let bestCount = 0
  for (const [word, count] of counts) {
    if (count > bestCount || (count === bestCount && best && word.length > best.length)) {
      best = word
      bestCount = count
    }
  }
  return best
}

export interface ModelCandidateIssue {
  claim: string
  reason: string
}

export interface ModelCandidateParse {
  candidates: ObservationCandidate[]
  rejected: ModelCandidateIssue[]
}

export type ModelReviewSummary = RecordSummary & {
  ran: boolean
  skipped?: 'attendant off' | 'recording off' | 'cadence'
}

export class AttendantExtraction {
  private enabled = true
  /** Cadence clock: finished tasks counted since the last model review. */
  finishedSinceReview = 0

  isEnabled(): boolean {
    return this.enabled
  }

  setEnabled(value: boolean): void {
    this.enabled = Boolean(value)
  }

  /** The persisted off switch. Both automatic passes obey it; the store refuses
   *  inferred writes anyway, so a caller that skips this check still records nothing. */
  private async switchedOff(): Promise<boolean> {
    const profile = await attendantStore.getQuietly()
    return profile !== null && profile.recordingEnabled === false
  }

  /** Every id an observation is allowed to point at, so evidence can be checked
   *  against the task instead of trusting a caller that names one. */
  evidenceIds(task: Task): Set<string> {
    const ids = new Set<string>([task.id])
    for (const message of task.messages ?? []) if (message.id) ids.add(message.id)
    for (const step of task.steps ?? []) if (step.id) ids.add(step.id)
    for (const artifact of task.artifacts ?? []) if (artifact.id) ids.add(artifact.id)
    return ids
  }

  candidates(task: Task): ObservationCandidate[] {
    const at = task.completedAt ?? task.updatedAt ?? task.createdAt
    const out: ObservationCandidate[] = []
    const seen = new Set<string>()
    const push = (candidate: ObservationCandidate): void => {
      const key = `${candidate.category}|${candidate.claim.toLowerCase()}`
      if (seen.has(key)) return
      seen.add(key)
      out.push(candidate)
    }

    for (const message of userMessages(task)) {
      const content = message.content
      const role = ROLE_LEAD.exec(content)
      const roleWord = role?.[1]?.trim().split(/[\s-]/)[0]?.toLowerCase()
      if (role && roleWord && !NOT_A_ROLE.has(roleWord)) {
        push({ category: 'role', claim: `Works as a ${role[1].trim().toLowerCase()}.`, source: 'stated', evidence: [message.id], at })
      }
      const goal = GOAL_LEAD.exec(content)
      if (goal) push({ category: 'goal', claim: said(goal[0]), source: 'stated', evidence: [message.id], at })
      const decision = DECISION_LEAD.exec(content)
      if (decision) push({ category: 'decision', claim: said(decision[0]), source: 'stated', evidence: [message.id], at })
      const preference = PREFERENCE_LEAD.exec(content)
      if (preference) push({ category: 'preference', claim: said(preference[1]), source: 'stated', evidence: [message.id], at })
    }

    const token = domainToken(`${task.title} ${task.objective}`)
    if (token) {
      push({ category: 'domain', claim: `Work about ${token}.`, source: 'inferred', evidence: [task.id], at })
    }

    const kinds = new Set((task.artifacts ?? []).map((artifact) => KIND_LABEL[artifact.kind]).filter(Boolean))
    for (const kind of kinds) {
      push({ category: 'habit', claim: `Output usually ${kind}.`, source: 'inferred', evidence: [task.id], at })
    }

    const inGit = (task.steps ?? []).some(
      (step) => step.tool === 'run_command' && /(^|[\s;|&])git(\s|$)/.test(String((step.args as { command?: unknown } | undefined)?.command ?? ''))
    )
    if (inGit) {
      push({ category: 'habit', claim: 'Their tasks usually run through git.', source: 'inferred', evidence: [task.id], at })
    }

    return out
  }

  async processTask(task: Task, nowMs: number = Date.now()): Promise<RecordSummary> {
    if (!this.enabled) return { recorded: 0, seen: 0, rejected: 0, reasons: ['attendant is switched off'], observations: [] }
    if (task?.status !== 'done') return { recorded: 0, seen: 0, rejected: 0, reasons: [], observations: [] }
    if (await this.switchedOff()) return { recorded: 0, seen: 0, rejected: 0, reasons: [], observations: [] }
    return attendantStore.recordAll(this.candidates(task), nowMs)
  }

  /** For the background review's own reading of a transcript: the model may
   *  propose, but only ids present in the task survive, and the store applies
   *  the rules to whatever is left. */
  parseModelCandidates(task: Task, raw: string, rules: AttendantRules = DEFAULT_ATTENDANT_RULES): ModelCandidateParse {
    const allowed = this.evidenceIds(task)
    const candidates: ObservationCandidate[] = []
    const rejected: ModelCandidateIssue[] = []
    let parsed: unknown
    try {
      parsed = JSON.parse(truncate(String(raw ?? ''), 200_000))
    } catch {
      return { candidates, rejected: [{ claim: '', reason: 'The review did not return JSON.' }] }
    }
    const rows = Array.isArray(parsed) ? parsed : Array.isArray((parsed as { observations?: unknown })?.observations) ? (parsed as { observations: unknown[] }).observations : []
    for (const row of rows) {
      const entry = row as Partial<ObservationCandidate>
      const claim = typeof entry?.claim === 'string' ? entry.claim.trim() : ''
      const evidence = Array.isArray(entry?.evidence) ? entry.evidence.filter((id): id is string => typeof id === 'string' && allowed.has(id)) : []
      if (!claim) {
        rejected.push({ claim: '', reason: 'No claim text.' })
        continue
      }
      if (!evidence.length) {
        rejected.push({ claim, reason: 'No evidence id that exists in this task.' })
        continue
      }
      const category: AttendantCategory | undefined = ['role', 'domain', 'habit', 'preference', 'decision', 'goal'].includes(String(entry.category))
        ? (entry.category as AttendantCategory)
        : undefined
      if (!category) {
        rejected.push({ claim, reason: 'Unknown category.' })
        continue
      }
      // The model proposes; it never testifies. Whatever source it claims, a
      // machine reading of behaviour is an inference, so `stated` stays unreachable.
      if (rules.statedOnly.includes(category)) {
        rejected.push({ claim, reason: `${category} is only ever written from what the person said.` })
        continue
      }
      candidates.push({ category, claim, source: 'inferred', evidence })
    }
    return { candidates, rejected }
  }

  async ingestModelCandidates(task: Task, raw: string, nowMs: number = Date.now()): Promise<RecordSummary & { rejected: number; reasons: string[] }> {
    if (await this.switchedOff()) {
      return { recorded: 0, seen: 0, rejected: 0, reasons: [], observations: [] }
    }
    const parsed = this.parseModelCandidates(task, raw)
    const summary = await attendantStore.recordAll(parsed.candidates, nowMs)
    return { ...summary, rejected: summary.rejected + parsed.rejected.length, reasons: [...summary.reasons, ...parsed.rejected.map((item) => item.reason)] }
  }

  /**
   * The model pass over one finished task. The caller owns the only seam that
   * can reach a provider; everything the rules care about stays here, so a
   * review can never write what the heuristic pass could not: same evidence
   * check, same statedOnly refusal, same store. A runReview that throws is the
   * caller's to log — this never swallows it.
   */
  async reviewFinishedTask(
    task: Task,
    runReview: (prompt: string) => Promise<string>,
    nowMs: number = Date.now()
  ): Promise<ModelReviewSummary> {
    const skip = (skipped: NonNullable<ModelReviewSummary['skipped']>): ModelReviewSummary => ({
      recorded: 0,
      seen: 0,
      rejected: 0,
      reasons: [],
      observations: [],
      ran: false,
      skipped
    })
    if (!this.enabled || task?.status !== 'done') return skip('attendant off')
    // Off means off: not even one review call gets spent on a stopped model.
    if (await this.switchedOff()) return skip('recording off')
    this.finishedSinceReview += 1
    if (this.finishedSinceReview < MODEL_REVIEW_EVERY) return skip('cadence')
    this.finishedSinceReview = 0
    const profile = await attendantStore.getQuietly()
    const live = (profile?.observations ?? []).filter((observation) => !observation.supersededById)
    const prompt = buildAttendantReviewPrompt({
      taskSummary: `Title: ${task.title}\nObjective: ${task.objective}`,
      transcriptExcerpt: transcriptExcerpt(
        (task.messages ?? []).map((message) => ({ role: message.role, content: message.content }))
      ),
      existingObservations: live.slice(-40),
      rules: profile?.rules ?? DEFAULT_ATTENDANT_RULES,
      evidenceIds: [...this.evidenceIds(task)]
    })
    const raw = await runReview(prompt)
    const summary = await this.ingestModelCandidates(task, raw, nowMs)
    return { ...summary, ran: true }
  }
}

export const attendantExtraction = new AttendantExtraction()
