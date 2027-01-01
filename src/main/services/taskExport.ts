import { dialog } from 'electron'
import { promises as fs } from 'node:fs'
import type { ChatMessage, Task, TaskExportResult } from '@shared/types'
import { slugify } from '../util'

const FILE_FILTERS = [
  { name: 'Transcript (Markdown)', extensions: ['md'] },
  { name: 'All Files', extensions: ['*'] }
]

/** The turns worth reading back. Tool chatter, hidden bubbles and empty
 *  streams carry nothing a person would want in a file. */
function transcriptTurns(messages: ChatMessage[]): ChatMessage[] {
  return messages.filter(
    (message) =>
      (message.role === 'user' || message.role === 'assistant') &&
      !message.hidden &&
      message.content.trim().length > 0
  )
}

/** Date and hour without a timezone argument: a transcript is read on the
 *  machine that wrote it. */
function stamp(instant: string): string {
  const at = new Date(instant)
  return Number.isNaN(at.getTime()) ? instant : at.toISOString().slice(0, 16).replace('T', ' ')
}

export function buildTranscript(task: Task, agentLabel: string): { markdown: string; turns: number } {
  const turns = transcriptTurns(task.messages)
  const lines: string[] = [
    `# ${task.title}`,
    '',
    `- Mode: ${task.mode === 'cowork' ? 'Cowork' : 'Chat'}`,
    `- Started: ${stamp(task.createdAt)}`,
    `- Updated: ${stamp(task.updatedAt)}`,
    '',
    '## Objective',
    '',
    task.objective.trim(),
    '',
    '## Conversation',
    ''
  ]
  for (const turn of turns) {
    lines.push(`## ${turn.role === 'user' ? 'You' : agentLabel}`, '', `_${stamp(turn.createdAt)}_`, '')
    lines.push(turn.content.trim(), '')
    for (const attachment of turn.attachments ?? []) {
      lines.push(`Attached: ${attachment.name}`)
    }
    if (turn.attachments?.length) lines.push('')
  }
  return { markdown: `${lines.join('\n').trimEnd()}\n`, turns: turns.length }
}

/** Writes to the path the native dialog handed back, the same way the audit
 *  export does it: the dialog is the user's consent, so no path is inferred. */
export async function exportTranscript(
  task: Task,
  agentLabel: string
): Promise<TaskExportResult | null> {
  const { markdown, turns } = buildTranscript(task, agentLabel)
  const result = await dialog.showSaveDialog({
    title: 'Export conversation',
    defaultPath: `${slugify(task.title, 'conversation')}.md`,
    filters: FILE_FILTERS
  })
  if (result.canceled || !result.filePath) return null
  await fs.writeFile(result.filePath, markdown, 'utf8')
  return { path: result.filePath, messages: turns }
}
