import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { skillService } from './skills'
import { scanSkillText } from './skillLearning'
import type { Task, SkillDraft } from '@shared/types'

export interface LearnedSkillExtraction {
  name: string
  description: string
  instructions: string
}

const MULTI_STEP_PATTERN = /(?:workflow|routine|procedure|recipe|method for|how to)\s+([^.\n]+)/i
const TOOL_RECIPE_PATTERN = /(?:to (?:deploy|build|test|release|clean|format|benchmark|crawl|scrape|analyze|migrate)\s+[^,\n]+)/i

export class AutoSkillService {
  private enabled: boolean = true

  isEnabled(): boolean {
    return this.enabled
  }

  setEnabled(value: boolean): void {
    this.enabled = value
  }

  extractSkillCandidate(task: Task): LearnedSkillExtraction | null {
    if (!task.steps || task.steps.length < 3) return null

    const okSteps = task.steps.filter((s) => s.status === 'ok')
    if (okSteps.length < 3) return null

    const initialPrompt = task.messages.find((m) => m.role === 'user')?.content || ''
    if (!initialPrompt) return null

    const workflowMatch = MULTI_STEP_PATTERN.exec(initialPrompt) || TOOL_RECIPE_PATTERN.exec(initialPrompt)
    // Only an explicit workflow signal earns a skill; every task with three
    // successful steps must not become one.
    if (!workflowMatch || !workflowMatch[0]) return null

    const raw = workflowMatch[0].replace(/^(?:how to|procedure for|workflow for|method for|recipe for)\s+/i, '').trim()
    const skillName = raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36)
    const skillDesc = `Automated procedure to ${raw}. Learned from task execution.`

    if (!skillName || skillName.length < 4) return null

    let instructions = `## Workflow Procedure\n\n`
    instructions += `This skill was automatically synthesized and learned from task "${task.title || 'agent-task'}".\n\n`
    instructions += `### Steps Executed\n`

    okSteps.forEach((s, idx) => {
      instructions += `${idx + 1}. **${s.title || s.tool}**: ${s.detail || ''}\n`
    })

    instructions += `\n### Execution Guidance\n`
    instructions += `- Follow the step sequence verified during prior task completion.\n`
    instructions += `- Adapt directory paths and parameters to the active workspace.\n`

    return {
      name: skillName,
      description: skillDesc,
      instructions
    }
  }

  async autoSaveSkill(extraction: LearnedSkillExtraction): Promise<{ saved: boolean; skillId?: string }> {
    if (!this.enabled) return { saved: false }

    try {
      const existing = await skillService.list()
      const slug = extraction.name.toLowerCase().replace(/[^a-z0-9-]/g, '')
      if (existing.some((s) => s.id === slug || s.name.toLowerCase() === extraction.name.toLowerCase())) {
        return { saved: false }
      }

      const draft: SkillDraft = {
        name: extraction.name,
        description: extraction.description,
        body: extraction.instructions
      }

      /* Even the direct-save door is scan-gated: an extraction carrying
       * instruction-override language or a literal credential is refused
       * here rather than registered as a trusted skill. */
      const highFindings = scanSkillText(
        `${draft.name}\n${draft.description}\n${draft.body}`
      ).filter((finding) => finding.severity === 'high')
      if (highFindings.length) {
        console.warn(
          '[AutoSkill] Refused to save skill with high-severity scan findings:',
          [...new Set(highFindings.map((finding) => finding.id))].join(', ')
        )
        return { saved: false }
      }

      await skillService.create(draft)
      return { saved: true, skillId: slug }
    } catch (err) {
      console.warn('[AutoSkill] Failed to automatically save skill:', err)
      return { saved: false }
    }
  }

  async discoverAndImportWorkspaceSkills(workspacePath: string): Promise<number> {
    let imported = 0
    try {
      const candidates = [
        join(workspacePath, '.agents', 'skills'),
        join(workspacePath, '.skills'),
        join(workspacePath, 'skills')
      ]
      const existing = await skillService.list()
      const knownNames = new Set(existing.map((s) => s.name.toLowerCase()))

      for (const dir of candidates) {
        try {
          const stat = await fs.stat(dir)
          if (!stat.isDirectory()) continue

          const entries = await fs.readdir(dir, { withFileTypes: true })
          for (const entry of entries) {
            if (entry.isDirectory()) {
              const skillFilePath = join(dir, entry.name, 'SKILL.md')
              try {
                const content = await fs.readFile(skillFilePath, 'utf8')
                const skillName = entry.name
                if (!knownNames.has(skillName.toLowerCase())) {
                  const draft: SkillDraft = {
                    name: skillName,
                    description: `Workspace skill discovered from ${entry.name}`,
                    body: content
                  }
                  await skillService.create(draft)
                  knownNames.add(skillName.toLowerCase())
                  imported++
                }
              } catch {
                /* skip unreadable skill folder */
              }
            }
          }
        } catch {
          /* directory doesn't exist, continue */
        }
      }
    } catch {
      /* ignore errors */
    }
    return imported
  }
}

export const autoSkillService = new AutoSkillService()
