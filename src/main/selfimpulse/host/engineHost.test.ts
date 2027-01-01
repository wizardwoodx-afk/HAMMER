/**
 * Containment regressions for the engine host boundary.
 *
 * The hostFs* seam is the only filesystem the engine gets, and its contract
 * says it never touches arbitrary host paths. These tests pin the two ways a
 * purely lexical prefix check let it: a `..` spelling that starts with the
 * root but resolves out of it, and a link inside the sandbox whose real
 * target lives outside. They also pin the root-deletion guard against the
 * dotted spelling of the root itself, and the shell seam: plain allowlisted
 * binaries run on the allowlist alone, interpreter invocations need the
 * governed approval (and a denial, lapse or broker error is a refusal).
 */
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  hostFsRead,
  hostFsRemove,
  hostFsWrite,
  hostShellExec,
  engineWorkspace,
  setEngineWorkspace
} from './engineHost'

const h = vi.hoisted(() => ({
  approvalRequest: vi.fn(),
  execFile: vi.fn()
}))

vi.mock('../../approvals', () => ({ approvals: { request: h.approvalRequest } }))
vi.mock('node:child_process', () => ({ execFile: h.execFile }))

let workspace = ''
let outside = ''
const previous = engineWorkspace()

beforeAll(() => {
  workspace = mkdtempSync(join(tmpdir(), 'si-host-ws-'))
  outside = mkdtempSync(join(tmpdir(), 'si-host-out-'))
  writeFileSync(join(outside, 'secret.txt'), 'outside secret', 'utf8')
  setEngineWorkspace(workspace)
})

beforeEach(() => {
  h.approvalRequest.mockReset()
  h.execFile.mockReset()
  h.execFile.mockImplementation(
    (program: string, _args: string[], _options: unknown, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
      callback(null, `ran:${program}`, '')
    }
  )
})

afterAll(() => {
  setEngineWorkspace(previous)
  rmSync(workspace, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

describe('engine host filesystem containment', () => {
  it('allows ordinary paths inside the engine workspace', () => {
    const written = hostFsWrite(join(workspace, 'note.txt'), 'hello')
    expect(written.ok).toBe(true)
    const read = hostFsRead(join(workspace, 'note.txt'))
    expect(read).toMatchObject({ ok: true, content: 'hello' })
  })

  it('refuses a .. spelling that merely starts with the sandbox root', () => {
    // Built by hand: join() would normalize the .. away before the host saw it.
    const escape = `${workspace}${sep}..${sep}..${sep}si-host-out-missing${sep}x.txt`
    // The raw string starts with the workspace; the resolved path does not.
    expect(escape.startsWith(workspace)).toBe(true)
    const read = hostFsRead(escape)
    expect(read.ok).toBe(false)
    expect(read.reason).toMatch(/outside engine sandbox/)
  })

  it('refuses reading through a link that points outside the sandbox', () => {
    const link = join(workspace, 'escape-link')
    try {
      symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      // Platforms without unprivileged links: the traversal case above
      // still covers the containment contract.
      return
    }
    const read = hostFsRead(join(link, 'secret.txt'))
    expect(read.ok).toBe(false)
    expect(read.reason).toMatch(/outside engine sandbox/)
  })

  it('refuses writing through a link that points outside the sandbox', () => {
    const link = join(workspace, 'write-link')
    mkdirSync(outside, { recursive: true })
    try {
      symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      return
    }
    const written = hostFsWrite(join(link, 'planted.txt'), 'planted')
    expect(written.ok).toBe(false)
  })

  it('refuses deleting the sandbox root through its dotted spelling', () => {
    const dotted = join(workspace, '.')
    const removed = hostFsRemove(dotted, true)
    expect(removed).toMatchObject({ ok: false, reason: 'refused to delete sandbox root' })
    // The workspace survived the attempt.
    expect(hostFsWrite(join(workspace, 'still-here.txt'), 'x').ok).toBe(true)
  })
})

describe('engine host shell governance', () => {
  it('refuses a non-allowlisted program without asking anybody', async () => {
    const r = await hostShellExec('curl', ['http://evil.example'])
    expect(r.code).toBe(126)
    expect(r.stderr).toMatch(/not in engine allowlist/)
    expect(h.approvalRequest).not.toHaveBeenCalled()
    expect(h.execFile).not.toHaveBeenCalled()
  })

  it('runs a plain allowlisted binary on the allowlist path alone', async () => {
    const r = await hostShellExec('git', ['--version'])
    expect(r).toMatchObject({ code: 0, stdout: 'ran:git' })
    expect(h.approvalRequest).not.toHaveBeenCalled()
    expect(h.execFile).toHaveBeenCalledTimes(1)
  })

  it('refuses an interpreter invocation when approval is denied', async () => {
    h.approvalRequest.mockResolvedValue(false)
    const r = await hostShellExec('node', ['-e', '0'])
    expect(r.code).toBe(126)
    expect(r.stderr).toMatch(/requires approval/)
    expect(h.approvalRequest).toHaveBeenCalledTimes(1)
    const [taskId, request] = h.approvalRequest.mock.calls[0] as [string, { tool: string; risk: string }]
    expect(taskId).toBe('engine-host')
    expect(request.tool).toBe('engine.shell')
    expect(request.risk).toBe('high')
    expect(h.execFile).not.toHaveBeenCalled()
  })

  it('runs an interpreter only after approval', async () => {
    h.approvalRequest.mockResolvedValue(true)
    const r = await hostShellExec('cmd', ['/c', 'echo hi'])
    expect(r).toMatchObject({ code: 0, stdout: 'ran:cmd' })
    expect(h.approvalRequest).toHaveBeenCalledTimes(1)
    expect(h.execFile).toHaveBeenCalledTimes(1)
  })

  it('treats a failing approval broker as a refusal (fail closed)', async () => {
    h.approvalRequest.mockRejectedValue(new Error('broker unavailable'))
    const r = await hostShellExec('powershell', ['-Command', 'Get-Date'])
    expect(r.code).toBe(126)
    expect(h.execFile).not.toHaveBeenCalled()
  })
})
