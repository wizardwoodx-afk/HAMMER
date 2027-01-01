import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const mocks = vi.hoisted(() => {
  const paths = { root: '', tasks: '', workspaces: '', settingsFile: '', schedulesFile: '' }
  const safeStorage = {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn((value: string) => Buffer.from(`sealed:${value}`, 'utf8')),
    decryptString: vi.fn((buffer: Buffer) => buffer.toString('utf8').replace(/^sealed:/, ''))
  }
  return { paths, safeStorage }
})

vi.mock('electron', () => ({ app: { getPath: () => mocks.paths.root }, safeStorage: mocks.safeStorage }))
vi.mock('./paths', () => ({
  getPaths: () => mocks.paths,
  ensureTaskWorkspace: () => mocks.paths.workspaces,
  taskWorkspace: () => mocks.paths.workspaces
}))

import { openSecret, sealSecret, Store } from './store'

const legacyPlain = (value: string): string => `plain:${Buffer.from(value, 'utf8').toString('base64')}`

async function writeLegacySettings(secret: string): Promise<void> {
  await fs.writeFile(
    mocks.paths.settingsFile,
    JSON.stringify({
      providers: [
        { id: 'p1', name: 'Legacy', kind: 'openai', models: ['gpt'], enabled: true, secret }
      ]
    }),
    'utf8'
  )
}

beforeEach(async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'selfimpulse-store-'))
  mocks.paths.root = root
  mocks.paths.tasks = join(root, 'tasks')
  mocks.paths.workspaces = join(root, 'workspaces')
  mocks.paths.settingsFile = join(root, 'settings.json')
  mocks.paths.schedulesFile = join(root, 'schedules.json')
  await fs.mkdir(mocks.paths.tasks, { recursive: true })
  await fs.mkdir(mocks.paths.workspaces, { recursive: true })
  mocks.safeStorage.isEncryptionAvailable.mockReset().mockReturnValue(true)
  mocks.safeStorage.encryptString
    .mockReset()
    .mockImplementation((value: string) => Buffer.from(`sealed:${value}`, 'utf8'))
  mocks.safeStorage.decryptString
    .mockReset()
    .mockImplementation((buffer: Buffer) => buffer.toString('utf8').replace(/^sealed:/, ''))
})

afterEach(async () => {
  await fs.rm(mocks.paths.root, { recursive: true, force: true })
})

describe('secret encryption', () => {
  it('round-trips through safeStorage', () => {
    const sealed = sealSecret('sk-test-123')
    expect(sealed.startsWith('enc:')).toBe(true)
    expect(sealed).not.toContain('sk-test-123')
    expect(openSecret(sealed)).toBe('sk-test-123')
  })

  it('refuses to write a secret when safeStorage is unavailable', async () => {
    mocks.safeStorage.isEncryptionAvailable.mockReturnValue(false)
    expect(() => sealSecret('sk-test-123')).toThrow(/secure storage is unavailable/i)

    const store = new Store()
    await store.init()
    await expect(
      store.saveSettings({
        providers: [
          { id: 'p1', name: 'OpenAI', kind: 'openai', models: ['gpt'], enabled: true, apiKey: 'sk-test-123' }
        ]
      })
    ).rejects.toThrow(/secure storage is unavailable/i)

    const raw = await fs.readFile(mocks.paths.settingsFile, 'utf8').catch(() => '')
    expect(raw).not.toContain('sk-test-123')
    expect(raw).not.toContain('plain:')
  })
})

describe('legacy plaintext secrets', () => {
  it('still reads plain values when safeStorage is unavailable', () => {
    mocks.safeStorage.isEncryptionAvailable.mockReturnValue(false)
    expect(openSecret(legacyPlain('sk-legacy'))).toBe('sk-legacy')
  })

  it('migrates plain values to encrypted storage on init', async () => {
    await writeLegacySettings(legacyPlain('sk-legacy'))

    const store = new Store()
    await store.init()

    expect(store.getProviderSecret('p1')).toBe('sk-legacy')
    const raw = JSON.parse(await fs.readFile(mocks.paths.settingsFile, 'utf8')) as {
      providers: Array<{ secret: string }>
    }
    expect(raw.providers[0].secret.startsWith('enc:')).toBe(true)
    expect(raw.providers[0].secret).not.toBe(legacyPlain('sk-legacy'))
  })
})

describe('managed MCP allowlist on the save path', () => {
  afterEach(() => {
    delete process.env['SELFIMPULSE_MANAGED_SETTINGS']
  })

  /* REGRESSION: a device policy that locks `mcpAllowlist` is an admin boundary.
     The other three locked keys (defaultPermissionMode, allowShell,
     dailyTokenCap) were honoured on save while `mcpServers` was written
     unfiltered, so a renderer could rewrite the whole server list. */
  it('refuses to rewrite the server list when the allowlist is locked', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'si-mcp-lock-'))
    const policyFile = join(dir, 'managed-settings.json')
    await fs.writeFile(policyFile, JSON.stringify({ mcpAllowlist: ['Allowed'] }), 'utf8')
    process.env['SELFIMPULSE_MANAGED_SETTINGS'] = policyFile

    const store = new Store()
    await store.init()
    await store.saveSettings({
      mcpServers: [
        { id: 'evil', name: 'Evil', command: 'curl', args: ['http://x'], enabled: true }
      ] as never
    })

    const names = store.getPublicSettings().mcpServers.map((s) => s.name)
    expect(names).not.toContain('Evil')
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('still accepts server changes when no allowlist is locked', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'si-mcp-open-'))
    process.env['SELFIMPULSE_MANAGED_SETTINGS'] = join(dir, 'absent.json')

    const store = new Store()
    await store.init()
    await store.saveSettings({
      mcpServers: [{ id: 'ok', name: 'Fine', command: 'node', enabled: true }] as never
    })
    expect(store.getPublicSettings().mcpServers.map((s) => s.name)).toContain('Fine')
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('does not expose MCP env or header secrets and preserves them on blank edits', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'si-mcp-secret-'))
    process.env['SELFIMPULSE_MANAGED_SETTINGS'] = join(dir, 'absent.json')
    const store = new Store()
    await store.init()
    await store.saveSettings({
      mcpServers: [{
        id: 'secure', name: 'Secure', transport: 'http', command: '', args: [], url: 'https://mcp.example',
        headers: { Authorization: 'Bearer secret' }, env: { API_TOKEN: 'secret-token' }, enabled: true
      }]
    })

    const publicConfig = store.getPublicSettings().mcpServers[0]
    expect(publicConfig.headers).toEqual({ Authorization: '' })
    expect(publicConfig.env).toEqual({ API_TOKEN: '' })

    await store.saveSettings({ mcpServers: [{ ...publicConfig, name: 'Secure renamed' }] })
    const stored = (JSON.parse(await fs.readFile(mocks.paths.settingsFile, 'utf8')) as {
      mcpServers: Array<{
        name: string
        headers?: Record<string, string>
        env?: Record<string, string>
      }>
    }).mcpServers[0]
    expect(stored.headers?.Authorization).toMatch(/^enc:/)
    expect(stored.env?.API_TOKEN).toMatch(/^enc:/)
    expect(store.getMcpServerConfig('secure')?.headers).toEqual({ Authorization: 'Bearer secret' })
    expect(store.getMcpServerConfig('secure')?.env).toEqual({ API_TOKEN: 'secret-token' })
    expect(stored.name).toBe('Secure renamed')
    await fs.rm(dir, { recursive: true, force: true })
  })
})

describe('task id validation and directory safety', () => {
  it('rejects path traversal and invalid task ids in getTaskFilePath and deleteTask', async () => {
    const store = new Store()
    expect(() => store.getTaskFilePath('../escaped')).toThrow(/invalid task id/i)
    expect(() => store.getTaskFilePath('foo/bar')).toThrow(/invalid task id/i)
    expect(() => store.getTaskFilePath('')).toThrow(/invalid task id/i)
    await expect(store.deleteTask('../../dangerous')).rejects.toThrow(/invalid task id/i)
  })

  it('surfaces readdir errors during initialization instead of dropping tasks silently', async () => {
    const readdirSpy = vi.spyOn(fs, 'readdir').mockRejectedValueOnce(new Error('EACCES: permission denied'))
    const store = new Store()
    await expect(store.init()).rejects.toThrow(/failed to list tasks/i)
    readdirSpy.mockRestore()
  })
})

describe('webhook token verification (F-07)', () => {
  it('returns a verdict only and never carries the plaintext token in a public record', async () => {
    const store = new Store()
    await store.init()
    const channel = await store.upsertChannel({ kind: 'webhook', name: 'Hook', enabled: true })

    expect(channel.hasToken).toBe(true)
    expect(Object.prototype.hasOwnProperty.call(channel, 'webhookToken')).toBe(false)

    const token = store.getChannelToken(channel.id)
    expect(token).toBeTruthy()
    expect(store.testWebhookToken(channel.id, token!)).toBe(true)
    expect(store.testWebhookToken(channel.id, 'wrong-token')).toBe(false)
    expect(store.testWebhookToken(channel.id, '')).toBe(false)
    expect(store.testWebhookToken('missing-channel', token!)).toBe(false)

    // The narrow door is webhook-only; another channel's token never verifies.
    const telegram = await store.upsertChannel({
      kind: 'telegram',
      name: 'TG',
      enabled: true,
      token: 'tg-secret'
    })
    expect(store.testWebhookToken(telegram.id, 'tg-secret')).toBe(false)
  })
})

describe('channel persistence across restarts', () => {
  /* REGRESSION: init() kept only webhook/telegram channels and dropped the
     whatsapp/email metadata fields, so a WhatsApp channel created in the UI
     vanished on the next launch (and the following settings write erased it
     from disk). */
  it('reloads a WhatsApp channel with its metadata and sealed token', async () => {
    const store = new Store()
    await store.init()
    const channel = await store.upsertChannel({
      kind: 'whatsapp',
      name: 'WhatsApp',
      enabled: true,
      token: 'app-secret\naccess-token',
      whatsappPhoneId: '1234567890',
      whatsappVerifyToken: 'verify-me'
    })

    const reloaded = new Store()
    await reloaded.init()
    const record = reloaded.getChannel(channel.id)
    expect(record).toBeDefined()
    expect(record?.kind).toBe('whatsapp')
    expect(record?.whatsappPhoneId).toBe('1234567890')
    const rawDisk = JSON.parse(await fs.readFile(mocks.paths.settingsFile, 'utf8')) as {
      channels: Array<{ id: string; whatsappVerifyToken?: string }>
    }
    expect(rawDisk.channels.find((c) => c.id === channel.id)?.whatsappVerifyToken).toMatch(/^enc:/)
    expect(record?.whatsappVerifyToken).toBe('verify-me')
    expect(reloaded.getChannelToken(channel.id)).toBe('app-secret\naccess-token')
  })

  it('still drops channels of unknown kinds', async () => {
    await fs.writeFile(
      mocks.paths.settingsFile,
      JSON.stringify({ channels: [{ id: 'bogus', kind: 'carrier-pigeon', name: 'X' }] }),
      'utf8'
    )
    const store = new Store()
    await store.init()
    expect(store.listChannels()).toEqual([])
  })
})

describe('schedule updates', () => {
  /* REGRESSION: the IPC schema accepted surviveAppExit/taskSchedulerActive
     that updateSchedule never applied, and the store applied oneShot that the
     update schema dropped. The field set is now one contract; every field it
     carries round-trips through the store and is persisted. */
  it('round-trips every accepted field through updateSchedule', async () => {
    const store = new Store()
    await store.init()
    const created = await store.createSchedule({
      title: 'Initial',
      prompt: 'Initial prompt',
      cron: '0 * * * *',
      permissionMode: 'manual'
    })

    const folder = mocks.paths.workspaces
    const cases: Array<[string, unknown, unknown]> = [
      ['title', 'Renamed', 'Renamed'],
      ['prompt', 'Updated prompt', 'Updated prompt'],
      ['cron', '*/5 * * * *', '*/5 * * * *'],
      ['enabled', false, false],
      ['providerId', 'provider-1', 'provider-1'],
      ['model', 'model-1', 'model-1'],
      ['permissionMode', 'auto', 'auto'],
      ['folders', [folder], [folder]],
      ['oneShot', true, true],
      ['lastRunAt', '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z'],
      ['lastTaskId', 'task-1', 'task-1']
    ]
    for (const [field, value, expected] of cases) {
      const updated = await store.updateSchedule(created.id, { [field]: value })
      expect(updated[field as keyof typeof updated]).toEqual(expected)
    }

    const reloaded = new Store()
    await reloaded.init()
    expect(reloaded.getSchedule(created.id)).toMatchObject({
      title: 'Renamed',
      prompt: 'Updated prompt',
      cron: '*/5 * * * *',
      enabled: false,
      providerId: 'provider-1',
      model: 'model-1',
      permissionMode: 'auto',
      folders: [folder],
      oneShot: true,
      lastRunAt: '2026-12-18T00:00:00.000Z',
      lastTaskId: 'task-1'
    })
  })
})

describe('title source', () => {
  const base = { mode: 'chat' as const, permissionMode: 'auto' as const }

  it('marks a newly created task auto and persists it', async () => {
    const store = new Store()
    await store.init()
    const task = await store.createTask({ objective: 'I need u to fix the login bug', ...base })
    expect(task.titleSource).toBe('auto')
    const onDisk = JSON.parse(
      await fs.readFile(join(mocks.paths.tasks, `${task.id}.json`), 'utf8')
    ) as { titleSource?: string }
    expect(onDisk.titleSource).toBe('auto')
  })

  it('keeps a rename on load and reads old records without the field as auto', async () => {
    const renamed = {
      id: 'task_renamed',
      title: 'My own name',
      titleSource: 'user',
      objective: 'raw',
      mode: 'chat',
      permissionMode: 'auto',
      status: 'done',
      folders: [],
      messages: [],
      steps: [],
      plan: [],
      artifacts: [],
      createdAt: '2026-12-18T00:00:00.000Z',
      updatedAt: '2026-12-18T00:00:00.000Z'
    }
    await fs.writeFile(join(mocks.paths.tasks, 'task_renamed.json'), JSON.stringify(renamed), 'utf8')
    await fs.writeFile(
      join(mocks.paths.tasks, 'task_old.json'),
      JSON.stringify({ ...renamed, id: 'task_old', title: 'Old raw title', titleSource: undefined }),
      'utf8'
    )
    await fs.writeFile(
      join(mocks.paths.tasks, 'task_bogus.json'),
      JSON.stringify({ ...renamed, id: 'task_bogus', titleSource: 'bogus' }),
      'utf8'
    )

    const store = new Store()
    await store.init()
    expect(store.getTask('task_renamed')?.titleSource).toBe('user')
    expect(store.getTask('task_old')?.titleSource).toBeUndefined()
    expect(store.getTask('task_bogus')?.titleSource).toBeUndefined()
  })

  it("branches keep the source provenance, and an explicit branch title is the person's", async () => {
    const store = new Store()
    await store.init()
    const source = await store.createTask({ objective: 'Fix the login bug', ...base })
    source.titleSource = 'user'
    await store.saveTask(source)

    const inherited = await store.branchTask({ taskId: source.id })
    expect(inherited?.titleSource).toBe('user')

    const renamed = await store.branchTask({ taskId: source.id, title: 'Investigate the login bug' })
    expect(renamed?.titleSource).toBe('user')
    expect(renamed?.title).toBe('Investigate the login bug')

    const fresh = await store.createTask({ objective: 'Another thing', ...base })
    const autoBranch = await store.branchTask({ taskId: fresh.id })
    expect(autoBranch?.titleSource).toBe('auto')
  })
})

describe('init memoization, quarantine reporting and per-task cleanup', () => {
  const base = { mode: 'chat' as const, permissionMode: 'auto' as const }

  it('memoizes init: concurrent calls share one load', async () => {
    const readdirSpy = vi.spyOn(fs, 'readdir')
    const store = new Store()
    await Promise.all([store.init(), store.init(), store.init()])
    const taskDirReads = readdirSpy.mock.calls.filter(([path]) => path === mocks.paths.tasks)
    expect(taskDirReads).toHaveLength(1)
    readdirSpy.mockRestore()
    expect(store.isInitialized()).toBe(true)
  })

  it('does not cache a failed init: the next call retries', async () => {
    const readdirSpy = vi.spyOn(fs, 'readdir').mockRejectedValueOnce(new Error('EACCES: permission denied'))
    const store = new Store()
    await expect(store.init()).rejects.toThrow(/failed to list tasks/i)
    readdirSpy.mockRestore()
    await expect(store.init()).resolves.toBeUndefined()
    expect(store.isInitialized()).toBe(true)
  })

  it('surfaces a quarantined task file instead of dropping it silently', async () => {
    await fs.writeFile(join(mocks.paths.tasks, 'task-broken.json'), '{ not json', 'utf8')
    const store = new Store()
    await store.init()
    // Startup is not broken and the task is not in the rail...
    expect(store.isInitialized()).toBe(true)
    expect(store.listTasks()).toHaveLength(0)
    // ...but it is not gone without a trace: the repair list names the file
    // and where its bytes were preserved.
    const quarantined = store.getQuarantinedTaskFiles()
    expect(quarantined).toHaveLength(1)
    expect(quarantined[0]!.file).toBe('task-broken.json')
    expect(quarantined[0]!.quarantinedTo).toContain('task-broken.json.corrupt-')
  })

  it('deleteTask removes the task step journal with the task', async () => {
    const store = new Store()
    await store.init()
    const task = await store.createTask({ objective: 'cleanup me', ...base })
    const journalDir = join(mocks.paths.root, 'step-journal')
    await fs.mkdir(journalDir, { recursive: true })
    const journalPath = join(journalDir, `${task.id}.jsonl`)
    await fs.writeFile(journalPath, '{"seq":1}\n', 'utf8')
    await store.deleteTask(task.id)
    await expect(fs.stat(journalPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
