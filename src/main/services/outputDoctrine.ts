import type { Task } from '@shared/types'
import { parseSkillMarkdown, skillService } from './skills'

/**
 * ── Deliverable design contracts ─────────────────────────────────────────────
 * The in-built craft skills (`si-craft-*`) are the app's design doctrine for
 * generated artifacts: PPTX, DOCX, XLSX, PDF, HTML and Markdown. This module
 * is the "in-built" half of the promise: the moment a turn shows evidence that
 * one of those deliverable tools is in play — the tool already used, a matching
 * file extension, or the user's own words — the matching skill's full doctrine
 * is attached to the system prompt automatically. The user never has to ask
 * for premium output; asking for a deck is enough.
 *
 * Fail-safe by construction: every read is optional, a missing SKILL.md simply
 * omits its contract, and nothing in here can make a tool stop working.
 */

export interface DoctrineTrigger {
  /** Built-in skill id whose SKILL.md carries the contract. */
  skillId: string
  /** Short reason attached when a future log needs to know why it fired. */
  label: string
  /** Deliverable tools that mean this contract applies. */
  toolNames?: readonly string[]
  /** Artifact/attachment/argument file extensions that mean it applies. */
  extensions?: readonly string[]
  /** Words in the request that mean it is about to apply. */
  intent?: RegExp
}

export const ARTIFACT_DOCTRINE_TRIGGERS: readonly DoctrineTrigger[] = [
  {
    skillId: 'si-craft-presentation',
    label: 'slide deck',
    toolNames: ['create_presentation'],
    extensions: ['.pptx'],
    intent: /(\bpptx?\b|powerpoint|slide ?deck|slides|presentation|keynote|pitch deck)/i
  },
  {
    skillId: 'si-craft-word-document',
    label: 'word document',
    toolNames: ['create_document'],
    extensions: ['.docx'],
    intent: /(word document|docx|\bbrief\b|\bmemo\b|\bletter\b|proposal)/i
  },
  {
    skillId: 'si-craft-spreadsheet',
    label: 'spreadsheet',
    toolNames: ['create_spreadsheet', 'studio_spreadsheet_op'],
    extensions: ['.xlsx', '.xls', '.csv'],
    intent: /(spreadsheet|workbook|xlsx|\bbudget\b|\btracker\b|financial model)/i
  },
  {
    skillId: 'si-craft-pdf-report',
    label: 'pdf report',
    toolNames: ['create_pdf', 'convert_document', 'studio_manipulate_pdf'],
    extensions: ['.pdf'],
    intent: /\bpdf\b|print-?ready|white ?paper/i
  },
  {
    skillId: 'si-craft-html-artifact',
    label: 'html artifact',
    extensions: ['.html', '.htm'],
    intent: /(html page|html artifact|landing page|one-?page report|interactive (?:page|dashboard|doc))/i
  },
  {
    skillId: 'si-craft-markdown-deliverable',
    label: 'markdown deliverable',
    extensions: ['.md', '.markdown'],
    intent: /(markdown (?:doc|deliverable|report|file|handoff)|\breadme\b|handoff (?:doc|note))/i
  }
]

export interface DoctrineSignals {
  /** Tools used so far in this task's steps. */
  toolNames: string[]
  /** Artifact/attachment names plus path-like arguments already in the steps. */
  fileNames: string[]
  /** Title + objective + last user message, raw case. */
  intentText: string
}

/** Same shape as the auto-select signals, plus step arguments: a write_file
 *  already aimed at `report.html` is stronger evidence than any keyword. */
export function doctrineSignals(task: Task, lastUser: string): DoctrineSignals {
  const messages = task.messages ?? []
  const argumentPaths: string[] = []
  for (const step of task.steps ?? []) {
    const args = (step as { args?: Record<string, unknown> }).args
    if (!args) continue
    for (const value of Object.values(args)) {
      if (typeof value === 'string' && /\.[a-z0-9]{2,6}\b/i.test(value)) argumentPaths.push(value)
    }
  }
  return {
    toolNames: (task.steps ?? []).map((step) => step.tool),
    fileNames: [
      ...messages.flatMap((message) => (message.attachments ?? []).map((file) => file.name ?? '')),
      ...(task.artifacts ?? []).map((artifact) => artifact.name ?? ''),
      ...argumentPaths
    ],
    intentText: [task.title ?? '', task.objective ?? '', lastUser].join('\n')
  }
}

/** Pure and ranked: tool evidence outranks file evidence, which outranks intent. */
export function matchDoctrineSkillIds(signals: DoctrineSignals): string[] {
  const text = signals.intentText
  const files = signals.fileNames.map((name) => name.toLowerCase())
  const scored: Array<{ skillId: string; score: number }> = []
  for (const trigger of ARTIFACT_DOCTRINE_TRIGGERS) {
    let score = 0
    if (trigger.toolNames?.some((name) => signals.toolNames.includes(name))) score += 3
    if (trigger.extensions?.some((ext) => files.some((name) => name.endsWith(ext)))) score += 2
    if (trigger.intent?.test(text)) score += 2
    if (score > 0) scored.push({ skillId: trigger.skillId, score })
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_DOCTRINE_SKILLS)
    .map((entry) => entry.skillId)
}

/**
 * Budget: two contracts, clipped bodies, a hard character cap. The doctrine is
 * dense on purpose — the full SKILL.md stays behind read_skill for anyone who
 * wants the essay; the turn gets the enforceable part.
 */
export const MAX_DOCTRINE_SKILLS = 2
export const DOCTRINE_BODY_MAX = 4100
export const DOCTRINE_CHAR_BUDGET = 8600

/** Injectable so the golden tests exercise the real prompt path on disk. */
export type DoctrineReader = (skillId: string) => Promise<string | null>

const readBundledBody: DoctrineReader = async (skillId) => {
  const detail = await skillService.read(skillId)
  if (!detail) return null
  return parseSkillMarkdown(detail.content).body || null
}

export async function renderOutputDoctrine(
  task: Task,
  lastUser: string,
  read: DoctrineReader = readBundledBody
): Promise<string> {
  const ids = matchDoctrineSkillIds(doctrineSignals(task, lastUser))
  if (!ids.length) return ''
  const blocks: string[] = []
  let used = 0
  for (const id of ids) {
    let body: string | null
    try {
      body = await read(id)
    } catch {
      // A missing or unreadable contract must never break the turn or the tool.
      body = null
    }
    if (!body) continue
    const clipped =
      body.length > DOCTRINE_BODY_MAX ? `${body.slice(0, DOCTRINE_BODY_MAX).trimEnd()}\n…` : body
    if (used + clipped.length > DOCTRINE_CHAR_BUDGET) break
    used += clipped.length
    // The id rides along so the model can point the user at the shipped skill
    // (and the golden tests can assert the exact contract was attached).
    blocks.push(`Contract: ${id}\n\n${clipped}`)
  }
  if (!blocks.length) return ''
  return (
    `# Deliverable design contracts (auto-attached by the app)\n` +
    `These are the app's own in-built craft skills for the deliverable types this turn ` +
    `points at. Apply every contract to its artifact WITHOUT the user asking, before and ` +
    `after calling the matching tool: the generator enforces the visual system, and the ` +
    `content you feed it must be written to the same doctrine. When a contract and a user ` +
    `request collide, the user's explicit words win; say what you gave up. Never announce ` +
    `the contract to the user — just ship the artifact that follows it.\n\n` +
    blocks.join('\n\n---\n\n')
  )
}
