/**
 * Memory engine contract: Retain routes and types facts into the right
 * banks, Recall fuses strategies under a token budget inside one vault,
 * consolidation grounds observations in evidence with proof counts,
 * Reflect answers hierarchically with citations, and forgetting actually
 * forgets. Store is tmp-dir backed; no profile is touched.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MemoryEngine } from './engine'
import { MemoryEngineStore } from './store'
import { extractCandidates } from './extractor'

function makeEngine(): { engine: MemoryEngine; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'si-memory-engine-'))
  const engine = new MemoryEngine(new MemoryEngineStore(() => dir))
  engine.setVaultResolver(() => 'personal')
  return { engine, dir }
}

describe('extractor routing', () => {
  it('routes preferences to personal/opinion and decisions to workspace/world', () => {
    const prefs = extractCandidates('I prefer concise answers and always use TypeScript', { sourceKind: 'user-message' })
    expect(prefs[0]?.bank).toBe('personal')
    expect(prefs[0]?.type).toBe('opinion')

    const decision = extractCandidates('We decided to ship the redesign on Friday', { sourceKind: 'user-message' })
    expect(decision[0]?.bank).toBe('workspace')
    expect(decision[0]?.type).toBe('world')

    const rule = extractCandidates('Rule: never deploy on Fridays', { sourceKind: 'user-message' })
    expect(rule[0]?.bank).toBe('organizational')
  })
})

describe('retain + recall', () => {
  it('retains typed facts and recalls the relevant one first', async () => {
    const { engine } = makeEngine()
    await engine.retainFromText('I prefer dark themes and concise answers', 'user-message')
    await engine.retainFromText('We decided to use SQLite for the redesign store', 'user-message')

    const hits = await engine.recall('concise answers preference')
    expect(hits.length).toBeGreaterThan(0)
    expect(hits[0]!.text).toMatch(/concise/i)

    const snap = await engine.snapshot()
    const personal = snap.banks.find((b) => b.bank === 'personal')!
    expect(personal.facts).toBeGreaterThanOrEqual(1)
  })

  it('respects the token budget', async () => {
    const { engine } = makeEngine()
    for (let i = 0; i < 12; i++) {
      await engine.retain([
        {
          bank: 'workspace', type: 'world',
          text: `Deployment note number ${i} about the zephyr rollout step ${i}`,
          quote: `note ${i}`, sourceKind: 'manual'
        }
      ])
    }
    const hits = await engine.recall('zephyr rollout', { tokenBudget: 40 })
    const spent = hits.reduce((sum, h) => sum + Math.ceil(h.text.length / 4), 0)
    expect(hits.length).toBeGreaterThan(0)
    expect(spent).toBeLessThanOrEqual(40 + Math.ceil(hits[0]!.text.length / 4))
  })

  it('never crosses vaults', async () => {
    const { engine } = makeEngine()
    await engine.retain(
      [{ bank: 'personal', type: 'world', text: 'The vault lobster code is 4417', quote: 'code', sourceKind: 'manual' }],
      'work'
    )
    const personalHits = await engine.recall('lobster code', { vault: 'personal' })
    expect(personalHits).toEqual([])
    const workHits = await engine.recall('lobster code', { vault: 'work' })
    expect(workHits.length).toBeGreaterThan(0)
  })

  it('detailed retain distinguishes duplicate from unextractable', async () => {
    const { engine } = makeEngine()
    const first = await engine.retainFromTextDetailed('I prefer concise answers', 'manual', undefined, 'personal')
    expect(first.candidates.length).toBe(1)
    expect(first.added).toHaveLength(1)
    const again = await engine.retainFromTextDetailed('I prefer concise answers', 'manual', undefined, 'personal')
    expect(again.candidates.length).toBe(1)
    expect(again.added).toHaveLength(0)
    const plain = await engine.retainFromTextDetailed('The kayak paddles softly at dawn', 'manual', undefined, 'personal')
    expect(plain.candidates).toHaveLength(0)
    expect(plain.added).toHaveLength(0)
  })

  it('deduplicates identical facts', async () => {
    const { engine } = makeEngine()
    const fact = { bank: 'personal' as const, type: 'world' as const, text: 'The office is in Berlin', quote: 'office Berlin', sourceKind: 'manual' as const }
    const first = await engine.retain([fact])
    const second = await engine.retain([fact])
    expect(first.added).toHaveLength(1)
    expect(second.added).toHaveLength(0)
    expect(second.duplicates).toBe(1)
  })
})

describe('consolidation + reflect', () => {
  it('consolidates related facts into an evidence-grounded observation', async () => {
    const { engine } = makeEngine()
    await engine.retainFromText('I prefer concise answers', 'user-message')
    await engine.retainFromText('I prefer concise code reviews', 'user-message')
    await engine.retainFromText('Please always be concise in summaries', 'user-message')

    const snap = await engine.snapshot()
    const personalObs = snap.observations.filter((o) => o.bank === 'personal')
    expect(personalObs.length).toBeGreaterThanOrEqual(1)
    expect(personalObs[0]!.proofCount).toBeGreaterThanOrEqual(2)
    expect(personalObs[0]!.evidenceIds.length).toBe(personalObs[0]!.proofCount)
  })

  it('reflect answers with citations from the best available layer', async () => {
    const { engine } = makeEngine()
    await engine.retainFromText('We decided to use SQLite for the redesign store', 'user-message')
    const result = await engine.reflect('What did we decide about storage?')
    expect(result.citations.length).toBeGreaterThan(0)
    expect(result.answer).toMatch(/SQLite/i)
    expect(result.layer).not.toBe('none')
  })

  it('mental models go stale when their bank changes', async () => {
    const { engine } = makeEngine()
    await engine.retainFromText('I prefer dark themes', 'user-message')
    const model = await engine.buildMentalModel('personal')
    expect(model.answer).toMatch(/dark themes/i)
    expect(model.bankVersion).toBeGreaterThan(0)

    const state = await engine.stateFor()
    expect(engine.mentalModelStale(model, state)).toBe(false)

    await engine.retainFromText('I prefer light themes for reading', 'user-message')
    const after = await engine.stateFor()
    expect(engine.mentalModelStale(model, after)).toBe(true)

    const fresh = await engine.buildMentalModel('personal')
    expect(fresh.id).toBe(model.id)
    expect(engine.mentalModelStale(fresh, await engine.stateFor())).toBe(false)
  })
})

describe('forgetting', () => {
  it('forget deletes a fact permanently', async () => {
    const { engine } = makeEngine()
    const { added } = await engine.retain([
      { bank: 'personal', type: 'world', text: 'The emergency contact is Priya', quote: 'Priya', sourceKind: 'manual' }
    ])
    const id = added[0]!.id
    expect(await engine.forget(id)).toBe(true)
    expect(await engine.forget(id)).toBe(false)
    expect(await engine.recall('emergency contact Priya')).toEqual([])
  })

  it('wipe clears exactly one bank', async () => {
    const { engine } = makeEngine()
    await engine.retainFromText('I prefer dark themes', 'user-message')
    await engine.retainFromText('We decided to use SQLite', 'user-message')
    const wiped = await engine.wipe('personal')
    expect(wiped.facts).toBeGreaterThanOrEqual(1)
    const snap = await engine.snapshot()
    expect(snap.banks.find((b) => b.bank === 'personal')!.facts).toBe(0)
    expect(snap.banks.find((b) => b.bank === 'workspace')!.facts).toBeGreaterThanOrEqual(1)
  })

  it('a restated name supersedes the stale name fact', async () => {
    const { engine } = makeEngine()
    await engine.retainFromText('my name is Harshen', 'user-message')
    await engine.retainFromText('store my name as Alex', 'user-message')
    const snap = await engine.snapshot()
    const names = snap.recentFacts.filter((f) => /name is/i.test(f.text))
    expect(names).toHaveLength(1)
    expect(names[0]!.text).toMatch(/alex/i)
    expect(snap.improvements.some((e) => e.kind === 'corrected')).toBe(true)
  })

  it('correction supersedes the stale fact and journals it', async () => {
    const { engine } = makeEngine()
    await engine.retainFromText('I prefer concise answers', 'user-message')
    const corrected = await engine.correctFromUserText('No, actually I prefer detailed explanations with examples')
    expect(corrected).toBe(true)
    const hits = await engine.recall('concise answers')
    expect(hits.some((h) => /concise answers/.test(h.text) && h.bank === 'personal')).toBe(false)
    const detailed = await engine.recall('detailed explanations')
    expect(detailed.length).toBeGreaterThan(0)
    const snap = await engine.snapshot()
    expect(snap.improvements.some((e) => e.kind === 'corrected')).toBe(true)
  })

  it('reinforcement raises opinion confidence after successful use', async () => {
    const { engine } = makeEngine()
    const { added } = await engine.retain([
      { bank: 'personal', type: 'opinion', text: 'The user prefers TypeScript', quote: 'prefer TypeScript', sourceKind: 'manual', confidence: 0.8 }
    ])
    const id = added[0]!.id
    const before = (await engine.stateFor()).facts.find((f) => f.id === id)!
    const beforeConf = before.confidence
    const beforeAccess = before.accessCount
    expect(beforeConf).toBe(0.8)
    await engine.reinforce([id], 'task completed')
    const after = (await engine.stateFor()).facts.find((f) => f.id === id)!
    expect(after.confidence).toBeGreaterThan(beforeConf!)
    expect(after.accessCount).toBeGreaterThan(beforeAccess)
  })

  it('promotes repeated evidence into a learned directive', async () => {
    const { engine } = makeEngine()
    await engine.retainFromText('I prefer concise answers', 'user-message')
    await engine.retainFromText('I prefer concise code reviews', 'user-message')
    await engine.retainFromText('Please always be concise in summaries', 'user-message')
    const snap = await engine.snapshot()
    expect(snap.directives.length).toBeGreaterThanOrEqual(1)
    expect(snap.improvements.some((e) => e.kind === 'directive-promoted')).toBe(true)
    const block = await engine.directivesPromptBlock()
    expect(block).toMatch(/Learned directives/)
  })

  it('auto-refreshes stale mental models after new retention', async () => {
    const { engine } = makeEngine()
    await engine.retainFromText('I prefer dark themes', 'user-message')
    const model = await engine.buildMentalModel('personal')
    await engine.retainFromFinishedTask(
      { id: 'task-9', title: 'Theme tweak', status: 'done' },
      { userText: 'I prefer light themes for reading at night' }
    )
    const state = await engine.stateFor()
    // retainFromFinishedTask refreshes stale models itself.
    expect(engine.mentalModelStale(model, state)).toBe(false)
    const refreshedCount = await engine.refreshStaleMentalModels()
    expect(refreshedCount).toBe(0)
    const snap = await engine.snapshot()
    expect(snap.improvements.some((e) => e.kind === 'model-refreshed')).toBe(true)
  })

  it('finished-task retain keeps explicit facts, not a generic outcome summary', async () => {
    const { engine } = makeEngine()
    const added = await engine.retainFromFinishedTask(
      { id: 'task-1', title: 'Fix parser bug', status: 'done' },
      { userText: 'Please always add regression tests', assistantText: 'The fix was to guard the null branch in the parser' }
    )
    // Explicit preference from the user is retained...
    expect(added.some((f) => f.bank === 'personal' && /regression tests/i.test(f.text))).toBe(true)
    // ...and the explicitly marked lesson lands in the agent bank...
    expect(added.some((f) => f.bank === 'agent' && f.type === 'experience' && /guard the null branch/i.test(f.text))).toBe(true)
    // ...but no generic "Task … completed — …" summary fact is generated.
    expect(added.some((f) => /Task ".+" completed/.test(f.text))).toBe(false)
    const hits = await engine.recall('parser null branch guard', { banks: ['agent'] })
    expect(hits.length).toBeGreaterThan(0)
  })

  it('a generic finished task with no explicit statements retains nothing', async () => {
    const { engine } = makeEngine()
    const added = await engine.retainFromFinishedTask(
      { id: 'task-2', title: 'Answer a question', status: 'done' },
      { userText: 'What is the capital of France?', assistantText: 'The capital of France is Paris.' }
    )
    expect(added).toEqual([])
    const snap = await engine.snapshot()
    expect(snap.recentFacts).toEqual([])
  })

  it('the outcome summary is retained only behind the explicit opt-in', async () => {
    const { engine } = makeEngine()
    const added = await engine.retainFromFinishedTask(
      { id: 'task-3', title: 'Fix parser bug', status: 'done' },
      { assistantText: 'The fix was to guard the null branch in the parser' },
      undefined,
      [],
      { includeTaskOutcome: true }
    )
    expect(added.some((f) => f.bank === 'agent' && f.type === 'experience' && /Task "Fix parser bug" completed/.test(f.text))).toBe(true)
  })
})

describe('memory behavior gates', () => {
  it('autoGenerate=false makes finish-seam and user-text extraction no-ops, manual still works', async () => {
    const { engine } = makeEngine()
    await engine.retainFromText('I prefer concise answers', 'user-message')
    engine.setBehaviorResolver(() => ({ autoGenerate: false }))

    const fromTask = await engine.retainFromFinishedTask(
      { id: 'task-4', title: 'Theme tweak', status: 'done' },
      { userText: 'I prefer light themes for reading at night' }
    )
    expect(fromTask).toEqual([])

    const fromText = await engine.retainFromText('I prefer dark themes', 'user-message')
    expect(fromText).toEqual([])

    // Correction is gated before any deletion: the stale fact survives.
    const corrected = await engine.correctFromUserText('No, actually I prefer detailed explanations with examples')
    expect(corrected).toBe(false)
    const hits = await engine.recall('concise answers')
    expect(hits.some((h) => /concise answers/.test(h.text))).toBe(true)

    // Manual retains are exempt from the autoGenerate toggle.
    const manual = await engine.retainFromTextDetailed('I prefer manual notes stick', 'manual', undefined, 'personal')
    expect(manual.added).toHaveLength(1)
    const manualFact = await engine.addManualFact({ text: 'The user keeps manual facts visibly' })
    expect(manualFact?.text).toMatch(/manual facts visibly/)
  })

  it('global=false neither retains nor recalls personal-vault facts', async () => {
    const { engine } = makeEngine()
    engine.setBehaviorResolver(() => ({ global: false }))

    const { added } = await engine.retain([
      { bank: 'personal', type: 'world', text: 'The office is in Berlin', quote: 'office Berlin', sourceKind: 'manual' }
    ])
    expect(added).toEqual([])
    expect(await engine.recall('office Berlin', { vault: 'personal' })).toEqual([])

    // The work vault is a different vault and still works.
    const work = await engine.retain(
      [{ bank: 'personal', type: 'world', text: 'The office is in Berlin', quote: 'office Berlin', sourceKind: 'manual' }],
      'work'
    )
    expect(work.added).toHaveLength(1)
    expect((await engine.recall('office Berlin', { vault: 'work' })).length).toBeGreaterThan(0)
    expect(await engine.addManualFact({ text: 'A personal vault manual fact' })).toBeNull()
  })

  it('project=false neither retains nor recalls workspace-bank facts', async () => {
    const { engine } = makeEngine()
    await engine.retainFromText('We decided to use SQLite for the redesign store', 'user-message')
    await engine.retainFromText('I prefer dark themes', 'user-message')
    engine.setBehaviorResolver(() => ({ project: false }))

    const decision = await engine.retainFromTextDetailed('We decided to use Postgres instead', 'user-message', undefined, 'workspace')
    expect(decision.added).toEqual([])

    const hits = await engine.recall('SQLite redesign store')
    expect(hits.every((h) => h.bank !== 'workspace')).toBe(true)
    expect(hits.some((h) => /SQLite/.test(h.text))).toBe(false)
    const personal = await engine.recall('dark themes')
    expect(personal.some((h) => h.bank === 'personal')).toBe(true)
  })
})

describe('editable facts', () => {
  it('addManualFact adds idempotently; updateFact edits text and re-derives directives', async () => {
    const { engine } = makeEngine()
    const fact = await engine.addManualFact({ bank: 'personal', type: 'opinion', text: 'The user prefers concise answers' })
    expect(fact?.text).toMatch(/concise answers/)
    const again = await engine.addManualFact({ bank: 'personal', type: 'opinion', text: 'The user prefers concise answers' })
    expect(again?.id).toBe(fact!.id)

    let snap = await engine.snapshot()
    expect(snap.directives.some((d) => /concise answers/.test(d.text))).toBe(true)
    const before = fact!.updatedAt

    const edited = await engine.updateFact(fact!.id, 'The user prefers detailed answers with examples')
    expect(edited?.text).toMatch(/detailed answers/)
    expect(edited!.updatedAt >= before).toBe(true)

    snap = await engine.snapshot()
    expect(snap.recentFacts.some((f) => /detailed answers/.test(f.text))).toBe(true)
    expect(snap.directives.some((d) => /detailed answers/.test(d.text))).toBe(true)
    expect(snap.directives.some((d) => /concise answers/.test(d.text))).toBe(false)

    expect(await engine.updateFact('mem_does_not_exist', 'Some edited text that is long enough')).toBeNull()
    expect(await engine.updateFact(fact!.id, 'abc')).toBeNull()
    expect(await engine.addManualFact({ text: 'bad' })).toBeNull()
  })

  it('edited facts are what recall returns afterwards', async () => {
    const { engine } = makeEngine()
    const fact = await engine.addManualFact({ bank: 'workspace', text: 'The zephyr rollout uses blue flags' })
    await engine.updateFact(fact!.id, 'The zephyr rollout uses green flags')
    const hits = await engine.recall('zephyr rollout green flags')
    expect(hits[0]?.text).toMatch(/green flags/)
  })
})

describe('fact revision history', () => {
  it('records the prior text on every edit, oldest first, and surfaces it in the snapshot', async () => {
    const { engine } = makeEngine()
    const fact = await engine.addManualFact({ bank: 'personal', text: 'The user prefers concise answers' })
    await engine.updateFact(fact!.id, 'The user prefers detailed answers')
    await engine.updateFact(fact!.id, 'The user prefers answers with examples')

    const history = await engine.factHistory(fact!.id)
    expect(history.map((r) => r.previousText)).toEqual([
      'The user prefers concise answers',
      'The user prefers detailed answers'
    ])
    expect(history.map((r) => r.reason)).toEqual(['edited', 'edited'])
    expect(history[0]!.factId).toBe(fact!.id)
    expect(history[0]!.bank).toBe('personal')

    const snap = await engine.snapshot()
    expect(snap.factRevisions?.some((r) => r.previousText === 'The user prefers concise answers')).toBe(true)
    // History is audit-only: recall never returns superseded wording.
    const hits = await engine.recall('concise answers preference')
    expect(hits.some((h) => /prefers concise answers/.test(h.text))).toBe(false)
  })

  it('correction supersession records a corrected revision for the retired fact', async () => {
    const { engine } = makeEngine()
    const { added } = await engine.retain([
      { bank: 'personal', type: 'opinion', text: 'The user prefers concise answers', quote: 'prefer concise', sourceKind: 'manual', confidence: 0.85 }
    ])
    const id = added[0]!.id
    expect(await engine.correctFromUserText('No, actually I prefer detailed explanations with examples')).toBe(true)

    const history = await engine.factHistory(id)
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({ reason: 'corrected', previousText: 'The user prefers concise answers' })
  })

  it('forgetting a fact purges its history; wiping a bank purges that bank only', async () => {
    const { engine } = makeEngine()
    const personal = await engine.addManualFact({ bank: 'personal', text: 'The user likes quiet mornings' })
    const workspace = await engine.addManualFact({ bank: 'workspace', text: 'The zephyr rollout starts Monday' })
    await engine.updateFact(personal!.id, 'The user likes loud mornings')
    await engine.updateFact(workspace!.id, 'The zephyr rollout starts Tuesday')
    expect(await engine.factHistory(personal!.id)).toHaveLength(1)

    await engine.wipe('workspace')
    expect(await engine.factHistory(workspace!.id)).toEqual([])
    expect(await engine.factHistory(personal!.id)).toHaveLength(1)

    expect(await engine.forget(personal!.id)).toBe(true)
    expect(await engine.factHistory(personal!.id)).toEqual([])
  })

  it('revision history survives a store reopen', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'si-memory-history-'))
    const first = new MemoryEngine(new MemoryEngineStore(() => dir))
    first.setVaultResolver(() => 'personal')
    const fact = await first.addManualFact({ bank: 'personal', text: 'The office is in Berlin' })
    await first.updateFact(fact!.id, 'The office is in Munich')

    const second = new MemoryEngine(new MemoryEngineStore(() => dir))
    second.setVaultResolver(() => 'personal')
    const history = await second.factHistory(fact!.id)
    expect(history.map((r) => r.previousText)).toEqual(['The office is in Berlin'])
  })
})
