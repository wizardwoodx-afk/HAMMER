/**
 * Tests for the EpisodeRecorder: capture, truncation, outcome mapping,
 * validation errors, and event wiring via RecordingSession.
 */
import { describe, it, expect } from 'vitest';
import { EpisodeRecorder, RecordingSession, replayTranscript } from '../../src/l1/episodes/recorder.js';
import { EpisodeRecordInvalidError } from '../../src/l1/errors.js';
import type { L1EventBus } from '../../src/l1/ports.js';

class FakeBus implements L1EventBus {
  readonly events: Array<{ type: string; payload: unknown }> = [];
  emit(type: string, payload: unknown): void {
    this.events.push({ type, payload });
  }
}

describe('EpisodeRecorder', () => {
  it('captures a full episode with thought + tool call + observation + answer', () => {
    const rec = new EpisodeRecorder('run_1');
    const ep = rec
      .setTask('code-gen', 'write fizzbuzz', ['unit'])
      .addThought({ content: 'plan it', tokensIn: 10, tokensOut: 5, latencyMs: 30 })
      .addToolCall({
        toolName: 'write_file',
        input: '{"path":"fb.py"}',
        output: 'ok',
        isError: false,
        latencyMs: 12,
        tokensIn: 5,
        tokensOut: 50,
      })
      .addAnswer('done', 20)
      .finalize('success', 'done');
    expect(ep.runId).toBe('run_1');
    expect(ep.taskType).toBe('code-gen');
    expect(ep.outcome).toBe('success');
    expect(ep.steps.map((s) => s.kind)).toEqual(['thought', 'tool_call', 'observation', 'answer']);
    // tool call emits two linked steps sharing toolName
    expect(ep.steps[1].toolName).toBe('write_file');
    expect(ep.steps[2].toolName).toBe('write_file');
    expect(ep.totalTokensIn).toBe(15);
    expect(ep.totalTokensOut).toBe(55);
    expect(ep.tags).toContain('unit');
    expect(ep.lifecycle).toBe('live');
    expect(ep.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('derives outcome from reward when outcome omitted', () => {
    expect(new EpisodeRecorder('r').finalize(undefined).outcome).toBe('partial'); // no reward
    const r2 = new EpisodeRecorder('r').setReward(1);
    expect(r2.finalize().outcome).toBe('success');
    const r3 = new EpisodeRecorder('r').setReward(0);
    expect(r3.finalize().outcome).toBe('failure');
    const r4 = new EpisodeRecorder('r').setReward(0.3);
    expect(r4.finalize().outcome).toBe('partial');
  });

  it('marks errored tool calls with verdict error and error text', () => {
    const rec = new EpisodeRecorder('r');
    const ep = rec
      .addToolCall({ toolName: 'shell', input: '{}', output: '', isError: true, error: 'exit 1', latencyMs: 5 })
      .finalize('failure');
    const call = ep.steps.find((s) => s.kind === 'tool_call')!;
    expect(call.verdict).toBe('error');
    expect(call.error).toBe('exit 1');
    const obs = ep.steps.find((s) => s.kind === 'observation')!;
    expect(obs.verdict).toBe('error');
  });

  it('truncates oversized tool outputs', () => {
    const rec = new EpisodeRecorder('r', { maxToolOutputChars: 50 });
    const ep = rec
      .addToolCall({ toolName: 'read', input: '{}', output: 'x'.repeat(500), isError: false, latencyMs: 1 })
      .finalize('success');
    const obs = ep.steps.find((s) => s.kind === 'observation')!;
    expect(obs.content.length).toBeLessThanOrEqual(51);
    expect(obs.content.endsWith('[truncated]')).toBe(true);
  });

  it('clamps reward into [0,1]', () => {
    const ep = new EpisodeRecorder('r').setReward(7).finalize('success');
    expect(ep.reward).toBe(1);
  });

  it('throws typed errors on double finalize and post-finalize writes', () => {
    const rec = new EpisodeRecorder('r');
    rec.finalize('success');
    expect(() => rec.finalize('success')).toThrow(EpisodeRecordInvalidError);
    expect(() => rec.addThought({ content: 'x', tokensIn: 0, tokensOut: 0, latencyMs: 0 })).toThrow(
      EpisodeRecordInvalidError,
    );
  });

  it('defaults task type when unset', () => {
    const ep = new EpisodeRecorder('r', { defaultTaskType: 'generic' }).finalize('success');
    expect(ep.taskType).toBe('generic');
  });

  it('RecordingSession emits l1.episode.recorded on the bus', () => {
    const bus = new FakeBus();
    const session = new RecordingSession(new EpisodeRecorder('run_9'), bus);
    const ep = session.complete('success', 'out');
    expect(bus.events).toHaveLength(1);
    expect(bus.events[0].type).toBe('l1.episode.recorded');
    expect(bus.events[0].payload).toMatchObject({ episodeId: ep.id, outcome: 'success' });
  });

  it('replayTranscript rebuilds a recorder from raw steps', () => {
    const rec = new EpisodeRecorder('r0');
    const source = rec
      .addThought({ content: 'think', tokensIn: 1, tokensOut: 1, latencyMs: 1 })
      .addToolCall({ toolName: 'ls', input: '{}', output: 'files', isError: false, latencyMs: 1 })
      .addAnswer('final');
    const raw = source.finalize('success').steps;
    const rebuilt = replayTranscript('run_x', raw);
    const ep = rebuilt.finalize('success');
    expect(ep.steps.map((s) => s.kind)).toEqual(['thought', 'tool_call', 'observation', 'answer']);
  });
});
