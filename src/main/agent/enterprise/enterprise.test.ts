import { describe, expect, it } from 'vitest'
import {
  CitationLedger,
  buildCouncilPlan,
  compileRoutineFromTrace,
  runBoundedCouncil
} from './index'

describe('Enterprise Multi-Role Council, Routine Compiler & Citation Ledger', () => {
  it('runs bounded parallel deliberation across research, analyze, and verify', async () => {
    const plan = buildCouncilPlan('Evaluate quarterly vendor migration')
    expect(plan.map((t) => t.role)).toEqual(['research', 'analyze', 'verify'])

    const synthesis = await runBoundedCouncil(plan, async (task) => ({
      role: task.role,
      summary: `${task.role} completed`,
      confidence: 0.9,
      sources: [`source:${task.role}`],
      contradictions: task.role === 'verify' ? ['Check SLA clause 4'] : []
    }))

    expect(synthesis.findings).toHaveLength(3)
    expect(synthesis.confidence).toBe(0.9)
    expect(synthesis.allSources).toHaveLength(3)
    expect(synthesis.unresolvedContradictions).toEqual(['Check SLA clause 4'])
  })

  it('compiles successful execution traces into replay-safe routines', () => {
    const routine = compileRoutineFromTrace({
      title: 'Daily log audit',
      trace: [
        { tool: 'read_file', target: 'logs/app.log', isError: false },
        { tool: 'write_file', target: 'tmp/bad.txt', isError: true },
        { tool: 'write_file', target: 'reports/audit.md', isError: false }
      ]
    })
    expect(routine.routineId).toMatch(/^rt_/)
    expect(routine.steps).toHaveLength(2)
    expect(routine.requiredTools).toEqual(['read_file', 'write_file'])
    expect(routine.idempotencyKey).toHaveLength(64)
  })

  it('deduplicates and tracks verified grounding in CitationLedger', () => {
    const ledger = new CitationLedger()
    expect(ledger.hasVerifiedGrounding()).toBe(false)
    ledger.record('web', 'https://example.com/spec', true)
    ledger.record('web', 'https://example.com/spec', true)
    ledger.record('file', 'D:/repo/README.md', true)
    expect(ledger.count()).toBe(2)
    expect(ledger.hasVerifiedGrounding()).toBe(true)
  })
})
