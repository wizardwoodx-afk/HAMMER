import { describe, expect, it } from 'vitest'
import { costAccounting } from './costAccounting'

describe('Operations telemetry', () => {
  it('records cost telemetry and detects infinite action loops', () => {
    costAccounting.recordUsage('task_loop_1', 10000, 2000)
    const telemetry = costAccounting.getTelemetry('task_loop_1')
    expect(telemetry?.totalInputTokens).toBe(10000)
    expect(telemetry?.estimatedCostUsd).toBeGreaterThan(0)

    // Simulate 4 identical calls
    const check1 = costAccounting.checkAndRecordAction('task_loop_1', 'read_file', { path: 'a.txt' })
    expect(check1.loopDetected).toBe(false)
    costAccounting.checkAndRecordAction('task_loop_1', 'read_file', { path: 'a.txt' })
    costAccounting.checkAndRecordAction('task_loop_1', 'read_file', { path: 'a.txt' })
    const check4 = costAccounting.checkAndRecordAction('task_loop_1', 'read_file', { path: 'a.txt' })
    expect(check4.loopDetected).toBe(true)
    expect(check4.count).toBe(4)
  })
})
