/**
 * Session transcript export/import — the run-layer artifact that closes the
 * cross-layer handoff loop (survey arXiv:2607.13104 §4: experience flows
 * forward). Completed tasks (AgentTaskResult) and their L1 episode records
 * are serialized to JSONL transcripts; loaders convert them into the shapes
 * L2 (RolloutTask for SAGE rollouts) and L3 (Trajectory for curation/
 * distillation) consume, so training data is replayable and auditable.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { AgentTaskResult } from '../ports.js';
import type { EpisodeRecord } from '../../l1/schemas/episode.js';
import type { RolloutTask } from '../../l2/types.js';
import type { Trajectory as L3Trajectory } from '../../l3/base.js';

// ---- transcript record schema ---------------------------------------------------

export const TranscriptStepSchema = z.object({
  index: z.number().int().nonnegative(),
  kind: z.enum(['thought', 'tool_call', 'observation', 'action', 'answer']),
  content: z.string(),
  toolName: z.string().optional(),
  toolInput: z.string().optional(),
  toolOutput: z.string().optional(),
  verdict: z.enum(['ok', 'error', 'skipped']).default('ok'),
  tokensIn: z.number().int().nonnegative().default(0),
  tokensOut: z.number().int().nonnegative().default(0),
});
export type TranscriptStep = z.infer<typeof TranscriptStepSchema>;

export const TranscriptRecordSchema = z.object({
  /** Transcript format version (bump on incompatible changes). */
  schemaVersion: z.number().int().nonnegative().default(1),
  transcriptId: z.string().min(1),
  taskId: z.string().min(1),
  traceId: z.string(),
  taskType: z.string().min(1),
  taskInput: z.string(),
  answer: z.string().default(''),
  outcome: z.enum(['success', 'failure', 'partial']),
  /** Verifier expectation carried with the task (drives L2 rewards on replay). */
  expected: z.string().optional(),
  reward: z.number().min(0).max(1).optional(),
  skillsUsed: z
    .array(z.object({ skillId: z.string(), applied: z.boolean() }))
    .default([]),
  toolCalls: z
    .array(z.object({ name: z.string(), ok: z.boolean(), detail: z.string().optional() }))
    .default([]),
  l1: z
    .object({
      reflectionId: z.string().nullable(),
      verdict: z.string().nullable(),
      lessons: z.number().int().nonnegative(),
      skillsCreated: z.number().int().nonnegative(),
      skillsUpdated: z.number().int().nonnegative(),
    })
    .nullable()
    .default(null),
  steps: z.array(TranscriptStepSchema).default([]),
  tokensIn: z.number().int().nonnegative().default(0),
  tokensOut: z.number().int().nonnegative().default(0),
  durationMs: z.number().nonnegative().default(0),
  recordedAt: z.number().int().nonnegative(),
  /** Free metadata passthrough (benchmark id, profile id, session id...). */
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}),
});
export type TranscriptRecord = z.infer<typeof TranscriptRecordSchema>;

export const TRANSCRIPT_SCHEMA_VERSION = 1;

// ---- construction ---------------------------------------------------------------

/** Build a transcript record from an agent task result (minimal, no steps). */
export function transcriptFromResult(result: AgentTaskResult, taskInput: string, options: { taskType: string; expected?: string; metadata?: Record<string, string | number | boolean> } = { taskType: 'generic' }): TranscriptRecord {
  return TranscriptRecordSchema.parse({
    transcriptId: `tr-${result.episodeId}`,
    taskId: result.taskId,
    traceId: result.traceId,
    taskType: options.taskType,
    taskInput,
    answer: result.answer,
    outcome: result.outcome,
    expected: options.expected,
    skillsUsed: [...result.skillsUsed],
    toolCalls: result.toolCalls.map((t) => ({ name: t.name, ok: t.ok, ...(t.detail ? { detail: t.detail } : {}) })),
    l1: result.l1,
    tokensIn: result.tokensIn,
    tokensOut: result.tokensOut,
    durationMs: result.durationMs,
    recordedAt: Date.now(),
    metadata: options.metadata ?? {},
  });
}

/** Enrich a minimal transcript with the full step detail from its L1 episode. */
export function withEpisodeSteps(record: TranscriptRecord, episode: EpisodeRecord | null): TranscriptRecord {
  if (!episode) return record;
  return TranscriptRecordSchema.parse({
    ...record,
    taskInput: episode.taskInput,
    answer: episode.taskOutput || record.answer,
    reward: episode.reward,
    steps: episode.steps.map((s) => ({
      index: s.index,
      kind: s.kind,
      content: s.content,
      ...(s.toolName ? { toolName: s.toolName } : {}),
      ...(s.toolInput ? { toolInput: s.toolInput } : {}),
      ...(s.toolOutput ? { toolOutput: s.toolOutput } : {}),
      verdict: s.verdict,
      tokensIn: s.tokensIn,
      tokensOut: s.tokensOut,
    })),
    tokensIn: record.tokensIn || episode.totalTokensIn,
    tokensOut: record.tokensOut || episode.totalTokensOut,
    durationMs: record.durationMs || episode.durationMs,
  });
}

// ---- JSONL persistence ----------------------------------------------------------

/** Write records as JSONL (append=false overwrites; append=true extends). */
export async function writeTranscript(filePath: string, records: readonly TranscriptRecord[], options: { append?: boolean; signal?: AbortSignal } = {}): Promise<number> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const lines = records.map((r) => JSON.stringify(r));
  const payload = (lines.length > 0 ? lines.join('\n') + '\n' : '');
  if (options.append) {
    await fs.appendFile(filePath, payload, 'utf8');
  } else {
    await fs.writeFile(filePath, payload, 'utf8');
  }
  if (options.signal?.aborted) throw new Error('transcript write aborted');
  return records.length;
}

/** Load a JSONL transcript; skips corrupt lines (reported via `skipped`). */
export async function loadTranscript(filePath: string, options: { signal?: AbortSignal } = {}): Promise<{ records: TranscriptRecord[]; skipped: number }> {
  let text: string;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { records: [], skipped: 0 };
    throw err;
  }
  const records: TranscriptRecord[] = [];
  let skipped = 0;
  for (const line of text.split('\n')) {
    options.signal?.throwIfAborted();
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    try {
      records.push(TranscriptRecordSchema.parse(JSON.parse(trimmed)));
    } catch {
      skipped++;
    }
  }
  return { records, skipped };
}

// ---- cross-layer handoffs ---------------------------------------------------------

/**
 * L2 handoff: transcripts → SAGE RolloutTask set. Successful/partial
 * transcripts become training tasks with the recorded expectation as the
 * task verifier reference; failures are excluded by default (they train the
 * wrong behavior unless relabeled).
 */
export function toL2RolloutTasks(records: readonly TranscriptRecord[], options: { includeFailures?: boolean; domain?: string } = {}): RolloutTask[] {
  const tasks: RolloutTask[] = [];
  for (const r of records) {
    if (r.outcome === 'failure' && !options.includeFailures) continue;
    tasks.push({
      id: `l2-${r.taskId}`,
      prompt: r.taskInput,
      domain: options.domain ?? r.taskType,
      difficulty: r.outcome === 'success' ? 0.5 : 0.7,
      verifierId: 'v-task',
      reference: r.expected ? { answer: r.expected } : undefined,
      metadata: {
        source: 'transcript',
        outcome: r.outcome,
        transcriptId: r.transcriptId,
        skillsUsed: r.skillsUsed.map((s) => s.skillId).join(','),
      },
    });
  }
  return tasks;
}

/**
 * L3 handoff: transcripts → curation/distillation Trajectories. Step detail
 * (when present) maps 1:1 onto L3 TrajectoryStep; outcome score derives from
 * the terminal classification, matching the L1 episode-scoring convention.
 */
export function toL3Trajectories(records: readonly TranscriptRecord[]): L3Trajectory[] {
  return records.map((r) => ({
    id: r.transcriptId,
    taskId: r.taskId,
    steps: r.steps.map((s) => ({
      index: s.index,
      role: s.kind === 'tool_call' ? (s.toolName ?? 'tool') : s.kind,
      action: s.kind === 'tool_call' ? (s.toolName ?? s.content) : s.kind,
      observation: s.kind === 'observation' ? s.content : undefined,
      thought: s.kind === 'thought' ? s.content : undefined,
      tokensIn: s.tokensIn,
      tokensOut: s.tokensOut,
    })),
    outcome: {
      success: r.outcome === 'success',
      score: r.reward ?? (r.outcome === 'success' ? 1 : r.outcome === 'partial' ? 0.4 : 0),
    },
    tokensSpent: r.tokensIn + r.tokensOut,
    createdAt: r.recordedAt,
    metadata: { taskType: r.taskType, outcome: r.outcome },
  }));
}

/** Compact human/JSON summary of a transcript set (CLI + dashboards). */
export function transcriptSummary(records: readonly TranscriptRecord[]): {
  total: number;
  byOutcome: Record<'success' | 'failure' | 'partial', number>;
  tokensIn: number;
  tokensOut: number;
  skillsTouched: string[];
  avgDurationMs: number;
} {
  const byOutcome: Record<'success' | 'failure' | 'partial', number> = { success: 0, failure: 0, partial: 0 };
  const skills = new Set<string>();
  let tokensIn = 0;
  let tokensOut = 0;
  let duration = 0;
  for (const r of records) {
    byOutcome[r.outcome]++;
    tokensIn += r.tokensIn;
    tokensOut += r.tokensOut;
    duration += r.durationMs;
    for (const s of r.skillsUsed) skills.add(s.skillId);
  }
  return {
    total: records.length,
    byOutcome,
    tokensIn,
    tokensOut,
    skillsTouched: [...skills].sort(),
    avgDurationMs: records.length === 0 ? 0 : Math.round(duration / records.length),
  };
}
