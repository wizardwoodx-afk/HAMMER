/**
 * EpisodeRecorder — captures full episodes from an agent run: steps, tool
 * calls, observations, token counts and timing. Produces validated
 * EpisodeRecords suitable for the EpisodeStore and downstream reflection.
 */
import type { L1EventBus as EventBus } from '../ports.js';
import { EpisodeRecordInvalidError } from '../errors.js';
import { nowIso, l1Id } from '../utils.js';
import {
  EpisodeRecordSchema,
  StepSchema,
  type EpisodeRecord,
  type EpisodeOutcome,
  type StepRecord,
} from '../schemas/episode.js';

/** A completed tool-call observation handed to the recorder. */
export interface ToolCallObservation {
  toolName: string;
  /** JSON-serialized tool input. */
  input: string;
  /** JSON-serialized raw output; may be truncated upstream. */
  output: string;
  isError: boolean;
  error?: string;
  latencyMs: number;
  tokensIn?: number;
  tokensOut?: number;
  meta?: Record<string, unknown>;
}

/** A model thought/action emitted mid-run. */
export interface ThoughtObservation {
  content: string;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
  meta?: Record<string, unknown>;
}

/** Options controlling transcript truncation and tagging. */
export interface EpisodeRecorderOptions {
  /** Max chars kept for a single tool output (long outputs truncated). */
  maxToolOutputChars?: number;
  /** Max chars for a single thought. */
  maxThoughtChars?: number;
  /** Default task type if the caller never sets one. */
  defaultTaskType?: string;
  /** Extra tags applied to every recorded episode. */
  baseTags?: string[];
}

const DEFAULTS: Required<EpisodeRecorderOptions> = {
  maxToolOutputChars: 20_000,
  maxThoughtChars: 8_000,
  defaultTaskType: 'generic',
  baseTags: [],
};

/**
 * Builder-style recorder for one agent run. Start it at run begin, push
 * thoughts/tool calls as they stream, then finalize with an outcome.
 */
export class EpisodeRecorder {
  private readonly opts: Required<EpisodeRecorderOptions>;
  private readonly startedAt: string;
  private readonly steps: StepRecord[] = [];
  private runId: string;
  private taskType: string;
  private taskInput = '';
  private taskOutput = '';
  private tags: string[] = [];
  private reward?: number;
  private finished = false;
  private nextIndex = 0;
  /** Wall-clock start for duration computation. */
  private readonly t0 = Date.now();

  constructor(runId: string, options: EpisodeRecorderOptions = {}) {
    this.opts = { ...DEFAULTS, ...options };
    this.runId = runId;
    this.taskType = this.opts.defaultTaskType;
    this.startedAt = nowIso();
  }

  /** Record the task the episode is solving (call once, early). */
  setTask(taskType: string, taskInput: string, tags: string[] = []): this {
    this.ensureOpen();
    this.taskType = taskType.trim() || this.opts.defaultTaskType;
    this.taskInput = taskInput;
    this.tags = [...this.opts.baseTags, ...tags];
    return this;
  }

  /** Append a model thought / action step. */
  addThought(thought: ThoughtObservation): this {
    this.ensureOpen();
    const startedAt = nowIso();
    this.steps.push(
      this.validateStep({
        index: this.nextIndex++,
        kind: 'thought',
        content: truncateStr(thought.content, this.opts.maxThoughtChars),
        verdict: 'ok',
        tokensIn: thought.tokensIn,
        tokensOut: thought.tokensOut,
        latencyMs: thought.latencyMs,
        startedAt,
        endedAt: nowIso(),
        meta: thought.meta,
      }),
    );
    return this;
  }

  /** Append a tool call step plus its observation as two linked steps. */
  addToolCall(call: ToolCallObservation): this {
    this.ensureOpen();
    const startedAt = nowIso();
    this.steps.push(
      this.validateStep({
        index: this.nextIndex++,
        kind: 'tool_call',
        content: call.toolName,
        toolName: call.toolName,
        toolInput: truncateStr(call.input, this.opts.maxToolOutputChars),
        verdict: call.isError ? 'error' : 'ok',
        error: call.error,
        tokensIn: call.tokensIn ?? 0,
        tokensOut: call.tokensOut ?? 0,
        latencyMs: call.latencyMs,
        startedAt,
        endedAt: nowIso(),
        meta: call.meta,
      }),
    );
    this.steps.push(
      this.validateStep({
        index: this.nextIndex++,
        kind: 'observation',
        content: truncateStr(call.output, this.opts.maxToolOutputChars),
        toolName: call.toolName,
        verdict: call.isError ? 'error' : 'ok',
        error: call.error,
        tokensIn: 0,
        tokensOut: 0,
        latencyMs: 0,
        startedAt: nowIso(),
        endedAt: nowIso(),
      }),
    );
    return this;
  }

  /** Record the final answer text (also becomes taskOutput at finalize). */
  addAnswer(answer: string, tokensOut = 0): this {
    this.ensureOpen();
    this.steps.push(
      this.validateStep({
        index: this.nextIndex++,
        kind: 'answer',
        content: truncateStr(answer, this.opts.maxThoughtChars),
        verdict: 'ok',
        tokensIn: 0,
        tokensOut,
        latencyMs: 0,
        startedAt: nowIso(),
        endedAt: nowIso(),
      }),
    );
    return this;
  }

  /** Attach or override the scalar reward (clamped to [0,1]). */
  setReward(reward: number | undefined): this {
    if (reward !== undefined) {
      this.reward = Math.min(1, Math.max(0, reward));
    }
    return this;
  }

  get stepCount(): number {
    return this.steps.length;
  }

  /**
   * Finalize and produce the validated EpisodeRecord.
   * `outcome` may be omitted when a reward is provided: reward >= 0.5 → success,
   * 0 < r < 0.5 → partial, r == 0 → failure (documented default mapping).
   */
  finalize(outcome?: EpisodeOutcome, taskOutput?: string): EpisodeRecord {
    if (this.finished) throw new EpisodeRecordInvalidError('recorder already finalized');
    this.ensureOpen();
    const endedAt = nowIso();
    this.finished = true;
    if (taskOutput !== undefined) this.taskOutput = taskOutput;
    if (this.steps.length > 0) {
      const last = this.steps[this.steps.length - 1];
      if (last.kind === 'answer' && !this.taskOutput) this.taskOutput = last.content;
    }
    const resolvedOutcome: EpisodeOutcome =
      outcome ??
      (this.reward === undefined
        ? 'partial'
        : this.reward >= 0.5
          ? 'success'
          : this.reward > 0
            ? 'partial'
            : 'failure');
    let tokensIn = 0;
    let tokensOut = 0;
    for (const s of this.steps) {
      // Totals cover the working transcript; the final answer's tokens are
      // accounted separately as the taskOutput delivery cost.
      if (s.kind === 'answer') continue;
      tokensIn += s.tokensIn;
      tokensOut += s.tokensOut;
    }
    const record = this.validateEpisode({
      id: l1Id('ep'),
      runId: this.runId,
      taskType: this.taskType,
      taskInput: this.taskInput,
      taskOutput: this.taskOutput,
      outcome: resolvedOutcome,
      reward: this.reward,
      steps: this.steps,
      totalTokensIn: tokensIn,
      totalTokensOut: tokensOut,
      durationMs: Date.now() - this.t0,
      startedAt: this.startedAt,
      endedAt,
      tags: this.tags,
      lifecycle: 'live',
      schemaVersion: 1,
    });
    return record;
  }

  private ensureOpen(): void {
    if (this.finished) {
      throw new EpisodeRecordInvalidError('recorder is finalized; start a new recorder for a new run');
    }
  }

  private validateStep(step: Record<string, unknown>): StepRecord {
    const res = StepSchema.safeParse(step);
    if (!res.success) {
      throw new EpisodeRecordInvalidError(
        `step validation failed: ${res.error.issues.map((i) => i.message).join('; ')}`,
      );
    }
    return res.data;
  }

  private validateEpisode(raw: Record<string, unknown>): EpisodeRecord {
    const res = EpisodeRecordSchema.safeParse(raw);
    if (!res.success) {
      throw new EpisodeRecordInvalidError(
        `episode validation failed: ${res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      );
    }
    return res.data;
  }
}

/**
 * Convenience wrapper that hooks the recorder into an EventBus:
 * emits `l1.episode.recorded` after each finalized episode.
 */
export class RecordingSession {
  constructor(
    private readonly recorder: EpisodeRecorder,
    private readonly bus?: EventBus,
  ) {}

  get recorderRef(): EpisodeRecorder {
    return this.recorder;
  }

  /** Finalize the underlying recorder and publish the recorded event. */
  complete(outcome?: EpisodeOutcome, taskOutput?: string): EpisodeRecord {
    const episode = this.recorder.finalize(outcome, taskOutput);
    this.bus?.emit('l1.episode.recorded', { episodeId: episode.id, outcome: episode.outcome });
    return episode;
  }
}

/** Small helper to seed an in-memory recorder from a finished plain transcript (tests/import). */
export function replayTranscript(runId: string, steps: StepRecord[]): EpisodeRecorder {
  const rec = new EpisodeRecorder(runId);
  for (const s of steps) {
    if (s.kind === 'thought') {
      rec.addThought({
        content: s.content,
        tokensIn: s.tokensIn,
        tokensOut: s.tokensOut,
        latencyMs: s.latencyMs,
      });
    } else if (s.kind === 'tool_call') {
      rec.addToolCall({
        toolName: s.toolName ?? 'unknown',
        input: s.toolInput ?? '{}',
        output: '',
        isError: s.verdict === 'error',
        error: s.error,
        latencyMs: s.latencyMs,
      });
    } else if (s.kind === 'answer') {
      rec.addAnswer(s.content, s.tokensOut);
    }
  }
  return rec;
}

function truncateStr(text: string, max: number): string {
  if (text.length <= max) return text;
  // Keep the total length within `max`, reserving room for the marker.
  const marker = '[truncated]';
  return `${text.slice(0, Math.max(0, max - marker.length))}${marker}`;
}
