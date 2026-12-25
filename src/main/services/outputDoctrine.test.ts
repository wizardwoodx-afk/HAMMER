import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { PublicSettings, Task } from '@shared/types'
import {
  ARTIFACT_DOCTRINE_TRIGGERS,
  DOCTRINE_CHAR_BUDGET,
  matchDoctrineSkillIds,
  renderOutputDoctrine
} from './outputDoctrine'
import { buildSystemPrompt } from '../agent/prompt'

/*
 * Golden gates for the in-built craft contracts. The owner's ask is exactly
 * this: the user says "make a PPT", the deck tool fires, and the premium
 * doctrine rides along without anyone asking for it. Each tool therefore gets
 * one test proving the matching skill is detected, read from the real shipped
 * SKILL.md, and lands in the assembled system prompt.
 */

const settings = {
  agentName: 'Vesta',
  defaultProviderId: 'p1',
  defaultModel: 'model-a',
  customInstructions: ''
} as unknown as PublicSettings

function taskFixture(overrides: Partial<Task> = {}): Task {
  return {
    id: 't1',
    title: 'A task',
    objective: 'Do the thing',
    mode: 'cowork',
    permissionMode: 'auto',
    folders: [],
    messages: [],
    steps: [],
    artifacts: [],
    ...overrides
  } as unknown as Task
}

/** Reads the real shipped contract from the bundled skills tree. */
function readShippedContract(skillId: string): string {
  const raw = readFileSync(resolve(process.cwd(), 'resources/skills', skillId, 'SKILL.md'), 'utf8')
  const body = raw.replace(/^---[\s\S]*?---\s*/, '')
  return body.trim()
}

const TOOL_TO_SKILL: Record<string, string> = {
  create_presentation: 'si-craft-presentation',
  create_document: 'si-craft-word-document',
  create_spreadsheet: 'si-craft-spreadsheet',
  create_pdf: 'si-craft-pdf-report',
  convert_document: 'si-craft-pdf-report'
}

describe('craft-contract detection (pure)', () => {
  for (const [tool, skillId] of Object.entries(TOOL_TO_SKILL)) {
    it(`maps the ${tool} tool to ${skillId}`, () => {
      const ids = matchDoctrineSkillIds({
        toolNames: [tool],
        fileNames: [],
        intentText: 'put together something for friday'
      })
      expect(ids).toContain(skillId)
    })
  }

  it('maps an .html write_file artifact to the HTML artifact craft contract', () => {
    const ids = matchDoctrineSkillIds({
      toolNames: ['write_file'],
      fileNames: ['quarterly-review.html'],
      intentText: 'save the summary'
    })
    expect(ids).toContain('si-craft-html-artifact')
  })

  it('maps a .md deliverable to the Markdown craft contract', () => {
    const ids = matchDoctrineSkillIds({
      toolNames: ['write_file'],
      fileNames: ['handoff.md'],
      intentText: 'write it up'
    })
    expect(ids).toContain('si-craft-markdown-deliverable')
  })

  it('fires on the user\'s own words before any tool has run', () => {
    const ids = matchDoctrineSkillIds({
      toolNames: [],
      fileNames: [],
      intentText: 'make a PPT for the board'
    })
    expect(ids).toContain('si-craft-presentation')
  })

  it('stays silent for a plain question with no deliverable in sight', () => {
    expect(
      matchDoctrineSkillIds({
        toolNames: ['web_search'],
        fileNames: [],
        intentText: 'what does TTFB mean'
      })
    ).toEqual([])
  })

  it('every declared trigger ships a real SKILL.md', () => {
    for (const trigger of ARTIFACT_DOCTRINE_TRIGGERS) {
      expect(readShippedContract(trigger.skillId).length, trigger.skillId).toBeGreaterThan(600)
    }
  })
})

describe('craft contracts in the assembled prompt (golden, per tool)', () => {
  const cases = [
    { tool: 'create_presentation', skill: 'si-craft-presentation', marker: 'Verdict-red rule' },
    { tool: 'create_document', skill: 'si-craft-word-document', marker: '65–75' },
    { tool: 'create_spreadsheet', skill: 'si-craft-spreadsheet', marker: 'tabular figures' },
    { tool: 'create_pdf', skill: 'si-craft-pdf-report', marker: 'Widow/orphan' },
    { tool: 'convert_document', skill: 'si-craft-pdf-report', marker: 'footnote block' }
  ]

  for (const testCase of cases) {
    it(`attaches ${testCase.skill} to the system prompt when ${testCase.tool} is in play`, async () => {
      const task = taskFixture({
        title: `ship the ${testCase.tool} artifact`,
        steps: [{ id: 's1', tool: testCase.tool, title: 'use the tool', status: 'ok' }] as Task['steps']
      })
      const doctrine = await renderOutputDoctrine(task, 'use the tool', async (id) =>
        id === testCase.skill ? readShippedContract(id) : null
      )
      expect(doctrine).toContain('# Deliverable design contracts')
      expect(doctrine).toContain(testCase.marker)
      const prompt = buildSystemPrompt({ task, workspace: 'C:\\work', settings, doctrine })
      expect(prompt).toContain('# Deliverable design contracts')
      expect(prompt).toContain(`Contract: ${testCase.skill}`)
      expect(prompt).toContain(testCase.marker)
    })
  }

  it('attaches the HTML and Markdown contracts from a write_file step argument', async () => {
    const task = taskFixture({
      steps: [
        {
          id: 's1',
          tool: 'write_file',
          title: 'Write one-pager',
          status: 'ok',
          args: { path: 'artifacts/one-pager.html' }
        }
      ] as Task['steps']
    })
    const doctrine = await renderOutputDoctrine(task, 'a page is fine', async (id) =>
      id === 'si-craft-html-artifact' ? readShippedContract(id) : null
    )
    expect(doctrine).toContain('--verdict-red')
  })

  it('keeps every contract within the doctrine character budget', async () => {
    const task = taskFixture({
      title: 'deck, workbook, doc, pdf, page and readme — all of them',
      objective: 'a presentation, a spreadsheet, a word document, a pdf, an html page and markdown notes',
      steps: Object.keys(TOOL_TO_SKILL).map((tool, index) => ({
        id: `s${index}`,
        tool,
        title: tool,
        status: 'ok'
      })) as Task['steps']
    })
    const doctrine = await renderOutputDoctrine(task, '', async (id) => {
      try {
        return readShippedContract(id)
      } catch {
        return null
      }
    })
    expect(doctrine.length).toBeLessThanOrEqual(DOCTRINE_CHAR_BUDGET + 600)
  })

  it('is fail-safe: an unreadable contract yields no doctrine and no throw', async () => {
    const task = taskFixture({
      title: 'make a deck',
      steps: [{ id: 's1', tool: 'create_presentation', title: 'deck', status: 'ok' }] as Task['steps']
    })
    const doctrine = await renderOutputDoctrine(task, 'make a deck', async () => {
      throw new Error('skill file absent')
    })
    expect(doctrine).toBe('')
    const prompt = buildSystemPrompt({ task, workspace: 'C:\\work', settings, doctrine })
    expect(prompt).not.toContain('# Deliverable design contracts')
    expect(prompt).toContain('You are Vesta')
  })
})
