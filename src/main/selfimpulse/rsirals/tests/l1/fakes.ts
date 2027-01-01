/**
 * Shared test fakes for the L1 suite: scripted ModelClient, deterministic
 * embedding provider, in-memory stores and episode factories.
 */
import { describe, it, expect } from 'vitest';
import { EpisodeRecordSchema, type EpisodeRecord, type StepRecord } from '../../src/l1/schemas/episode.js';

// ---- Fake ModelClient --------------------------------------------------------

export interface ScriptedReply {
  /** Match when the user prompt contains this substring. */
  contains: string;
  /** Raw text the fake model responds with. */
  text: string;
}

/** Scripted ModelClient fake implementing the assumed core port. */
export class FakeModelClient {
  public calls: Array<{ system: string; user: string }> = [];
  public tokensPerCall = { tokensIn: 120, tokensOut: 200 };
  public failNext = 0;
  public replyWithText: string | null = null;

  constructor(private readonly replies: ScriptedReply[] = [], private readonly defaultText = '{}') {}

  async complete(
    req: { system?: string; messages: Array<{ role: string; content: string }>; temperature?: number; maxTokens?: number },
    signal?: AbortSignal,
  ): Promise<{ ok: true; value: { text: string; tokensIn: number; tokensOut: number } } | { ok: false; error: string }> {
    signal?.throwIfAborted();
    const user = req.messages.map((m) => m.content).join('\n');
    this.calls.push({ system: req.system ?? '', user });
    if (this.failNext > 0) {
      this.failNext--;
      return { ok: false, error: 'fake-model-transient-error' };
    }
    if (this.replyWithText !== null) {
      return { ok: true, value: { text: this.replyWithText, ...this.tokensPerCall } };
    }
    const hit = this.replies.find((r) => user.includes(r.contains));
    return {
      ok: true,
      value: { text: hit ? hit.text : this.defaultText, ...this.tokensPerCall },
    };
  }

  get callCount(): number {
    return this.calls.length;
  }
}

// ---- Fake EmbeddingProvider ---------------------------------------------------

/** Deterministic bag-of-words embeddings: similar texts → similar vectors. */
export class FakeEmbeddingProvider {
  readonly dim = 64;
  private readonly vocab = new Map<string, number>();
  public failNext = 0;

  private vecOf(text: string): number[] {
    const v = new Array<number>(this.dim).fill(0);
    for (const token of text.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2)) {
      let idx = this.vocab.get(token);
      if (idx === undefined) {
        idx = this.vocab.size % this.dim;
        this.vocab.set(token, idx);
      }
      v[idx] += 1;
    }
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    return v.map((x) => x / norm);
  }

  async embed(
    texts: string[],
    signal?: AbortSignal,
  ): Promise<{ ok: true; value: number[][] } | { ok: false; error: string }> {
    signal?.throwIfAborted();
    if (this.failNext > 0) {
      this.failNext--;
      return { ok: false, error: 'fake-embedding-error' };
    }
    return { ok: true, value: texts.map((t) => this.vecOf(t)) };
  }
}

// ---- Episode factories ----------------------------------------------------------

let epCounter = 0;

/** Build a validated episode record with a scripted tool sequence. */
export function makeEpisode(opts: {
  taskType?: string;
  taskInput?: string;
  outcome?: 'success' | 'failure' | 'partial';
  reward?: number;
  tools?: Array<{ name: string; error?: string }>;
  answer?: string;
  runId?: string;
}): EpisodeRecord {
  epCounter++;
  const steps: StepRecord[] = [];
  let idx = 0;
  steps.push({
    index: idx++,
    kind: 'thought',
    content: `plan for task ${epCounter}`,
    verdict: 'ok',
    tokensIn: 50,
    tokensOut: 30,
    latencyMs: 100,
    startedAt: new Date(Date.now() + epCounter).toISOString(),
    endedAt: new Date(Date.now() + epCounter + 1).toISOString(),
  });
  for (const t of opts.tools ?? []) {
    steps.push({
      index: idx++,
      kind: 'tool_call',
      content: t.name,
      toolName: t.name,
      toolInput: '{}',
      verdict: t.error ? 'error' : 'ok',
      error: t.error,
      tokensIn: 10,
      tokensOut: 5,
      latencyMs: 40,
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
    });
    steps.push({
      index: idx++,
      kind: 'observation',
      content: t.error ? `error: ${t.error}` : `${t.name} output ok`,
      toolName: t.name,
      verdict: t.error ? 'error' : 'ok',
      tokensIn: 0,
      tokensOut: 0,
      latencyMs: 0,
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
    });
  }
  steps.push({
    index: idx++,
    kind: 'answer',
    content: opts.answer ?? `answer for task ${epCounter}`,
    verdict: 'ok',
    tokensIn: 0,
    tokensOut: 20,
    latencyMs: 0,
    startedAt: new Date().toISOString(),
    endedAt: new Date().toISOString(),
  });
  const raw = {
    id: `ep_test_${epCounter}`,
    runId: opts.runId ?? `run_${epCounter}`,
    taskType: opts.taskType ?? 'code-gen',
    taskInput: opts.taskInput ?? `implement feature ${epCounter}`,
    taskOutput: opts.answer ?? '',
    // Derived outcome: explicit override wins; errored tool calls imply failure.
    outcome: opts.outcome ?? (opts.tools?.some((t) => t.error) ? 'failure' : 'success'),
    // Explicit reward wins; failure→0, partial→0.4; success left unset (unknown).
    reward:
      opts.reward ??
      ((opts.outcome ?? (opts.tools?.some((t) => t.error) ? 'failure' : 'success')) === 'failure'
        ? 0
        : opts.outcome === 'partial'
          ? 0.4
          : undefined),
    steps,
    totalTokensIn: 100,
    totalTokensOut: 80,
    durationMs: 1200 + epCounter,
    startedAt: new Date(Date.now() - 5000 + epCounter).toISOString(),
    endedAt: new Date(Date.now() + epCounter).toISOString(),
    tags: [],
    lifecycle: 'live' as const,
    schemaVersion: 1,
  };
  const parsed = EpisodeRecordSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`factory produced invalid episode: ${parsed.error.message}`);
  return parsed.data;
}

/** Valid self-critique JSON the fake model returns for reflect prompts. */
export function critiqueJson(opts: {
  verdict?: string;
  lessons?: string[];
  candidates?: Array<Record<string, unknown>>;
} = {}): string {
  return JSON.stringify({
    verdict: opts.verdict ?? 'success_confirmed',
    lessons: opts.lessons ?? ['always validate tool arguments'],
    candidates: opts.candidates ?? [],
  });
}

export function candidateJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'retry-http-with-backoff',
    description: 'Retry transient HTTP failures with exponential backoff.',
    trigger: 'HTTP request fails with 429 or 5xx',
    procedure: '1. Detect 429/5xx. 2. Wait backoff. 3. Retry up to 3 times. 4. Surface final error.',
    confidence: 0.7,
    origin: 'failure',
    evidenceSteps: [2],
    tags: ['http', 'retry'],
    ...overrides,
  };
}

// Smoke import so vitest fails loudly if schemas move.
describe('test-helpers', () => {
  it('produces valid episodes', () => {
    const ep = makeEpisode({ outcome: 'success' });
    expect(ep.id).toMatch(/^ep_test_/);
    expect(ep.steps.length).toBeGreaterThanOrEqual(2);
  });
});
