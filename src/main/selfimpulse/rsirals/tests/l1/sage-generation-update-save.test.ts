/**
 * Tests for SAGE Generation, Update and Save operations: offline + model
 * extraction, revision gating, save policy acceptance/rejection, evidence
 * ledger and quarantine.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillRegistry } from '../../src/l1/skill-library/registry.js';
import { MemorySkillStore } from '../../src/l1/skill-library/store.js';
import { SkillGenerator, offlineCandidates } from '../../src/l1/skill-library/generation.js';
import { SkillUpdater, stalenessScore } from '../../src/l1/skill-library/update.js';
import { SkillSaver, looksEpisodeSpecific, DEFAULT_SAVE_POLICY } from '../../src/l1/skill-library/save.js';
import { SkillSaveRejectedError } from '../../src/l1/errors.js';
import { SkillCandidateSchema } from '../../src/l1/schemas/reflection.js';
import { makeEpisode, FakeModelClient, candidateJson } from './fakes.js';

function candidate(overrides: Record<string, unknown> = {}) {
  const parsed = SkillCandidateSchema.safeParse(candidateJson(overrides));
  if (!parsed.success) throw new Error(parsed.error.message);
  return parsed.data;
}

describe('SkillGenerator (SAGE Generation)', () => {
  let registry: SkillRegistry;
  beforeEach(() => {
    registry = new SkillRegistry(new MemorySkillStore());
  });

  it('derives deterministic candidates offline from successful episodes', async () => {
    const episodes = [
      makeEpisode({ tools: [{ name: 'read' }, { name: 'grep' }, { name: 'write' }] }),
      makeEpisode({ tools: [{ name: 'read' }, { name: 'grep' }, { name: 'write' }] }),
    ];
    const gen = new SkillGenerator(null, registry, { offline: true });
    const result = await gen.generateFromEpisodes('code-gen', episodes);
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0].candidate.name).toBe('pipeline-read-grep-write');
    expect(result.proposals[0].candidate.tags).toContain('grep');
    expect(result.sourceEpisodes).toEqual(episodes.map((e) => e.id));
    expect(result.tokensUsed).toBe(0);
  });

  it('ignores single-tool and failed episodes offline', () => {
    expect(offlineCandidates('t', [makeEpisode({ tools: [{ name: 'read' }] })])).toEqual([]);
    expect(offlineCandidates('t', [makeEpisode({ outcome: 'failure', tools: [{ name: 'a' }, { name: 'b' }] })])).toEqual([]);
  });

  it('persists accepted proposals as active skills', async () => {
    const gen = new SkillGenerator(null, registry, { offline: true });
    const result = await gen.generateFromEpisodes('code-gen', [
      makeEpisode({ tools: [{ name: 'read' }, { name: 'write' }] }),
    ]);
    const { created, rejected } = await gen.persistProposals(result.proposals);
    expect(created).toHaveLength(1);
    expect(created[0].status).toBe('draft'); // Save policy promotes to active
    expect(rejected).toEqual([]);
    expect(await registry.count()).toBe(1);
  });

  it('rejects duplicate proposals at persist time', async () => {
    const gen = new SkillGenerator(null, registry, { offline: true });
    const result = await gen.generateFromEpisodes('code-gen', [
      makeEpisode({ tools: [{ name: 'alpha' }, { name: 'beta' }] }),
    ]);
    await gen.persistProposals(result.proposals);
    // Re-generate the same pipeline → duplicate dropped at extraction time.
    const again = await gen.generateFromEpisodes('code-gen', [
      makeEpisode({ tools: [{ name: 'alpha' }, { name: 'beta' }] }),
    ]);
    expect(again.proposals.every((p) => p.dedupe !== 'new')).toBe(true);
    const { created, rejected } = await gen.persistProposals(again.proposals);
    expect(created).toHaveLength(0);
    expect(rejected.length).toBeGreaterThan(0);
  });

  it('model extraction parses + validates candidates and reports rejections', async () => {
    const model = new FakeModelClient([
      {
        contains: 'TASK TYPE',
        text: JSON.stringify({
          candidates: [
            candidateJson(),
            { name: 'Invalid Name!!', description: 'too short' },
          ],
        }),
      },
    ]);
    const gen = new SkillGenerator(model as never, registry);
    const result = await gen.generateFromEpisodes('web', [makeEpisode({ outcome: 'failure' })]);
    expect(result.proposals).toHaveLength(1);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].name).toBe('Invalid Name!!');
    expect(result.tokensUsed).toBe(320);
  });

  it('returns empty proposals for an empty episode list', async () => {
    const gen = new SkillGenerator(null, registry, { offline: true });
    const result = await gen.generateFromEpisodes('web', []);
    expect(result.proposals).toEqual([]);
    expect(result.sourceEpisodes).toEqual([]);
  });
});

describe('SkillUpdater (SAGE Update)', () => {
  let registry: SkillRegistry;
  beforeEach(async () => {
    registry = new SkillRegistry(new MemorySkillStore());
    const entry = await registry.createFromCandidate(candidate(), ['ep_1']);
    await registry.setStatus(entry.id, 'active');
  });

  it('reports no_evidence without evidence episodes', async () => {
    const skills = await registry.list();
    const updater = new SkillUpdater(null, registry, { offline: true });
    const result = await updater.update({ skillId: skills[0].id, evidence: [] });
    expect(result.changed).toBe(false);
    expect(result.reason).toBe('no_evidence');
  });

  it('appends failure notes heuristically and versions the skill', async () => {
    const skills = await registry.list();
    const updater = new SkillUpdater(null, registry, { offline: true });
    const failures = [makeEpisode({ outcome: 'failure', tools: [{ name: 'http', error: 'ECONNRESET' }] })];
    const result = await updater.update({ skillId: skills[0].id, evidence: failures });
    expect(result.changed).toBe(true);
    expect(result.version).toBe(2);
    expect(result.changelog).toContain('failure note');
    const updated = await registry.resolve(skills[0].id);
    expect(updated.body).toContain('Revision notes');
    expect(updated.body).toContain('CAUTION'); // failures > successes
    expect(stalenessScore(updated.entry, updated.entry.epoch + 5)).toBeGreaterThan(0);
  });

  it('does not revise when evidence is all-success and no instruction', async () => {
    const skills = await registry.list();
    const updater = new SkillUpdater(null, registry, { offline: true });
    const result = await updater.update({
      skillId: skills[0].id,
      evidence: [makeEpisode({ outcome: 'success' })],
    });
    expect(result.changed).toBe(false);
    expect(result.reason).toBe('unchanged');
  });

  it('applies an explicit instruction offline', async () => {
    const skills = await registry.list();
    const updater = new SkillUpdater(null, registry, { offline: true });
    const result = await updater.update({
      skillId: skills[0].id,
      evidence: [makeEpisode({ outcome: 'success' })],
      instruction: 'Prefer HEAD requests before full downloads.',
    });
    expect(result.changed).toBe(true);
    const updated = await registry.resolve(skills[0].id);
    expect(updated.body).toContain('HEAD requests');
  });

  it('model-driven revision updates the body via the model', async () => {
    const skills = await registry.list();
    const model = new FakeModelClient();
    model.replyWithText = JSON.stringify({
      changed: true,
      newBody: '# Skill: revised\n\nCompletely rewritten procedure with more care.',
      changelog: 'rewrite after failures',
    });
    const updater = new SkillUpdater(model as never, registry);
    const result = await updater.update({
      skillId: skills[0].id,
      evidence: [makeEpisode({ outcome: 'failure' })],
    });
    expect(result.changed).toBe(true);
    expect(result.reason).toBe('revised');
    expect(result.changelog).toBe('rewrite after failures');
    expect((await registry.resolve(skills[0].id)).body).toContain('rewritten procedure');
  });

  it('treats model "changed:false" as unchanged', async () => {
    const skills = await registry.list();
    const model = new FakeModelClient();
    model.replyWithText = JSON.stringify({ changed: false, newBody: '', changelog: '' });
    const updater = new SkillUpdater(model as never, registry);
    const result = await updater.update({ skillId: skills[0].id, evidence: [makeEpisode({ outcome: 'failure' })] });
    expect(result.changed).toBe(false);
    expect((await registry.get(skills[0].id)).version).toBe(1);
  });

  it('throws for unknown skills', async () => {
    const updater = new SkillUpdater(null, registry, { offline: true });
    await expect(updater.update({ skillId: 'skill_none', evidence: [makeEpisode({})] })).rejects.toThrow();
  });
});

describe('SkillSaver (SAGE Save)', () => {
  let registry: SkillRegistry;
  let saver: SkillSaver;
  beforeEach(() => {
    registry = new SkillRegistry(new MemorySkillStore());
    saver = new SkillSaver(registry, { minConfidence: 0.3, minEvidenceEpisodes: 1, requireSuccessEvidence: true });
  });

  it('accepts a well-supported proposal and activates it', async () => {
    const ep = makeEpisode({ outcome: 'success' });
    const proposal = {
      candidate: candidate({ confidence: 0.8 }),
      digest: 'abc123def456',
      sourceEpisodes: [ep.id],
      dedupe: 'new' as const,
    };
    const { entry, decision } = await saver.save(proposal, [ep]);
    expect(decision.accepted).toBe(true);
    expect(entry!.status).toBe('active');
    expect(saver.ledger.forSkill(entry!.id)).toHaveLength(1);
    expect(saver.ledger.successRate(entry!.id)).toBe(1);
  });

  it('rejects low-confidence proposals with reasons', async () => {
    const ep = makeEpisode({ outcome: 'failure' });
    const proposal = {
      candidate: candidate({ confidence: 0.1, origin: 'failure' }),
      digest: 'abc123def456',
      sourceEpisodes: [ep.id],
      dedupe: 'new' as const,
    };
    const { entry, decision } = await saver.save(proposal, [ep]);
    expect(entry).toBeNull();
    expect(decision.accepted).toBe(false);
    expect(decision.reasons.join(' ')).toContain('confidence');
  });

  it('rejects proposals without success evidence', async () => {
    const ep = makeEpisode({ outcome: 'failure' });
    const proposal = {
      candidate: candidate({ confidence: 0.9 }),
      digest: 'abc123def456',
      sourceEpisodes: [ep.id],
      dedupe: 'new' as const,
    };
    const { decision } = await saver.save(proposal, [ep]);
    expect(decision.reasons.join(' ')).toContain('no success episode');
  });

  it('rejects episode-specific procedures', () => {
    expect(looksEpisodeSpecific('read /home/z/secret/file.txt then retry')).toBe(true);
    expect(looksEpisodeSpecific('retry with https://api.example.com/v1 backoff')).toBe(true);
    expect(looksEpisodeSpecific('1. Detect error. 2. Wait. 3. Retry.')).toBe(false);
    expect(DEFAULT_SAVE_POLICY.rejectEpisodeSpecific).toBe(true);
  });

  it('quarantines active skills and reports idempotence', async () => {
    const ep = makeEpisode({ outcome: 'success' });
    const proposal = {
      candidate: candidate({ confidence: 0.9 }),
      digest: 'abc123def456',
      sourceEpisodes: [ep.id],
      dedupe: 'new' as const,
    };
    const { entry } = await saver.save(proposal, [ep]);
    const q1 = await saver.quarantine(entry!.id, 'suspected harmful guidance');
    expect(q1.accepted).toBe(true);
    expect(q1.status).toBe('quarantined');
    const q2 = await saver.quarantine(entry!.id, 'again');
    expect(q2.accepted).toBe(false);
    expect(q2.reasons[0]).toContain('already quarantined');
    await expect(saver.quarantine('skill_unknown', 'x')).rejects.toBeInstanceOf(SkillSaveRejectedError);
  });

  it('promotes draft skills with accumulated evidence', async () => {
    const entry = await registry.createFromCandidate(candidate({ name: 'late-promotion' }), []);
    expect(entry.status).toBe('draft');
    const decision = await saver.promoteWithEvidence(entry.id, [makeEpisode({ outcome: 'success' })]);
    expect(decision.accepted).toBe(true);
    expect(decision.status).toBe('active');
    const again = await saver.promoteWithEvidence(entry.id, [makeEpisode({ outcome: 'success' })]);
    expect(again.accepted).toBe(false);
    expect(again.reasons[0]).toContain('status is active');
  });

  it('describePolicy serializes the effective policy', () => {
    expect(JSON.parse(saver.describePolicy())).toMatchObject({ minEvidenceEpisodes: 1 });
  });
});
