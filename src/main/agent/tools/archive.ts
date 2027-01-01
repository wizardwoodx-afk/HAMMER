import { promises as fs } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { z } from 'zod'
import * as tar from 'tar'
import { defineTool, toolResultError } from './types'
import { isWithin, resolveSafePath } from '../../security'
import { guard as guardOriginal, markApplied } from '../../services/snapshots'

/**
 * Extraction ceilings (zip-bomb defence): a small archive must not be able
 * to expand without bound in memory or on disk. Both formats are fully
 * pre-scanned against these caps BEFORE anything is written.
 */
const MAX_ENTRIES = 10_000
const MAX_TOTAL_UNCOMPRESSED_BYTES = 512 * 1024 * 1024

/**
 * The slice of JSZip this tool uses, declared structurally: the published
 * types don't expose `_data.uncompressedSize` (needed for the pre-scan
 * caps), and the dynamic-import default shape varies by interop.
 */
interface ZipEntryLike {
  dir: boolean
  _data?: { uncompressedSize?: number }
  async(type: 'nodebuffer'): Promise<Buffer>
}

interface ZipLike {
  files: Record<string, ZipEntryLike>
  forEach(callback: (relativePath: string, entry: ZipEntryLike) => void): void
}

async function loadZip(buffer: Buffer): Promise<ZipLike> {
  const mod = await import('jszip')
  const ctor = ((mod as unknown as { default?: unknown }).default ?? mod) as {
    loadAsync(data: Buffer): Promise<unknown>
  }
  return (await ctor.loadAsync(buffer)) as ZipLike
}

export const listArchiveTool = defineTool({
  name: 'list_archive',
  title: 'List archive contents',
  description: 'List files and folders inside a .zip, .tar, .tgz, or .gz archive without extracting.',
  schema: z.object({
    path: z.string().describe('Path to the archive file (relative to workspace or in a granted folder).')
  }),
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  execute: async (args, ctx) => {
    try {
      const target = await resolveSafePath(ctx.roots, args.path, { mode: 'read' })
      const ext = extname(target).toLowerCase()

      if (ext === '.zip') {
        const buffer = await fs.readFile(target)
        const zip = await loadZip(buffer)
        const entries: string[] = []
        zip.forEach((relPath, file) => {
          const type = file.dir ? '[DIR] ' : '[FILE]'
          const uncompressed = file._data?.uncompressedSize
          entries.push(`${type} ${relPath}${uncompressed !== undefined ? ` (${uncompressed} bytes)` : ''}`)
        })
        return {
          content: `Archive "${basename(target)}" contains ${entries.length} entries:\n\n${entries.slice(0, 150).join('\n')}${entries.length > 150 ? `\n...and ${entries.length - 150} more entries` : ''}`
        }
      }

      if (ext === '.tar' || ext === '.tgz' || ext === '.gz') {
        const entries: string[] = []
        await tar.t({
          file: target,
          onentry: (entry) => {
            entries.push(`${entry.type === 'Directory' ? '[DIR] ' : '[FILE]'} ${entry.path} (${entry.size} bytes)`)
          }
        })
        return {
          content: `Archive "${basename(target)}" contains ${entries.length} entries:\n\n${entries.slice(0, 150).join('\n')}${entries.length > 150 ? `\n...and ${entries.length - 150} more entries` : ''}`
        }
      }

      return { content: `Unsupported archive format: ${ext}. Supported formats: .zip, .tar, .tgz, .gz`, isError: true }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `List archive ${args.path}`
})

export const extractArchiveTool = defineTool({
  name: 'extract_archive',
  title: 'Extract archive',
  description: 'Extract a .zip, .tar, .tgz, or .gz archive into a destination folder inside the workspace or granted folder.',
  schema: z.object({
    archivePath: z.string().describe('Path to the archive file to extract.'),
    destinationPath: z.string().optional().describe('Folder to extract into. Defaults to an uncompressed folder alongside the archive.')
  }),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args, ctx) => {
    try {
      const source = await resolveSafePath(ctx.roots, args.archivePath, { mode: 'read' })
      const defaultDest = join(dirname(source), basename(source, extname(source)) + '_unpacked')
      const dest = await resolveSafePath(ctx.roots, args.destinationPath ?? defaultDest, { mode: 'write' })
      /* Destination is created only AFTER the archive passes its
       * validation scan below — a refused archive must leave nothing. */

      const ext = extname(source).toLowerCase()
      const extractedFiles: string[] = []

      if (ext === '.zip') {
        const buffer = await fs.readFile(source)
        const zip = await loadZip(buffer)
        const zipEntries = Object.entries(zip.files)

        /* Pre-scan caps BEFORE writing a single byte. */
        if (zipEntries.length > MAX_ENTRIES) {
          return {
            content: `Refusing to extract archive: ${zipEntries.length} entries exceed the ${MAX_ENTRIES}-entry limit.`,
            isError: true
          }
        }
        let declaredTotal = 0
        for (const [, file] of zipEntries) {
          declaredTotal += Number(file._data?.uncompressedSize ?? 0) || 0
        }
        if (declaredTotal > MAX_TOTAL_UNCOMPRESSED_BYTES) {
          return {
            content: `Refusing to extract archive: ${declaredTotal} uncompressed bytes exceed the ${MAX_TOTAL_UNCOMPRESSED_BYTES}-byte limit.`,
            isError: true
          }
        }

        await fs.mkdir(dest, { recursive: true })
        let writtenBytes = 0
        for (const [relPath, file] of zipEntries) {
          const outPath = join(dest, relPath)
          // Security check: ensure path stays inside dest
          const resolved = await resolveSafePath([dest], outPath, { mode: 'write' })
          if (file.dir) {
            await fs.mkdir(resolved, { recursive: true })
          } else {
            await fs.mkdir(dirname(resolved), { recursive: true })
            const content = await file.async('nodebuffer')
            writtenBytes += content.length
            if (writtenBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
              return {
                content: 'Refusing to continue extraction: uncompressed size exceeded the limit mid-extraction.',
                isError: true
              }
            }
            /* Snapshot-guard overwrites like every other mutating file
             * tool — extraction must not irreversibly clobber existing
             * destination files. */
            await guardOriginal(ctx.task.id, resolved, { stepId: ctx.callId })
            await fs.writeFile(resolved, content)
            await markApplied(ctx.task.id, resolved, ctx.callId)
            extractedFiles.push(relative(dest, resolved))
          }
        }
      } else if (ext === '.tar' || ext === '.tgz' || ext === '.gz') {
        const violations: string[] = []
        let tarEntries = 0
        let tarDeclaredBytes = 0
        try {
          await tar.list({
            file: source,
            onReadEntry: (entry) => {
              tarEntries++
              tarDeclaredBytes += Number(entry.size ?? 0) || 0
              const entryPath: string = entry.path || ''
              if (isAbsolute(entryPath) || entryPath.split(/[\\/]/).includes('..')) {
                violations.push(`entry "${entryPath}" traverses path boundaries`)
                return
              }
              const resolvedEntry = resolve(dest, entryPath)
              if (!isWithin(dest, resolvedEntry)) {
                violations.push(`entry "${entryPath}" escapes destination`)
                return
              }
              if (entry.type === 'SymbolicLink' || entry.type === 'Link' || entry.linkpath) {
                const linkTarget = entry.linkpath
                if (linkTarget) {
                  const resolvedTarget = isAbsolute(linkTarget)
                    ? resolve(linkTarget)
                    : resolve(dest, dirname(entryPath), linkTarget)
                  if (!isWithin(dest, resolvedTarget)) {
                    violations.push(`symlink entry "${entryPath}" -> "${linkTarget}" escapes destination`)
                  }
                }
              }
            }
          })
        } catch (err) {
          return {
            content: `Refusing to extract archive: archive index failed or is corrupted: ${err instanceof Error ? err.message : String(err)}`,
            isError: true
          }
        }

        if (violations.length > 0) {
          return {
            content: `Refusing to extract archive: ${violations.join('; ')}.`,
            isError: true
          }
        }
        if (tarEntries > MAX_ENTRIES || tarDeclaredBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
          return {
            content: `Refusing to extract archive: ${tarEntries} entries / ${tarDeclaredBytes} uncompressed bytes exceed the extraction limits (${MAX_ENTRIES} entries, ${MAX_TOTAL_UNCOMPRESSED_BYTES} bytes).`,
            isError: true
          }
        }

        await fs.mkdir(dest, { recursive: true })
        await tar.x({
          file: source,
          cwd: dest
        })
        extractedFiles.push('(tar archive unpacked into destination)')
      } else {
        return { content: `Unsupported archive extension: ${ext}. Supported: .zip, .tar, .tgz, .gz`, isError: true }
      }

      return {
        content: `Successfully extracted ${basename(source)} into ${relative(ctx.workspace, dest) || dest}.\nExtracted ${extractedFiles.length} files.`
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Extract ${args.archivePath}`
})

export const archiveTools = [listArchiveTool, extractArchiveTool]
