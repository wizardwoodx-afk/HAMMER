import { beforeEach, describe, expect, it, vi } from 'vitest'

const rawToken = 'durable-gateway-bearer-canary-123456789'
const fingerprint = '0123456789ab'

const mocks = vi.hoisted(() => ({
  showMessageBox: vi.fn(),
  writeText: vi.fn(),
  record: vi.fn(async (_entry: Record<string, unknown>) => true),
  backend: {
    gatewayToken: {
      ensure: vi.fn(() => rawToken),
      fingerprint: vi.fn(() => fingerprint)
    }
  }
}))

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  dialog: { showMessageBox: mocks.showMessageBox },
  clipboard: { writeText: mocks.writeText }
}))

vi.mock('./index', () => ({ getBackend: vi.fn(() => mocks.backend), WORK_MODES: {} }))
vi.mock('./provider', () => ({
  availableProviders: vi.fn(() => []),
  DEFAULT_TIER_CONFIG: {},
  MODEL_TIERS: [],
  tierModel: vi.fn()
}))
vi.mock('./themes', () => ({ styles: vi.fn(() => []) }))
vi.mock('./gateway/channels', () => ({ getAvailableChannels: vi.fn(() => []) }))
vi.mock('../window', () => ({
  getMainWindow: vi.fn(() => ({ id: 1, isDestroyed: () => false }))
}))
vi.mock('../audit/runtime', () => ({ runtimeAudit: { record: mocks.record } }))

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  mocks.showMessageBox.mockResolvedValue({ response: 1 })
  mocks.writeText.mockResolvedValue(undefined)
  mocks.record.mockResolvedValue(true)
})

async function action(): Promise<() => Promise<string | null>> {
  const module = (await import('./ipc')) as unknown as {
    copyGatewayPairingToken?: () => Promise<string | null>
  }
  expect(module.copyGatewayPairingToken).toBeTypeOf('function')
  if (!module.copyGatewayPairingToken) throw new Error('copyGatewayPairingToken is not exported')
  return module.copyGatewayPairingToken
}

describe('main-process gateway pairing action', () => {
  it('requires native confirmation and copies the durable token only in main', async () => {
    const copy = await action()
    await expect(copy()).resolves.toBe(fingerprint)

    expect(mocks.showMessageBox).toHaveBeenCalledTimes(1)
    const options = mocks.showMessageBox.mock.calls[0][1] as Record<string, unknown>
    expect(options.buttons).toEqual(['Cancel', 'Copy token'])
    expect(JSON.stringify(options)).toContain(fingerprint)
    expect(JSON.stringify(options)).not.toContain(rawToken)
    expect(mocks.writeText).toHaveBeenCalledWith(rawToken)
    expect(mocks.record).toHaveBeenCalledTimes(1)
    const audit = mocks.record.mock.calls[0][0] as Record<string, unknown>
    expect(audit.outcome).toBe('allowed')
    expect(JSON.stringify(audit)).not.toContain(rawToken)
  })

  it('does not touch the clipboard when native confirmation is cancelled', async () => {
    mocks.showMessageBox.mockResolvedValue({ response: 0 })
    const copy = await action()

    await expect(copy()).resolves.toBeNull()
    expect(mocks.writeText).not.toHaveBeenCalled()
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record.mock.calls[0][0]).toMatchObject({ outcome: 'denied' })
  })

  it('rate limits repeated pairing attempts and audits the refusal', async () => {
    const copy = await action()

    await expect(copy()).resolves.toBe(fingerprint)
    await expect(copy()).resolves.toBe(fingerprint)
    await expect(copy()).resolves.toBe(fingerprint)
    await expect(copy()).rejects.toThrow(/rate limit/i)

    expect(mocks.showMessageBox).toHaveBeenCalledTimes(3)
    expect(mocks.writeText).toHaveBeenCalledTimes(3)
    expect(mocks.record).toHaveBeenCalledTimes(4)
    expect(mocks.record.mock.calls[3][0]).toMatchObject({ outcome: 'denied' })
    expect(JSON.stringify(mocks.record.mock.calls[3][0])).not.toContain(rawToken)
  })

  it('fails closed when the audit record cannot be written', async () => {
    mocks.record.mockResolvedValue(false)
    const copy = await action()

    await expect(copy()).rejects.toThrow(/audit/i)
    expect(mocks.writeText).not.toHaveBeenCalled()
  })
})
