/**
 * The vault partitions are an isolation boundary (Personal ↔ Work), so the
 * network policy applied to each one is checked here: the Work partition must
 * answer to the Work vault's allowlist even while Personal is the vault on
 * screen, and the default session (no vault of its own) follows the active one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type RequestHandler = (
  details: { url: string; method?: string },
  callback: (result: { cancel?: boolean }) => void
) => void

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, RequestHandler>()
  const domainChecks: Array<{ vault: string; host: string }> = []
  const ledger: string[] = []
  const state = {
    activeVault: 'personal' as 'personal' | 'work',
    domainAllowed: true,
    egressAllowed: true,
    packaged: true
  }

  function fakeSession(partition: string) {
    return {
      setPermissionRequestHandler: () => undefined,
      setPermissionCheckHandler: () => undefined,
      webRequest: {
        onBeforeRequest: (handler: RequestHandler) => {
          handlers.set(partition, handler)
        }
      }
    }
  }

  const os = {
    mode: {
      getActiveVault: () => state.activeVault,
      isDomainAllowed: (vault: string, host: string) => {
        domainChecks.push({ vault, host })
        return state.domainAllowed
      }
    },
    egress: {
      evaluate: () => ({ allowed: state.egressAllowed, reason: state.egressAllowed ? undefined : 'blocked' })
    },
    ledger: { append: (_vault: string, _nhi: string, entry: string) => ledger.push(entry) }
  }

  return { handlers, domainChecks, ledger, state, fakeSession, os }
})

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return mocks.state.packaged
    }
  },
  BrowserWindow: class {
    static getAllWindows() {
      return []
    }
  },
  Menu: { buildFromTemplate: () => ({ popup: () => undefined }) },
  session: {
    defaultSession: mocks.fakeSession('default'),
    fromPartition: (partition: string) => mocks.fakeSession(partition)
  }
}))

vi.mock('./agent/os/hostOs', () => ({ getHostOs: () => mocks.os }))

beforeEach(() => {
  mocks.handlers.clear()
  mocks.domainChecks.length = 0
  mocks.ledger.length = 0
  mocks.state.activeVault = 'personal'
  mocks.state.domainAllowed = true
  mocks.state.egressAllowed = true
  mocks.state.packaged = true
})

async function install() {
  const { installElectronVaultPartitionsAndEgress } = await import('./window')
  installElectronVaultPartitionsAndEgress()
}

function request(partition: string, url: string): { cancel?: boolean } {
  let result: { cancel?: boolean } = {}
  mocks.handlers.get(partition)!({ url, method: 'GET' }, (answer) => {
    result = answer
  })
  return result
}

describe('vault partition egress policy', () => {
  it('judges the Work partition against the Work vault, not the vault on screen', async () => {
    await install()
    mocks.state.activeVault = 'personal'
    expect(request('persist:work', 'https://work.example.com/api')).toEqual({ cancel: false })
    expect(mocks.domainChecks.at(-1)).toEqual({ vault: 'work', host: 'work.example.com' })
  })

  it('judges the Personal partition against the Personal vault', async () => {
    await install()
    mocks.state.activeVault = 'work'
    expect(request('persist:personal', 'https://personal.example.com/')).toEqual({ cancel: false })
    expect(mocks.domainChecks.at(-1)).toEqual({ vault: 'personal', host: 'personal.example.com' })
  })

  it('lets the default session follow the active vault', async () => {
    await install()
    mocks.state.activeVault = 'work'
    expect(request('default', 'https://example.com/')).toEqual({ cancel: false })
    expect(mocks.domainChecks.at(-1)).toEqual({ vault: 'work', host: 'example.com' })
  })

  it('cancels a request whose domain the vault does not allow', async () => {
    await install()
    mocks.state.domainAllowed = false
    expect(request('persist:work', 'https://blocked.example.com/')).toEqual({ cancel: true })
    expect(mocks.ledger.at(-1)).toContain('session.blocked.domain')
  })

  it('cancels a request the egress guard refuses', async () => {
    await install()
    mocks.state.egressAllowed = false
    expect(request('persist:personal', 'https://example.com/')).toEqual({ cancel: true })
    expect(mocks.ledger.at(-1)).toContain('session.blocked')
  })

  it('leaves local app content alone', async () => {
    await install()
    expect(request('default', 'app://selfimpulse/index.html')).toEqual({ cancel: false })
    expect(mocks.domainChecks).toHaveLength(0)
  })

  it('lets the dev renderer load from its vite origin without opening other hosts', async () => {
    const previous = process.env['ELECTRON_RENDERER_URL']
    process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173'
    try {
      mocks.state.packaged = false
      mocks.state.domainAllowed = false
      await install()
      expect(request('default', 'http://localhost:5173/')).toEqual({ cancel: false })
      expect(request('default', 'http://localhost:5173/@vite/client')).toEqual({ cancel: false })
      expect(request('default', 'ws://localhost:5173/')).toEqual({ cancel: false })
      expect(request('default', 'https://blocked.example.com/')).toEqual({ cancel: true })
    } finally {
      if (previous === undefined) delete process.env['ELECTRON_RENDERER_URL']
      else process.env['ELECTRON_RENDERER_URL'] = previous
    }
  })

  it('never exempts the dev origin in a packaged build', async () => {
    const previous = process.env['ELECTRON_RENDERER_URL']
    process.env['ELECTRON_RENDERER_URL'] = 'http://localhost:5173'
    try {
      mocks.state.packaged = true
      mocks.state.domainAllowed = false
      await install()
      expect(request('default', 'http://localhost:5173/')).toEqual({ cancel: true })
    } finally {
      if (previous === undefined) delete process.env['ELECTRON_RENDERER_URL']
      else process.env['ELECTRON_RENDERER_URL'] = previous
    }
  })
})
