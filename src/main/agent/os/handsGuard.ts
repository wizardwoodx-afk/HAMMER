import { createHash } from 'node:crypto'

/* ============================================================================
   HANDS GUARD (round twenty-two) — budgets and loop detection for hands,
   plus a credential-text stop for native typing.
   ----------------------------------------------------------------------------
   The app already governs single hands actions well: the harness gate, the
   rewind classification, sensitivity routing, page-step approval ("the
   button that pays is shown with the page, every time"), and the human
   takeover/handoff for the real desktop. What none of those bound is the
   RUN of hands actions: a loop clicking the same button forty times, a
   session wandering the desktop for an hour, identical calls retried
   after identical successes.

   This guard is that missing bound, enforced at execution (modeGate wraps
   every tool; this is one more execution-time check beside the mind pins
   and House Rules):
     · a per-task budget of EFFECTFUL hands actions (click/type/press/
       hotkey/scroll/open…) — reads and screenshots never count;
     · a wall-clock budget from the first effectful action;
     · loop detection — the same tool + same arguments three times in a
       row trips, because the page did not change the agent's mind twice;
     · a credential-text stop for native typing: `computer_type` carries
       no pageStep (there is no page), and the egress sensitivity seam only
       matches web_/browser_/send_ tool names — so card-shaped and
       password-shaped text typed at the real desktop is stopped here and
       the person is asked to type it themselves.

   Refusals are tool errors with plain instructions, in the modeGate
   voice: the call did not run, say so, and stop or ask.
   ============================================================================ */

export const HANDS_EFFECTFUL_TOOLS = new Set([
  'browser_open',
  'browser_click',
  'browser_type',
  'browser_select',
  'browser_press',
  'browser_scroll',
  'browser_back',
  'stage_act',
  'browser_task_controller_act',
  'browser_visual_act',
  'computer_click',
  'computer_type',
  'computer_hotkey',
  'computer_scroll',
  'computer_focus_window',
])

export function isEffectfulHandsTool(name: string): boolean {
  return HANDS_EFFECTFUL_TOOLS.has(name)
}

export interface HandsVerdict {
  allowed: boolean
  /** plain-words reason for a refusal; absent when allowed */
  reason?: string
  kind?: 'budget' | 'wallclock' | 'loop' | 'credential-text'
}

export interface HandsRunSnapshot {
  taskKey: string
  steps: number
  startedAt: string
  lastTool: string | null
  repeatStreak: number
}

interface RunState {
  steps: number
  startedAtMs: number
  lastFingerprint: string | null
  lastTool: string | null
  repeatStreak: number
}

export interface HandsGuardOptions {
  maxSteps?: number
  maxWallMs?: number
  loopLimit?: number
  now?: () => number
}

export const HANDS_DEFAULTS = {
  maxSteps: 40,
  maxWallMs: 12 * 60_000,
  loopLimit: 3,
} as const

/** Canonical fingerprint of one hands call: tool + sorted-keys args.
    Text-heavy args (typed text) are hashed, never stored in plain. */
export function handsFingerprint(tool: string, args: Record<string, unknown>): string {
  const canonical = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(canonical)
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {}
      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
        out[k] = canonical((v as Record<string, unknown>)[k])
      }
      return out
    }
    return v
  }
  const body = JSON.stringify(canonical(args ?? {}))
  const digest = createHash('sha256').update(body).digest('hex').slice(0, 16)
  return `${tool}:${digest}`
}

/* Card-shaped digit runs and password announcements in typed text. These
   patterns match the SHAPE of a secret, so the refusal can say what kind
   of thing was stopped without ever echoing it back. */
const CARD_SHAPE = /\b(?:\d[ -]?){13,19}\b/
const PASSWORD_PHRASE = /\b(password|passwd|passcode)\s+(is|was|:|=)\b/i
const CVV_PHRASE = /\b(cvv|cvc|cid)\s*[:=]?\s*\d{3,4}\b/i

/** What kind of credential-shaped text this is, or null when it reads clean. */
export function credentialTextKind(text: string): 'card' | 'password' | 'cvv' | null {
  if (!text) return null
  if (CARD_SHAPE.test(text)) return 'card'
  if (PASSWORD_PHRASE.test(text)) return 'password'
  if (CVV_PHRASE.test(text)) return 'cvv'
  return null
}

const CREDENTIAL_WORDS: Record<'card' | 'password' | 'cvv', string> = {
  card: 'a card-number-shaped string',
  password: 'a password stated in plain words',
  cvv: 'a card security code stated in plain words',
}

export class HandsGuard {
  private readonly runs = new Map<string, RunState>()
  private readonly maxSteps: number
  private readonly maxWallMs: number
  private readonly loopLimit: number
  private readonly now: () => number

  constructor(options: HandsGuardOptions = {}) {
    this.maxSteps = options.maxSteps ?? HANDS_DEFAULTS.maxSteps
    this.maxWallMs = options.maxWallMs ?? HANDS_DEFAULTS.maxWallMs
    this.loopLimit = options.loopLimit ?? HANDS_DEFAULTS.loopLimit
    this.now = options.now ?? Date.now
  }

  private prune(): void {
    /* bound the map: a long-lived app must not accumulate a run per task
       forever. Oldest-started runs go first. */
    if (this.runs.size <= 50) return
    const sorted = [...this.runs.entries()].sort((a, b) => a[1].startedAtMs - b[1].startedAtMs)
    for (const [key] of sorted.slice(0, this.runs.size - 50)) this.runs.delete(key)
  }

  /** Judge a proposed effectful hands call. Does not count it — call
      record() once the call is cleared to run. */
  check(taskKey: string, tool: string, args: Record<string, unknown>): HandsVerdict {
    const run = this.runs.get(taskKey)
    if (!run) return { allowed: true }
    if (run.steps >= this.maxSteps) {
      return {
        allowed: false,
        kind: 'budget',
        reason:
          `Hands guard: ${tool} did not run. This task has already used ${run.steps} hands actions ` +
          `(its budget is ${this.maxSteps}). Stop here and tell the user plainly what the hands ` +
          `accomplished and what remains; do not retry hands actions in this task.`,
      }
    }
    const elapsed = this.now() - run.startedAtMs
    if (elapsed > this.maxWallMs) {
      return {
        allowed: false,
        kind: 'wallclock',
        reason:
          `Hands guard: ${tool} did not run. Hands have been active for over ` +
          `${Math.round(this.maxWallMs / 60000)} minutes in this task. Stop here and tell the user ` +
          `plainly where things stand; a fresh task gets a fresh clock.`,
      }
    }
    const fp = handsFingerprint(tool, args)
    if (fp === run.lastFingerprint && run.repeatStreak >= this.loopLimit - 1) {
      return {
        allowed: false,
        kind: 'loop',
        reason:
          `Hands guard: ${tool} did not run. The identical call has already run ` +
          `${run.repeatStreak} times in a row with the same arguments, so a further identical ` +
          `attempt is a loop, not progress. Look again (a screenshot or a fresh page read), change approach, ` +
          `or stop and report where you are stuck.`,
      }
    }
    return { allowed: true }
  }

  /** Count one cleared effectful call and update its loop streak. */
  record(taskKey: string, tool: string, args: Record<string, unknown>): void {
    const fp = handsFingerprint(tool, args)
    const existing = this.runs.get(taskKey)
    if (!existing) {
      this.runs.set(taskKey, {
        steps: 1,
        startedAtMs: this.now(),
        lastFingerprint: fp,
        lastTool: tool,
        repeatStreak: 1,
      })
      this.prune()
      return
    }
    existing.steps += 1
    existing.lastTool = tool
    if (fp === existing.lastFingerprint) {
      existing.repeatStreak += 1
    } else {
      existing.lastFingerprint = fp
      existing.repeatStreak = 1
    }
  }

  /** Forget a task's hands state (task finished or discarded). */
  reset(taskKey: string): void {
    this.runs.delete(taskKey)
  }

  snapshot(taskKey?: string): HandsRunSnapshot[] {
    const rows: HandsRunSnapshot[] = []
    for (const [key, run] of this.runs.entries()) {
      if (taskKey && key !== taskKey) continue
      rows.push({
        taskKey: key,
        steps: run.steps,
        startedAt: new Date(run.startedAtMs).toISOString(),
        lastTool: run.lastTool,
        repeatStreak: run.repeatStreak,
      })
    }
    return rows.sort((a, b) => a.startedAt.localeCompare(b.startedAt))
  }

  /** The credential-text stop for native typing (computer_type). */
  static credentialTextRefusal(tool: string, args: Record<string, unknown>): string | null {
    if (tool !== 'computer_type') return null
    const text = typeof args.text === 'string' ? args.text : ''
    const kind = credentialTextKind(text)
    if (!kind) return null
    return (
      `Hands guard: ${tool} did not run. The text looks like ${CREDENTIAL_WORDS[kind]}. ` +
      `Secrets typed at the real desktop would land in the focused app and in this transcript, ` +
      `so they never travel through hands. Ask the user to type it themselves (or hand the ` +
      `desktop back with computer_handoff), then continue without it.`
    )
  }
}

/** The shared guard the execution gate consults. One per app process:
    budgets are per task, and tasks are the unit a person supervises. */
export const handsGuard = new HandsGuard()
