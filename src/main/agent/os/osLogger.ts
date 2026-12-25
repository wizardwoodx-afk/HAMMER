import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { PiiVaultProxy } from './piiVaultProxy'
import { stripSensitiveTokens } from './zeroTrustKernel'

const MAX_LOG_BYTES = 5 * 1024 * 1024
const pii = new PiiVaultProxy()

export class RotatingOsLogger {
  private readonly logFile: string

  constructor(private readonly logDir: string) {
    mkdirSync(logDir, { recursive: true })
    this.logFile = join(logDir, 'os-runtime.log')
  }

  private rotateIfNeeded(): void {
    try {
      if (!existsSync(this.logFile)) return
      const st = statSync(this.logFile)
      if (st.size < MAX_LOG_BYTES) return
      const r2 = join(this.logDir, 'os-runtime.2.log')
      const r1 = join(this.logDir, 'os-runtime.1.log')
      if (existsSync(r1)) renameSync(r1, r2)
      renameSync(this.logFile, r1)
    } catch {
      // Best-effort rotation
    }
  }

  log(level: 'info' | 'warn' | 'error', event: string, detail = ''): void {
    this.rotateIfNeeded()
    const clean = pii.redact('logger', stripSensitiveTokens(detail))
    const line = JSON.stringify({ ts: new Date().toISOString(), level, event, detail: clean }) + '\n'
    try {
      appendFileSync(this.logFile, line, 'utf8')
    } catch {
      // Never throw from logger
    }
  }
}
