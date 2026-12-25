import { describe, it, expect } from 'vitest'
import {
  CoworkOrchestrator,
  CoworkOrchestratorError,
  planCowork
} from './coworkOrchestrator'

const fixedNow = () => new Date('2026-12-14T10:00:00.000Z')

function completeStepRaw(orch: CoworkOrchestrator, planId: string, title: string) {
  const plan = orch.getPlan(planId)
  const spec = plan.steps.find((s) => s.title === title)
  if (!spec) throw new Error(`no step ${title}`)
  orch.claimStep(planId, spec.id, { assignee: 'scout' })
  return orch.completeStep(planId, spec.id, {})
}

function completeByTitle(orch: CoworkOrchestrator, planId: string, title: string, extra?: { evidencePath?: string }): void {
  const plan = orch.getPlan(planId)
  const spec = plan.steps.find((s) => s.title === title)
  if (!spec) throw new Error(`no step ${title}`)
  orch.claimStep(planId, spec.id, {
    assignee: 'scout',
    approvedBy: spec.modality === 'computer' ? 'human' : undefined
  })
  orch.completeStep(planId, spec.id, { evidencePath: extra?.evidencePath })
}

describe('planCowork decomposition', () => {
  it('always starts by understanding and ends by verifying and reporting', () => {
    const steps = planCowork('Write a haiku about autumn')
    expect(steps[0]?.title).toBe('Understand the goal')
    expect(steps[steps.length - 1]?.title).toBe('Report back')
    expect(steps.some((s) => s.title === 'Verify the result')).toBe(true)
    expect(steps.every((s) => s.id)).toBe(true)
  })

  it('routes research goals to a browser step before the work', () => {
    const steps = planCowork('Research the best tiling window managers and compare them online')
    const gather = steps.find((s) => s.title === 'Gather sources')
    expect(gather?.modality).toBe('browser')
    expect(gather?.assigneeRole).toBe('researcher')
    const work = steps.find((s) => s.title === 'Do the work')
    expect(work?.dependsOn).toContain(gather?.id)
  })

  it('routes desktop goals to an approval-gated computer step verified by screenshot', () => {
    const steps = planCowork('Open the desktop app and click through the settings screen')
    const desktop = steps.find((s) => s.modality === 'computer')
    expect(desktop?.requiresApproval).toBe(true)
    expect(desktop?.verifyWith).toBe('screenshot')
    expect(desktop?.assigneeRole).toBe('operator')
  })

  it('routes code goals to a file step and shell goals to an operator step', () => {
    const code = planCowork('Fix the bug in the parser module code')
    expect(code.find((s) => s.title === 'Build the change')?.modality).toBe('file')
    const shell = planCowork('Run the build and install the terminal package')
    const run = shell.find((s) => s.title === 'Run the commands')
    expect(run?.modality).toBe('shell')
    expect(run?.requiresApproval).toBe(true)
  })

  it('keeps verify downstream of the work it checks', () => {
    const steps = planCowork('Research fonts and fix the page code')
    const verify = steps.find((s) => s.title === 'Verify the result')
    const work = steps.find((s) => s.title === 'Build the change')
    expect(verify?.dependsOn).toContain(work?.id)
    const report = steps.find((s) => s.title === 'Report back')
    expect(report?.dependsOn).toContain(verify?.id)
  })

  it('rejects empty and oversized goals', () => {
    expect(() => planCowork('   ')).toThrow(CoworkOrchestratorError)
    expect(() => planCowork('x'.repeat(2001))).toThrow(/too long/)
  })
})

describe('CoworkOrchestrator execution tracking', () => {
  it('exposes only dependency-ready steps and transitions draft → running → done', () => {
    const orch = new CoworkOrchestrator(fixedNow)
    const plan = orch.createPlan('Research trails and fix the route code')
    expect(orch.status(plan.id).status).toBe('draft')
    expect(orch.readySteps(plan.id).map((s) => s.title)).toEqual(['Understand the goal'])

    completeByTitle(orch, plan.id, 'Understand the goal')
    expect(orch.readySteps(plan.id).map((s) => s.title)).toContain('Gather sources')
    expect(orch.status(plan.id).status).toBe('running')

    completeByTitle(orch, plan.id, 'Gather sources')
    completeByTitle(orch, plan.id, 'Build the change')
    completeByTitle(orch, plan.id, 'Verify the result')
    completeByTitle(orch, plan.id, 'Report back')
    const done = orch.status(plan.id)
    expect(done.status).toBe('done')
    expect(done.doneCount).toBe(done.totalCount)
  })

  it('refuses to claim a step whose dependencies are not done', () => {
    const orch = new CoworkOrchestrator(fixedNow)
    const plan = orch.createPlan('Research fonts online')
    const gather = plan.steps.find((s) => s.title === 'Gather sources')
    expect(gather).toBeTruthy()
    expect(() => orch.claimStep(plan.id, gather?.id as string, { assignee: 'scout' })).toThrow(/not ready/)
  })

  it('computer steps need human approval to claim and screenshot evidence to complete', () => {
    const orch = new CoworkOrchestrator(fixedNow)
    const plan = orch.createPlan('Open the desktop app settings window')
    completeByTitle(orch, plan.id, 'Understand the goal')
    const desktop = plan.steps.find((s) => s.modality === 'computer') as NonNullable<
      ReturnType<typeof planCowork>[number]
    >

    expect(() => orch.claimStep(plan.id, desktop.id, { assignee: 'operator-1' })).toThrow(/approvedBy/)
    orch.claimStep(plan.id, desktop.id, { assignee: 'operator-1', approvedBy: 'human' })
    expect(() => orch.completeStep(plan.id, desktop.id, {})).toThrow(/screenshot evidence/)
    const state = orch.completeStep(plan.id, desktop.id, { evidencePath: 'computer/screen-1.png' })
    expect(state.status).toBe('done')
    expect(state.evidencePath).toBe('computer/screen-1.png')
  })

  it('failed steps retry under the primary by default and block honestly when asked', () => {
    const orch = new CoworkOrchestrator(fixedNow)
    const plan = orch.createPlan('Write a poem about the sea')
    const first = plan.steps[0] as NonNullable<ReturnType<typeof planCowork>[number]>
    orch.claimStep(plan.id, first.id, { assignee: 'scout' })
    const failed = orch.failStep(plan.id, first.id, { reason: 'unclear brief' })
    expect(failed.status).toBe('pending')
    expect(orch.readySteps(plan.id).map((s) => s.id)).toContain(first.id)

    orch.claimStep(plan.id, first.id, { assignee: 'primary' })
    const blocked = orch.failStep(plan.id, first.id, { reason: 'still unclear', fallback: 'block' })
    expect(blocked.status).toBe('blocked')
    expect(blocked.attempts).toBe(2)
    const status = orch.status(plan.id)
    expect(status.status).toBe('blocked')
    expect(orch.readySteps(plan.id)).toEqual([])
  })

  it('verify step needs a verification result when the plan carries an outcome id', () => {
    const orch = new CoworkOrchestrator(fixedNow)
    const plan = orch.createPlan('Write a poem about the sea', { outcomeId: 'goal-1' })
    expect(plan.outcomeId).toBe('goal-1')
    completeByTitle(orch, plan.id, 'Understand the goal')
    completeByTitle(orch, plan.id, 'Do the work')
    const verify = plan.steps.find((s) => s.title === 'Verify the result') as NonNullable<
      ReturnType<typeof planCowork>[number]
    >
    orch.claimStep(plan.id, verify.id, { assignee: 'reviewer-1' })
    expect(() => orch.completeStep(plan.id, verify.id, {})).toThrow(/verification/)
    expect(() =>
      orch.completeStep(plan.id, verify.id, { outcomeId: 'goal-other', verificationId: 'ver-1' })
    ).toThrow(/outcome/)
    const done = orch.completeStep(plan.id, verify.id, { verificationId: 'ver-1' })
    expect(done.status).toBe('done')
    expect(done.verificationId).toBe('ver-1')
    expect(done.outcomeId).toBe('goal-1')
  })

  it('non-verify steps are not gated by verification, and plans without an outcome stay ungated', () => {
    const orch = new CoworkOrchestrator(fixedNow)
    const gated = orch.createPlan('Write a poem', { outcomeId: 'goal-2' })
    completeByTitle(orch, gated.id, 'Understand the goal')
    const done = completeStepRaw(orch, gated.id, 'Do the work')
    expect(done.status).toBe('done')

    const plain = new CoworkOrchestrator(fixedNow)
    const p2 = plain.createPlan('Write a poem about the sea')
    completeByTitle(plain, p2.id, 'Understand the goal')
    completeByTitle(plain, p2.id, 'Do the work')
    completeByTitle(plain, p2.id, 'Verify the result')
    expect(plain.status(p2.id).steps.find((s) => s.stepId)?.status).toBeTruthy()
  })

  it('rejects unknown plans and steps', () => {
    const orch = new CoworkOrchestrator(fixedNow)
    expect(() => orch.status('nope')).toThrow(CoworkOrchestratorError)
    const plan = orch.createPlan('Write a poem')
    expect(() => orch.claimStep(plan.id, 'step-99', { assignee: 'scout' })).toThrow(/no step/)
  })
})
