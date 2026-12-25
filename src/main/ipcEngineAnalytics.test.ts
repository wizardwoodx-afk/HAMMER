/**
 * Contract for the read-only Work engine analytics doors.
 *
 * A renderer-visible capability is only real when the channel name, the request
 * schema, the preload bridge, the main handler and the response shape agree.
 * This file pins all five, plus the promise that no view carries raw document
 * content, host paths or payloads back across the boundary.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { IPC } from '@shared/ipc'
import { CoworkAnalyticsResponseSchemas, Schemas, validateIpc } from './ipcValidate'
import { coworkAnalytics } from './coworkEngine/analytics'

const CHANNELS = {
  engineKnowledgeSearch: 'engine:knowledge:search',
  engineEvaluationRuns: 'engine:evaluation:runs',
  engineOpsReport: 'engine:ops:report',
  engineWorkflowList: 'engine:workflow:list',
  engineReliabilityHealth: 'engine:reliability:health',
  engineMissionProgress: 'engine:mission:progress'
} as const

const mainIpc = readFileSync(join(process.cwd(), 'src/main/ipc.ts'), 'utf8')
const preload = readFileSync(join(process.cwd(), 'src/preload/index.ts'), 'utf8')
const sharedTypes = readFileSync(join(process.cwd(), 'src/shared/types.ts'), 'utf8')

describe('engine analytics channel names', () => {
  it('declares each channel with the exact shipped string', () => {
    for (const [name, value] of Object.entries(CHANNELS)) {
      expect(IPC[name as keyof typeof IPC], `${name} is declared`).toBe(value)
    }
  })

  it('wires each channel through preload, main and the public API type', () => {
    for (const name of Object.keys(CHANNELS)) {
      expect(preload, `${name} is invoked by preload`).toContain(`ipcRenderer.invoke(IPC.${name}, input)`)
      expect(mainIpc, `${name} has a validated main handler`).toMatch(
        new RegExp(`handleValidated\\(IPC\\.${name}, Schemas\\.${name},`)
      )
      expect(sharedTypes, `${name} is on SelfImpulseApi`).toContain(`${name}: (`)
    }
  })
})

describe('engine analytics request schemas', () => {
  it('bounds workspace id and query and rejects injected shapes', () => {
    const valid = validateIpc(
      Schemas.engineKnowledgeSearch,
      { workspaceId: 'workspace-1', query: ' deployment runbook ', limit: 5, mode: 'hybrid' },
      'engineKnowledgeSearch'
    )
    expect(valid).toEqual({
      workspaceId: 'workspace-1',
      query: 'deployment runbook',
      limit: 5,
      mode: 'hybrid'
    })

    for (const bad of [
      { workspaceId: '../etc/passwd', query: 'x' },
      { workspaceId: '', query: 'x' },
      { workspaceId: 'w', query: '' },
      { workspaceId: 'w', query: 'x'.repeat(501) },
      { workspaceId: 'w', query: 'x', limit: 51 },
      { workspaceId: 'w', query: 'x', limit: 1.5 },
      { workspaceId: 'w', query: 'x', mode: 'execute' },
      { workspaceId: 'w', query: 'x', extra: true }
    ]) {
      expect(() => validateIpc(Schemas.engineKnowledgeSearch, bad, 'engineKnowledgeSearch')).toThrow(
        /Invalid engineKnowledgeSearch input/
      )
    }
    // A bare string is never accepted where the object envelope is required.
    expect(() => validateIpc(Schemas.engineKnowledgeSearch, 'query', 'engineKnowledgeSearch')).toThrow()
  })

  it('bounds mission id and rejects path-like values', () => {
    expect(
      validateIpc(Schemas.engineMissionProgress, { missionId: 'mission_abc-123' }, 'engineMissionProgress')
    ).toEqual({ missionId: 'mission_abc-123' })
    for (const missionId of ['', '../../secret', 'a'.repeat(101)]) {
      expect(() =>
        validateIpc(Schemas.engineMissionProgress, { missionId }, 'engineMissionProgress')
      ).toThrow(/Invalid engineMissionProgress input/)
    }
  })

  it('caps list limits and keeps the ops report genuinely argument-free', () => {
    for (const schema of [
      Schemas.engineEvaluationRuns,
      Schemas.engineWorkflowList,
      Schemas.engineReliabilityHealth
    ]) {
      expect(validateIpc(schema, { limit: 50 }, 'limit')).toEqual({ limit: 50 })
      expect(() => validateIpc(schema, { limit: 51 }, 'limit')).toThrow()
      expect(() => validateIpc(schema, { limit: 0 }, 'limit')).toThrow()
    }
    expect(validateIpc(Schemas.engineOpsReport, {}, 'engineOpsReport')).toEqual({})
    expect(() => validateIpc(Schemas.engineOpsReport, { anything: true }, 'engineOpsReport')).toThrow()
  })
})

describe('engine analytics response shapes', () => {
  it('accepts real responses from the service and rejects shape drift', async () => {
    const knowledge = await coworkAnalytics.knowledgeSearch({ workspaceId: 'w', query: 'anything' })
    expect(CoworkAnalyticsResponseSchemas.engineKnowledgeSearch.safeParse(knowledge).success).toBe(true)

    const evaluation = await coworkAnalytics.evaluationRuns({ limit: 5 })
    expect(CoworkAnalyticsResponseSchemas.engineEvaluationRuns.safeParse(evaluation).success).toBe(true)

    const ops = await coworkAnalytics.opsReport()
    expect(CoworkAnalyticsResponseSchemas.engineOpsReport.safeParse(ops).success).toBe(true)

    const workflows = await coworkAnalytics.workflowList({ limit: 5 })
    expect(CoworkAnalyticsResponseSchemas.engineWorkflowList.safeParse(workflows).success).toBe(true)

    const reliability = await coworkAnalytics.reliabilityHealth({ limit: 5 })
    expect(CoworkAnalyticsResponseSchemas.engineReliabilityHealth.safeParse(reliability).success).toBe(
      true
    )

    const mission = await coworkAnalytics.missionProgress({ missionId: 'mission_unknown' })
    expect(CoworkAnalyticsResponseSchemas.engineMissionProgress.safeParse(mission).success).toBe(true)

    // A leaked chunk body or an extra field cannot pass the pinned shape.
    expect(
      CoworkAnalyticsResponseSchemas.engineKnowledgeSearch.safeParse({
        ok: true,
        value: [
          {
            chunkId: 'c',
            documentId: 'd',
            documentTitle: 't',
            seq: 0,
            score: 1,
            lexicalScore: 1,
            vectorScore: 0,
            matchedTerms: [],
            content: 'secret body'
          }
        ]
      }).success
    ).toBe(false)
    expect(
      CoworkAnalyticsResponseSchemas.engineOpsReport.safeParse({ ...ops, pid: 4242 }).success
    ).toBe(false)
  })

  it('reports honest errors for unbound or missing data instead of inventing it', async () => {
    // Knowledge has no bound repository in main: the module's explicit error
    // travels to the renderer unchanged, not a fabricated hit list.
    const knowledge = await coworkAnalytics.knowledgeSearch({ workspaceId: 'w', query: 'anything' })
    expect(knowledge.ok).toBe(false)

    // The mission store is empty; a progress request is a genuine NOT_FOUND.
    const mission = await coworkAnalytics.missionProgress({ missionId: 'mission_unknown' })
    expect(mission.ok).toBe(false)

    // The in-memory ports yield real empty collections, not made-up rows.
    const workflows = await coworkAnalytics.workflowList({})
    expect(workflows).toEqual({ ok: true, value: { definitions: [], runs: [] } })
    const evaluation = await coworkAnalytics.evaluationRuns({})
    expect(evaluation).toEqual({ ok: true, value: [] })
  })

  it('keeps host identity and payload detail out of every view', async () => {
    const ops = await coworkAnalytics.opsReport()
    const serialized = JSON.stringify(ops)
    for (const leak of ['pid', 'dbFile', 'nodeVersion', 'payloadJson', 'secret']) {
      expect(serialized, `${leak} must not cross IPC`).not.toContain(leak)
    }
    const reliability = await coworkAnalytics.reliabilityHealth({})
    expect(JSON.stringify(reliability)).not.toContain('errorText')
    const mission = await coworkAnalytics.missionProgress({ missionId: 'mission_unknown' })
    expect(JSON.stringify(mission)).not.toContain('blockingReasons')
  })
})
