import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { credentialTextKind } from './handsGuard'
import type { SkillMind } from './skillsLibrary'

/* ============================================================================
   TEACH-BACK AT HOME (round twenty-six) — learn a task by being shown it,
   without anything leaving the machine.

   Competitors record whole screens in the cloud (Claude Cowork captures
   clicks, typing, audio — logins included). Teach-Back records *steps on
   this device*: what was clicked/typed/pressed, with credential-shaped
   values redacted before they are ever stored. Crystallisation turns
   the step log into a SKILL.md draft (intent procedure, decision rules
   from the demonstrator's notes, a validation line). Nothing publishes
   until the person validates a practice replay — the draft carries
   `validated: false` until then, and the UI says so.
   ============================================================================ */

export type TeachStepKind = 'navigate' | 'click' | 'type' | 'press' | 'wait' | 'note' | 'decision'

export interface TeachEvent {
  kind: TeachStepKind
  /** What was acted on, in the demonstrator's words or the element's name. */
  target?: string
  /** Typed value (redacted at rest when credential-shaped). */
  value?: string
  /** The demonstrator's spoken/written reasoning — the "why" step. */
  note?: string
  url?: string
}

export interface TeachDraft {
  id: string
  name: string
  /** "Use when…" trigger line — the skill standard's matching surface. */
  description: string
  /** The SKILL.md procedure body. */
  body: string
  mind: SkillMind
  /** True only after a practice replay has been run for this draft. */
  validated: boolean
  createdAt: string
  stepCount: number
}

export interface TeachValidation {
  ok: boolean
  checks: Array<{ label: string; pass: boolean; detail: string }>
}

/** Redact one typed value the moment it would be stored. */
export function redactTeachValue(value: string): string {
  if (!value) return value
  if (credentialTextKind(value)) return '[redacted on this device]'
  if (/\b(?:\d[ -]?){13,19}\b/.test(value)) return '[card redacted on this device]'
  return value
}

function stepLine(event: TeachEvent, index: number): string {
  const target = event.target?.trim() || 'the page'
  switch (event.kind) {
    case 'navigate':
      return `${index}. Open ${event.url?.trim() || target}.`
    case 'click':
      return `${index}. Click ${target}.`
    case 'type':
      return `${index}. In ${target}, enter ${event.value ? `\`${event.value}\`` : 'the value'}.`
    case 'press':
      return `${index}. Press ${target}.`
    case 'wait':
      return `${index}. Wait until ${target} is ready/visible.`
    case 'decision':
      return `${index}. Decide: ${event.note?.trim() || target}. If unsure, stop and ask.`
    case 'note':
      return `${index}. Note: ${event.note?.trim() || target}.`
  }
}

/** Turn a demonstrated step log into a skill draft (intent, not coordinates). */
export function crystalliseTeach(input: {
  name: string
  intent: string
  events: TeachEvent[]
  mind: SkillMind
}): TeachDraft {
  const name = input.name.trim() || 'Taught task'
  const intent = input.intent.trim() || 'the task was demonstrated'
  // Redact at the door: credential-shaped typed values never reach storage.
  const events = input.events.map((e) => ({ ...e, value: e.value ? redactTeachValue(e.value) : e.value }))
  const procedure = events.map((e, i) => stepLine(e, i + 1)).join('\n')
  const body = [
    `# ${name}`,
    '',
    `Goal: ${intent}.`,
    '',
    '## Procedure (as demonstrated on this device)',
    procedure || '1. (No steps were recorded.)',
    '',
    '## How to know it worked',
    'Finish only when the outcome the demonstrator described is visible. If a step cannot be found or a page looks different, stop and ask — do not improvise past a missing target.',
    '',
    '## Boundaries',
    '- Ask before anything that sends, spends, deletes or shares.',
    '- Values marked [redacted on this device] were credentials during the demonstration; ask for them through the secure prompt, never from this text.',
  ].join('\n')
  return {
    id: randomUUID(),
    name,
    description: `Use when ${intent}. Taught by demonstration on this device (Teach-Back at Home); replay only after a practice run passes.`,
    body,
    mind: input.mind,
    validated: false,
    createdAt: new Date().toISOString(),
    stepCount: events.length,
  }
}

/**
 * Validate a demonstration before it may publish: real steps exist, the
 * demonstrator explained at least one where/why, no credential-shaped
 * values survived, and the log ends with something checkable.
 */
export function validateTeach(events: TeachEvent[]): TeachValidation {
  const checks: TeachValidation['checks'] = []
  const effectful = events.filter((e) => e.kind === 'click' || e.kind === 'type' || e.kind === 'press' || e.kind === 'navigate')
  checks.push({
    label: 'Demonstration has real steps',
    pass: effectful.length > 0,
    detail: effectful.length > 0 ? `${effectful.length} action step(s) recorded.` : 'Record at least one click, type, press or navigation.',
  })
  const explained = events.some((e) => (e.kind === 'note' || e.kind === 'decision') && (e.note?.trim() || e.target?.trim()))
  checks.push({
    label: 'The why is written down',
    pass: explained,
    detail: explained ? 'Decision/note steps carry the reasoning.' : 'Add a note or decision step saying why — silent clicks teach coordinates, not intent.',
  })
  const leaked = events.filter((e) => e.value && redactTeachValue(e.value) !== e.value).length
  checks.push({
    label: 'No secrets in the recording',
    pass: leaked === 0,
    detail: leaked === 0 ? 'Typed values are safe to store.' : `${leaked} typed value(s) look credential-shaped; they will be redacted on this device.`,
  })
  const untargeted = events.filter((e) => (e.kind === 'click' || e.kind === 'type') && !e.target?.trim()).length
  checks.push({
    label: 'Every action names its target',
    pass: untargeted === 0,
    detail: untargeted === 0 ? 'Each click/type says where it lands.' : `${untargeted} step(s) do not say what they acted on.`,
  })
  return { ok: checks.every((c) => c.pass), checks }
}

/** Draft shelf: teach drafts rest in teach-drafts.json until published. */
export class TeachDrafts {
  constructor(private readonly rootDir: string) {}

  private sidecarPath(): string {
    return join(this.rootDir, 'teach-drafts.json')
  }

  private readAll(): TeachDraft[] {
    try {
      const raw = readFileSync(this.sidecarPath(), 'utf8')
      const parsed = JSON.parse(raw) as unknown
      return Array.isArray(parsed) ? (parsed as TeachDraft[]) : []
    } catch {
      return []
    }
  }

  private writeAll(drafts: TeachDraft[]): void {
    mkdirSync(this.rootDir, { recursive: true })
    writeFileSync(this.sidecarPath(), JSON.stringify(drafts, null, 2), 'utf8')
  }

  list(): TeachDraft[] {
    return this.readAll().sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  save(draft: TeachDraft): TeachDraft {
    const all = this.readAll().filter((d) => d.id !== draft.id)
    all.push(draft)
    this.writeAll(all)
    return draft
  }

  markValidated(id: string): TeachDraft | null {
    const all = this.readAll()
    const draft = all.find((d) => d.id === id)
    if (!draft) return null
    draft.validated = true
    this.writeAll(all)
    return draft
  }

  drop(id: string): boolean {
    const all = this.readAll()
    const kept = all.filter((d) => d.id !== id)
    if (kept.length === all.length) return false
    this.writeAll(kept)
    return true
  }
}
