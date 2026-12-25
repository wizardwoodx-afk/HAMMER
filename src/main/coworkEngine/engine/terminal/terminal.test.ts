// ============================================================================

// Behavioral tests for the ported terminal engine. Every assertion checks real
// output of the shipped algorithms; the VFS is a small in-memory implementation
// of the local `VfsBinding` / `VfsOps` contracts, not a stub of the code under
// test. Fixtures are hand-built so the expectations are fully determined.

import { describe, expect, it } from 'vitest'

import { domainError } from '../shared/wireErrors'
import { err, ok } from './types'
import type { CommandContext, VfsBinding, VfsNodeSummary, VfsOps } from './types'
import { tokenize } from './tokenizer'
import type { WordToken } from './tokenizer'
import { lineHasWriteRedirect, parseCommandLine } from './parser'
import {
  basename,
  dirname,
  displayPath,
  isRoot,
  joinPath,
  normalizePath,
  rebasePath,
  resolvePath,
} from './paths'
import { expandGlobArg, globMatchName, globToRegExp, hasGlobChars, splitGlobSegments } from './glob'
import { createVfsOps } from './vfs-ops'
import { echoSpec } from './commands/echo'
import { lsSpec } from './commands/ls'
import { grepSpec } from './commands/grep'
import { executeCommandLine } from './executor'
import { getCommand } from './registry'

// ---------------------------------------------------------------------------
// In-memory VFS: implements the local type-only injection seam faithfully.
// ---------------------------------------------------------------------------

interface MemEntry {
  isDirectory: boolean
  text: string
  updatedAt: string
}

const STAMP = '2026-01-01T00:00:00.000Z'
const encoder = new TextEncoder()

function makeMemoryVfs(files: Record<string, string>): VfsBinding {
  const store = new Map<string, MemEntry>()
  const ensureParents = (path: string): void => {
    const parts = normalizePath(path).split('/').filter((p) => p.length > 0)
    parts.pop()
    let cur = ''
    for (const part of parts) {
      cur = `${cur}/${part}`
      if (!store.has(cur)) store.set(cur, { isDirectory: true, text: '', updatedAt: STAMP })
    }
  }
  store.set('/', { isDirectory: true, text: '', updatedAt: STAMP })
  for (const [path, text] of Object.entries(files)) {
    ensureParents(path)
    store.set(normalizePath(path), { isDirectory: false, text, updatedAt: STAMP })
  }

  const toNode = (path: string): VfsNodeSummary => {
    const entry = store.get(path)!
    return {
      id: path,
      name: path === '/' ? '' : path.slice(path.lastIndexOf('/') + 1),
      path,
      isDirectory: entry.isDirectory,
      byteSize: encoder.encode(entry.text).length,
      origin: 'seed',
      mimeType: null,
      semanticCategory: null,
      language: null,
      riskScore: null,
      updatedAt: entry.updatedAt,
      childCount: entry.isDirectory
        ? [...store.keys()].filter((p) => p !== path && p.startsWith(path === '/' ? '/' : `${path}/`)).length
        : null,
    }
  }
  const missing = (path: string) => err(domainError('NOT_FOUND', `no such node: ${path}`))

  return {
    async listDirectory(_workspaceId, path, opts) {
      const abs = normalizePath(path)
      const entry = store.get(abs)
      if (entry === undefined || !entry.isDirectory) {
        return err(domainError('NOT_A_DIRECTORY', `not a directory: ${abs}`))
      }
      const prefix = abs === '/' ? '/' : `${abs}/`
      const nodes = [...store.keys()]
        .filter((p) => p !== abs)
        .filter((p) => {
          if (!p.startsWith(prefix)) return false
          const rest = p.slice(prefix.length)
          return opts?.recursive === true ? rest.length > 0 : rest.length > 0 && !rest.includes('/')
        })
        .map(toNode)
      return ok({ path: abs, nodes })
    },
    async statNode(_workspaceId, path) {
      const abs = normalizePath(path)
      return store.has(abs) ? ok(toNode(abs)) : missing(abs)
    },
    async readFile(_workspaceId, path) {
      const abs = normalizePath(path)
      const entry = store.get(abs)
      if (entry === undefined || entry.isDirectory) return missing(abs)
      return ok({
        node: toNode(abs),
        text: entry.text,
        base64: Buffer.from(entry.text, 'utf8').toString('base64'),
        byteSize: encoder.encode(entry.text).length,
        classification: null,
      })
    },
    async readNodeBytes(_workspaceId, path) {
      const abs = normalizePath(path)
      const entry = store.get(abs)
      if (entry === undefined || entry.isDirectory) return missing(abs)
      return ok({ bytes: encoder.encode(entry.text), node: toNode(abs) })
    },
    async writeFile(input) {
      const abs = normalizePath(input.path)
      const previous = store.get(abs)
      ensureParents(abs)
      const text = input.text ?? Buffer.from(input.base64 ?? '', 'base64').toString('utf8')
      store.set(abs, { isDirectory: false, text, updatedAt: STAMP })
      return ok({ node: toNode(abs), classification: null, previousExisted: previous !== undefined })
    },
    async createDirectory(_workspaceId, path) {
      const abs = normalizePath(path)
      ensureParents(abs)
      store.set(abs, { isDirectory: true, text: '', updatedAt: STAMP })
      return ok(toNode(abs))
    },
    async deleteNode(_workspaceId, path, opts) {
      const abs = normalizePath(path)
      if (!store.has(abs)) return missing(abs)
      const prefix = abs === '/' ? '/' : `${abs}/`
      const descendants = [...store.keys()].filter((p) => p !== abs && p.startsWith(prefix))
      if (descendants.length > 0 && opts?.recursive !== true) {
        return err(domainError('CONFLICT', `directory not empty: ${abs}`))
      }
      const deletedPaths = [abs, ...descendants]
      for (const p of deletedPaths) store.delete(p)
      return ok({ deletedPaths })
    },
    async moveNode(_workspaceId, fromPath, toPath) {
      const from = normalizePath(fromPath)
      const to = normalizePath(toPath)
      const entry = store.get(from)
      if (entry === undefined) return missing(from)
      ensureParents(to)
      store.delete(from)
      store.set(to, entry)
      return ok({ node: toNode(to) })
    },
    async createSnapshot(input) {
      return ok({
        id: 'snapshot-00000001',
        workspaceId: input.workspaceId,
        trigger: input.trigger,
        reason: input.reason,
        fileCount: store.size,
        totalBytes: [...store.values()].reduce((sum, e) => sum + encoder.encode(e.text).length, 0),
        runId: null,
        createdAt: STAMP,
        entries: [],
      })
    },
    async getWorkspace(workspaceId) {
      return ok({
        id: workspaceId,
        name: 'Test workspace',
        slug: 'test-workspace',
        description: '',
        accessMode: 'read_write_snapshot',
        enforcementMode: 'hard_validator',
        isArchived: false,
        nodeCount: store.size,
        byteSize: 0,
        lastActiveAt: STAMP,
        createdAt: STAMP,
      })
    },
  }
}

function makeContext(
  vfs: VfsOps,
  args: readonly string[],
  overrides: Partial<CommandContext> = {},
): { ctx: CommandContext; out: string[]; errs: string[]; sys: string[] } {
  const out: string[] = []
  const errs: string[] = []
  const sys: string[] = []
  const ctx: CommandContext = {
    sessionId: 'session-test',
    workspaceId: 'ws-test',
    actor: 'agent',
    cwd: { value: '/src' },
    stdin: null,
    stdout: (line) => out.push(line),
    stderr: (line) => errs.push(line),
    system: (line) => sys.push(line),
    args,
    raw: `test ${args.join(' ')}`,
    assignments: [],
    env: {
      get: () => undefined,
      set: () => undefined,
      snapshot: () => [],
      previousCwd: () => null,
      setCwd: () => undefined,
    },
    vfs,
    registry: { list: () => [echoSpec, lsSpec, grepSpec], get: (name) => getCommand(name) },
    mutatedPaths: [],
    omitTrailingNewline: false,
    ...overrides,
  }
  return { ctx, out, errs, sys }
}

// ---------------------------------------------------------------------------
// 1. Tokenizer: quoting, escaping, expansion, syntax errors
// ---------------------------------------------------------------------------

describe('tokenizer', () => {
  const expander = (name: string): string => (name === 'USER' ? 'alice' : name === '?' ? '7' : '')

  it('honours single quotes, double quotes and backslash escapes with quote masks', () => {
    const line = String.raw`echo "hi $USER" 'a $USER' x\ y "\$USER"`
    const result = tokenize(line, expander)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const words = result.value.filter((token): token is WordToken => token.type === 'word')
    expect(words.map((word) => word.text)).toEqual(['echo', 'hi alice', 'a $USER', 'x y', '$USER'])
    // Double- and single-quoted text is fully literal-to-the-globber.
    expect(words[1]!.quoted.every(Boolean)).toBe(true)
    expect(words[2]!.quoted.every(Boolean)).toBe(true)
    // Only the escaped space is quoted inside `x\ y`.
    expect(words[3]!.quoted).toEqual([false, true, false])
    // The escaped `$` is quoted; normal characters remain unquoted.
    expect(words[4]!.quoted.every(Boolean)).toBe(true)
  })

  it('expands $NAME, ${NAME} and $? through the injected expander', () => {
    const result = tokenize('echo $? ${USER} $UNSET', expander)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const words = result.value.filter((token): token is WordToken => token.type === 'word')
    expect(words.map((word) => word.text)).toEqual(['echo', '7', 'alice'])
  })

  it('rejects unterminated quotes and trailing backslashes with COMMAND_SYNTAX', () => {
    const unterminated = tokenize('echo "oops', expander)
    expect(unterminated.ok).toBe(false)
    if (!unterminated.ok) expect(unterminated.error.code).toBe('COMMAND_SYNTAX')

    const trailing = tokenize('echo oops' + String.fromCharCode(92), expander)
    expect(trailing.ok).toBe(false)
    if (!trailing.ok) expect(trailing.error.code).toBe('COMMAND_SYNTAX')
  })
})

// ---------------------------------------------------------------------------
// 2. Parser: assignments, redirects, pipelines, separators, syntax errors
// ---------------------------------------------------------------------------

describe('command-line parser', () => {
  it('parses assignments, write redirects, stderr merge, a pipeline and && chaining', () => {
    const tokens = tokenize(
      'FOO=bar ls -l "src/*.ts" > out.txt 2>&1 | grep -n "x" && echo done',
      () => '',
    )
    expect(tokens.ok).toBe(true)
    if (!tokens.ok) return

    const parsed = parseCommandLine(tokens.value)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const ast = parsed.value
    expect(ast).toHaveLength(2)
    expect(ast[0]!.separator).toBe('&&')
    expect(ast[0]!.pipeline).toHaveLength(2)
    expect(ast[0]!.pipeline[0]!.name).toBe('ls')
    expect(ast[0]!.pipeline[0]!.assignments).toEqual([{ key: 'FOO', value: 'bar' }])
    expect(ast[0]!.pipeline[0]!.redirects.map((redirect) => redirect.op)).toEqual(['>', '2>&1'])
    expect(ast[0]!.pipeline[0]!.redirects[0]!.target).toBe('out.txt')
    expect(ast[0]!.pipeline[0]!.redirects[1]!.target).toBe('&1')
    expect(ast[0]!.pipeline[1]!.name).toBe('grep')
    expect(ast[0]!.pipeline[1]!.args).toEqual(['-n', 'x'])
    expect(ast[1]!.pipeline[0]!.name).toBe('echo')
    expect(ast[1]!.pipeline[0]!.args).toEqual(['done'])
    expect(ast[1]!.separator).toBeNull()
    expect(lineHasWriteRedirect(ast)).toBe(true)
  })

  it('reports dangling pipes, missing redirect targets and unsupported ;;', () => {
    for (const line of ['ls |', 'ls >', 'echo a ;; echo b']) {
      const tokens = tokenize(line, () => '')
      expect(tokens.ok).toBe(true)
      if (!tokens.ok) continue
      const parsed = parseCommandLine(tokens.value)
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.error.code).toBe('COMMAND_SYNTAX')
    }
  })
})

// ---------------------------------------------------------------------------
// 3. Path resolution
// ---------------------------------------------------------------------------

describe('path utilities', () => {
  it('normalizes lexically and clamps .. at the mount root', () => {
    expect(normalizePath('/a//b/./../c/')).toBe('/a/c')
    expect(normalizePath('/../../x')).toBe('/x')
    expect(resolvePath('/a/b', '../c/./d')).toBe('/a/c/d')
    expect(resolvePath('/a/b', '/abs/file')).toBe('/abs/file')
    expect(resolvePath('/src', 'a.txt')).toBe('/src/a.txt')
  })

  it('provides dirname/basename/join/rebase/display helpers', () => {
    expect(dirname('/a/b/c')).toBe('/a/b')
    expect(dirname('/')).toBe('/')
    expect(basename('/a/b/c')).toBe('c')
    expect(basename('/')).toBe('')
    expect(joinPath('/', 'x')).toBe('/x')
    expect(joinPath('/a', 'b')).toBe('/a/b')
    expect(rebasePath('/src/a/b.txt', '/src', '/dst')).toBe('/dst/a/b.txt')
    expect(displayPath('src', '/src', '/src/a.txt')).toBe('src/a.txt')
    expect(displayPath('.', '/src', '/src/a.txt')).toBe('./a.txt')
    expect(isRoot('/')).toBe(true)
    expect(isRoot('/a')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// 4. Glob expansion
// ---------------------------------------------------------------------------

describe('glob expansion', () => {
  it('translates wildcards without crossing directory separators', () => {
    const re = globToRegExp('*.ts')
    expect(re).not.toBeNull()
    expect(re!.test('a.ts')).toBe(true)
    expect(re!.test('a.test.ts')).toBe(true)
    expect(re!.test('src/a.ts')).toBe(false)
    expect(hasGlobChars('file.txt')).toBe(false)
    expect(hasGlobChars('file*', [true, true, true, true, false])).toBe(true)
  })

  it('supports bracket classes, ranges and negation for find -name', () => {
    expect(globMatchName('file[0-9].txt', 'file3.txt')).toBe(true)
    expect(globMatchName('file[0-9].txt', 'filex.txt')).toBe(false)
    expect(globMatchName('file[!0-9].txt', 'filex.txt')).toBe(true)
    expect(globMatchName('a?c', 'abc')).toBe(true)
    expect(globMatchName('a?c', 'ac')).toBe(false)
  })

  it('expands matches in sorted order, hides dotfiles and preserves quoted/literal args', () => {
    expect(expandGlobArg('*.ts', ['b.ts', 'a.ts', '.hidden.ts', 'a.md'])).toEqual(['a.ts', 'b.ts'])
    expect(expandGlobArg('.*', ['.a', '.b', 'c'])).toEqual(['.a', '.b'])
    expect(expandGlobArg('*.ts', ['a.ts'])).toEqual(['a.ts'])
    // Fully quoted metacharacters must stay literal.
    expect(expandGlobArg('*.ts', ['a.ts'], [true, false, false])).toEqual(['*.ts'])
    expect(splitGlobSegments('src/*.ts')).toEqual({ dir: 'src/', base: '*.ts' })
    expect(splitGlobSegments('s*/x.ts')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 5. Real command execution over the local VfsOps contract
// ---------------------------------------------------------------------------

describe('command execution over an in-memory VFS', () => {
  const seed = {
    '/src/a.txt': 'alpha\nBETA\ngamma\n',
    '/src/b.csv': 'h1,h2\n1,2\n',
    '/src/notes.md': 'BETA beta',
  }

  it('executes echo, ls and grep with their real output and exit codes', async () => {
    const vfs = createVfsOps('ws-test', makeMemoryVfs(seed))

    const echo = makeContext(vfs, ['hello', 'world'])
    expect(await echoSpec.execute(echo.ctx)).toBe(0)
    expect(echo.out).toEqual(['hello world'])
    expect(echo.errs).toEqual([])

    const list = makeContext(vfs, ['-1'])
    expect(await lsSpec.execute(list.ctx)).toBe(0)
    expect(list.out).toEqual(['a.txt', 'b.csv', 'notes.md'])

    const grep = makeContext(vfs, ['-n', 'BETA', 'a.txt'])
    expect(await grepSpec.execute(grep.ctx)).toBe(0)
    expect(grep.out).toEqual(['2:BETA'])

    const noMatch = makeContext(vfs, ['-i', 'nomatch', 'a.txt'])
    expect(await grepSpec.execute(noMatch.ctx)).toBe(1)
    expect(noMatch.out).toEqual([])
  })

  it('runs pipelines with stdin handoff through the executor', async () => {
    const outcome = await executeCommandLine(
      {
        sessionId: 'session-pipe',
        workspaceId: 'ws-test',
        command: 'echo "alpha BETA" | grep -n BETA',
        cwd: '/src',
        lastExit: 0,
        actor: 'agent',
      },
      makeMemoryVfs(seed),
    )
    expect(outcome.exitCode).toBe(0)
    expect(outcome.lines.filter((line) => line.kind === 'output').map((line) => line.text)).toEqual([
      '1:alpha BETA',
    ])
    expect(outcome.snapshotId).toBeNull()
  })

  it('applies write redirects and takes one pre-mutation snapshot', async () => {
    const binding = makeMemoryVfs(seed)
    const outcome = await executeCommandLine(
      {
        sessionId: 'session-redirect',
        workspaceId: 'ws-test',
        command: 'echo written > new.txt && grep -F written new.txt',
        cwd: '/src',
        lastExit: 0,
        actor: 'human',
      },
      binding,
    )
    expect(outcome.exitCode).toBe(0)
    expect(outcome.snapshotId).toBe('snapshot-00000001')
    expect(outcome.mutatedPaths).toContain('/src/new.txt')
    expect(outcome.lines.filter((line) => line.kind === 'output').map((line) => line.text)).toEqual([
      'written',
    ])
    const read = await binding.readFile('ws-test', '/src/new.txt')
    expect(read.ok && read.value.text).toBe('written\n')
  })

  it('short-circuits && and || on the previous exit code', async () => {
    const binding = makeMemoryVfs(seed)
    const skipped = await executeCommandLine(
      {
        sessionId: 'session-and',
        workspaceId: 'ws-test',
        command: 'ls missing && echo SHOULD_NOT_RUN',
        cwd: '/src',
        lastExit: 0,
        actor: 'agent',
      },
      binding,
    )
    expect(skipped.exitCode).toBe(2)
    expect(skipped.lines.some((line) => line.text.includes('SHOULD_NOT_RUN'))).toBe(false)

    const fallback = await executeCommandLine(
      {
        sessionId: 'session-or',
        workspaceId: 'ws-test',
        command: 'ls missing || echo fallback',
        cwd: '/src',
        lastExit: 0,
        actor: 'agent',
      },
      binding,
    )
    expect(fallback.exitCode).toBe(0)
    expect(fallback.lines.filter((line) => line.kind === 'output').map((line) => line.text)).toEqual([
      'fallback',
    ])
  })
})
