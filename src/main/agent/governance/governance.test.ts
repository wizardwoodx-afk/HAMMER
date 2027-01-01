import { describe, expect, it } from 'vitest'
import {
  backtestGovernanceRule,
  buildOutcomePassport,
  checkIntentDrift,
  compileIntentContract,
  compilePlainEnglishRule,
  evaluatePolicyRules,
  simulateToolPreflight
} from './index'

describe('Plain-English Policy Engine & Backtester', () => {
  it('compiles plain-English rules and enforces deny-always-wins', () => {
    const allowWrite = compilePlainEnglishRule('r1', 'Allow write_file in workspace')
    const denyDelete = compilePlainEnglishRule('r2', 'Ban delete_path operations')
    const askShell = compilePlainEnglishRule('r3', 'Ask before running shell commands')

    expect(allowWrite.verdict).toBe('allow')
    expect(denyDelete.verdict).toBe('deny')
    expect(askShell.verdict).toBe('ask')

    const deleted = evaluatePolicyRules([allowWrite, denyDelete, askShell], {
      toolName: 'delete_path',
      target: 'src/index.ts'
    })
    expect(deleted.verdict).toBe('deny')
    expect(deleted.notice?.ruleId).toBe('r2')

    const shelled = evaluatePolicyRules([allowWrite, denyDelete, askShell], {
      toolName: 'run_command',
      target: 'npm test'
    })
    expect(shelled.verdict).toBe('ask')
  })

  it('enforces per-conversation token allowances', () => {
    const res = evaluatePolicyRules([], {
      toolName: 'read_file',
      allowance: {
        taskId: 't1',
        allowedTools: ['read_file'],
        allowedPaths: [],
        maxTokens: 1000,
        usedTokens: 1200,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        revoked: false
      }
    })
    expect(res.verdict).toBe('deny')
    expect(res.notice?.reason).toContain('exhausted')
  })

  it('backtests a proposed rule against action history', () => {
    const rule = compilePlainEnglishRule('r-ban-shell', 'Deny shell commands')
    const report = backtestGovernanceRule(rule, [
      { id: '1', toolName: 'read_file', actionClass: 'read', timestamp: '2026-11-25T00:00:00Z' },
      { id: '2', toolName: 'run_command', actionClass: 'execute', target: 'rm -rf', timestamp: '2026-11-25T00:01:00Z' }
    ])
    expect(report.totalEvaluated).toBe(2)
    expect(report.wouldAllow).toBe(1)
    expect(report.wouldDeny).toBe(1)
    expect(report.affectedActions[0].toolName).toBe('run_command')
  })
})

describe('Intent Contract, Digital Twin Preflight & Outcome Passport', () => {
  it('gives Home personal autonomy while enforcing strict governance in Work', () => {
    const personal = compileIntentContract({
      taskId: 'task-1',
      goalStatement: 'Organize my local notes and run my script',
      mode: 'chat',
      folders: []
    })
    expect(checkIntentDrift(personal, 'write_file').allowed).toBe(true)
    expect(checkIntentDrift(personal, 'run_command').allowed).toBe(true)

    const enterprise = compileIntentContract({
      taskId: 'task-1b',
      goalStatement: 'Summarize the quarterly vendor contract',
      mode: 'cowork',
      folders: ['D:/enterprise/contracts']
    })
    expect(checkIntentDrift(enterprise, 'read_file').allowed).toBe(true)
    const drift = checkIntentDrift(enterprise, 'delete_path')
    expect(drift.allowed).toBe(false)
    expect(drift.reason).toContain('forbidden')
  })

  it('simulates preflight blast radius and builds a signed Outcome Passport', () => {
    const preflight = simulateToolPreflight('delete_path', { path: 'data/old.db' })
    expect(preflight.reversible).toBe(false)
    expect(preflight.blastRadiusScore).toBeGreaterThanOrEqual(80)
    expect(preflight.previewHash).toHaveLength(64)

    const contract = compileIntentContract({
      taskId: 'task-2',
      goalStatement: 'Inspect config',
      mode: 'cowork',
      folders: ['D:/repo']
    })
    const passport = buildOutcomePassport({
      taskId: 'task-2',
      status: 'completed',
      contract,
      actions: { reads: 3, writes: 0, executes: 0, denied: 0 },
      policyDecisions: { allow: 3, ask: 0, deny: 0 },
      artifacts: ['report.md'],
      uncertainties: ['External endpoint not reachable offline']
    })
    expect(passport.passportId).toMatch(/^op_/)
    expect(passport.manifestHash).toHaveLength(64)
    expect(passport.uncertainties).toHaveLength(1)
  })
})
