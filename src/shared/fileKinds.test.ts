import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  EXTENSIONS,
  KIND_ORDER,
  MIME_BY_EXT,
  classifyPath,
  extensionOf,
  mimeForPath
} from './fileKinds'
import type { FileKind } from './fileKinds'

/**
 * Guards the unification itself.
 *
 * The bug this file prevents: the classifier existed twice — once in
 * `src/main/services/fileKinds.ts` and once in
 * `src/renderer/src/motion/ComposerAttachments.tsx` — and the copies drifted. A
 * `.heic` photo or a `.odt` document read as an image or a document in the
 * composer chip and as `other` on the agent's side. The tables now live only in
 * this shared module; these tests make a second table a failing build.
 */

describe('the one classifier', () => {
  it('resolves the reconciled formats that had drifted', () => {
    /* These are the exact entries that existed in one table and not the other. */
    expect(classifyPath('photo.heic')).toBe('image')
    expect(classifyPath('photo.heif')).toBe('image')
    expect(classifyPath('scan.apng')).toBe('image')
    expect(classifyPath('art.jxl')).toBe('image')
    expect(classifyPath('letter.rtf')).toBe('document')
    expect(classifyPath('letter.odt')).toBe('document')
    expect(classifyPath('layout.pages')).toBe('document')
    expect(classifyPath('book.xlsm')).toBe('spreadsheet')
    expect(classifyPath('book.ods')).toBe('spreadsheet')
    expect(classifyPath('budget.numbers')).toBe('spreadsheet')
    expect(classifyPath('deck.odp')).toBe('presentation')
    expect(classifyPath('deck.key')).toBe('presentation')
    expect(classifyPath('bundle.zst')).toBe('archive')
    expect(classifyPath('events.jsonl')).toBe('code')
    expect(classifyPath('readme.rst')).toBe('text')
  })

  it('keeps markdown in the text kind, which the preview pane depends on', () => {
    expect(classifyPath('notes.md')).toBe('text')
    expect(classifyPath('notes.markdown')).toBe('text')
    expect(classifyPath('notes.mdx')).toBe('text')
  })

  it('is case-insensitive on the extension', () => {
    expect(classifyPath('PHOTO.HEIC')).toBe('image')
    expect(classifyPath('Notes.MD')).toBe('text')
  })

  it('treats a dotfile and an extensionless name as other', () => {
    expect(classifyPath('.gitignore')).toBe('other')
    expect(classifyPath('Makefile')).toBe('other')
    expect(classifyPath('trailing.')).toBe('other')
  })

  it('every listed extension has a MIME type', () => {
    const missing: string[] = []
    for (const kind of KIND_ORDER) {
      for (const ext of EXTENSIONS[kind]) {
        if (!MIME_BY_EXT[ext]) missing.push(ext)
      }
    }
    expect(missing).toEqual([])
  })

  it('every MIME key maps to an extension that exists in a kind table', () => {
    const listed = new Set<string>()
    for (const kind of KIND_ORDER) {
      for (const ext of EXTENSIONS[kind]) listed.add(ext)
    }
    const orphans = Object.keys(MIME_BY_EXT).filter((ext) => !listed.has(ext))
    expect(orphans).toEqual([])
  })

  it('lists no extension under two kinds', () => {
    const seen = new Map<string, FileKind>()
    const dupes: string[] = []
    for (const kind of KIND_ORDER) {
      for (const ext of EXTENSIONS[kind]) {
        const prior = seen.get(ext)
        if (prior) dupes.push(`${ext} is both ${prior} and ${kind}`)
        else seen.set(ext, kind)
      }
    }
    expect(dupes).toEqual([])
  })

  it('exposes mimeForPath for a path it can classify', () => {
    expect(mimeForPath('a.png')).toBe('image/png')
    expect(mimeForPath('a.heic')).toBe('image/heic')
    expect(mimeForPath('a.unknownext')).toBeUndefined()
  })

  it('derives the extension the way node:path would, without node:path', () => {
    expect(extensionOf('/x/y/archive.tar.gz')).toBe('.gz')
    expect(extensionOf('plain.txt')).toBe('.txt')
    expect(extensionOf('C:\\dir\\file.PNG')).toBe('.png')
    expect(extensionOf('.env')).toBe('')
  })

  it('leaves no extension table in the main-process fileKinds module', () => {
    const main = readFileSync('src/main/services/fileKinds.ts', 'utf8')
    /* The table must be re-exported, never redefined. A literal `.docx` here
       would mean the table grew a second home. */
    expect(main).toContain("from '@shared/fileKinds'")
    expect(main).not.toContain("'.docx':")
  })
})