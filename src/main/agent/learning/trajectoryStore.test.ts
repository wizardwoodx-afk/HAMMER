import { describe, expect, it } from 'vitest'
import { TrajectoryStore } from './trajectoryStore'
import { QaReviewGate } from '../../company/qaGate'
import { getComputeDriver } from '../../enterprise/controlPlane/drivers'
import { AgentMessenger } from '../subagents/agentMessenger'

describe('TrajectoryStore', () => {
  it('records, searches, and forks runs', () => {
    const store = new TrajectoryStore()
    store.append('r1', 't1', { kind: 'prompt', content: 'build feature X' })
    store.append('r1', 't1', { kind: 'tool_call', toolName: 'edit_file', content: 'edited index.ts' })
    expect(store.search('index.ts')).toHaveLength(1)

    const forked = store.fork('r1', 'r2', 0)
    expect(forked?.steps).toHaveLength(1)
    expect(forked?.steps[0].content).toBe('build feature X')
  })
})

describe('QaReviewGate', () => {
  it('blocks task closure until QA approves', () => {
    const gate = new QaReviewGate()
    gate.submitForReview('task-1', 'coder-1', 'Implemented auth')
    expect(gate.canCloseTask('task-1')).toBe(false)
    expect(gate.listPending()).toHaveLength(1)

    gate.approve('task-1', 'LGTM')
    expect(gate.canCloseTask('task-1')).toBe(true)
    expect(gate.listPending()).toHaveLength(0)
  })
})

describe('EnterpriseComputeDriver', () => {
  it('plans deployments for local, ssh, and kubernetes targets', () => {
    expect(getComputeDriver('local').checkHealth({ kind: 'local' }).reachable).toBe(true)
    expect(getComputeDriver('ssh').planDeployment('a1', 'v1', { kind: 'ssh', endpoint: '10.0.0.2' })[0]).toContain('10.0.0.2')
    expect(getComputeDriver('kubernetes').planDeployment('a1', 'v1', { kind: 'kubernetes', namespace: 'prod' })[0]).toContain('-n prod')
  })
})

describe('AgentMessenger', () => {
  it('delivers direct agent messages and topic channel broadcasts', () => {
    const messenger = new AgentMessenger()
    const received: string[] = []
    messenger.subscribeAgent('reviewer', (m) => received.push(`direct:${m.body}`))
    messenger.subscribeChannel('deploys', (m) => received.push(`chan:${m.body}`))

    messenger.send({ fromAgentId: 'coder', toAgentId: 'reviewer', body: 'ready' })
    messenger.send({ fromAgentId: 'ops', channel: 'deploys', body: 'v1.2 live' })
    expect(received).toEqual(['direct:ready', 'chan:v1.2 live'])
  })
})
