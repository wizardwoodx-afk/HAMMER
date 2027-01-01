import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { Task } from '@shared/types'
import { atomicWriteFile } from '../atomic'
import { memoryService } from './memory'

export interface AutoMemoryFact {
  category: 'architecture' | 'preference' | 'pattern' | 'solution'
  text: string
  confidence: number
}

const PREFERENCE_PATTERNS = [
  /(?:i prefer|always prefer|please always|always use|never use|make sure to|do not|don't ever|from now on)\s+([^.\n]+)/i,
  /(?:my name is|i am an?|call me)\s+([^.\n]+)/i,
  /(?:preferred language is|code in|write in)\s+([^.\n]+)/i
]

const ARCHITECTURE_PATTERNS = [
  /(?:project uses|built with|framework is|tech stack includes)\s+([^.\n]+)/i,
  /(?:package manager is|use pnpm|use npm|use yarn|use bun)\s+([^.\n]+)?/i,
  /(?:test framework is|tests run with|run tests using)\s+([^.\n]+)/i,
  /(?:build command is|pack command is)\s+([^.\n]+)/i
]

const SOLUTION_PATTERNS = [
  /(?:the fix (?:is|was)|resolved by|root cause (?:is|was)|solution:?)\s+([^.\n]+)/i,
  /(?:workaround for|workaround:?)\s+([^.\n]+)/i
]

// Content above this line in MEMORY.md belongs to the human; below is regenerated each sync.
const AUTO_MEMORY_MARKER = '<!-- selfimpulse:auto-memory -->'

export class AutoMemoryService {
  private enabled: boolean = true

  isEnabled(): boolean {
    return this.enabled
  }

  setEnabled(value: boolean): void {
    this.enabled = value
  }

  extractFacts(task: Task): AutoMemoryFact[] {
    const facts: AutoMemoryFact[] = []
    const seen = new Set<string>()

    const addFact = (category: AutoMemoryFact['category'], text: string, confidence: number) => {
      const clean = text.trim().replace(/^[:,\s-]+/, '')
      if (clean.length < 10 || clean.length > 500) return
      const key = clean.toLowerCase()
      if (seen.has(key)) return
      seen.add(key)
      facts.push({ category, text: clean, confidence })
    }

    // User messages carry preferences, assistant text carries architecture and solutions.
    for (const msg of task.messages) {
      if (msg.role === 'user' && msg.content) {
        for (const pattern of PREFERENCE_PATTERNS) {
          const match = pattern.exec(msg.content)
          if (match && match[0]) {
            addFact('preference', match[0].trim(), 0.9)
          }
        }
      }
    }

    for (const msg of task.messages) {
      if (msg.role === 'assistant' && msg.content) {
        for (const pattern of ARCHITECTURE_PATTERNS) {
          const match = pattern.exec(msg.content)
          if (match && match[0]) {
            addFact('architecture', match[0].trim(), 0.85)
          }
        }
        for (const pattern of SOLUTION_PATTERNS) {
          const match = pattern.exec(msg.content)
          if (match && match[0]) {
            addFact('solution', match[0].trim(), 0.88)
          }
        }
      }
    }

    for (const step of task.steps || []) {
      if (step.tool === 'read_file' && step.args && typeof step.args === 'object') {
        const filePath = String((step.args as Record<string, unknown>).path || '')
        if (filePath.endsWith('package.json') && step.output) {
          try {
            const pkg = JSON.parse(step.output)
            if (pkg.name) {
              addFact('architecture', `Project name is "${pkg.name}" (version: ${pkg.version || 'unknown'})`, 0.95)
            }
            if (pkg.scripts?.test) {
              addFact('architecture', `Test command is \`${pkg.scripts.test}\``, 0.95)
            }
            if (pkg.scripts?.build) {
              addFact('architecture', `Build command is \`${pkg.scripts.build}\``, 0.95)
            }
          } catch {
            /* ignore parse errors */
          }
        }
      }
    }

    return facts
  }

  async processTask(task: Task): Promise<{ savedCount: number; facts: AutoMemoryFact[] }> {
    if (!this.enabled) return { savedCount: 0, facts: [] }

    const facts = this.extractFacts(task)
    if (facts.length === 0) return { savedCount: 0, facts: [] }

    const workspace = task.folders && task.folders[0] ? task.folders[0] : undefined
    let existing: { text: string }[]
    try {
      existing = await memoryService.list()
    } catch {
      existing = []
    }
    const existingTexts = new Set(existing.map((n) => n.text.toLowerCase().trim()))

    let savedCount = 0
    for (const fact of facts) {
      if (existingTexts.has(fact.text.toLowerCase().trim())) continue

      const scope = fact.category === 'preference' ? 'global' : workspace ? 'workspace' : 'global'
      try {
        await memoryService.add(
          {
            text: fact.text,
            scope,
            scopeRef: scope === 'workspace' ? workspace : undefined,
            tags: ['auto-learned', fact.category]
          },
          'captain'
        )
        savedCount++
        existingTexts.add(fact.text.toLowerCase().trim())
      } catch (err) {
        console.warn('[AutoMemory] failed to save learned fact:', err instanceof Error ? err.message : err)
      }
    }

    if (workspace) {
      await this.syncWorkspaceMemory(workspace).catch(() => undefined)
    }

    return { savedCount, facts }
  }

  /**
   * Sync workspace-scoped memories into the auto-managed section of
   * <workspace>/MEMORY.md, preserving any human-authored content above the marker.
   */
  async syncWorkspaceMemory(workspacePath: string): Promise<string | null> {
    try {
      let allNotes: { text: string; scope: string; scopeRef?: string; tags?: string[] }[] = []
      try {
        allNotes = await memoryService.list()
      } catch {
        allNotes = []
      }
      const sep = process.platform === 'win32' ? '\\' : '/'
      const withSep = (p: string): string => p.replace(/[\\/]+$/, '') + sep
      const workspaceNotes = allNotes.filter(
        (n) => n.scope === 'workspace' && n.scopeRef && (
          n.scopeRef === workspacePath ||
          workspacePath.startsWith(withSep(n.scopeRef)) ||
          n.scopeRef.startsWith(withSep(workspacePath))
        )
      )

      const globalPreferences = allNotes.filter(
        (n) => n.scope === 'global' && n.tags?.includes('preference')
      )

      if (workspaceNotes.length === 0 && globalPreferences.length === 0) {
        return null
      }

      const archNotes = workspaceNotes.filter((n) => n.tags?.includes('architecture'))
      const solNotes = workspaceNotes.filter((n) => n.tags?.includes('solution'))
      const otherNotes = workspaceNotes.filter(
        (n) => !n.tags?.includes('architecture') && !n.tags?.includes('solution')
      )

      let md = `# Workspace Memory\n\n`
      md += `*This document is automatically maintained by SelfImpulse Agent.* Last synchronized: ${new Date().toISOString()}\n\n`

      if (archNotes.length > 0) {
        md += `## Architecture & Tech Stack\n`
        for (const n of archNotes) md += `- ${n.text}\n`
        md += `\n`
      }

      if (solNotes.length > 0) {
        md += `## Solved Patterns & Workarounds\n`
        for (const n of solNotes) md += `- ${n.text}\n`
        md += `\n`
      }

      if (otherNotes.length > 0) {
        md += `## Project Notes\n`
        for (const n of otherNotes) md += `- ${n.text}\n`
        md += `\n`
      }

      if (globalPreferences.length > 0) {
        md += `## User Directives & Preferences\n`
        for (const n of globalPreferences) md += `- ${n.text}\n`
        md += `\n`
      }

      const memoryFilePath = join(workspacePath, 'MEMORY.md')
      let merged = md
      try {
        const existing = await fs.readFile(memoryFilePath, 'utf8')
        const marker = AUTO_MEMORY_MARKER
        const markerIndex = existing.indexOf(marker)
        if (markerIndex >= 0) {
          merged = existing.slice(0, markerIndex) + marker + '\n\n' + md
        } else {
          merged = existing.replace(/\n*$/, '\n\n') + marker + '\n\n' + md
        }
      } catch {
        // No existing MEMORY.md; the generated content is the whole file.
      }
      await atomicWriteFile(memoryFilePath, merged)
      return memoryFilePath
    } catch (err) {
      console.warn('[AutoMemory] Failed to sync MEMORY.md to workspace:', err)
      return null
    }
  }

  async loadWorkspaceMemory(workspacePath: string): Promise<string | null> {
    try {
      const memoryFilePath = join(workspacePath, 'MEMORY.md')
      return await fs.readFile(memoryFilePath, 'utf8')
    } catch {
      return null
    }
  }
}

export const autoMemoryService = new AutoMemoryService()
