import { promises as fs } from 'node:fs'
import { join, isAbsolute, relative } from 'node:path'
import { randomUUID } from 'node:crypto'
import { store } from '../store'
import { contextSpine } from './contextSpine/spineEngine'

export type CognitiveBandwidth = 'Deep Work' | 'Steady Execution' | 'Low Drain'
export type WorkCardUrgency = 'critical' | 'high' | 'medium' | 'low'
export type WorkCardStatus = 'pending' | 'approved' | 'dismissed'

export interface WorkDiscoveryCard {
  id: string
  title: string
  summary: string
  urgency: WorkCardUrgency
  cognitiveBandwidth: CognitiveBandwidth
  evidence: string[]
  suggestedPlan: string[]
  workspacePath?: string
  status: WorkCardStatus
  createdAt: string
  decidedAt?: string
  taskId?: string
}

export class WorkDiscoveryService {
  private cards: Map<string, WorkDiscoveryCard> = new Map()

  /**
   * Proactively scans workspace files and context spine to discover high-leverage work.
   * The workspace must exist and resolve (after symlinks/junctions) inside one of the
   * granted roots; anything else is rejected before any file is read.
   */
  async scanWorkspace(workspacePath: string, grantedRoots: readonly string[]): Promise<WorkDiscoveryCard[]> {
    const resolvedRoots = new Set<string>()
    for (const root of grantedRoots) {
      try {
        resolvedRoots.add(await fs.realpath(root))
      } catch {
        // A missing granted root grants nothing.
      }
    }
    let resolved: string | null = null
    try {
      resolved = await fs.realpath(workspacePath)
    } catch {
      throw new Error(`scanWorkspace: workspace path does not exist: ${workspacePath}`)
    }
    const isGranted = [...resolvedRoots].some((root) => {
      const rel = relative(root, resolved!)
      return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
    })
    if (!isGranted) {
      throw new Error(`scanWorkspace denied: ${workspacePath} is outside the granted roots`)
    }

    const discovered: WorkDiscoveryCard[] = []
    const now = new Date().toISOString()

    try {
      // 1. Scan for TODOs, FIXMEs, and unhandled edge cases
      const files = await this.listCandidateFiles(workspacePath, 40)
      for (const file of files) {
        try {
          const content = await fs.readFile(file, 'utf8')
          const lines = content.split('\n')
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i]
            if (/\b(TODO|FIXME|BUG|HACK)\b/i.test(line) && line.length < 200) {
              const matched = line.trim()
              const relPath = file.replace(workspacePath, '').replace(/^[\\/]/, '')
              const cardId = `card_${randomUUID()}`
              const isBug = /\b(FIXME|BUG)\b/i.test(matched)
              const card: WorkDiscoveryCard = {
                id: cardId,
                title: `${isBug ? 'Resolve Fixme' : 'Complete Todo'}: ${relPath}`,
                summary: `Discovered pending item in ${relPath}: "${matched.replace(/^(\/\/|#|\/\*)\s*/, '')}"`,
                urgency: isBug ? 'high' : 'medium',
                cognitiveBandwidth: isBug ? 'Deep Work' : 'Steady Execution',
                evidence: [`${relPath}:${i + 1}: ${matched}`],
                suggestedPlan: [
                  `Review ${relPath} around line ${i + 1}`,
                  `Implement the required behavior or fix`,
                  `Run test verification to guarantee zero regression`
                ],
                workspacePath,
                status: 'pending',
                createdAt: now
              }
              discovered.push(card)
              this.cards.set(cardId, card)
              if (discovered.length >= 8) break
            }
          }
          if (discovered.length >= 8) break
        } catch {
          // skip unreadable
        }
      }

      // 2. Query Context Spine for recent files with missing test pairs
      try {
        const spineStats = contextSpine.getStatus()
        if (spineStats.totalIndexed > 0 && discovered.length < 5) {
          const searchRes = contextSpine.search('test spec failing error')
          for (const item of searchRes.citations.slice(0, 3)) {
            const cardId = `card_${randomUUID()}`
            const card: WorkDiscoveryCard = {
              id: cardId,
              title: `Verify Health & Test Coverage: ${item.title || item.uri}`,
              summary: `Context Spine indexed recent activity in ${item.uri}. Proactively verify assertion coverage.`,
              urgency: 'low',
              cognitiveBandwidth: 'Low Drain',
              evidence: [`Context Spine match: ${item.uri} (${item.snippet.slice(0, 100)})`],
              suggestedPlan: [
                `Inspect recent test suite execution for ${item.uri}`,
                `Assert coverage on modified functions`
              ],
              workspacePath,
              status: 'pending',
              createdAt: now
            }
            discovered.push(card)
            this.cards.set(cardId, card)
          }
        }
      } catch {
        // Spine optional
      }
    } catch {
      // Graceful fallback
    }

    return discovered
  }

  /**
   * Allows the agent to construct an evidence-backed decision card for the user.
   */
  proposeCard(input: {
    title: string
    summary: string
    urgency?: WorkCardUrgency
    cognitiveBandwidth?: CognitiveBandwidth
    evidence: string[]
    suggestedPlan: string[]
    workspacePath?: string
  }): WorkDiscoveryCard {
    const id = `card_${randomUUID()}`
    const card: WorkDiscoveryCard = {
      id,
      title: input.title,
      summary: input.summary,
      urgency: input.urgency || 'medium',
      cognitiveBandwidth: input.cognitiveBandwidth || 'Steady Execution',
      evidence: input.evidence,
      suggestedPlan: input.suggestedPlan,
      workspacePath: input.workspacePath,
      status: 'pending',
      createdAt: new Date().toISOString()
    }
    this.cards.set(id, card)
    return card
  }

  listCards(filterStatus?: WorkCardStatus): WorkDiscoveryCard[] {
    const all = Array.from(this.cards.values())
    if (filterStatus) {
      return all.filter((c) => c.status === filterStatus)
    }
    return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  getCard(id: string): WorkDiscoveryCard | undefined {
    return this.cards.get(id)
  }

  /**
   * Human Approval Experience:
   * When approved, creates a Cowork task with the proposed plan attached.
   */
  async decide(id: string, decision: 'approved' | 'dismissed'): Promise<WorkDiscoveryCard> {
    const card = this.cards.get(id)
    if (!card) throw new Error(`Work card ${id} not found`)

    card.status = decision
    card.decidedAt = new Date().toISOString()

    if (decision === 'approved') {
      try {
        const newTask = await store.createTask({
          objective: `${card.title}\n\n${card.summary}\n\nEvidence:\n${card.evidence.join('\n')}`,
          mode: 'cowork',
          permissionMode: 'auto'
        })
        card.taskId = newTask.id
      } catch {
        // Continue if store task creation is mocked
      }
    }

    this.cards.set(id, card)
    return card
  }

  private async listCandidateFiles(dir: string, maxFiles: number): Promise<string[]> {
    const results: string[] = []
    const queue: string[] = [dir]

    while (queue.length > 0 && results.length < maxFiles) {
      const current = queue.shift()!
      try {
        const entries = await fs.readdir(current, { withFileTypes: true })
        for (const entry of entries) {
          if (entry.name.startsWith('.') || ['node_modules', 'dist', 'release', 'out', 'brain'].includes(entry.name)) {
            continue
          }
          /* A symlinked file can point outside the granted root while its
           * name looks local: never follow links during the walk. */
          if (entry.isSymbolicLink()) continue
          const fullPath = join(current, entry.name)
          if (entry.isDirectory()) {
            queue.push(fullPath)
          } else if (/\.(ts|tsx|js|jsx|py|go|rs|md|json)$/i.test(entry.name)) {
            results.push(fullPath)
            if (results.length >= maxFiles) break
          }
        }
      } catch {
        // Skip unreadable
      }
    }
    return results
  }
}

export const workDiscoveryService = new WorkDiscoveryService()
