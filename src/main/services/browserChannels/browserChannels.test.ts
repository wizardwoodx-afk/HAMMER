import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CHANNEL_RECORD_REL_PATH, type EngineStatus } from '@shared/browserChannels'
import { taskWorkspace } from '../../paths'
import {
  ACCOUNT_HOSTS,
  SEARCH_BROWSER_PORT,
  assertChannelSeparation,
  browsersRoot,
  searchBrowserRuntimeDir,
  channelProfileDir,
  channelScratchDir,
  classifyBrowserTask,
  classifyWebSearch,
  egoLiteDownloadDir,
  isAccountHost
} from './index'
import {
  assignChannel,
  searchBrowserStatus,
  channelSnapshot,
  egoLiteStatus,
  engineStatuses,
  forgetScope,
  recordFor,
  runEgo
} from './index'
import { setStatusesProbe } from './registry'

// The real taskWorkspace() writes under a single fixed userData root. Two test
// processes running at once would otherwise collide on the same workspace and
// browser/channel.json paths, which on Windows surfaces as EPERM flakes. A
// per-process suffix keeps each scope's on-disk footprint private to this run.
const runId = randomUUID().replace(/-/g, '').slice(0, 12)
const scopeFor = (name: string): string => `${name}-${runId}`

/** Windows can hold a transient lock on a just-written file; retry, then leave
 * the temp dir to the OS rather than fail the suite over cleanup. */
function rmRobust(path: string): void {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      rmSync(path, { recursive: true, force: true })
      return
    } catch {
      if (attempt < 4) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
}

const removeWorkspace = (scope: string): void => {
  const dir = taskWorkspace(scope)
  if (existsSync(dir)) rmRobust(dir)
}

const stubStatuses: EngineStatus[] = [
  {
    engine: 'search-browser',
    channel: 'search',
    label: 'Search browser',
    installed: true,
    detail: 'Browser build found.',
    location: 'runtime',
    install: 'npx camoufox-js fetch',
    profileDir: channelProfileDir('search'),
    port: 9137,
    checkedAt: new Date().toISOString()
  },
  {
    engine: 'ego-lite',
    channel: 'credentials',
    label: 'Credentials browser',
    installed: false,
    detail: 'ego-browser is not on the PATH.',
    location: null,
    install: 'https://lite.ego.app/',
    manualStep: 'Run the installer once and finish onboarding.',
    profileDir: channelProfileDir('credentials'),
    port: null,
    checkedAt: new Date().toISOString()
  }
]

describe('channel classification', () => {
  it('sends an account host to the credentials channel', () => {
    const decision = classifyBrowserTask({ url: 'https://mail.google.com/mail/u/0/#inbox' })
    expect(decision.channel).toBe('credentials')
    expect(decision.reason).toContain('account host')
  })

  it('catches a sign-in path on a host that is not on the account list', () => {
    const decision = classifyBrowserTask({ url: 'https://shop.example.com/account/orders' })
    expect(decision.channel).toBe('credentials')
  })

  it('leaves public reading on the search channel, which is the default', () => {
    expect(classifyBrowserTask({ url: 'https://example.com/pricing' }).channel).toBe('search')
    expect(classifyBrowserTask({}).channel).toBe('search')
  })

  it('moves to credentials only when the task words reach for something of the person\u2019s own', () => {
    expect(classifyBrowserTask({ taskText: 'log in and summarise my inbox' }).channel).toBe('credentials')
    expect(classifyBrowserTask({ taskText: 'place an order on the site' }).channel).toBe('credentials')
    expect(classifyBrowserTask({ taskText: 'search for the best price tracker' }).channel).toBe('search')
    expect(classifyBrowserTask({ taskText: 'research competitor pricing pages' }).channel).toBe('search')
  })

  it('tells a secret being used apart from a secret being discussed', () => {
    expect(classifyBrowserTask({ taskText: 'compare password managers for small teams' }).channel).toBe('search')
    expect(classifyBrowserTask({ taskText: 'reset my password on the billing portal' }).channel).toBe('credentials')
  })

  it('never routes a web search to the credentials channel, whatever it mentions', () => {
    expect(classifyWebSearch('how do I reset my password').channel).toBe('search')
  })

  it('matches an account host on the host itself, not a lookalike substring', () => {
    expect(isAccountHost('https://github.com/login')).toBe(true)
    expect(isAccountHost('https://notgithub.com/x')).toBe(false)
    expect(ACCOUNT_HOSTS.length).toBeGreaterThan(10)
  })
})

describe('profile separation', () => {
  it('puts each channel under its own directory inside the data folder', () => {
    const search = channelProfileDir('search')
    const credentials = channelProfileDir('credentials')
    expect(search).not.toBe(credentials)
    expect(search.startsWith(browsersRoot())).toBe(true)
    expect(credentials.startsWith(browsersRoot())).toBe(true)
  })

  it('refuses to start a channel on the other channel\u2019s profile', () => {
    expect(() => assertChannelSeparation('search', channelProfileDir('credentials'))).toThrow(
      /cannot start on the other channel's profile/
    )
    expect(() => assertChannelSeparation('credentials', channelProfileDir('search'))).toThrow(
      /cannot start on the other channel's profile/
    )
  })

  it('refuses a profile outside the app\u2019s own browser root', () => {
    expect(() => assertChannelSeparation('search', process.cwd())).toThrow(/only starts inside/)
  })
})

describe('channel registry', () => {
  const scope = scopeFor('channelexact1')

  afterEach(() => {
    setStatusesProbe(null)
    forgetScope(scope)
    removeWorkspace(scope)
  })

  it('records the decision the moment a page is assigned', async () => {
    setStatusesProbe(async () => stubStatuses)
    const record = await assignChannel({ scope, url: 'https://example.com/docs' })
    expect(record.channel).toBe('search')
    expect(record.engine).toBe('search-browser')
    expect(record.engines.map((status) => status.channel)).toEqual(['search', 'credentials'])
    expect(recordFor(scope)?.reason).toBe(record.reason)
  })

  it('names the runtime that is actually installed, and says so when it is not', async () => {
    setStatusesProbe(async () => stubStatuses)
    const record = await assignChannel({ scope, url: 'https://mail.google.com/' })
    expect(record.channel).toBe('credentials')
    // Detection said the credentials runtime is missing, so the record cannot claim it.
    expect(record.engine).not.toBe('search-browser')
  })

  it('honours an explicit choice but keeps the reason visible', async () => {
    setStatusesProbe(async () => stubStatuses)
    const record = await assignChannel({
      scope,
      url: 'https://example.com',
      explicit: { channel: 'credentials', reason: 'You moved this task onto your own logins.' }
    })
    expect(record.channel).toBe('credentials')
    expect(record.reason).toBe('You moved this task onto your own logins.')
  })

  it('writes the record into the task workspace, where the pane reads it', async () => {
    setStatusesProbe(async () => stubStatuses)
    await assignChannel({ scope, url: 'https://example.com/a' })
    const file = join(taskWorkspace(scope), CHANNEL_RECORD_REL_PATH)
    expect(existsSync(file)).toBe(true)
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { version: number; channel: string }
    expect(parsed.version).toBe(1)
    expect(parsed.channel).toBe('search')
  })

  it('refuses a scope that is not a task browser scope', async () => {
    setStatusesProbe(async () => stubStatuses)
    await expect(assignChannel({ scope: 'not a scope', url: 'https://example.com' })).rejects.toThrow(
      /Invalid browser scope/
    )
  })

  it('reports detection without inventing an install', async () => {
    setStatusesProbe(async () => stubStatuses)
    const statuses = await engineStatuses({ force: true })
    expect(statuses).toHaveLength(2)
    expect(statuses[1]?.installed).toBe(false)
    expect(statuses[1]?.manualStep).toMatch(/installer/)
  })
})

/**
 * The separation proof. A search-class task and a credential-class task are put
 * through the real decision point, and whatever the two channels end up pointing
 * at is compared: directory, profile, port. One shared user-data-dir is the failure
 * this layer exists to make impossible, so it is asserted on the records rather
 * than assumed from the code.
 */
describe('channel separation through the decision point', () => {
  const searchScope = scopeFor('channelexact2')
  const credentialScope = scopeFor('channelexact3')

  const clean = (): void => {
    setStatusesProbe(null)
    forgetScope(searchScope)
    forgetScope(credentialScope)
    removeWorkspace(searchScope)
    removeWorkspace(credentialScope)
  }

  afterEach(clean)
  clean()

  const ownDir = (record: { engines: EngineStatus[] }, channel: 'search' | 'credentials'): EngineStatus => {
    const status = record.engines.find((entry) => entry.channel === channel)
    expect(status, `the ${channel} channel reported no runtime`).toBeDefined()
    return status as EngineStatus
  }

  it('gives a search-class task the searchBrowser directory, profile and port', async () => {
    setStatusesProbe(async () => stubStatuses)
    const record = await assignChannel({ scope: searchScope, taskText: 'search for the best price tracker' })
    expect(record.channel).toBe('search')
    expect(record.engine).toBe('search-browser')
    const status = ownDir(record, 'search')
    expect(status.profileDir).toBe(channelProfileDir('search'))
    // The folder name itself is the resolver's choice (fresh 'search', or the
    // legacy folder when only that exists) — the contract is: under the
    // browsers root, ending in the channel's profile leaf.
    expect(status.profileDir).toContain(browsersRoot())
    expect(status.profileDir.endsWith(join('profile'))).toBe(true)
    expect(status.port).toBe(SEARCH_BROWSER_PORT)
    expect(status.port).not.toBeNull()
  })

  it('gives a credential-class task the ego lite directory and profile, and no shared port', async () => {
    setStatusesProbe(async () => stubStatuses)
    const record = await assignChannel({ scope: credentialScope, url: 'https://mail.google.com/mail/u/0/#inbox' })
    expect(record.channel).toBe('credentials')
    expect(record.engine).toBe('ego-lite')
    const status = ownDir(record, 'credentials')
    expect(status.profileDir).toBe(channelProfileDir('credentials'))
    expect(status.profileDir).toBe(join(browsersRoot(), 'ego-lite', 'profile'))
    expect(status.port).toBeNull()
  })

  it('never lets the two channels land on one user-data-dir', async () => {
    setStatusesProbe(async () => stubStatuses)
    const search = await assignChannel({ scope: searchScope, url: 'https://example.com/pricing' })
    const credentials = await assignChannel({ scope: credentialScope, url: 'https://github.com/login' })
    const normalise = (value: string): string => value.replace(/[\\/]+$/, '').toLowerCase()
    expect(normalise(ownDir(search, 'search').profileDir)).not.toBe(
      normalise(ownDir(credentials, 'credentials').profileDir)
    )
    /* Each channel's own directory, and never the other one. */
    expect(ownDir(search, 'search').profileDir).not.toBe(channelProfileDir('credentials'))
    expect(ownDir(credentials, 'credentials').profileDir).not.toBe(channelProfileDir('search'))
    const snapshot = await channelSnapshot()
    expect(snapshot.separation.distinct).toBe(true)
    /* The scratch and runtime areas split the same way as the profiles. */
    expect(channelScratchDir('search')).not.toBe(channelScratchDir('credentials'))
    expect(searchBrowserRuntimeDir()).toContain(browsersRoot())
    expect(searchBrowserRuntimeDir().endsWith(join('runtime'))).toBe(true)
    expect(egoLiteDownloadDir()).toContain(join('ego-lite'))
  })

  it('resolves the legacy search folder only while the fresh one is absent', () => {
    const isolated = mkdtempSync(join(tmpdir(), 'si-browsers-legacy-'))
    const previous = process.env.SELFIMPULSE_BROWSERS_DIR
    process.env.SELFIMPULSE_BROWSERS_DIR = isolated
    try {
      // Fresh install: neither folder exists, so the new name wins.
      expect(channelProfileDir('search')).toBe(join(isolated, 'search', 'profile'))
      rmRobust(join(isolated, 'search'))
      // Legacy-only install: the existing folder is kept, never orphaned.
      mkdirSync(join(isolated, 'camofox', 'profile'), { recursive: true })
      expect(channelProfileDir('search')).toBe(join(isolated, 'camofox', 'profile'))
      // Once the fresh folder exists, it takes over.
      mkdirSync(join(isolated, 'search', 'profile'), { recursive: true })
      expect(channelProfileDir('search')).toBe(join(isolated, 'search', 'profile'))
    } finally {
      if (previous === undefined) delete process.env.SELFIMPULSE_BROWSERS_DIR
      else process.env.SELFIMPULSE_BROWSERS_DIR = previous
      rmRobust(isolated)
    }
  })

  it('calls a colliding profile the fault it is', async () => {
    const collided: EngineStatus[] = stubStatuses.map((status) => ({
      ...status,
      profileDir: channelProfileDir('search')
    }))
    setStatusesProbe(async () => collided)
    const snapshot = await channelSnapshot()
    expect(snapshot.separation.distinct).toBe(false)
  })

  it('keeps the two profiles apart under a relocated data root', () => {
    const before = process.env.SELFIMPULSE_BROWSERS_DIR
    const temp = mkdtempSync(join(tmpdir(), 'si-channels-'))
    try {
      process.env.SELFIMPULSE_BROWSERS_DIR = join(temp, 'browsers')
      const search = channelProfileDir('search')
      const credentials = channelProfileDir('credentials')
      expect(search.toLowerCase()).not.toBe(credentials.toLowerCase())
      expect(search.startsWith(process.env.SELFIMPULSE_BROWSERS_DIR)).toBe(true)
      expect(credentials.startsWith(process.env.SELFIMPULSE_BROWSERS_DIR)).toBe(true)
      expect(() => assertChannelSeparation('search', credentials)).toThrow(/other channel/)
      expect(() => assertChannelSeparation('credentials', search)).toThrow(/other channel/)
    } finally {
      if (before === undefined) delete process.env.SELFIMPULSE_BROWSERS_DIR
      else process.env.SELFIMPULSE_BROWSERS_DIR = before
      rmRobust(temp)
    }
  })
})

/**
 * Detection, read from this machine with nothing installed and nothing launched.
 * The point of these is that a runtime that is not there is reported as not there,
 * with the vendor's own step attached, instead of a status the UI would turn into a
 * browser that never opens.
 */
describe('runtime detection on this machine', () => {
  const isolated = (run: (temp: string) => Promise<void>): Promise<void> => {
    const before = { path: process.env.PATH, browsers: process.env.SELFIMPULSE_BROWSERS_DIR, camoufox: process.env.CAMOUFOX_INSTALL_DIR }
    const temp = mkdtempSync(join(tmpdir(), 'si-detect-'))
    process.env.SELFIMPULSE_BROWSERS_DIR = join(temp, 'browsers')
    process.env.CAMOUFOX_INSTALL_DIR = join(temp, 'camoufox-cache')
    process.env.PATH = join(temp, 'empty-path')
    return run(temp)
      .then(() => undefined)
      .finally(() => {
        const restore = (key: string, value: string | undefined): void => {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
        restore('PATH', before.path)
        restore('SELFIMPULSE_BROWSERS_DIR', before.browsers)
        restore('CAMOUFOX_INSTALL_DIR', before.camoufox)
        rmRobust(temp)
      })
  }

  /**
   * A command that exists only as a script shim is still not a shell: the app reads
   * the entrypoint out of the shim and runs it with an argv array. The fixture is an
   * npm-shaped `.cmd`, so this proves the resolution end to end without installing
   * anything and without ever starting a shell.
   */
  it('starts the entrypoint a command shim execs, when the shim is resolvable', async () => {
    await isolated(async (temp) => {
      const binDir = join(temp, 'path')
      mkdirSync(binDir, { recursive: true })
      process.env.PATH = binDir
      expect((await egoLiteStatus()).installed).toBe(false)
      if (process.platform !== 'win32') {
        /* A `.cmd` is not a command form off Windows, so nothing is claimed. */
        return
      }

      const entry = join(binDir, 'node_modules', 'ego', 'dist', 'cli.js')
      mkdirSync(dirname(entry), { recursive: true })
      writeFileSync(entry, 'console.log("entry ran")\n', 'utf8')
      // An npm-shaped Windows shim: the last line quotes the real entrypoint, with
      // the shim's own directory spelled as %dp0%.
      writeFileSync(
        join(binDir, 'ego-browser.cmd'),
        [
          '@ECHO off',
          'SETLOCAL',
          'CALL :find_dp0',
          'endLocal & goto #_undefined_# 2> NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\ego\\dist\\cli.js" %*',
          ''
        ].join('\r\n'),
        'latin1'
      )

      const status = await egoLiteStatus()
      expect(status.installed).toBe(true)
      expect(status.location).toContain('ego-browser.cmd')
      expect(status.detail).toMatch(/the app runs it as/i)

      const result = await runEgo({ args: [], timeoutMs: 30000 })
      expect(result.ok).toBe(true)
      expect(result.stdout).toContain('entry ran')
      // No shell was involved: what ran was a Node binary and the entrypoint path.
      expect(result.command).not.toMatch(/cmd(\.exe)?["']?\s*[/,]c\b/i)
    })
  })

  it('says the credentials runtime is missing when the command is not on PATH', async () => {
    await isolated(async () => {
      const status = await egoLiteStatus()
      expect(status.installed).toBe(false)
      expect(status.detail).toMatch(/not on the PATH/)
      expect(status.location).toBeNull()
      expect(status.install.length).toBeGreaterThan(0)
      expect(status.profileDir).toBe(join(browsersRoot(), 'ego-lite', 'profile'))
      /* A vendor with no silent installer has to leave a step the person runs. */
      expect(status.manualStep ?? '').toMatch(/onboarding|installer/i)
    })
  })

  it('refuses to run the credentials command it could not find', async () => {
    await isolated(async () => {
      const result = await runEgo({ args: ['--version'], timeoutMs: 5000 })
      expect(result.ok).toBe(false)
      expect(result.stderr).toMatch(/not on the PATH/)
      expect(result.stdout).toBe('')
    })
  })

  it('says the search runtime is missing when its build is not on disk', async () => {
    await isolated(async () => {
      const status = await searchBrowserStatus()
      expect(status.channel).toBe('search')
      expect(status.port).toBe(SEARCH_BROWSER_PORT)
      expect(status.profileDir).toBe(join(browsersRoot(), 'search', 'profile'))
      if (status.installed) {
        /* Only honest when a real binary was found at the reported location. */
        expect(status.location).toContain('camoufox')
        expect(status.detail).toMatch(/found/i)
      } else {
        expect(status.detail.length).toBeGreaterThan(0)
        expect(status.install).toMatch(/fetch/)
        expect(status.detail).not.toMatch(/open right now/i)
      }
    })
  })
})

/**
 * The rule the repo-wide sink guard also enforces, pinned here where the launchers
 * live: a browser channel starts a binary with an argv array and never hands a
 * command line to a shell. If a later edit reintroduces one, this fails in the
 * suite that owns the file.
 */
describe('launchers stay shell-free', () => {
  const launchers = ['searchBrowser.ts', 'egoLite.ts', 'automation.ts', 'launch.ts']
  for (const name of launchers) {
    it(`keeps engines/${name} spawning directly`, () => {
      const text = readFileSync(join(__dirname, 'engines', name), 'utf8')
      // Any line whose own first token is a `shell` option key must read false.
      const offenders = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => /^["']?shell["']?\s*:/.test(line))
        .filter((line) => !/^["']?false\b/.test(line.replace(/^["']?shell["']?\s*:\s*/, '')))
      expect(offenders, `${name} spawns through a shell`).toEqual([])
      expect(text).not.toMatch(/cmd\.exe|\/bin\/sh|powershell|\bsh\s+-c\b/i)
      expect(text).not.toMatch(/\bspawn(?:Sync)?\(\s*["'][^"']+["']\s*,\s*["']/)
    })
  }
})
