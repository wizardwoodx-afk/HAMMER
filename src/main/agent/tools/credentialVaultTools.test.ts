import { describe, it, expect, vi } from 'vitest'
import {
  vaultListLoginsTool,
  vaultSaveLoginTool,
  browserOpenAuthenticatedTool,
  browserParallelActTool
} from './credentialVaultTools'
import { vaultService } from '../../services/vault/vaultService'
import { browserService } from '../../services/browser'
import type { ToolContext } from './types'

vi.mock('../../services/vault/vaultService', () => ({
  vaultService: {
    listLogins: vi.fn().mockResolvedValue([
      { id: '1', website: 'https://github.com', username: 'alice', notes: 'work' }
    ]),
    saveLogin: vi.fn().mockResolvedValue({
      id: '2',
      website: 'https://linear.app',
      username: 'bob'
    }),
    getCredentialsForOrigin: vi.fn().mockImplementation(async (url) => {
      if (url.includes('github.com')) return { username: 'alice', password: 'secretpassword' }
      return null
    })
  }
}))

vi.mock('../../services/browser', () => ({
  browserService: {
    open: vi.fn().mockResolvedValue(undefined),
    screenshot: vi.fn().mockResolvedValue({
      screenshotPath: 'C:/temp/shot.png',
      url: 'https://github.com',
      title: 'GitHub'
    }),
    /* nothing under the selector that could finish a purchase */
    evaluate: vi.fn().mockResolvedValue(null),
    click: vi.fn().mockResolvedValue(undefined),
    type: vi.fn().mockResolvedValue(undefined)
  }
}))

const mockCtx = {
  task: { id: 'test_task_1' },
  workspace: 'C:/temp',
  addArtifact: vi.fn().mockResolvedValue({ relPath: 'shot.png' }),
  setBrowser: vi.fn()
} as unknown as ToolContext

describe('credentialVaultTools', () => {
  it('vault_list_logins lists credentials without passwords', async () => {
    const res = await vaultListLoginsTool.execute({}, mockCtx)
    expect(res.content).toContain('alice')
    expect(res.content).toContain('https://github.com')
    expect(res.content).not.toContain('secretpassword')
  })

  it('vault_save_login invokes vaultService.saveLogin', async () => {
    const res = await vaultSaveLoginTool.execute(
      { website: 'https://linear.app', username: 'bob', password: 'pwd' },
      mockCtx
    )
    expect(res.content).toContain('Successfully saved credential')
    expect(vaultService.saveLogin).toHaveBeenCalled()
  })

  it('browser_open_authenticated opens browser and autofills credentials safely', async () => {
    const res = await browserOpenAuthenticatedTool.execute(
      { url: 'https://github.com/login', autoFillLogin: true },
      mockCtx
    )
    expect(browserService.open).toHaveBeenCalledWith('test_task_1', 'https://github.com/login')
    expect(browserService.evaluate).toHaveBeenCalled()
    expect(res.content).toContain('Opened authenticated page')
  })

  it('never interpolates the plaintext password into an evaluated page script', async () => {
    const evaluate = browserService.evaluate as unknown as ReturnType<typeof vi.fn>
    evaluate.mockClear()
    await browserOpenAuthenticatedTool.execute(
      { url: 'https://github.com/login', autoFillLogin: true },
      mockCtx
    )
    const scripts = evaluate.mock.calls.map((call: unknown[]) => String(call[1] ?? ''))
    expect(scripts.length).toBeGreaterThan(0)
    for (const script of scripts) {
      expect(script).not.toContain('secretpassword')
    }
  })

  it('browser_parallel_act executes click without errors', async () => {
    const res = await browserParallelActTool.execute(
      { action: 'click', selector: 'button.submit' },
      mockCtx
    )
    expect(browserService.click).toHaveBeenCalledWith('test_task_1', 'button.submit')
    expect(res.content).toContain('Executed parallel action "click"')
  })
})
