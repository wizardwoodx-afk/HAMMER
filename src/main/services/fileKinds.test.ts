import { describe, expect, it } from 'vitest'
import { EXTENSIONS, MIME_BY_EXT, classifyPath, mimeForPath, type FileKind } from './fileKinds'

describe('fileKinds classifyPath', () => {
  it('routes every required family to its kind', () => {
    expect(classifyPath('notes.md')).toBe('text')
    expect(classifyPath('app.ts')).toBe('code')
    expect(classifyPath('Button.tsx')).toBe('code')
    expect(classifyPath('config.yaml')).toBe('text')
    expect(classifyPath('report.docx')).toBe('document')
    expect(classifyPath('track.mp3')).toBe('audio')
    expect(classifyPath('clip.mp4')).toBe('video')
    expect(classifyPath('bundle.zip')).toBe('archive')
    expect(classifyPath('analysis.ipynb')).toBe('notebook')
  })

  it('folds markdown into text, not a bespoke kind (keeps inline preview)', () => {
    // The preview pane only renders text/code inline; promoting .md to its own
    // kind would strand every markdown artifact on "No preview available".
    expect(classifyPath('README.md')).toBe('text')
    expect(classifyPath('guide.markdown')).toBe('text')
    expect(classifyPath('page.mdx')).toBe('text')
  })

  it('lowercases extensions', () => {
    expect(classifyPath('REPORT.MD')).toBe('text')
    expect(classifyPath('SUMMARY.PDF')).toBe('pdf')
    expect(classifyPath('PHOTO.PNG')).toBe('image')
  })

  it('treats extensionless dotfiles and unknown extensions as other', () => {
    expect(classifyPath('.gitignore')).toBe('other')
    expect(classifyPath('Makefile')).toBe('other')
    expect(classifyPath('mystery.zzz')).toBe('other')
  })

  it('keeps the office + data families distinct', () => {
    expect(classifyPath('old.doc')).toBe('document')
    expect(classifyPath('sheet.xls')).toBe('spreadsheet')
    expect(classifyPath('deck.ppt')).toBe('presentation')
    expect(classifyPath('data.csv')).toBe('spreadsheet')
  })
})

describe('fileKinds mimeForPath', () => {
  it('returns the standard type for the families the old maps missed', () => {
    expect(mimeForPath('notes.md')).toBe('text/markdown')
    expect(mimeForPath('app.ts')).toBe('text/typescript')
    expect(mimeForPath('Button.tsx')).toBe('text/tsx')
    expect(mimeForPath('config.yaml')).toBe('application/yaml')
    expect(mimeForPath('config.yml')).toBe('application/yaml')
    expect(mimeForPath('settings.toml')).toBe('application/toml')
    expect(mimeForPath('server.log')).toBe('text/plain')
    expect(mimeForPath('feed.xml')).toBe('application/xml')
    expect(mimeForPath('legacy.doc')).toBe('application/msword')
    expect(mimeForPath('legacy.xls')).toBe('application/vnd.ms-excel')
    expect(mimeForPath('legacy.ppt')).toBe('application/vnd.ms-powerpoint')
  })

  it('agrees with the office OOXML types callers already relied on', () => {
    expect(mimeForPath('report.docx')).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    )
    expect(mimeForPath('sheet.xlsx')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    )
    expect(mimeForPath('deck.pptx')).toBe(
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    )
    expect(mimeForPath('scan.pdf')).toBe('application/pdf')
    expect(mimeForPath('icon.ico')).toBe('image/x-icon')
  })

  it('resolves the media and notebook types the old maps never produced', () => {
    expect(mimeForPath('track.mp3')).toBe('audio/mpeg')
    expect(mimeForPath('clip.mp4')).toBe('video/mp4')
    expect(mimeForPath('bundle.zip')).toBe('application/zip')
    expect(mimeForPath('analysis.ipynb')).toBe('application/x-ipynb+json')
  })

  it('is case-insensitive and returns undefined for unknown or extensionless paths', () => {
    expect(mimeForPath('PHOTO.PNG')).toBe('image/png')
    expect(mimeForPath('mystery.zzz')).toBeUndefined()
    expect(mimeForPath('.gitignore')).toBeUndefined()
  })
})

describe('fileKinds table invariants', () => {
  const allEntries = (): Array<{ kind: FileKind; ext: string }> =>
    Object.entries(EXTENSIONS).flatMap(([kind, exts]) =>
      (exts as readonly string[]).map((ext) => ({ kind: kind as FileKind, ext }))
    )

  it('places every extension in exactly one kind', () => {
    const seen = new Map<string, FileKind>()
    for (const { kind, ext } of allEntries()) {
      expect(ext.startsWith('.')).toBe(true)
      expect(ext).toBe(ext.toLowerCase())
      const clash = seen.get(ext)
      expect(clash, `.${ext} claimed by both ${clash} and ${kind}`).toBeUndefined()
      seen.set(ext, kind)
    }
  })

  it('keeps classifyPath and MIME_BY_EXT in step for every listed extension', () => {
    for (const { kind, ext } of allEntries()) {
      expect(classifyPath(`sample${ext}`), `classify ${ext}`).toBe(kind)
      expect(MIME_BY_EXT[ext], `mime for ${ext}`).toBeTypeOf('string')
      expect(mimeForPath(`sample${ext}`), `mimeForPath ${ext}`).toBe(MIME_BY_EXT[ext])
    }
  })

  it('leaves no orphan MIME entry that classifyPath cannot reach', () => {
    const known = new Set(allEntries().map((entry) => entry.ext))
    for (const ext of Object.keys(MIME_BY_EXT)) {
      expect(known.has(ext), `${ext} has a MIME but no kind`).toBe(true)
    }
  })
})
