import { describe, it, expect, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const paths = vi.hoisted(() => ({ memoriesFile: '' }))
vi.mock('../paths', () => ({ getPaths: () => paths }))

import { autoMemoryService } from './autoMemory'
import { autoSkillService } from './autoSkill'
import type { ChatMessage, StepRecord, Task } from '@shared/types'

const stamp = new Date().toISOString()

function taskFixture(id: string, title: string): Task {
  return {
    id,
    title,
    objective: title,
    mode: 'chat',
    status: 'done',
    permissionMode: 'manual',
    plan: [],
    artifacts: [],
    folders: ['D:\\fake-workspace'],
    createdAt: stamp,
    updatedAt: stamp
  } as unknown as Task
}

function message(role: ChatMessage['role'], content: string): ChatMessage {
  return { id: `msg-${role}-${content.length}`, role, content, createdAt: stamp }
}

function step(overrides: Partial<StepRecord> & Pick<StepRecord, 'id' | 'tool' | 'title'>): StepRecord {
  return { status: 'ok', startedAt: stamp, ...overrides }
}

describe('AutoMemoryService', () => {
  it('extracts architecture and directives from completed task messages and package.json reads', () => {
    const mockTask: Task = {
      ...taskFixture('task-test-memory', 'Setup project'),
      messages: [
        message('user', 'Always prefer pnpm over npm and remember that we need strict TypeScript.'),
        message('assistant', 'This project uses Vite 6 with React 19. Fixed the issue by updating packages.')
      ],
      steps: [
        step({
          id: 'step-1',
          tool: 'read_file',
          title: 'Read package.json',
          args: { path: '/workspace/package.json' },
          output: JSON.stringify({
            name: 'selfimpulse-core',
            version: '1.0.0',
            scripts: {
              test: 'vitest run',
              build: 'vite build'
            }
          })
        })
      ]
    }

    const facts = autoMemoryService.extractFacts(mockTask)
    expect(facts.length).toBeGreaterThan(0)
    const preferences = facts.filter((f) => f.category === 'preference')
    const architecture = facts.filter((f) => f.category === 'architecture')
    expect(preferences.length).toBeGreaterThanOrEqual(1)
    expect(architecture.length).toBeGreaterThanOrEqual(1)
    expect(architecture.some((a) => a.text.includes('selfimpulse-core'))).toBe(true)
    expect(architecture.some((a) => a.text.includes('vitest run'))).toBe(true)
  })
})

describe('AutoSkillService', () => {
  it('extracts skill candidates from task workflow patterns and steps', () => {
    const mockTask: Task = {
      ...taskFixture('task-test-skill', 'Procedure for deploying cloud functions'),
      messages: [
        message('user', 'Here is the procedure for deploying cloud functions'),
        message('assistant', 'Executing deployment steps now.')
      ],
      steps: [
        step({ id: 'step-1', tool: 'run_command', title: 'Build application', detail: 'npm run build' }),
        step({ id: 'step-2', tool: 'run_command', title: 'Run test suite', detail: 'npm test' }),
        step({ id: 'step-3', tool: 'run_command', title: 'Deploy to Cloud', detail: 'gcloud app deploy' })
      ]
    }

    const candidate = autoSkillService.extractSkillCandidate(mockTask)
    expect(candidate).not.toBeNull()
    if (candidate) {
      expect(candidate.name).toBe('deploying-cloud-functions')
      expect(candidate.instructions).toContain('Workflow Procedure')
      expect(candidate.instructions).toContain('Deploy to Cloud')
      expect(candidate.description).toContain('Automated procedure')
    }
  })

  it('does not synthesize a candidate when no workflow signal exists in the prompt', () => {
    const mockTask: Task = {
      ...taskFixture('task-test-nosignal', 'Fix the layout bug'),
      messages: [message('user', 'The sidebar overlaps the footer on small screens.')],
      steps: [
        step({ id: 'step-1', tool: 'read_file', title: 'Read styles', detail: 'styles.css' }),
        step({ id: 'step-2', tool: 'edit_file', title: 'Fix overlap', detail: 'styles.css' }),
        step({ id: 'step-3', tool: 'run_command', title: 'Verify', detail: 'npm test' })
      ]
    }
    expect(autoSkillService.extractSkillCandidate(mockTask)).toBeNull()
  })
})

describe('syncWorkspaceMemory', () => {
  it('preserves human-authored MEMORY.md content and keeps one managed section', async () => {
    const root = await fs.mkdtemp(join(tmpdir(), 'si-automem-'))
    try {
      paths.memoriesFile = join(root, 'memories.json')
      await fs.writeFile(
        paths.memoriesFile,
        JSON.stringify([
          {
            id: 'note-arch',
            text: 'Project uses Vite 6',
            scope: 'workspace',
            scopeRef: root,
            tags: ['architecture'],
            source: 'captain',
            createdAt: '2025-01-01T00:00:00.000Z',
            updatedAt: '2025-01-01T00:00:00.000Z'
          }
        ])
      )
      const workspace = join(root, 'repo')
      await fs.mkdir(workspace)
      await fs.writeFile(join(workspace, 'MEMORY.md'), '# My notes\n\nHandwritten rules that must survive.\n', 'utf8')

      const written = await autoMemoryService.syncWorkspaceMemory(workspace)
      expect(written).toBe(join(workspace, 'MEMORY.md'))
      const first = await fs.readFile(written!, 'utf8')
      expect(first.startsWith('# My notes')).toBe(true)
      expect(first).toContain('Handwritten rules that must survive.')
      expect(first).toContain('<!-- selfimpulse:auto-memory -->')
      expect(first).toContain('Project uses Vite 6')

      await autoMemoryService.syncWorkspaceMemory(workspace)
      const second = await fs.readFile(written!, 'utf8')
      expect(second).toContain('Handwritten rules that must survive.')
      expect((second.match(/<!-- selfimpulse:auto-memory -->/g) || []).length).toBe(1)
      expect((second.match(/Project uses Vite 6/g) || []).length).toBe(1)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})
