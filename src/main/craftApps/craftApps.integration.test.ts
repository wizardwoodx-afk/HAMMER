import { copyFile, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { craftApps } from './service'
import { craftSkillBrief, CRAFT_APP_SKILLS, installCraftSkill } from './skill'
import { createPresentationTool } from '../agent/tools/documents'
import type { ToolContext } from '../agent/tools/types'

/**
 * Integration checks against real Craft app binaries when they are present.
 * Set SELFIMPULSE_CRAFT_CLI_DECKCRAFT to the deckcraft-cli path (or install the
 * app normally). On a machine without the app the suite stays green and says
 * so by skipping, because the desktop product cannot assume the user installed
 * a 100 MB external app.
 */

const roots: string[] = []
const deckCli = process.env.SELFIMPULSE_CRAFT_CLI_DECKCRAFT?.trim()
const deckAvailable = Boolean(deckCli) || craftApps.available('deckcraft')
const wordAvailable = craftApps.available('wordcraft')

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'selfimpulse-craft-'))
  roots.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('Bundled Craft app discovery', () => {
  it('finds all seventeen bundled CLIs', () => {
    const apps = craftApps.list()
    expect(apps).toHaveLength(17)
    expect(apps.filter((app) => !app.installed)).toEqual([])
  })
})

describe('Craft skill installation', () => {
  it('installs the master skill and every per-app skill into the hidden root', async () => {
    const dir = await workspace()
    await installCraftSkill(dir)
    const master = await readFile(join(dir, 'craft-apps', 'SKILL.md'), 'utf8')
    expect(master).toContain('Craft Apps')
    for (const skill of Object.values(CRAFT_APP_SKILLS)) {
      const text = await readFile(join(dir, skill.name, 'SKILL.md'), 'utf8')
      expect(text).toContain(`name: ${skill.name}`)
      expect(text).toContain(skill.whenToUse)
    }
  })
})

describe.skipIf(!deckAvailable)('DeckCraft integration', () => {
  it('creates a real PPTX with title, content, notes and footer', async () => {
    const dir = await workspace()
    const result = await craftApps.createPresentation({
      workspace: dir,
      filename: 'integration-deck.pptx',
      title: 'Quarterly Review',
      subtitle: 'Prepared by SelfImpulse',
      slides: [
        { title: 'What changed', bullets: ['Revenue is up', 'Churn is down', 'One open risk'], notes: 'Keep this slide to 40 seconds.' },
        { title: 'Next quarter', bullets: ['Ship the pipeline', 'Close the data gap'] }
      ]
    })
    expect(result.engine).toBe('deckcraft')
    expect(result.slides).toBe(3)
    const info = (await craftApps.info('deckcraft', result.filePath, dir)) as { slides?: unknown[] }
    expect(info.slides).toHaveLength(3)
    expect((await stat(result.filePath)).size).toBeGreaterThan(10_000)
  })

  it('loads the DeckCraft procedure with the presentation tool result', async () => {
    expect(craftSkillBrief('deckcraft')).toContain('Skill loaded: craft-deckcraft')
    const dir = await workspace()
    const ctx = {
      task: { id: '' },
      workspace: dir,
      roots: [dir],
      allowShell: false,
      addArtifact: async () => null,
      setBrowser: () => undefined,
      setPlan: () => undefined,
      toast: () => undefined
    } as unknown as ToolContext
    const result = await createPresentationTool.execute(
      {
        filename: 'skill-deck.pptx',
        title: 'Skill loading',
        slides: [{ title: 'One idea', bullets: ['A', 'B'] }]
      },
      ctx
    )
    expect(result.isError).not.toBe(true)
    expect(result.content).toContain('Skill loaded: craft-deckcraft')
  })
})

describe.skipIf(!wordAvailable)('WordCraft integration', () => {
  it('creates a real DOCX from Markdown', async () => {
    const dir = await workspace()
    const result = await craftApps.createDocument({
      workspace: dir,
      filename: 'integration-report.docx',
      title: 'Integration report',
      markdown: '## Summary\n\nThe bridge writes a real Word document.\n\n- One\n- Two\n'
    })
    expect(result.engine).toBe('wordcraft')
    expect((await stat(result.filePath)).size).toBeGreaterThan(4_000)
  })
})

describe.skipIf(!craftApps.available('gridcraft'))('GridCraft integration', () => {
  it('evaluates a spreadsheet formula through the bundled CLI', async () => {
    const dir = await workspace()
    const result = await craftApps.run('gridcraft', ['eval', '=1+1'], { cwd: dir, timeoutMs: 30_000 })
    expect(result.stdout.trim()).toContain('2')
  })
})

describe.skipIf(!craftApps.available('pdfcraft'))('PdfCraft integration', () => {
  it('inspects, rotates and combines real PDFs', async () => {
    const dir = await workspace()
    const first = await craftApps.createDocument({
      workspace: dir,
      filename: 'first.pdf',
      title: 'First',
      markdown: '## First\n\nPage one.\n',
      format: 'pdf'
    })
    const second = await craftApps.createDocument({
      workspace: dir,
      filename: 'second.pdf',
      title: 'Second',
      markdown: '## Second\n\nPage two.\n',
      format: 'pdf'
    })
    const info = (await craftApps.pdf({ workspace: dir, operation: 'info', source: first.filePath })) as {
      info?: { pages?: number }
    }
    expect(info.info?.pages ?? 0).toBeGreaterThanOrEqual(1)
    const rotated = join(dir, 'artifacts', 'rotated.pdf')
    await craftApps.pdf({
      workspace: dir,
      operation: 'edit',
      source: first.filePath,
      output: rotated,
      rotate: '1:90'
    })
    expect((await stat(rotated)).size).toBeGreaterThan(500)
    const combined = join(dir, 'artifacts', 'combined.pdf')
    await craftApps.pdf({
      workspace: dir,
      operation: 'combine',
      sources: [first.filePath, second.filePath],
      output: combined
    })
    const combinedInfo = (await craftApps.pdf({ workspace: dir, operation: 'info', source: combined })) as {
      info?: { pages?: number }
    }
    expect(combinedInfo.info?.pages ?? 0).toBeGreaterThanOrEqual(2)
  })
})

describe.skipIf(!craftApps.available('photocraft'))('PhotoCraft integration', () => {
  it('converts an image and reads its document info', async () => {
    const dir = await workspace()
    const source = join(dir, 'source.png')
    await copyFile(join(process.cwd(), 'resources', 'icon.png'), source)
    const output = join(dir, 'artifacts', 'converted.jpg')
    await craftApps.image({
      workspace: dir,
      operation: 'convert',
      source,
      output,
      quality: 85
    })
    expect((await stat(output)).size).toBeGreaterThan(100)
    const info = (await craftApps.image({ workspace: dir, operation: 'info', source: output })) as {
      info?: { width?: number; height?: number }
    }
    expect(info.info?.width).toBeGreaterThan(0)
  })
})


