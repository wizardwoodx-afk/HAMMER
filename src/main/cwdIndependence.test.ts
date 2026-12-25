/**
 * C006 — bundled resources must not depend on the launch directory.
 *
 * Windows starts a packaged app with whatever working directory the shortcut,
 * the Run dialog or Task Scheduler chose. That is frequently `C:\Windows\System32`.
 * A resource lookup that falls back to `process.cwd()` therefore reads the wrong
 * tree in production while looking correct in a developer's shell.
 *
 * These tests fix the working directory somewhere unrelated and assert that the
 * app still resolves its own resources from the app path.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const stubs = vi.hoisted(() => ({ appPath: '' }))

vi.mock('electron', () => ({
  app: {
    getAppPath: () => stubs.appPath,
    isPackaged: false
  }
}))

import { appResourcePath } from './resources'
import { packageEntry } from './services/browserChannels/engines/launch'

let appRoot = ''
let elsewhere = ''
const originalCwd = process.cwd()

beforeEach(() => {
  appRoot = mkdtempSync(join(tmpdir(), 'si-app-'))
  elsewhere = mkdtempSync(join(tmpdir(), 'si-elsewhere-'))
  stubs.appPath = appRoot
})

afterEach(() => {
  process.chdir(originalCwd)
  rmSync(appRoot, { recursive: true, force: true })
  rmSync(elsewhere, { recursive: true, force: true })
})

describe('resource resolution', () => {
  it('resolves from the app path, not the working directory', () => {
    process.chdir(elsewhere)
    expect(appResourcePath('resources', 'skills')).toBe(join(appRoot, 'resources', 'skills'))
  })

  it('finds a dependency entry through the app tree while launched elsewhere', () => {
    const entry = join('node_modules', 'fake-engine', 'cli.js')
    mkdirSync(join(appRoot, 'node_modules', 'fake-engine'), { recursive: true })
    writeFileSync(join(appRoot, entry), '// engine entrypoint\n', 'utf8')

    process.chdir(elsewhere)
    expect(packageEntry('fake-engine', 'cli.js')).toBe(join(appRoot, entry))
  })

  it('reports a missing dependency rather than guessing from the working directory', () => {
    mkdirSync(join(elsewhere, 'node_modules', 'fake-engine'), { recursive: true })
    writeFileSync(join(elsewhere, 'node_modules', 'fake-engine', 'cli.js'), '// decoy\n', 'utf8')

    process.chdir(elsewhere)
    expect(packageEntry('fake-engine', 'cli.js')).toBeNull()
  })
})