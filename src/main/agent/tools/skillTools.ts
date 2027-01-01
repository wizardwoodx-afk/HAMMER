import { z } from 'zod'
import { skillService } from '../../services/skills'
import type { SkillDraft } from '@shared/types'
import { defineTool, type AgentTool } from './types'

export const autoSaveSkillTool = defineTool({
  name: 'auto_save_skill',
  title: 'Automatically save a learned skill',
  description:
    'Save a repeatable procedure, workflow, or recipe as a permanently registered agent skill. ' +
    'Once saved, the skill will be automatically available to the agent across future conversations.',
  schema: z.object({
    name: z.string().trim().min(2).max(64).describe('Skill name (e.g. "deploy-pipeline", "fix-tailwind-issue")'),
    description: z.string().trim().min(5).max(300).describe('Summary of what the skill does and when to use it'),
    instructions: z.string().trim().min(10).describe('Complete markdown instructions, step sequence, and guidelines')
  }),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    const draft: SkillDraft = {
      name: args.name.trim(),
      description: args.description.trim(),
      body: args.instructions.trim()
    }
    const skills = await skillService.create(draft)
    return {
      content: `Skill "${draft.name}" was successfully created and registered into the active skill library (${skills.length} skills now available).`
    }
  },
  summarize: (args) => `Save skill: ${args.name}`
})

export const readSkillTool = defineTool({
  name: 'read_skill',
  title: 'Read installed skill instructions',
  description: 'Read the full markdown instructions, reference documentation, and guidelines for an installed skill.',
  schema: z.object({
    id: z.string().trim().min(1).describe('The skill identifier or name to read')
  }),
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  execute: async (args) => {
    const detail = await skillService.read(args.id)
    if (!detail) {
      return {
        content: `Skill "${args.id}" was not found in the installed library.`,
        isError: true
      }
    }
    return { content: detail.content }
  },
  summarize: (args) => `Read skill: ${args.id}`
})

export const listSkillsTool = defineTool({
  name: 'list_skills',
  title: 'List installed & learned skills',
  description: 'List all available skills, including built-in skills, marketplace skills, and auto-saved learned skills.',
  schema: z.object({}),
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  execute: async () => {
    const skills = await skillService.list()
    if (skills.length === 0) return { content: 'No skills are currently installed.' }
    const formatted = skills
      .map((s) => `- **${s.name}** (${s.id}): ${s.description || 'No description provided.'}`)
      .join('\n')
    return {
      content: `Available skills (${skills.length}):\n${formatted}`
    }
  },
  summarize: () => 'List available skills'
})

export const skillTools: AgentTool[] = [autoSaveSkillTool, readSkillTool, listSkillsTool]
