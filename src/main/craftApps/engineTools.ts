/**
 * Work engine tools for the ArtCraft Craft Apps.
 *
 * The engine planner sees these as native tools, so a Work run asked for a
 * deck plans `craft.presentation`, not a shell command. The same
 * `CraftAppsService` backs the Home tools, which is what makes the two
 * modes share one execution path.
 */

import { z } from 'zod'
import { CRAFT_APPS } from './catalog'
import { craftApps, CraftAppUnavailableError } from './service'
import { craftSkillBrief } from './skill'
import type { ToolDefinition, ToolResult } from '../coworkEngine/engine/shared/tool'
import { asTool } from '../coworkEngine/engine/shared/tool'
import { toRealWorkspacePath } from '../coworkEngine/workspacePaths'

const APP_IDS = CRAFT_APPS.map((app) => app.id) as [string, ...string[]]
const AppName = z.enum(APP_IDS)

function failure(error: unknown): ToolResult {
  if (error instanceof CraftAppUnavailableError) {
    return { ok: false, error: { code: 'craft_app_not_installed', message: error.message } }
  }
  return {
    ok: false,
    error: {
      code: 'craft_app_failed',
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

const listTool: ToolDefinition = {
  name: 'craft.apps',
  version: '1.0.0',
  description:
    'List the ArtCraft Craft apps installed on this computer (DeckCraft, WordCraft, GridCraft, PhotoCraft and the rest). Call this before using a Craft app; never claim an app exists without it.',
  resultDoc: 'Returns { installed: [{ app, name, purpose }], missing: string[] }.',
  riskLevel: 'low',
  readOnly: true,
  schema: z.object({}),
  async execute() {
    const apps = craftApps.list()
    return {
      ok: true,
      result: {
        installed: apps.filter((app) => app.installed).map((app) => ({
          app: app.id,
          name: app.name,
          purpose: app.purpose
        })),
        missing: apps.filter((app) => !app.installed).map((app) => app.name)
      }
    }
  }
}

const commandsSchema = z.object({
  app: AppName,
  query: z.string().max(120).optional(),
  limit: z.number().int().min(1).max(200).optional()
})

const commandsTool: ToolDefinition<z.infer<typeof commandsSchema>> = {
  name: 'craft.commands',
  version: '1.0.0',
  description:
    'List command ids and parameter help for one installed Craft app. Use before craft.run when the high-level create tools do not cover the edit you need.',
  resultDoc: 'Returns { commands: [{ id, label, help }] }.',
  riskLevel: 'low',
  readOnly: true,
  schema: commandsSchema,
  async execute(args) {
    try {
      return {
        ok: true,
        result: {
          commands: await craftApps.commands(args.app, args.query ?? '', args.limit ?? 80)
        }
      }
    } catch (error) {
      return failure(error)
    }
  }
}

const infoSchema = z.object({ app: AppName, path: z.string().min(1).max(400) })

const infoTool: ToolDefinition<z.infer<typeof infoSchema>> = {
  name: 'craft.info',
  version: '1.0.0',
  description: 'Inspect a Craft app file and return its structure (slides, pages, sheets, properties).',
  resultDoc: 'Returns { info: object|string }.',
  riskLevel: 'low',
  readOnly: true,
  schema: infoSchema,
  async execute(args, ctx) {
    try {
      return {
        ok: true,
        result: { info: await craftApps.info(args.app, args.path, toRealWorkspacePath(ctx.workspaceRoot)) }
      }
    } catch (error) {
      return failure(error)
    }
  }
}

const runSchema = z.object({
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
  save: z.array(z.string().min(1).max(400)).max(4).optional(),
  input: z.string().max(400).optional()
})

const runTool: ToolDefinition<z.infer<typeof runSchema>> = {
  name: 'craft.run',
  version: '1.0.0',
  description:
    'Run native commands in an installed Craft app and optionally save the result inside the workspace. Use craft.commands first to discover command ids and parameters.',
  resultDoc: 'Returns { app, saved: string[], stdout: string }.',
  riskLevel: 'medium',
  readOnly: false,
  schema: runSchema,
  async execute(args, ctx) {
    try {
      const workspace = toRealWorkspacePath(ctx.workspaceRoot)
      const commands = args.input
        ? [{ command: 'file.open', params: { path: args.input } }, ...args.commands]
        : args.commands
      const result = await craftApps.runCommands(args.app, commands, {
        cwd: workspace,
        save: args.save,
        timeoutMs: 180_000
      })
      return {
        ok: true,
        result: {
          app: args.app,
          saved: args.save ?? [],
          stdout: result.stdout.slice(-4000)
        }
      }
    } catch (error) {
      return failure(error)
    }
  }
}

const convertSchema = z.object({
  app: AppName,
  input: z.string().min(1).max(400),
  output: z.string().min(1).max(400),
  strict: z.boolean().optional()
})

const convertTool: ToolDefinition<z.infer<typeof convertSchema>> = {
  name: 'craft.convert',
  version: '1.0.0',
  description:
    'Convert a file with an installed Craft app, for example WordCraft DOCX to PDF or PdfCraft. Input and output stay inside the run workspace.',
  resultDoc: 'Returns { output: string }.',
  riskLevel: 'medium',
  readOnly: false,
  schema: convertSchema,
  async execute(args, ctx) {
    try {
      const workspace = toRealWorkspacePath(ctx.workspaceRoot)
      await craftApps.convert(args.app, args.input, args.output, {
        cwd: workspace,
        ...(args.strict && args.app === 'wordcraft' ? { extraArgs: ['--strict'] } : {}),
        timeoutMs: 180_000
      })
      return { ok: true, result: { output: args.output } }
    } catch (error) {
      return failure(error)
    }
  }
}

const presentationSchema = z.object({
  filename: z.string().min(1).max(160),
  title: z.string().min(1).max(200),
  subtitle: z.string().max(300).optional(),
  theme: z.string().max(80).optional(),
  slides: z
    .array(
      z.object({
        title: z.string().min(1).max(160),
        bullets: z.array(z.string().max(300)).max(12).optional(),
        body: z.string().max(2000).optional(),
        notes: z.string().max(1000).optional(),
        layout: z
          .enum([
            'title',
            'titleAndContent',
            'sectionHeader',
            'twoContent',
            'comparison',
            'titleOnly',
            'blank',
            'contentWithCaption',
            'pictureWithCaption'
          ])
          .optional()
      })
    )
    .min(1)
    .max(30)
})

const presentationTool: ToolDefinition<z.infer<typeof presentationSchema>> = {
  name: 'craft.presentation',
  version: '1.0.0',
  description:
    'Create a real PowerPoint .pptx deck with DeckCraft. Use for any PPT, slides or presentation request. Provide a title and 1-30 slides; each slide has a title and 3-5 short bullets. Add speaker notes when useful.',
  resultDoc: 'Returns { file, engine, slides, bytes }.',
  riskLevel: 'medium',
  readOnly: false,
  schema: presentationSchema,
  async execute(args, ctx) {
    try {
      const workspace = toRealWorkspacePath(ctx.workspaceRoot)
      const result = await craftApps.createPresentation({ ...args, workspace })
      return {
        ok: true,
        result: {
          file: result.filePath,
          engine: result.engine,
          slides: result.slides,
          bytes: result.bytes
        }
      }
    } catch (error) {
      return failure(error)
    }
  }
}

const documentSchema = z.object({
  filename: z.string().min(1).max(160),
  title: z.string().max(200).optional(),
  markdown: z.string().min(1).max(120_000),
  format: z.enum(['docx', 'pdf']).optional()
})

const documentTool: ToolDefinition<z.infer<typeof documentSchema>> = {
  name: 'craft.document',
  version: '1.0.0',
  description:
    'Create a real Word .docx document (or PDF) with WordCraft from Markdown. Use for reports, briefs, letters, proposals and plans.',
  resultDoc: 'Returns { file, engine, pages, bytes }.',
  riskLevel: 'medium',
  readOnly: false,
  schema: documentSchema,
  async execute(args, ctx) {
    try {
      const workspace = toRealWorkspacePath(ctx.workspaceRoot)
      const result = await craftApps.createDocument({ ...args, workspace })
      return {
        ok: true,
        result: {
          file: result.filePath,
          engine: result.engine,
          pages: result.pages,
          bytes: result.bytes
        }
      }
    } catch (error) {
      return failure(error)
    }
  }
}

const pdfSchema = z.object({
  operation: z.enum(['info', 'text', 'render', 'edit', 'combine', 'extract', 'split', 'audit']),
  source: z.string().max(400).optional(),
  sources: z.array(z.string().max(400)).max(30).optional(),
  output: z.string().max(400).optional(),
  page: z.number().int().min(1).optional(),
  pages: z.string().max(200).optional(),
  every: z.number().int().min(1).max(1000).optional(),
  rotate: z.string().max(120).optional(),
  deletePages: z.string().max(200).optional(),
  move: z.string().max(100).optional(),
  title: z.string().max(300).optional(),
  author: z.string().max(200).optional(),
  outDir: z.string().max(400).optional(),
  password: z.string().max(300).optional()
})

const pdfTool: ToolDefinition<z.infer<typeof pdfSchema>> = {
  name: 'craft.pdf',
  version: '1.0.0',
  description:
    'Inspect, read, render, edit, combine, extract, split or audit a PDF with PdfCraft. Use for page ranges, merging, rotation, text extraction, page images and faux-redaction audits.',
  resultDoc: 'Returns { operation, output?, info? | text? }.',
  riskLevel: 'medium',
  readOnly: false,
  schema: pdfSchema,
  async execute(args, ctx) {
    try {
      const workspace = toRealWorkspacePath(ctx.workspaceRoot)
      const result = await craftApps.pdf({
        workspace,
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
      return {
        ok: true,
        result: {
          operation: args.operation,
          output: result.output,
          info: result.info,
          text: result.info ? undefined : result.stdout.slice(0, 20_000),
          skill: craftSkillBrief('pdfcraft')
        }
      }
    } catch (error) {
      return failure(error)
    }
  }
}

const imageSchema = z.object({
  operation: z.enum(['info', 'convert']),
  source: z.string().min(1).max(400),
  output: z.string().max(400).optional(),
  format: z.string().max(20).optional(),
  quality: z.number().int().min(1).max(100).optional(),
  pdfPages: z.string().max(100).optional()
})

const imageTool: ToolDefinition<z.infer<typeof imageSchema>> = {
  name: 'craft.image',
  version: '1.0.0',
  description:
    'Inspect an image/PSD or convert it to another format with PhotoCraft. For richer edits, discover PhotoCraft command ids with craft.commands and run them with craft.run.',
  resultDoc: 'Returns { operation, output?, info? }.',
  riskLevel: 'medium',
  readOnly: false,
  schema: imageSchema,
  async execute(args, ctx) {
    try {
      const workspace = toRealWorkspacePath(ctx.workspaceRoot)
      const result = await craftApps.image({
        workspace,
        operation: args.operation,
        source: args.source,
        output: args.output,
        format: args.format,
        quality: args.quality,
        pdfPages: args.pdfPages
      })
      return {
        ok: true,
        result: {
          operation: args.operation,
          output: result.output,
          info: result.info,
          skill: craftSkillBrief('photocraft')
        }
      }
    } catch (error) {
      return failure(error)
    }
  }
}

export const craftEngineTools: ToolDefinition<unknown, unknown>[] = [
  asTool(listTool),
  asTool(commandsTool),
  asTool(infoTool),
  asTool(runTool),
  asTool(convertTool),
  asTool(presentationTool),
  asTool(documentTool),
  asTool(pdfTool),
  asTool(imageTool)
]

