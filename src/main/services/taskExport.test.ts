import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AttachmentRef, ChatMessage, Task } from '@shared/types'

const dialogStub = vi.hoisted(() => ({ showSaveDialog: vi.fn() }))

vi.mock('electron', () => ({ dialog: dialogStub }))

import { buildTranscript, exportTranscript } from './taskExport'

const attachment = (name: string): AttachmentRef => ({
  id: `attachment_1`,
  name,
  path: `C:/somewhere/${name}`,
  size: 10,
  mimeType: 'image/png'
})

function turn(
  id: string,
  role: ChatMessage['role'],
  content: string,
  patch: Partial<ChatMessage> = {}
): ChatMessage {
  return { id, role, content, createdAt: '2026-01-01T09:30:00.000Z', ...patch }
}

function conversationTask(messages: ChatMessage[], patch: Partial<Task> = {}): Task {
  return {
    id: 'task_1',
    title: 'Write the report',
    objective: 'Draft the quarterly report',
    mode: 'chat',
    status: 'done',
    permissionMode: 'manual',
    folders: [],
    messages,
    steps: [],
    plan: [],
    artifacts: [],
    createdAt: '2026-01-01T09:00:00.000Z',
    updatedAt: '2026-01-02T09:00:00.000Z',
    ...patch
  }
}

let root = ''

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'selfimpulse-task-export-'))
  dialogStub.showSaveDialog.mockReset()
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('transcript markdown', () => {
  it('names the task, states what it was for, and keeps the spoken turns', () => {
    const { markdown, turns } = buildTranscript(
      conversationTask([
        turn('m1', 'user', 'Start the draft', { attachments: [attachment('brief.png')] }),
        turn('m2', 'tool', '{ "ok": true }'),
        turn('m3', 'system', ''),
        turn('m4', 'assistant', 'Hidden from the reader', { hidden: true }),
        turn('m5', 'assistant', '   '),
        turn('m6', 'assistant', 'Here is the draft.')
      ]),
      'Atlas'
    )

    expect(turns).toBe(2)
    expect(markdown).toContain('# Write the report')
    expect(markdown).toContain('Draft the quarterly report')
    expect(markdown).toContain('## You')
    expect(markdown).toContain('## Atlas')
    expect(markdown).toContain('Attached: brief.png')
    expect(markdown).toContain('Here is the draft.')
    // Tool chatter and bubbles with nothing in them are not a conversation.
    expect(markdown).not.toContain('{ "ok": true }')
    expect(markdown).not.toContain('Hidden from the reader')
  })

  it('stamps the hour the turn was made', () => {
    const { markdown } = buildTranscript(
      conversationTask([turn('m1', 'user', 'Start', { createdAt: '2026-01-01T09:30:00.000Z' })]),
      'Atlas'
    )
    expect(markdown).toContain('_2026-01-01 09:30_')
  })
})

describe('writing the transcript where the user chose', () => {
  it('writes the chosen path and reports what it holds', async () => {
    const target = join(root, 'report.md')
    dialogStub.showSaveDialog.mockResolvedValue({ canceled: false, filePath: target })

    const result = await exportTranscript(
      conversationTask([turn('m1', 'user', 'Start the draft'), turn('m2', 'assistant', 'Done.')]),
      'Atlas'
    )

    expect(result).toEqual({ path: target, messages: 2 })
    expect(await fs.readFile(target, 'utf8')).toContain('## You')
    expect(dialogStub.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Export conversation', defaultPath: 'write-the-report.md' })
    )
  })

  it('writes nothing when the dialog is backed out of', async () => {
    dialogStub.showSaveDialog.mockResolvedValue({ canceled: true, filePath: undefined })
    const result = await exportTranscript(conversationTask([turn('m1', 'user', 'Start')]), 'Atlas')

    expect(result).toBeNull()
    expect(await fs.readdir(root)).toEqual([])
  })
})
