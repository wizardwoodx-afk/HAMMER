/**
 * SelfImpulse agent tools for the ArtCraft Craft Apps.
 *
 * These are the same tools the user-facing agent already knows (create a deck,
 * a document, a PDF), plus a small generic bridge for the other apps. The
 * high-level presentation and document tools live in `agent/tools/documents.ts`
 * and call the same `CraftAppsService`, so Home and Work share one
 * execution path.
 */

import { z } from 'zod'
import { defineTool, readRootsFor, toolResultError } from '../agent/tools/types'
import type { AgentTool, ToolContext } from '../agent/tools/types'
import { CRAFT_APPS, craftApp } from '../craftApps/catalog'
import { craftApps, CraftAppUnavailableError } from '../craftApps/service'
import { craftSkillBrief } from '../craftApps/skill'

const APP_IDS = CRAFT_APPS.map((app) => app.id) as [string, ...string[]]
const AppName = z.enum(APP_IDS).describe('The Craft app id, e.g. deckcraft, wordcraft, gridcraft.')

async function addOutputs(ctx: ToolContext, files: string[]): Promise<string[]> {
  const added: string[] = []
  for (const file of files) {
    try {
      const artifact = await ctx.addArtifact(file)
      if (artifact) added.push(artifact.name)
    } catch {
      // The CLI wrote the file; artifact registration is a presentation nicety.
    }
  }
  return added
}

export const craftAppsListTool = defineTool({
  name: 'craft_apps_list',
  title: 'List installed Craft apps',
  description:
    'List the ArtCraft Craft apps (DeckCraft, WordCraft, GridCraft, PhotoCraft and the rest) that are actually installed on this computer, with what each one is for. Call this before promising a CLI-driven deliverable.',
  schema: z.object({}),
  sideEffect: 'read',
  execute: async () => {
    const apps = craftApps.list()
    const installed = apps.filter((app) => app.installed)
    const missing = apps.filter((app) => !app.installed)
    const lines = [
      installed.length
        ? `Installed (${installed.length}):\n${installed
            .map((app) => `- ${app.name} [${app.id}] - ${app.purpose}`)
            .join('\n')}`
        : 'No Craft app CLI is installed.',
      missing.length
        ? `Not installed (${missing.length}): ${missing.map((app) => app.name).join(', ')}. Do not claim one of these is available.`
        : ''
    ].filter(Boolean)
    return { content: lines.join('\n\n') }
  }
})

export const craftAppCommandsTool = defineTool({
  name: 'craft_app_commands',
  title: 'List a Craft app command vocabulary',
  description:
    'List the command ids and parameter help for one installed Craft app. Use this before craft_app_run when you need an operation that create_presentation/create_document does not cover. Filter with query to keep the result small.',
  schema: z.object({
    app: AppName,
    query: z.string().max(120).optional().describe('Filter by command id, label or help text.'),
    limit: z.number().int().min(1).max(200).optional()
  }),
  sideEffect: 'read',
  execute: async (args) => {
    try {
      const commands = await craftApps.commands(args.app, args.query ?? '', args.limit ?? 80)
      if (!commands.length) {
        return {
          content: args.query
            ? `No ${args.app} command matches "${args.query}". Try a broader query or call again with no query.`
            : `${craftApp(args.app)?.name ?? args.app} returned no commands.`
        }
      }
      return {
        content: commands
          .map((command) => `${command.id} - ${command.label}${command.help ? `: ${command.help}` : ''}`)
          .join('\n')
      }
    } catch (error) {
      if (error instanceof CraftAppUnavailableError) return { content: error.message, isError: true }
      return toolResultError(error)
    }
  }
})

export const craftAppRunTool = defineTool({
  name: 'craft_app_run',
  title: 'Run Craft app commands',
  description:
    'Run one or more native commands in an installed Craft app and optionally save the result into the task workspace. Example: use deckcraft with slide.new and design.headerFooter, then save report.pptx. Command ids and parameters come from craft_app_commands. Prefer create_presentation/create_document when they fit.',
  schema: z.object({
    app: AppName,
    commands: z
      .array(
        z.object({
          command: z.string().min(1).max(120),
          params: z.record(z.string(), z.unknown()).optional()
        })
      )
      .min(1)
      .max(200),
    save: z.array(z.string().min(1).max(400)).max(4).optional().describe('Output paths relative to the task workspace.'),
    input: z.string().max(400).optional().describe('Existing file to open first, relative to the task workspace.')
  }),
  sideEffect: 'write',
  risk: 'medium',
  execute: async (args, ctx) => {
    try {
      const commands = args.input
        ? [{ command: 'file.open', params: { path: args.input } }, ...args.commands]
        : args.commands
      await craftApps.runCommands(args.app, commands, {
        cwd: ctx.workspace,
        save: args.save,
        timeoutMs: 180_000
      })
      const saved = (args.save ?? []).map((file) => `${ctx.workspace}/${file.replace(/\\/g, '/')}`)
      const artifacts = await addOutputs(ctx, saved)
      return {
        content: `${craftApp(args.app)?.name ?? args.app} ran ${commands.length} command${
          commands.length === 1 ? '' : 's'
        }.${artifacts.length ? ` Saved: ${artifacts.join(', ')}.` : args.save?.length ? ` Outputs: ${args.save.join(', ')}.` : ''}${craftSkillBrief(args.app)}`
      }
    } catch (error) {
      if (error instanceof CraftAppUnavailableError) return { content: error.message, isError: true }
      return toolResultError(error)
    }
  }
})

export const craftAppConvertTool = defineTool({
  name: 'craft_app_convert',
  title: 'Convert a file with a Craft app',
  description:
    'Convert a file with an installed Craft app CLI, for example a WordCraft DOCX to PDF or a PdfCraft merge/export. The source and output must stay inside the task workspace.',
  schema: z.object({
    app: AppName,
    input: z.string().min(1).max(400),
    output: z.string().min(1).max(400),
    strict: z.boolean().optional().describe('WordCraft only: refuse a PDF/PNG that would silently drop text or pictures.')
  }),
  sideEffect: 'write',
  risk: 'medium',
  execute: async (args, ctx) => {
    try {
      await craftApps.convert(args.app, args.input, args.output, {
        cwd: ctx.workspace,
        ...(args.strict && args.app === 'wordcraft' ? { extraArgs: ['--strict'] } : {}),
        timeoutMs: 180_000
      })
      const target = `${ctx.workspace}/${args.output.replace(/\\/g, '/')}`
      const artifacts = await addOutputs(ctx, [target])
      return {
        content: `Converted ${args.input} to ${args.output} with ${craftApp(args.app)?.name ?? args.app}.${
          artifacts.length ? ` Artifact: ${artifacts[0]}.` : ''
        }${craftSkillBrief(args.app)}`
      }
    } catch (error) {
      if (error instanceof CraftAppUnavailableError) return { content: error.message, isError: true }
      return toolResultError(error)
    }
  }
})

export const craftAppInfoTool = defineTool({
  name: 'craft_app_info',
  title: 'Inspect a file with a Craft app',
  description:
    'Ask an installed Craft app to inspect one of its files and return structured information (pages, slides, sheets, properties).',
  schema: z.object({
    app: AppName,
    path: z.string().min(1).max(400)
  }),
  sideEffect: 'read',
  execute: async (args, ctx) => {
    try {
      const info = await craftApps.info(args.app, args.path, ctx.workspace)
      return {
        content:
          (typeof info === 'string' ? info.slice(0, 12_000) : JSON.stringify(info, null, 2).slice(0, 12_000)) +
          craftSkillBrief(args.app)
      }
    } catch (error) {
      if (error instanceof CraftAppUnavailableError) return { content: error.message, isError: true }
      return toolResultError(error)
    }
  }
})

export const craftPdfTool = defineTool({
  name: 'craft_pdf',
  title: 'Work with a PDF using PdfCraft',
  description:
    'Inspect, read, render, edit, combine, extract, split or audit a PDF with the installed PdfCraft engine. Use for merging, page ranges, rotation, deleting pages, text extraction, page images and faux-redaction audits. Files stay inside the task workspace.',
  schema: z.object({
    operation: z.enum(['info', 'text', 'render', 'edit', 'combine', 'extract', 'split', 'audit']),
    source: z.string().max(400).optional(),
    sources: z.array(z.string().max(400)).max(30).optional(),
    output: z.string().max(400).optional(),
    page: z.number().int().min(1).optional(),
    pages: z.string().max(200).optional().describe('PDF page selection such as "1,3,5-8".'),
    every: z.number().int().min(1).max(1000).optional(),
    rotate: z.string().max(120).optional().describe('PdfCraft rotate syntax, e.g. 1,3:90.'),
    deletePages: z.string().max(200).optional(),
    move: z.string().max(100).optional().describe('PdfCraft move syntax, e.g. 5:1.'),
    title: z.string().max(300).optional(),
    author: z.string().max(200).optional(),
    outDir: z.string().max(400).optional(),
    password: z.string().max(300).optional()
  }),
  sideEffect: 'write',
  risk: 'medium',
  execute: async (args, ctx) => {
    try {
      const result = await craftApps.pdf({
        workspace: ctx.workspace,
        operation: args.operation,
        source: args.source,
        sources: args.sources,
        output: args.output,
        page: args.page,
        pages: args.pages,
        every: args.every,
        rotate: args.rotate,
        deletePages: args.deletePages,
        move: args.move,
        title: args.title,
        author: args.author,
        outDir: args.outDir,
        password: args.password
      })
      const artifacts = result.output && args.operation !== 'split' ? await addOutputs(ctx, [result.output]) : []
      const info = result.info ? JSON.stringify(result.info, null, 2).slice(0, 8000) : result.stdout.slice(0, 8000)
      return {
        content: `PdfCraft ${args.operation} completed.${artifacts.length ? ` Artifact: ${artifacts[0]}.` : ''}\n\n${info}${craftSkillBrief('pdfcraft')}`
      }
    } catch (error) {
      if (error instanceof CraftAppUnavailableError) return { content: error.message, isError: true }
      return toolResultError(error)
    }
  },
  summarize: (args) => `PdfCraft ${args.operation}`
})

export const craftImageTool = defineTool({
  name: 'craft_image',
  title: 'Inspect or convert an image with PhotoCraft',
  description:
    'Inspect an image/PSD or convert it to another format with the installed PhotoCraft engine. For richer edits, use craft_app_commands to find PhotoCraft command ids and craft_app_run to execute them. Outputs stay inside the task workspace.',
  schema: z.object({
    operation: z.enum(['info', 'convert']),
    source: z.string().min(1).max(400),
    output: z.string().max(400).optional(),
    format: z.string().max(20).optional().describe('Output format such as png, jpg, webp or psd.'),
    quality: z.number().int().min(1).max(100).optional(),
    pdfPages: z.string().max(100).optional()
  }),
  sideEffect: 'write',
  risk: 'medium',
  execute: async (args, ctx) => {
    try {
      const result = await craftApps.image({
        workspace: ctx.workspace,
        operation: args.operation,
        source: args.source,
        output: args.output,
        format: args.format,
        quality: args.quality,
        pdfPages: args.pdfPages
      })
      const artifacts = result.output ? await addOutputs(ctx, [result.output]) : []
      const info = result.info ? JSON.stringify(result.info, null, 2).slice(0, 8000) : ''
      return {
        content: `PhotoCraft ${args.operation} completed.${artifacts.length ? ` Artifact: ${artifacts[0]}.` : ''}${
          info ? `\n\n${info}` : ''
        }${craftSkillBrief('photocraft')}`
      }
    } catch (error) {
      if (error instanceof CraftAppUnavailableError) return { content: error.message, isError: true }
      return toolResultError(error)
    }
  },
  summarize: (args) => `PhotoCraft ${args.operation} ${args.source}`
})

export const craftAppTools: AgentTool[] = [
  craftAppsListTool,
  craftAppCommandsTool,
  craftAppRunTool,
  craftAppConvertTool,
  craftAppInfoTool,
  craftPdfTool,
  craftImageTool
]

/** Resolve the workspace roots the tools are allowed to read from. */
export function craftReadRoots(ctx: ToolContext): string[] {
  return readRootsFor(ctx)
}
