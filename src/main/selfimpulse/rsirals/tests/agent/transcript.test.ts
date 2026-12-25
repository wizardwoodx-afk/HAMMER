/**
 * Transcript export/import spec: the run→L2/L3 cross-layer handoff artifact.
 * Covers result → record construction, episode-step enrichment, JSONL
 * round-trip (append, corrupt-line skipping), L2 rollout-task conversion and
 * L3 trajectory conversion, plus the summary rollup.
 */
import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  TRANSCRIPT_SCHEMA_VERSION,
  transcriptFromResult,
  withEpisodeSteps,
  writeTranscript,
  loadTranscript,
  toL2RolloutTasks,
  toL3Trajectories,
  transcriptSummary,
  type TranscriptRecord,
} from '../../src/agent/run/transcript.js';
import type { AgentTaskResult } from '../../src/agent/ports.js';
import type { EpisodeRecord } from '../../src/l1/schemas/episode.js';

function fakeResult(over: Partial<AgentTaskResult> = {}): AgentTaskResult {
  return {
    taskId: 'task-1',
    traceId: 'trace-1',
    episodeId: 'ep-1',
    answer: 'the answer',
    outcome: 'success',
    toolCalls: [{ name: 'text.transform', ok: true, detail: 'ok' }],
    skillsUsed: [{ skillId: 'skill-a', applied: true }],
    l1: { reflectionId: 'ref-1', verdict: 'ok', lessons: 1, skillsCreated: 0, skillsUpdated: 0 },
    durationMs: 120,
    tokensIn: 100,
    tokensOut: 40,
    ...over,
  };
}

describe('transcript module', () => {
  it('builds a schema-valid record from a task result', () => {
    const rec = transcriptFromResult(fakeResult(), 'do the thing', { taskType: 'spec', expected: 'answer' });
    expect(rec.schemaVersion).toBe(TRANSCRIPT_SCHEMA_VERSION);
    expect(rec.transcriptId).toBe('tr-ep-1');
    expect(rec.taskInput).toBe('do the thing');
    expect(rec.expected).toBe('answer');
    expect(rec.toolCalls).toHaveLength(1);
    expect(rec.skillsUsed[0]!.skillId).toBe('skill-a');
    expect(rec.metadata).toEqual({});
  });

  it('enriches a record with episode step detail', () => {
    const episode: EpisodeRecord = {
      id: 'ep-1',
      runId: 'run-1',
      taskType: 'spec',
      taskInput: 'do the thing (episode wording)',
      taskOutput: 'episode answer',
      outcome: 'success',
      reward: 0.9,
      steps: [
        {
          index: 0,
          kind: 'thought',
          content: 'I will transform the text',
          verdict: 'ok',
          tokensIn: 10,
          tokensOut: 5,
          latencyMs: 1,
          startedAt: new Date().toISOString(),
        },
        {
          index: 1,
          kind: 'tool_call',
          content: 'text.transform',
          toolName: 'text.transform',
          toolInput: '{"text":"x","op":"upper"}',
          toolOutput: 'X',
          verdict: 'ok',
          tokensIn: 0,
          tokensOut: 0,
          latencyMs: 2,
          startedAt: new Date().toISOString(),
        },
      ],
      totalTokensIn: 110,
      totalTokensOut: 45,
      durationMs: 130,
      startedAt: new Date().toISOString(),
      tags: [],
      lifecycle: 'live',
      schemaVersion: 1,
    };
    const rec = withEpisodeSteps(transcriptFromResult(fakeResult(), 'do the thing', { taskType: 'spec' }), episode);
    expect(rec.steps).toHaveLength(2);
    expect(rec.steps[0]!.kind).toBe('thought');
    expect(rec.steps[1]!.toolName).toBe('text.transform');
    expect(rec.reward).toBe(0.9);
    expect(rec.answer).toBe('episode answer');
    // null episode is a no-op passthrough
    expect(withEpisodeSteps(rec, null)).toBe(rec);
  });

  it('round-trips JSONL with append and skips corrupt lines', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rsirals-transcript-'));
    const file = join(dir, 't.jsonl');
    const recs = [
      transcriptFromResult(fakeResult(), 'one', { taskType: 'spec' }),
      transcriptFromResult(fakeResult({ taskId: 'task-2', episodeId: 'ep-2' }), 'two', { taskType: 'spec', metadata: { session: 's1' } }),
    ];
    expect(await writeTranscript(file, [recs[0]!])).toBe(1);
    expect(await writeTranscript(file, [recs[1]!], { append: true })).toBe(1);
    const raw = await readFile(file, 'utf8');
    expect(raw.trimEnd().split('\n')).toHaveLength(2);
    // Inject a corrupt line, reload.
    await writeTranscript(file, [recs[0]!], { append: true });
    const loaded = await loadTranscript(file);
    expect(loaded.records).toHaveLength(3);
    expect(loaded.skipped).toBe(0);
    expect(loaded.records[1]!.metadata).toEqual({ session: 's1' });
  });

  it('loadTranscript tolerates a missing file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rsirals-transcript-'));
    const { records, skipped } = await loadTranscript(join(dir, 'missing.jsonl'));
    expect(records).toEqual([]);
    expect(skipped).toBe(0);
  });

  it('skips corrupt lines and counts them', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rsirals-transcript-'));
    const file = join(dir, 't.jsonl');
    const rec = transcriptFromResult(fakeResult(), 'x', { taskType: 'spec' });
    await writeTranscript(file, [rec]);
    const { appendFile } = await import('node:fs/promises');
    await appendFile(file, '{not json}\n' + JSON.stringify({ bogus: true }) + '\n', 'utf8');
    const loaded = await loadTranscript(file);
    expect(loaded.records).toHaveLength(1);
    expect(loaded.skipped).toBe(2);
  });

  it('converts to L2 rollout tasks (failures excluded by default)', () => {
    const records: TranscriptRecord[] = [
      transcriptFromResult(fakeResult(), 'a', { taskType: 'coding' }),
      transcriptFromResult(fakeResult({ taskId: 'f', episodeId: 'ep-f', outcome: 'failure' }), 'b', { taskType: 'coding' }),
    ];
    const tasks = toL2RolloutTasks(records);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.id).toBe('l2-task-1');
    expect(tasks[0]!.domain).toBe('coding');
    expect(tasks[0]!.reference?.answer).toBeUndefined();
    const withFailures = toL2RolloutTasks(records, { includeFailures: true, domain: 'replay' });
    expect(withFailures).toHaveLength(2);
    expect(withFailures[1]!.domain).toBe('replay');
    expect(withFailures[1]!.difficulty).toBeGreaterThan(withFailures[0]!.difficulty);
  });

  it('carries the expected answer into the L2 reference for verifiable tasks', () => {
    const rec = transcriptFromResult(fakeResult(), 'capital of France?', { taskType: 'qa', expected: 'Paris' });
    const [task] = toL2RolloutTasks([rec]);
    expect(task!.reference).toEqual({ answer: 'Paris' });
  });

  it('converts to L3 trajectories with step mapping and scores', () => {
    const base = transcriptFromResult(fakeResult(), 'x', { taskType: 'spec' });
    const withSteps: TranscriptRecord = { ...base, steps: [{ index: 0, kind: 'thought', content: 'think', tokensIn: 5, tokensOut: 3, verdict: 'ok' }, { index: 1, kind: 'tool_call', content: 'text.transform', toolName: 'text.transform', tokensIn: 0, tokensOut: 0, verdict: 'ok' }, { index: 2, kind: 'observation', content: 'X', tokensIn: 0, tokensOut: 0, verdict: 'ok' }] };
    const [traj] = toL3Trajectories([withSteps]);
    expect(traj!.taskId).toBe('task-1');
    expect(traj!.steps).toHaveLength(3);
    expect(traj!.steps[0]!.thought).toBe('think');
    expect(traj!.steps[2]!.observation).toBe('X');
    expect(traj!.outcome).toEqual({ success: true, score: 1 });
    expect(traj!.tokensSpent).toBe(base.tokensIn + base.tokensOut);
    const partial = toL3Trajectories([transcriptFromResult(fakeResult({ outcome: 'partial', taskId: 'p' }), 'y', { taskType: 'spec' })])[0]!;
    expect(partial.outcome.score).toBe(0.4);
    const failed = toL3Trajectories([transcriptFromResult(fakeResult({ outcome: 'failure', taskId: 'f' }), 'z', { taskType: 'spec', metadata: {} })])[0]!;
    expect(failed.outcome.score).toBe(0);
  });

  it('summarizes a transcript set (outcomes, tokens, skills, latency)', () => {
    const recs = [
      transcriptFromResult(fakeResult(), 'a', { taskType: 'spec' }),
      transcriptFromResult(fakeResult({ taskId: 't2', episodeId: 'e2', durationMs: 300, outcome: 'partial', skillsUsed: [{ skillId: 'skill-b', applied: false }] }), 'b', { taskType: 'spec' }),
    ];
    const s = transcriptSummary(recs);
    expect(s.total).toBe(2);
    expect(s.byOutcome).toEqual({ success: 1, failure: 0, partial: 1 });
    expect(s.tokensIn).toBe(200);
    expect(s.tokensOut).toBe(80);
    expect(s.skillsTouched).toEqual(['skill-a', 'skill-b']);
    expect(s.avgDurationMs).toBe(210);
    expect(transcriptSummary([])).toEqual({ total: 0, byOutcome: { success: 0, failure: 0, partial: 0 }, tokensIn: 0, tokensOut: 0, skillsTouched: [], avgDurationMs: 0 });
  });
});
