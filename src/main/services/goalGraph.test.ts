/**
 * Goal Graph & Task Leases contract: goals/projects hierarchy, task
 * ancestry resolution (project goal, direct-goal override, cycle-safe
 * parent walk), and single-holder checkout leases (contention, same-holder
 * renew keeping the epoch, expiry takeover at epoch + 1, release) — plus a
 * persistence round-trip across instances on the same root. Tmp-dir backed;
 * no profile touched. The clock is injected so expiry needs no real waiting.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { GoalGraph, GoalGraphError, LeaseHeldError } from './goalGraph'

const START_MS = 1_700_000_000_000

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

function makeGraph(startMs = START_MS): {
  graph: GoalGraph
  dir: string
  file: string
  now: () => number
  advance: (ms: number) => void
} {
  const dir = mkdtempSync(join(tmpdir(), 'si-goal-graph-'))
  let current = startMs
  const now = (): number => current
  return {
    graph: new GoalGraph({ rootDir: dir, now }),
    dir,
    file: join(dir, 'goals.json'),
    now,
    advance: (ms: number) => {
      current += ms
    }
  }
}

describe('ancestry', () => {
  it('resolves task -> project -> goal -> parent goal', async () => {
    const { graph } = makeGraph()
    const parent = await graph.createGoal({ title: 'Parent goal' })
    const goal = await graph.createGoal({ title: 'Child goal', parentGoalId: parent.id })
    const project = await graph.createProject({ title: 'Project', goalId: goal.id })
    await graph.linkTask({ taskId: 'task-1', projectId: project.id, parentTaskId: 'task-0' })

    const ancestry = await graph.goalAncestry('task-1')
    expect(ancestry.project?.id).toBe(project.id)
    expect(ancestry.goal?.id).toBe(goal.id)
    expect(ancestry.chain.map((entry) => entry.id)).toEqual([goal.id, parent.id])
    expect(ancestry.parentTaskId).toBe('task-0')
  })

  it('lets a directly linked task goal override the project goal', async () => {
    const { graph } = makeGraph()
    const projectGoal = await graph.createGoal({ title: 'Project goal' })
    const directGoal = await graph.createGoal({ title: 'Direct goal' })
    const project = await graph.createProject({ title: 'Project', goalId: projectGoal.id })
    await graph.linkTask({ taskId: 'task-1', projectId: project.id, goalId: directGoal.id })

    const ancestry = await graph.goalAncestry('task-1')
    expect(ancestry.project?.id).toBe(project.id)
    expect(ancestry.goal?.id).toBe(directGoal.id)
    expect(ancestry.chain.map((entry) => entry.id)).toEqual([directGoal.id])
  })

  it('terminates on a parent-goal cycle instead of looping', async () => {
    const { graph, dir, now } = makeGraph()
    // Forge an a -> b -> a cycle directly in the persisted file shape.
    writeFileSync(
      join(dir, 'goals.json'),
      JSON.stringify({
        goals: [
          {
            id: 'goal_a',
            title: 'A',
            parentGoalId: 'goal_b',
            status: 'active',
            createdAt: iso(START_MS),
            updatedAt: iso(START_MS)
          },
          {
            id: 'goal_b',
            title: 'B',
            parentGoalId: 'goal_a',
            status: 'active',
            createdAt: iso(START_MS),
            updatedAt: iso(START_MS)
          }
        ],
        projects: [
          {
            id: 'proj_1',
            title: 'Project',
            goalId: 'goal_a',
            status: 'active',
            createdAt: iso(START_MS),
            updatedAt: iso(START_MS)
          }
        ],
        links: [{ taskId: 'task-1', projectId: 'proj_1' }],
        leases: []
      }),
      'utf8'
    )

    const reopened = new GoalGraph({ rootDir: dir, now })
    const ancestry = await reopened.goalAncestry('task-1')
    expect(ancestry.goal?.id).toBe('goal_a')
    expect(ancestry.chain.map((entry) => entry.id)).toEqual(['goal_a', 'goal_b'])
    void graph
  })

  it('returns an empty ancestry for an unlinked task', async () => {
    const { graph } = makeGraph()
    await expect(graph.goalAncestry('task-missing')).resolves.toEqual({
      goal: null,
      project: null,
      chain: []
    })
  })

  it('upserts task links by taskId, dropping fields the new link omits', async () => {
    const { graph } = makeGraph()
    const goalA = await graph.createGoal({ title: 'A' })
    const goalB = await graph.createGoal({ title: 'B' })
    await graph.linkTask({ taskId: 'task-1', goalId: goalA.id, parentTaskId: 'task-0' })
    await graph.linkTask({ taskId: 'task-1', goalId: goalB.id })

    const ancestry = await graph.goalAncestry('task-1')
    expect(ancestry.goal?.id).toBe(goalB.id)
    expect(ancestry.parentTaskId).toBeUndefined()
  })
})

describe('goals and projects', () => {
  it('updates goal status and project budget, and clears a cleared budget', async () => {
    const { graph } = makeGraph()
    const goal = await graph.createGoal({ title: 'Goal' })
    const project = await graph.createProject({
      title: 'Project',
      goalId: goal.id,
      lifetimeBudgetUsd: 100
    })
    expect(project.lifetimeBudgetUsd).toBe(100)

    const achieved = await graph.setGoalStatus(goal.id, 'achieved')
    expect(achieved.status).toBe('achieved')

    const budgeted = await graph.setProjectBudget(project.id, 250)
    expect(budgeted.lifetimeBudgetUsd).toBe(250)

    const cleared = await graph.setProjectBudget(project.id, undefined)
    expect(cleared.lifetimeBudgetUsd).toBeUndefined()
    expect(cleared).not.toHaveProperty('lifetimeBudgetUsd')
  })

  it('rejects empty titles, negative budgets, and unknown ids', async () => {
    const { graph } = makeGraph()
    await expect(graph.createGoal({ title: '  ' })).rejects.toBeInstanceOf(GoalGraphError)
    await expect(
      graph.createProject({ title: 'P', lifetimeBudgetUsd: -1 })
    ).rejects.toBeInstanceOf(GoalGraphError)
    await expect(graph.setGoalStatus('goal_missing', 'achieved')).rejects.toBeInstanceOf(
      GoalGraphError
    )
    await expect(graph.setProjectBudget('project_missing', 10)).rejects.toBeInstanceOf(
      GoalGraphError
    )
  })
})

describe('task leases', () => {
  it('refuses checkout contention with the holder and expiry on the error', async () => {
    const { graph } = makeGraph()
    const held = await graph.checkout('task-1', 'holder-1', 60_000)
    expect(held).toMatchObject({
      taskId: 'task-1',
      holderId: 'holder-1',
      epoch: 1,
      acquiredAt: iso(START_MS),
      expiresAt: iso(START_MS + 60_000),
      status: 'live'
    })

    let caught: unknown
    try {
      await graph.checkout('task-1', 'holder-2', 60_000)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(LeaseHeldError)
    expect(caught).toBeInstanceOf(GoalGraphError)
    expect((caught as LeaseHeldError).holderId).toBe('holder-1')
    expect((caught as LeaseHeldError).expiresAt).toBe(iso(START_MS + 60_000))

    // The refused checkout did not disturb the live lease.
    expect(await graph.lease('task-1')).toMatchObject({ holderId: 'holder-1', epoch: 1 })
  })

  it('keeps the epoch when the same holder checks out again or renews', async () => {
    const { graph, advance } = makeGraph()
    const first = await graph.checkout('task-1', 'holder-1', 10_000)

    advance(4_000)
    const renewedByCheckout = await graph.checkout('task-1', 'holder-1', 10_000)
    expect(renewedByCheckout.epoch).toBe(1)
    expect(renewedByCheckout.acquiredAt).toBe(first.acquiredAt)
    expect(renewedByCheckout.expiresAt).toBe(iso(START_MS + 4_000 + 10_000))

    advance(2_000)
    const renewed = await graph.renew('task-1', 'holder-1', 30_000)
    expect(renewed.epoch).toBe(1)
    expect(renewed.expiresAt).toBe(iso(START_MS + 6_000 + 30_000))
  })

  it('allows takeover at epoch + 1 after expiry (injected clock)', async () => {
    const { graph, advance } = makeGraph()
    await graph.checkout('task-1', 'holder-1', 5_000)

    advance(5_001)
    // Expired leases read as absent, and the stored record flips lazily.
    await expect(graph.lease('task-1')).resolves.toBeNull()

    const takeover = await graph.checkout('task-1', 'holder-2', 5_000)
    expect(takeover).toMatchObject({ holderId: 'holder-2', epoch: 2, status: 'live' })
    expect(takeover.acquiredAt).toBe(iso(START_MS + 5_001))
  })

  it('refuses renew by a non-holder and renew after expiry', async () => {
    const { graph, advance } = makeGraph()
    await graph.checkout('task-1', 'holder-1', 5_000)

    await expect(graph.renew('task-1', 'holder-2', 5_000)).rejects.toBeInstanceOf(LeaseHeldError)

    advance(6_000)
    await expect(graph.renew('task-1', 'holder-1', 5_000)).rejects.toBeInstanceOf(LeaseHeldError)
  })

  it('release frees the task for the next epoch and refuses non-holders', async () => {
    const { graph } = makeGraph()
    await graph.checkout('task-1', 'holder-1', 60_000)

    await expect(graph.release('task-1', 'holder-2')).rejects.toBeInstanceOf(LeaseHeldError)

    const released = await graph.release('task-1', 'holder-1')
    expect(released.status).toBe('released')
    await expect(graph.lease('task-1')).resolves.toBeNull()

    const next = await graph.checkout('task-1', 'holder-2', 60_000)
    expect(next).toMatchObject({ holderId: 'holder-2', epoch: 2, status: 'live' })
  })

  it('sweepExpired flips stale leases once and counts them', async () => {
    const { graph, advance } = makeGraph()
    await graph.checkout('task-1', 'holder-1', 5_000)
    await graph.checkout('task-2', 'holder-1', 60_000)

    advance(10_000)
    await expect(graph.sweepExpired()).resolves.toBe(1)
    await expect(graph.sweepExpired()).resolves.toBe(0)
    await expect(graph.lease('task-2')).resolves.toMatchObject({ status: 'live' })
  })
})

describe('persistence', () => {
  it('round-trips goals, projects, links, and leases across instances', async () => {
    const { graph, dir, file, now } = makeGraph()
    const goal = await graph.createGoal({ title: 'Goal' })
    const project = await graph.createProject({ title: 'Project', goalId: goal.id })
    await graph.linkTask({ taskId: 'task-1', projectId: project.id })
    await graph.checkout('task-1', 'holder-1', 60_000)

    const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
      goals: unknown[]
      projects: unknown[]
      links: unknown[]
      leases: unknown[]
    }
    expect(parsed.goals).toHaveLength(1)
    expect(parsed.projects).toHaveLength(1)
    expect(parsed.links).toHaveLength(1)
    expect(parsed.leases).toHaveLength(1)

    const reopened = new GoalGraph({ rootDir: dir, now })
    const ancestry = await reopened.goalAncestry('task-1')
    expect(ancestry.goal?.id).toBe(goal.id)
    expect(ancestry.project?.id).toBe(project.id)
    await expect(reopened.lease('task-1')).resolves.toMatchObject({
      holderId: 'holder-1',
      epoch: 1,
      status: 'live'
    })
  })
})

describe('outcome criteria on goals', () => {
  const criteria = [
    { id: 'file-out', description: 'Report file exists', kind: 'file-exists' as const, target: 'report.md' },
    { id: 'suite', description: 'Suite passes', kind: 'test' as const, target: 'npm test', expected: 'passed' },
    { id: 'look', description: 'Reviewer confirms tone', kind: 'manual' as const }
  ]

  it('stores criteria on createGoal and round-trips them across instances', async () => {
    const { graph, dir, now } = makeGraph()
    const goal = await graph.createGoal({ title: 'Goal', outcomeCriteria: criteria })
    expect(goal.outcomeCriteria).toEqual(criteria)
    const reopened = new GoalGraph({ rootDir: dir, now })
    expect((await reopened.getGoal(goal.id))?.outcomeCriteria).toEqual(criteria)
  })

  it('loads goals written before criteria existed (no field at all)', async () => {
    const { dir, now } = makeGraph()
    writeFileSync(
      join(dir, 'goals.json'),
      JSON.stringify({
        goals: [{ id: 'goal_old', title: 'Old', status: 'active', createdAt: iso(START_MS), updatedAt: iso(START_MS) }],
        projects: [],
        links: [],
        leases: []
      }),
      'utf8'
    )
    const reopened = new GoalGraph({ rootDir: dir, now })
    const loaded = await reopened.getGoal('goal_old')
    expect(loaded?.title).toBe('Old')
    expect(loaded?.outcomeCriteria).toBeUndefined()
  })

  it('setOutcomeCriteria replaces and clears criteria, and rejects unknown goals', async () => {
    const { graph } = makeGraph()
    const goal = await graph.createGoal({ title: 'Goal' })
    const set = await graph.setOutcomeCriteria(goal.id, criteria)
    expect(set.outcomeCriteria).toHaveLength(3)
    const cleared = await graph.setOutcomeCriteria(goal.id, [])
    expect(cleared.outcomeCriteria).toBeUndefined()
    await expect(graph.setOutcomeCriteria('goal_missing', criteria)).rejects.toBeInstanceOf(GoalGraphError)
  })

  it('returns copies: mutating a returned criterion does not mutate the store', async () => {
    const { graph } = makeGraph()
    const goal = await graph.createGoal({ title: 'Goal', outcomeCriteria: criteria })
    goal.outcomeCriteria![0]!.description = 'tampered'
    expect((await graph.getGoal(goal.id))?.outcomeCriteria?.[0]?.description).toBe('Report file exists')
  })

  it('rejects duplicate ids, unknown kinds, and kind targets that are missing', async () => {
    const { graph } = makeGraph()
    await expect(
      graph.createGoal({ title: 'G', outcomeCriteria: [criteria[0]!, criteria[0]!] })
    ).rejects.toThrow(/Duplicate/)
    await expect(
      graph.createGoal({
        title: 'G',
        outcomeCriteria: [{ id: 'x', description: 'x', kind: 'guess' as never }]
      })
    ).rejects.toThrow(/kind/)
    await expect(
      graph.createGoal({
        title: 'G',
        outcomeCriteria: [{ id: 'x', description: 'x', kind: 'file-exists' }]
      })
    ).rejects.toThrow(/target/)
    await expect(
      graph.createGoal({
        title: 'G',
        outcomeCriteria: [{ id: 'x', description: '  ', kind: 'manual' }]
      })
    ).rejects.toThrow(/description/)
  })

  it('refuses a persisted file whose criteria are malformed instead of dropping them', async () => {
    const { dir, file, now } = makeGraph()
    writeFileSync(
      file,
      JSON.stringify({
        goals: [
          {
            id: 'goal_bad',
            title: 'Bad',
            status: 'active',
            outcomeCriteria: [{ id: 'x', description: 'x', kind: 'nope' }],
            createdAt: iso(START_MS),
            updatedAt: iso(START_MS)
          }
        ],
        projects: [],
        links: [],
        leases: []
      }),
      'utf8'
    )
    const before = readFileSync(file, 'utf8')
    const reopened = new GoalGraph({ rootDir: dir, now })
    await expect(reopened.getGoal('goal_bad')).rejects.toThrow(GoalGraphError)
    expect(readFileSync(file, 'utf8')).toBe(before)
  })
})

describe('listGoals', () => {
  it('returns an empty list when no goals exist', async () => {
    const { graph } = makeGraph()
    await expect(graph.listGoals()).resolves.toEqual([])
  })

  it('lists goals chronologically by creation, across instances', async () => {
    const { graph, dir, now, advance } = makeGraph()
    const first = await graph.createGoal({ title: 'First' })
    advance(1_000)
    const second = await graph.createGoal({ title: 'Second' })
    advance(1_000)
    const third = await graph.createGoal({ title: 'Third' })

    const listed = await graph.listGoals()
    expect(listed.map((goal) => goal.id)).toEqual([first.id, second.id, third.id])
    expect(listed.map((goal) => goal.title)).toEqual(['First', 'Second', 'Third'])

    const reopened = new GoalGraph({ rootDir: dir, now })
    expect((await reopened.listGoals()).map((goal) => goal.id)).toEqual([
      first.id,
      second.id,
      third.id
    ])
  })

  it('keeps insertion order for goals created in the same instant', async () => {
    const { graph } = makeGraph()
    const a = await graph.createGoal({ title: 'A' })
    const b = await graph.createGoal({ title: 'B' })
    expect((await graph.listGoals()).map((goal) => goal.id)).toEqual([a.id, b.id])
  })

  it('returns copies: mutating a listed goal or its criteria does not mutate the store', async () => {
    const { graph } = makeGraph()
    const goal = await graph.createGoal({
      title: 'Goal',
      outcomeCriteria: [{ id: 'c1', description: 'Report file exists', kind: 'file-exists', target: 'report.md' }]
    })
    const listed = await graph.listGoals()
    listed[0]!.title = 'tampered'
    listed[0]!.outcomeCriteria![0]!.description = 'tampered'
    const stored = await graph.getGoal(goal.id)
    expect(stored?.title).toBe('Goal')
    expect(stored?.outcomeCriteria?.[0]?.description).toBe('Report file exists')
  })
})

describe('cross-instance leases', () => {
  it('honours a lease taken through another instance after this one has loaded', async () => {
    const { graph, dir, now } = makeGraph()
    const other = new GoalGraph({ rootDir: dir, now })
    // Force this instance to load an (empty) snapshot first.
    expect(await graph.lease('task-1')).toBeNull()
    await other.checkout('task-1', 'holder-other', 60_000)
    await expect(graph.checkout('task-1', 'holder-one', 60_000)).rejects.toThrow(LeaseHeldError)
    await expect(other.lease('task-1')).resolves.toMatchObject({ holderId: 'holder-other', epoch: 1 })
  })

  it('admits exactly one holder when two instances race a checkout', async () => {
    const { dir, now } = makeGraph()
    const a = new GoalGraph({ rootDir: dir, now })
    const b = new GoalGraph({ rootDir: dir, now })
    const results = await Promise.allSettled([
      a.checkout('task-race', 'holder-a', 60_000),
      b.checkout('task-race', 'holder-b', 60_000)
    ])
    const fulfilled = results.filter((r) => r.status === 'fulfilled')
    const rejected = results.filter((r) => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(LeaseHeldError)
  })

  it('refuses a store with a malformed lease entry instead of dropping it', async () => {
    const { dir, file, now } = makeGraph()
    writeFileSync(
      file,
      JSON.stringify({
        goals: [],
        projects: [],
        links: [],
        leases: [{ taskId: 'task-1', holderId: 'holder-1', epoch: 'one', status: 'weird' }]
      }),
      'utf8'
    )
    const before = readFileSync(file, 'utf8')
    const reopened = new GoalGraph({ rootDir: dir, now })
    await expect(reopened.lease('task-1')).rejects.toThrow(GoalGraphError)
    await expect(reopened.createGoal({ title: 'Nope' })).rejects.toThrow(GoalGraphError)
    expect(readFileSync(file, 'utf8')).toBe(before)
  })
})
