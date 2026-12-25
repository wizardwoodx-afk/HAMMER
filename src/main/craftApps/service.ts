/**
 * CraftAppsService - the one bridge between the agent and the ArtCraft CLIs.
 *
 * The apps are external programs. They are discovered from PATH and the
 * official install folders, invoked with an argv array (never a shell string),
 * given only the task workspace as their working directory, and their outputs
 * are resolved back through SelfImpulse's own path guard. When an app is not
 * installed the caller gets a typed error with the official install link; no
 * binary is downloaded or fabricated at runtime.
 */

import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { CRAFT_APPS, craftApp, type CraftAppDefinition, type CraftAppId } from './catalog'
import { resolveSafePath } from '../security'
import { newId } from '../util'

export class CraftAppUnavailableError extends Error {
  readonly appId: CraftAppId
  readonly installHint: string

  constructor(app: CraftAppDefinition) {
    super(`${app.name} is not installed. ${app.installHint}`)
    this.name = 'CraftAppUnavailableError'
    this.appId = app.id
    this.installHint = app.installHint
  }
}

export interface CraftAppStatus {
  id: CraftAppId
  name: string
  category: string
  purpose: string
  installed: boolean
  cliPath?: string
  version?: string
  homepage: string
  installHint: string
}

export interface CraftRunResult {
  app: CraftAppId
  code: number | null
  stdout: string
  stderr: string
  durationMs: number
}

export interface CraftCommandInfo {
  id: string
  label: string
  help: string
}

export interface CraftCommandRequest {
  command: string
  params?: Record<string, unknown>
}

export interface CraftRunOptions {
  cwd: string
  save?: string[]
  timeoutMs?: number
}

export interface CraftPresentationSlide {
  title: string
  bullets?: string[]
  body?: string
  notes?: string
  layout?: 'title' | 'titleAndContent' | 'sectionHeader' | 'twoContent' | 'comparison' | 'titleOnly' | 'blank' | 'contentWithCaption' | 'pictureWithCaption'
}

export interface CraftPresentationInput {
  workspace: string
  filename: string
  title: string
  subtitle?: string
  theme?: string
  slides: CraftPresentationSlide[]
}

export interface CraftDeliverable {
  filePath: string
  engine: 'deckcraft' | 'wordcraft' | 'built-in'
  slides?: number
  pages?: number
  bytes: number
}

const CLI_CACHE_MS = 15_000
const DEFAULT_TIMEOUT_MS = 180_000
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
}

function safeOutputName(filename: string, fallback: string, extension: string): string {
  const raw = (filename || fallback).trim().replace(/[\\/]/g, '-')
  const clean = raw.replace(/[<>:"|?*\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').slice(0, 120).trim()
  const name = clean || fallback
  return name.toLowerCase().endsWith(extension) ? name : `${name}${extension}`
}

function isInside(root: string, target: string): boolean {
  const rootNorm = resolve(root).replace(/[\\/]+$/, '')
  const targetNorm = resolve(target)
  return targetNorm === rootNorm || targetNorm.startsWith(`${rootNorm}\\`) || targetNorm.startsWith(`${rootNorm}/`)
}

class CraftAppsService {
  private readonly cache = new Map<string, { at: number; path: string | null }>()

  private envOverride(app: CraftAppDefinition): string | undefined {
    const key = `SELFIMPULSE_CRAFT_CLI_${app.id.replace(/-/g, '_').toUpperCase()}`
    const value = process.env[key]?.trim()
    return value || undefined
  }

  private candidates(app: CraftAppDefinition): string[] {
    const out: string[] = []
    const override = this.envOverride(app)
    if (override) out.push(override)
    const cliDir = process.env.SELFIMPULSE_CRAFT_CLI_DIR?.trim()
    const exe = process.platform === 'win32' ? '.exe' : ''
    if (cliDir) for (const cli of app.cliNames) out.push(join(cliDir, `${cli}${exe}`))

    /* PATH first: a user may have a wrapper/version manager entry. */
    const pathDirs = (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':')
    for (const dir of pathDirs) {
      if (!dir.trim()) continue
      for (const cli of app.cliNames) out.push(join(dir, `${cli}${exe}`))
    }

    if (process.platform === 'win32') {
      const roots = [
        process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'ArtCraft') : '',
        process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ArtCraft') : '',
        process.env.ProgramFiles ? join(process.env.ProgramFiles, 'ArtCraft') : '',
        process.env['ProgramFiles(x86)'] ? join(process.env['ProgramFiles(x86)'], 'ArtCraft') : ''
      ].filter(Boolean)
      for (const root of roots) {
        for (const cli of app.cliNames) {
          out.push(join(root, app.name, `${cli}.exe`))
          out.push(join(root, app.name.toLowerCase(), `${cli}.exe`))
          out.push(join(root, `${cli}.exe`))
        }
      }
    } else if (process.platform === 'darwin') {
      for (const cli of app.cliNames) {
        out.push(`/Applications/${app.name}.app/Contents/MacOS/${cli}`)
        out.push(`/Applications/ArtCraft/${app.name}/${cli}`)
        out.push(`/opt/homebrew/bin/${cli}`)
        out.push(`/usr/local/bin/${cli}`)
        out.push(`/usr/bin/${cli}`)
      }
    } else {
      for (const cli of app.cliNames) {
        out.push(`/usr/bin/${cli}`, `/usr/local/bin/${cli}`, `/opt/artcraft/${app.id}/${cli}`)
      }
    }

    /* The CLIs shipped with SelfImpulse are the offline fallback. A user's own
     * install wins so they can update the app independently. */
    const bundledRoot =
      process.resourcesPath && existsSync(join(process.resourcesPath, 'craft-apps'))
        ? join(process.resourcesPath, 'craft-apps')
        : join(process.cwd(), 'resources', 'craft-apps')
    for (const cli of app.cliNames) {
      out.push(join(bundledRoot, app.id, `${cli}${exe}`))
    }
    return [...new Set(out)]
  }

  private discover(app: CraftAppDefinition): string | null {
    const cached = this.cache.get(app.id)
    if (cached && Date.now() - cached.at < CLI_CACHE_MS) return cached.path
    let found: string | null = null
    for (const candidate of this.candidates(app)) {
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          found = candidate
          break
        }
      } catch {
        // A candidate we cannot stat is not a candidate.
      }
    }
    this.cache.set(app.id, { at: Date.now(), path: found })
    return found
  }

  status(appId: string): CraftAppStatus | null {
    const app = craftApp(appId)
    if (!app) return null
    const cliPath = this.discover(app)
    return {
      id: app.id,
      name: app.name,
      category: app.category,
      purpose: app.purpose,
      installed: Boolean(cliPath),
      ...(cliPath ? { cliPath } : {}),
      homepage: app.homepage,
      installHint: app.installHint
    }
  }

  list(): CraftAppStatus[] {
    return CRAFT_APPS.map((app) => this.status(app.id)).filter((status): status is CraftAppStatus => Boolean(status))
  }

  available(appId: string): boolean {
    const app = craftApp(appId)
    return Boolean(app && this.discover(app))
  }

  private require(appId: string): { app: CraftAppDefinition; cliPath: string } {
    const app = craftApp(appId)
    if (!app) throw new Error(`Unknown Craft app "${appId}".`)
    const cliPath = this.discover(app)
    if (!cliPath) throw new CraftAppUnavailableError(app)
    return { app, cliPath }
  }

  async version(appId: string): Promise<string | null> {
    try {
      const result = await this.run(appId, ['--version'], { cwd: process.cwd(), timeoutMs: 10_000 })
      return stripAnsi(result.stdout || result.stderr).trim().split(/\r?\n/)[0] || null
    } catch {
      return null
    }
  }

  async run(appId: string, args: string[], options: CraftRunOptions): Promise<CraftRunResult> {
    const { cliPath, app } = this.require(appId)
    const cwd = resolve(options.cwd)
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
      throw new Error(`The task workspace does not exist: ${cwd}`)
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    return new Promise<CraftRunResult>((resolveRun, reject) => {
      const started = Date.now()
      let stdout = ''
      let stderr = ''
      let settled = false
      let timedOut = false
      const child = spawn(cliPath, args, {
        cwd,
        env: { ...process.env, NO_COLOR: '1', CLICOLOR: '0' },
        windowsHide: true,
        shell: false
      })
      const timer = setTimeout(() => {
        timedOut = true
        child.kill()
      }, timeoutMs)
      const append = (target: 'out' | 'err', chunk: Buffer): void => {
        const current = target === 'out' ? stdout : stderr
        if (Buffer.byteLength(current) >= MAX_OUTPUT_BYTES) return
        const text = chunk.subarray(0, MAX_OUTPUT_BYTES - Buffer.byteLength(current)).toString('utf8')
        if (target === 'out') stdout += text
        else stderr += text
      }
      child.stdout?.on('data', (chunk: Buffer) => append('out', chunk))
      child.stderr?.on('data', (chunk: Buffer) => append('err', chunk))
      child.on('error', (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(new Error(`${app.name} could not start: ${error.message}`))
      })
      child.on('close', (code) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const result: CraftRunResult = {
          app: app.id,
          code,
          stdout: stripAnsi(stdout),
          stderr: stripAnsi(stderr),
          durationMs: Date.now() - started
        }
        if (timedOut) {
          reject(new Error(`${app.name} timed out after ${Math.round(timeoutMs / 1000)}s.`))
          return
        }
        if (code !== 0) {
          const detail = (result.stderr || result.stdout).trim().split(/\r?\n/).slice(-6).join('\n')
          reject(new Error(`${app.name} exited with code ${code}.${detail ? `\n${detail}` : ''}`))
          return
        }
        resolveRun(result)
      })
    })
  }

  async commands(appId: string, query = '', limit = 80): Promise<CraftCommandInfo[]> {
    this.require(appId)
    const result = await this.run(appId, ['commands'], {
      cwd: process.cwd(),
      timeoutMs: 20_000
    })
    const needle = query.trim().toLowerCase()
    const out: CraftCommandInfo[] = []
    for (const line of result.stdout.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const match = /^([a-zA-Z][a-zA-Z0-9_.-]*)\s+(?:-|--|\u2014|\u2013)\s+(.*)$/.exec(trimmed)
      if (!match) continue
      const id = match[1]!
      const rest = match[2]!.trim()
      const colon = rest.indexOf(':')
      const label = colon >= 0 ? rest.slice(0, colon).trim() : rest
      const help = colon >= 0 ? rest.slice(colon + 1).trim() : rest
      if (needle && !`${id} ${label} ${help}`.toLowerCase().includes(needle)) continue
      out.push({ id, label, help })
      if (out.length >= Math.min(Math.max(limit, 1), 200)) break
    }
    return out
  }

  async info(appId: string, file: string, cwd: string): Promise<unknown> {
    this.require(appId)
    const target = await this.workspacePath(cwd, file, 'read')
    const result = await this.run(appId, ['info', target], { cwd, timeoutMs: 30_000 })
    const text = result.stdout.trim()
    if (!text) return null
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }

  async convert(
    appId: string,
    input: string,
    output: string,
    options: { cwd: string; extraArgs?: string[]; timeoutMs?: number }
  ): Promise<CraftRunResult> {
    const source = await this.workspacePath(options.cwd, input, 'read')
    const target = await this.workspacePath(options.cwd, output, 'write')
    await fs.mkdir(dirname(target), { recursive: true })
    return this.run(appId, ['convert', source, target, ...(options.extraArgs ?? [])], {
      cwd: options.cwd,
      timeoutMs: options.timeoutMs
    })
  }

  /**
   * Run a batch of app commands and save the result. The command list is the
   * app's own command vocabulary (see `commands`), so the bridge stays useful
   * as the apps add features without a new SelfImpulse release.
   */
  async runCommands(appId: string, commands: CraftCommandRequest[], options: CraftRunOptions): Promise<CraftRunResult> {
    const { app } = this.require(appId)
    const saves = (options.save ?? []).map(async (file) => this.workspacePath(options.cwd, file, 'write'))
    const saved = await Promise.all(saves)
    for (const target of saved) await fs.mkdir(dirname(target), { recursive: true })

    if (app.id === 'wordcraft' && commands.length > 4) {
      const scriptPath = join(options.cwd, '.craft', `job-${newId('craft')}.json`)
      await fs.mkdir(dirname(scriptPath), { recursive: true })
      await fs.writeFile(
        scriptPath,
        JSON.stringify(
          {
            commands: commands.map((entry) => ({
              command: entry.command,
              ...(entry.params ? { params: entry.params } : {})
            })),
            save: saved
          },
          null,
          2
        ),
        'utf8'
      )
      try {
        return await this.run(appId, ['run', '--script', scriptPath], {
          cwd: options.cwd,
          timeoutMs: options.timeoutMs
        })
      } finally {
        void fs.rm(scriptPath, { force: true })
      }
    }

    const args = ['run']
    for (const entry of commands) {
      args.push('--cmd', `${entry.command}=${JSON.stringify(entry.params ?? {})}`)
    }
    for (const target of saved) args.push(app.saveFlag, target)
    return this.run(appId, args, { cwd: options.cwd, timeoutMs: options.timeoutMs })
  }

  private async workspacePath(cwd: string, file: string, mode: 'read' | 'write'): Promise<string> {
    const target = file.trim()
    if (!target) throw new Error('A file path is required.')
    const absolute = resolve(cwd, target)
    if (!isInside(cwd, absolute)) {
      throw new Error('Craft app files must stay inside the task workspace.')
    }
    return resolveSafePath([cwd], absolute, { mode })
  }

  /**
   * PdfCraft operations. The CLI is a native PDF workbench, not a PDF writer
   * bolted onto WordCraft: input, output and page ranges are validated in the
   * workspace and the resulting file is returned for artifact registration.
   */
  async pdf(input: {
    workspace: string
    operation: 'info' | 'text' | 'render' | 'edit' | 'combine' | 'extract' | 'split' | 'audit'
    source?: string
    sources?: string[]
    output?: string
    page?: number
    pages?: string
    every?: number
    rotate?: string
    deletePages?: string
    move?: string
    title?: string
    author?: string
    outDir?: string
    password?: string
  }): Promise<{ stdout: string; info?: unknown; output?: string }> {
    const cwd = input.workspace
    const source = input.source ? await this.workspacePath(cwd, input.source, 'read') : undefined
    const output = input.output ? await this.workspacePath(cwd, input.output, 'write') : undefined
    if (output) await fs.mkdir(dirname(output), { recursive: true })
    const password = input.password ? ['--password', input.password] : []
    switch (input.operation) {
      case 'info': {
        if (!source) throw new Error('A PDF source file is required.')
        const result = await this.run('pdfcraft', ['info', source, ...password], { cwd, timeoutMs: 60_000 })
        let info: unknown
        try {
          info = JSON.parse(result.stdout)
        } catch {
          info = result.stdout
        }
        return { stdout: result.stdout, info }
      }
      case 'text': {
        if (!source) throw new Error('A PDF source file is required.')
        const result = await this.run(
          'pdfcraft',
          ['text', source, ...(input.page ? ['--page', String(input.page)] : []), ...password],
          { cwd, timeoutMs: 60_000 }
        )
        return { stdout: result.stdout }
      }
      case 'render': {
        if (!source || !output) throw new Error('A PDF source and output image are required.')
        if (!input.page) throw new Error('A page number is required for render.')
        await this.run(
          'pdfcraft',
          ['render', source, '--page', String(input.page), '--out', output, ...password],
          { cwd, timeoutMs: 120_000 }
        )
        return { stdout: '', output }
      }
      case 'edit': {
        if (!source || !output) throw new Error('A PDF source and output file are required.')
        const args = ['edit', source, '--out', output]
        if (input.rotate) args.push('--rotate', input.rotate)
        if (input.deletePages) args.push('--delete', input.deletePages)
        if (input.move) args.push('--move', input.move)
        if (input.title) args.push('--title', input.title)
        if (input.author) args.push('--author', input.author)
        args.push(...password)
        await this.run('pdfcraft', args, { cwd, timeoutMs: 120_000 })
        return { stdout: '', output }
      }
      case 'combine': {
        if (!input.sources?.length || !output) throw new Error('At least two PDFs and an output are required.')
        const inputs = []
        for (const entry of input.sources) inputs.push(await this.workspacePath(cwd, entry, 'read'))
        await this.run('pdfcraft', ['combine', ...inputs, '--out', output, ...password], {
          cwd,
          timeoutMs: 180_000
        })
        return { stdout: '', output }
      }
      case 'extract': {
        if (!source || !output || !input.pages) throw new Error('A source, page selection and output are required.')
        await this.run('pdfcraft', ['extract', source, '--pages', input.pages, '--out', output, ...password], {
          cwd,
          timeoutMs: 120_000
        })
        return { stdout: '', output }
      }
      case 'split': {
        if (!source) throw new Error('A PDF source is required.')
        const outDir = input.outDir
          ? await this.workspacePath(cwd, input.outDir, 'write')
          : join(cwd, 'artifacts', `split-${newId('pdf')}`)
        await fs.mkdir(outDir, { recursive: true })
        const args = ['split', source]
        if (input.every) args.push('--every', String(input.every))
        else args.push('--before', input.pages ?? '1')
        args.push('--out-dir', outDir, ...password)
        await this.run('pdfcraft', args, { cwd, timeoutMs: 180_000 })
        return { stdout: '', output: outDir }
      }
      case 'audit': {
        if (!source) throw new Error('A PDF source is required.')
        const result = await this.run('pdfcraft', ['audit', source, ...password], { cwd, timeoutMs: 60_000 })
        return { stdout: result.stdout }
      }
      default:
        throw new Error(`Unsupported PDF operation: ${input.operation}`)
    }
  }

  /** PhotoCraft image conversion and inspection through its headless engine. */
  async image(input: {
    workspace: string
    operation: 'convert' | 'info'
    source: string
    output?: string
    quality?: number
    format?: string
    pdfPages?: string
  }): Promise<{ stdout: string; info?: unknown; output?: string }> {
    const cwd = input.workspace
    const source = await this.workspacePath(cwd, input.source, 'read')
    if (input.operation === 'info') {
      const result = await this.run('photocraft', ['info', source], { cwd, timeoutMs: 60_000 })
      let info: unknown
      try {
        info = JSON.parse(result.stdout)
      } catch {
        info = result.stdout
      }
      return { stdout: result.stdout, info }
    }
    if (!input.output) throw new Error('An output image file is required.')
    const output = await this.workspacePath(cwd, input.output, 'write')
    await fs.mkdir(dirname(output), { recursive: true })
    const args = ['convert', source, output]
    if (input.format) args.push('--format', input.format)
    if (input.quality) args.push('--quality', String(input.quality))
    if (input.pdfPages) args.push('--pdf-pages', input.pdfPages)
    await this.run('photocraft', args, { cwd, timeoutMs: 180_000 })
    return { stdout: '', output }
  }

  async artifactPath(workspace: string, filename: string, extension: string): Promise<string> {
    const dir = join(workspace, 'artifacts')
    await fs.mkdir(dir, { recursive: true })
    const name = safeOutputName(filename, 'deliverable', extension)
    return resolveSafePath([workspace], join(dir, name), { mode: 'write' })
  }

  /**
   * Create a presentation with DeckCraft when it is installed. If the app is
   * not present, the existing in-process PPTX writer produces the same kind of
   * real .pptx so the user still gets a file; the caller is told which engine
   * produced it.
   */
  async createPresentation(input: CraftPresentationInput): Promise<CraftDeliverable> {
    const target = await this.artifactPath(input.workspace, input.filename, '.pptx')
    if (this.available('deckcraft')) {
      const commands: CraftCommandRequest[] = [
        { command: 'file.new', params: { blank: true, ...(input.theme ? { theme: input.theme } : {}) } }
      ]
      commands.push({
        command: 'slide.new',
        params: { layout: 'titleOnly', title: input.title }
      })
      if (input.subtitle) {
        commands.push({
          command: 'insert.textBox',
          params: { rect: [70, 330, 820, 64], text: input.subtitle }
        })
      }
      for (const slide of input.slides) {
        const body = slide.body ?? (slide.bullets?.length ? slide.bullets.join('\n') : undefined)
        commands.push({
          command: 'slide.new',
          params: {
            layout: slide.layout ?? 'titleAndContent',
            title: slide.title,
            ...(body ? { body } : {})
          }
        })
        if (slide.notes) commands.push({ command: 'slide.notes', params: { text: slide.notes } })
      }
      commands.push({
        command: 'design.headerFooter',
        params: {
          slideNumber: true,
          footer: true,
          footerText: input.title,
          hideOnTitle: true,
          all: true
        }
      })
      await this.runCommands('deckcraft', commands, {
        cwd: input.workspace,
        save: [target],
        timeoutMs: 180_000
      })
      let slides = input.slides.length + 1
      try {
        const info = (await this.info('deckcraft', target, input.workspace)) as {
          slides?: unknown[]
        }
        if (Array.isArray(info?.slides)) slides = info.slides.length
      } catch {
        // The deck was saved; info is a verification nicety.
      }
      const bytes = (await fs.stat(target)).size
      return { filePath: target, engine: 'deckcraft', slides, bytes }
    }

    const generated = await (await import('../services/documents')).generatePresentation(input.workspace, {
      filename: safeOutputName(input.filename, 'presentation', '.pptx'),
      title: input.title,
      subtitle: input.subtitle,
      slides: input.slides.map((slide) => ({
        title: slide.title,
        bullets: slide.bullets ?? (slide.body ? slide.body.split(/\r?\n/).filter(Boolean) : undefined)
      }))
    })
    const bytes = (await fs.stat(generated.filePath)).size
    return {
      filePath: generated.filePath,
      engine: 'built-in',
      slides: input.slides.length + 1,
      bytes
    }
  }

  /** Create a Word document with WordCraft, falling back to the in-process writer. */
  async createDocument(input: {
    workspace: string
    filename: string
    title?: string
    markdown: string
    format?: 'docx' | 'pdf'
  }): Promise<CraftDeliverable> {
    const format = input.format ?? 'docx'
    const target = await this.artifactPath(input.workspace, input.filename, `.${format}`)
    const markdown =
      input.title && !/^\s*#\s+/m.test(input.markdown)
        ? `# ${input.title}\n\n${input.markdown}`
        : input.markdown
    if (this.available('wordcraft')) {
      const source = join(input.workspace, '.craft', `source-${newId('doc')}.md`)
      await fs.mkdir(dirname(source), { recursive: true })
      await fs.writeFile(source, markdown, 'utf8')
      try {
        await this.run('wordcraft', ['convert', source, target], {
          cwd: input.workspace,
          timeoutMs: 180_000
        })
      } finally {
        void fs.rm(source, { force: true })
      }
      let pages: number | undefined
      try {
        const info = (await this.info('wordcraft', target, input.workspace)) as { pages?: number }
        if (typeof info?.pages === 'number') pages = info.pages
      } catch {
        // Optional verification.
      }
      const bytes = (await fs.stat(target)).size
      return { filePath: target, engine: 'wordcraft', pages, bytes }
    }

    const documents = await import('../services/documents')
    const generated =
      format === 'pdf'
        ? await documents.generatePdf(input.workspace, {
            filename: safeOutputName(input.filename, 'document', '.pdf'),
            title: input.title,
            markdown
          })
        : await documents.generateDocx(input.workspace, {
            filename: safeOutputName(input.filename, 'document', '.docx'),
            title: input.title,
            markdown
          })
    const bytes = (await fs.stat(generated.filePath)).size
    return { filePath: generated.filePath, engine: 'built-in', bytes }
  }
}

export const craftApps = new CraftAppsService()
