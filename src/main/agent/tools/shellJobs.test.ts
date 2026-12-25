import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { getShellJob, shellJobOutput, startBackgroundJob, stopAllShellJobs } from './shell'

const NODE = `"${process.execPath}"`

async function waitForStatus(id: string, want: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (getShellJob(id)?.status === want) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`job ${id} never reached ${want}; last=${JSON.stringify(getShellJob(id))}`)
}

async function fileSize(file: string): Promise<number> {
  const stat = await fs.stat(file).catch(() => null)
  return stat?.size ?? 0
}

/** True when the file stopped growing for `quietMs` before the deadline. */
async function sizeSettled(file: string, quietMs = 400, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  let last = -1
  let stableSince = Date.now()
  while (Date.now() < deadline) {
    const size = await fileSize(file)
    if (size !== last) {
      last = size
      stableSince = Date.now()
    } else if (Date.now() - stableSince >= quietMs) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return false
}

afterEach(() => {
  stopAllShellJobs()
})

describe('background shell jobs', () => {
  it('runs a command detached and captures its output with exit code', async () => {
    const job = startBackgroundJob(`${NODE} -e "console.log('bg-hello')"`, process.cwd())
    expect(job.status).toBe('running')
    await waitForStatus(job.id, 'done')
    const view = getShellJob(job.id)!
    expect(view.exitCode).toBe(0)
    expect(shellJobOutput(job.id)).toContain('bg-hello')
  })

  it('marks a failing command as failed with its exit code', async () => {
    const job = startBackgroundJob(`${NODE} -e "process.exit(3)"`, process.cwd())
    await waitForStatus(job.id, 'failed')
    expect(getShellJob(job.id)?.exitCode).toBe(3)
  })

  it('job_stop kills a long-running job', async () => {
    const job = startBackgroundJob(`${NODE} -e "setTimeout(() => {}, 60000)"`, process.cwd())
    expect(getShellJob(job.id)?.status).toBe('running')
    stopAllShellJobs()
    // stopAllShellJobs marks stopped; a fresh registry read agrees.
    expect(getShellJob(job.id)).toBeNull()
  })

  it('shutdown kills the child process, not just the registry entry', async () => {
    const stamp = `${process.pid}-${Date.now()}`
    const marker = join(tmpdir(), `selfimpulse-job-marker-${stamp}.txt`)
    const script = join(tmpdir(), `selfimpulse-job-script-${stamp}.cjs`)
    await fs.writeFile(
      script,
      `const fs = require('fs')\nsetInterval(() => fs.appendFileSync(${JSON.stringify(marker)}, 'x'), 50)\n`,
      'utf8'
    )
    try {
      startBackgroundJob(`${NODE} "${script}"`, process.cwd())
      const deadline = Date.now() + 15_000
      while (Date.now() < deadline && (await fileSize(marker)) < 2) {
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      expect(await fileSize(marker)).toBeGreaterThanOrEqual(2)

      stopAllShellJobs()
      /* taskkill is asynchronous on Windows; the claim under test is that
       * the marker stops growing, not that it stops within one tick. */
      expect(await sizeSettled(marker)).toBe(true)
    } finally {
      stopAllShellJobs()
      await fs.rm(marker, { force: true })
      await fs.rm(script, { force: true })
    }
  })

  it('unknown jobs read as absent, honestly', () => {
    expect(getShellJob('job_nope')).toBeNull()
    expect(shellJobOutput('job_nope')).toBeNull()
  })
})
