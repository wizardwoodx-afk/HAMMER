import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatMessage, Task } from '@shared/types'

const paths = vi.hoisted(() => ({ root: '' }))
vi.mock('../../paths', () => ({ getPaths: () => paths }))

import { attendantTools } from './attendantTools'
import type { ToolContext } from './types'
import { attendantStore } from '../../attendant/store'
import { attendantPromptBlock } from '../../attendant/recall'

let root: string
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'si-attendant-tools-'))
  paths.root = root
  await attendantStore.clearAll()
})
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

const NOW = Date.parse('2026-06-15T12:00:00.000Z')

function context(messages: ChatMessage[]): ToolContext {
  const task = { id: 'task-tools', messages, folders: [], steps: [], artifacts: [] } as unknown as Task
  return {
    task,
    workspace: root,
    roots: [],
    allowShell: false,
    addArtifact: async () => null,
    setBrowser: () => undefined,
    setPlan: () => undefined,
    toast: () => undefined
  }
}

function user(id: string, content: string): ChatMessage {
  return { id, role: 'user', content, createdAt: new Date(NOW).toISOString() }
}

const review = attendantTools.find((tool) => tool.name === 'attendant_review')!
const record = attendantTools.find((tool) => tool.name === 'attendant_record')!
const forget = attendantTools.find((tool) => tool.name === 'attendant_forget')!

describe('attendant tools', () => {
  it('refuses a claim it cannot trace to the conversation, and writes nothing', async () => {
    const ctx = context([user('m1', 'Keep the answers short please.')])
    const result = await record.execute(
      { category: 'preference', claim: 'They prefer short answers.', quote: 'I always want long detailed briefings', supersedes: undefined },
      ctx
    )
    expect(result.isError).toBe(true)
    expect(result.content).toContain('not in this conversation')
    expect((await attendantStore.get()).observations).toHaveLength(0)
  })

  it('records what the person actually said, shows it back, and deletes it for good', async () => {
    const ctx = context([user('m7', 'I am a nurse at the children’s hospital, so keep the answers short.')])
    const written = await record.execute({ category: 'role', claim: 'They told us they are a nurse.', quote: 'I am a nurse at the children' }, ctx)
    expect(written.isError).toBeFalsy()
    const profile = await attendantStore.get()
    expect(profile.observations).toHaveLength(1)
    expect(profile.observations[0]).toMatchObject({ category: 'role', source: 'stated', evidence: ['m7'] })
    expect(attendantPromptBlock(profile, NOW)).toContain('They told us they are a nurse.')

    const shown = await review.execute({}, ctx)
    expect(shown.content).toContain('acts on 1 of them')
    expect(shown.content).toContain('m7')

    const id = profile.observations[0].id
    expect((await forget.execute({ id }, ctx)).content).toContain('Deleted')
    expect((await attendantStore.get()).observations).toHaveLength(0)
    expect(attendantPromptBlock(await attendantStore.get(), NOW)).toBe('')
    expect((await forget.execute({ id }, ctx)).isError).toBe(true)
  })

  it('supersedes an old line when the person says it is wrong', async () => {
    const said = await record.execute({ category: 'preference', claim: 'They asked for PDF output.', quote: 'always send me the PDF' }, context([user('m1', 'Please always send me the PDF.')]))
    expect(said.isError).toBeFalsy()
    const prior = (await attendantStore.get()).observations[0]
    const ctx = context([user('m2', 'Actually the PDFs are too heavy, use plain text from now on.')])
    const corrected = await record.execute(
      { category: 'preference', claim: 'They corrected it: plain text, not PDF.', quote: 'the PDFs are too heavy, use plain text', supersedes: prior.id },
      ctx
    )
    expect(corrected.isError).toBeFalsy()
    const profile = await attendantStore.get()
    const replacement = profile.observations.find((obs) => obs.source === 'corrected')!
    expect(replacement.evidence).toEqual(['m1', 'm2'])
    expect(profile.observations.find((obs) => obs.id === prior.id)!.supersededById).toBe(replacement.id)
    expect(attendantPromptBlock(profile, NOW)).toContain('plain text, not PDF')
    const view = await review.execute({}, ctx)
    expect(view.content).toContain('superseded')
  })

  it('says there is nothing to show before anything is formed', async () => {
    const empty = await review.execute({}, context([]))
    expect(empty.content).toContain('no view of the person yet')
  })
})
