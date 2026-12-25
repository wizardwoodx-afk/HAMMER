/**
 * Adapters binding cross-layer ports for the single RSIRALS agent:
 * core ModelClient → L1 (Result-based) / L2 (RLModelClient) / L4 ports,
 * L1 skill library → L2 RLSkillLibraryPort, and episode-record construction
 * from agent run-loop steps. Pure adaptation; no business logic.
 */
import type { ModelClient as CoreModelClient, CompletionOptions, CompletionResult, ModelMessage } from '../core/agent/ports.js';
import type { ModelClient as L1ModelClient } from '../l1/ports.js';
import type { EpisodeRecord, StepRecord } from '../l1/schemas/episode.js';
import { EpisodeRecordSchema } from '../l1/schemas/episode.js';
import type { RLSkillLibraryPort, RolloutTurn, SkillLibraryEntry } from '../l2/types.js';
import type { L1Engine } from '../l1/l1-engine.js';
import { sha256 } from '../core/utils/crypto.js';

// ---- core ModelClient → L1 ModelClient (Result-returning, never throws) ----

/** Wrap the rich core client onto the L1 Result-based port. */
export function adaptCoreModelToL1(client: CoreModelClient): L1ModelClient {
  return {
    async complete(request, signal) {
      try {
        const messages: ModelMessage[] = [
          ...(request.system ? [{ role: 'system' as const, content: request.system }] : []),
          ...request.messages.map((m) => ({ role: m.role as 'system' | 'user' | 'assistant', content: m.content })),
        ];
        const options: CompletionOptions = {
          temperature: request.temperature,
          maxTokens: request.maxTokens,
          signal,
        };
        const res: CompletionResult = await client.complete(messages, options);
        return {
          ok: true as const,
          value: { text: res.text, tokensIn: res.usage.inputTokens, tokensOut: res.usage.outputTokens },
        };
      } catch (e) {
        return { ok: false as const, error: e };
      }
    },
  };
}

// ---- core ModelClient → L2 RLModelClient -----------------------------------

function turnsToMessages(turns: readonly RolloutTurn[]): ModelMessage[] {
  return turns.map((t) => ({
    role: (t.role === 'tool' ? 'tool' : t.role) as ModelMessage['role'],
    content: t.content,
    toolCallId: t.role === 'tool' ? 'turn' : undefined,
  }));
}

/** Bind the core client to the L2 rollout-model port (token counts from usage). */
export function adaptCoreModelToRL(client: CoreModelClient): import('../l2/types.js').RLModelClient {
  return {
    async complete(turns, opts, signal) {
      const res = await client.complete(turnsToMessages(turns), {
        temperature: opts.temperature,
        maxTokens: opts.maxTokens,
        signal,
        metadata: { purpose: 'l2-rollout', seed: opts.seed },
      });
      return {
        content: res.text,
        promptTokens: res.usage.inputTokens,
        completionTokens: res.usage.outputTokens,
        // Synthetic logprobs: deterministic, near-zero on-policy proxy.
        logprobs: new Array(Math.max(1, res.usage.outputTokens)).fill(-0.02),
      };
    },
    async scoreLogprobs(turns) {
      return turns.map((t) => (t.role === 'assistant' ? -0.02 : -0.03));
    },
  };
}

/** The core client already structurally satisfies the L4 ModelClient port. */
export function adaptCoreModelToL4(client: CoreModelClient): import('../l4/ports.js').ModelClient {
  return client;
}

// ---- core ModelClient → L3 ModelClient (modelId + CompletionRequest port) ---

/** Bind the core client to the L3 MASS engine's completion port. */
export function adaptCoreModelToL3(client: CoreModelClient): import('../l3/ports.js').ModelClient {
  return {
    modelId: client.model,
    async complete(request, signal) {
      const messages: ModelMessage[] = [
        ...(request.system ? [{ role: 'system' as const, content: request.system }] : []),
        ...request.messages.map((m) => ({ role: m.role as 'user' | 'assistant' | 'system', content: m.content })),
      ];
      const res = await client.complete(messages, {
        temperature: request.temperature,
        maxTokens: request.maxTokens,
        signal,
        metadata: { purpose: 'l3-mass' },
      });
      return {
        text: res.text,
        usage: { inputTokens: res.usage.inputTokens, outputTokens: res.usage.outputTokens },
      };
    },
  };
}

// ---- L1 skill library → L2 RLSkillLibraryPort ------------------------------

/** Minimal SkillLibraryEntry view required by L2 skill conditioning. */
function toLibraryEntry(
  skillId: string,
  name: string,
  trigger: string,
  body: string,
): SkillLibraryEntry {
  return { id: skillId, name, trigger, body } as unknown as SkillLibraryEntry;
}

/** Adapt the L1 engine's registry/retriever onto the L2 skill port. */
export function adaptL1SkillsToRL(engine: L1Engine): RLSkillLibraryPort {
  return {
    async retrieve(query, k, signal) {
      const matches = await engine.retriever.retrieve(
        { text: query, limit: k, includeDeprecated: false, includeMeta: false, minSuccessRate: 0 },
        signal,
      );
      const out: SkillLibraryEntry[] = [];
      for (const m of matches) {
        const entry = await engine.registry.find(m.skillId, signal);
        if (!entry) continue;
        const body = entry.versions[entry.versions.length - 1]?.body ?? '';
        out.push(toLibraryEntry(entry.id, entry.metadata.name, entry.metadata.trigger, body));
      }
      return out;
    },
    async getSkill(id) {
      const entry = await engine.registry.find(id);
      if (!entry) return undefined;
      const body = entry.versions[entry.versions.length - 1]?.body ?? '';
      return { id: entry.id, name: entry.metadata.name, trigger: entry.metadata.trigger, body } as unknown as import('../l2/types.js').Skill;
    },
    async recordUsage(skillId, trajectoryId, success) {
      await engine.recordSkillUsage({
        skillId,
        applied: true,
        success,
        episodeId: trajectoryId,
      });
    },
  };
}

// ---- Episode record construction -------------------------------------------

/** Build a valid L1 EpisodeRecord from agent run-loop steps (schema-validated). */
export function buildEpisodeRecord(input: {
  id: string;
  runId: string;
  taskType: string;
  taskInput: string;
  taskOutput: string;
  outcome: 'success' | 'failure' | 'partial';
  reward?: number;
  steps: StepRecord[];
  totalTokensIn: number;
  totalTokensOut: number;
  durationMs: number;
  startedAt: string;
  endedAt: string;
  tags?: string[];
}): EpisodeRecord {
  const raw = {
    id: input.id,
    runId: input.runId,
    taskType: input.taskType,
    taskInput: input.taskInput,
    taskOutput: input.taskOutput,
    outcome: input.outcome,
    ...(input.reward !== undefined ? { reward: input.reward } : {}),
    steps: input.steps,
    totalTokensIn: input.totalTokensIn,
    totalTokensOut: input.totalTokensOut,
    durationMs: input.durationMs,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    tags: input.tags ?? [],
    lifecycle: 'live' as const,
    schemaVersion: 1,
  };
  const parsed = EpisodeRecordSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`agent produced invalid episode record: ${parsed.error.message}`);
  }
  return parsed.data;
}

/** Deterministic digest helper for harness fingerprints (re-exported shape). */
export function stableDigest(text: string): string {
  return sha256(text).slice(0, 16);
}
