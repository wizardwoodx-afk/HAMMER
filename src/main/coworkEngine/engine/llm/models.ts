/**
 * Model registry: seed data, pricing and role fallback chains.
 *
 * The registry decides which model serves each role, what each model costs per
 * million tokens (micro-USD) and the order in which the router fails over.
 * Physical transport is supplied separately; these entries only carry routing
 * and pricing metadata.
 */

import type { LlmModelRecord } from '../../storage/persistencePorts';
import type { LlmModelView } from '../shared/apiContracts';
import type { ModelAvailability, ModelRole } from '../shared/domainConstants';

/** Capability flags stored alongside each model record. */
export interface ModelCapabilities {
  readonly vision: boolean;
  readonly tools: boolean;
  readonly jsonMode: boolean;
  readonly reasoning: boolean;
  readonly cache: boolean;
}

/** One model as it is seeded into the model store. */
export interface ModelSeed {
  readonly slug: string;
  readonly displayName: string;
  readonly provider: string;
  readonly primaryRole: ModelRole;
  readonly contextWindowTokens: number;
  readonly inputPricePerMTokensMicros: number;
  readonly outputPricePerMTokensMicros: number;
  readonly capabilities: ModelCapabilities;
  readonly availability: ModelAvailability;
  readonly isDefault: boolean;
  readonly notes: string;
}

const CAP_NONE: ModelCapabilities = {
  vision: false,
  tools: false,
  jsonMode: false,
  reasoning: false,
  cache: false,
};

function caps(patch: Partial<ModelCapabilities>): ModelCapabilities {
  return { ...CAP_NONE, ...patch };
}

/** The seeded model constellation. */
export const MODEL_SEEDS: readonly ModelSeed[] = [
  {
    slug: 'glm-4.6',
    displayName: 'GLM-4.6',
    provider: 'hosted',
    primaryRole: 'planner',
    contextWindowTokens: 200_000,
    inputPricePerMTokensMicros: 600_000,
    outputPricePerMTokensMicros: 2_200_000,
    capabilities: caps({ tools: true, jsonMode: true, cache: true }),
    availability: 'available',
    isDefault: true,
    notes: 'Primary workhorse. Plans tool chains, holds pinned constraints, strong structured output.',
  },
  {
    slug: 'glm-4.5-air',
    displayName: 'GLM-4.5 Air',
    provider: 'hosted',
    primaryRole: 'fast',
    contextWindowTokens: 128_000,
    inputPricePerMTokensMicros: 100_000,
    outputPricePerMTokensMicros: 400_000,
    capabilities: caps({ jsonMode: true, cache: true }),
    availability: 'available',
    isDefault: true,
    notes: 'Latency-optimized tier for titles, classification echoes and cheap parse jobs.',
  },
  {
    slug: 'claude-opus-4.5',
    displayName: 'Claude Opus 4.5',
    provider: 'hosted',
    primaryRole: 'reasoner',
    contextWindowTokens: 200_000,
    inputPricePerMTokensMicros: 5_000_000,
    outputPricePerMTokensMicros: 25_000_000,
    capabilities: caps({ tools: true, jsonMode: true, reasoning: true, cache: true }),
    availability: 'available',
    isDefault: true,
    notes: 'Deep reasoning escalation for reconciliation, ambiguity and high-stakes planning.',
  },
  {
    slug: 'claude-sonnet-4.5',
    displayName: 'Claude Sonnet 4.5',
    provider: 'hosted',
    primaryRole: 'synthesizer',
    contextWindowTokens: 200_000,
    inputPricePerMTokensMicros: 1_200_000,
    outputPricePerMTokensMicros: 6_000_000,
    capabilities: caps({ tools: true, jsonMode: true, cache: true }),
    availability: 'available',
    isDefault: true,
    notes: 'Long-form synthesis and report drafting with tight instruction following.',
  },
  {
    slug: 'gpt-5.2',
    displayName: 'GPT-5.2',
    provider: 'hosted',
    primaryRole: 'planner',
    contextWindowTokens: 400_000,
    inputPricePerMTokensMicros: 2_500_000,
    outputPricePerMTokensMicros: 10_000_000,
    capabilities: caps({ tools: true, jsonMode: true, cache: true }),
    availability: 'available',
    isDefault: false,
    notes: 'Planner fallback for degraded primaries. Wide context for whole-repo planning.',
  },
  {
    slug: 'deepseek-v3.2',
    displayName: 'DeepSeek V3.2',
    provider: 'hosted',
    primaryRole: 'synthesizer',
    contextWindowTokens: 128_000,
    inputPricePerMTokensMicros: 280_000,
    outputPricePerMTokensMicros: 420_000,
    capabilities: caps({ jsonMode: true, reasoning: true }),
    availability: 'available',
    isDefault: false,
    notes: 'Cost-efficient synthesizer alternative. Emits reasoning before the answer.',
  },
  {
    slug: 'gemini-3-pro',
    displayName: 'Gemini 3 Pro',
    provider: 'hosted',
    primaryRole: 'parser',
    contextWindowTokens: 1_000_000,
    inputPricePerMTokensMicros: 1_250_000,
    outputPricePerMTokensMicros: 5_000_000,
    capabilities: caps({ vision: true, tools: true, jsonMode: true, cache: true }),
    availability: 'available',
    isDefault: false,
    notes: 'Vision-capable tier for multimodal page models and screenshot extraction.',
  },
  {
    slug: 'llama-3.3-70b-local',
    displayName: 'Llama 3.3 70B (local)',
    provider: 'local',
    primaryRole: 'parser',
    contextWindowTokens: 128_000,
    inputPricePerMTokensMicros: 0,
    outputPricePerMTokensMicros: 0,
    capabilities: caps({ jsonMode: true }),
    availability: 'available',
    isDefault: false,
    notes: 'Local parser tier with zero marginal cost for untrusted-content parsing.',
  },
];

/** Ordered failover chains by role. */
export const ROLE_FALLBACK_CHAINS: Readonly<Record<ModelRole, readonly string[]>> = {
  planner: ['glm-4.6', 'gpt-5.2', 'claude-opus-4.5'],
  synthesizer: ['claude-sonnet-4.5', 'glm-4.6', 'deepseek-v3.2'],
  parser: ['glm-4.5-air', 'llama-3.3-70b-local', 'glm-4.6'],
  fast: ['glm-4.5-air', 'glm-4.6', 'claude-sonnet-4.5'],
  reasoner: ['claude-opus-4.5', 'glm-4.6', 'gpt-5.2'],
  embedder: ['glm-4.5-air', 'llama-3.3-70b-local'],
};

/** All slugs present in the seed constellation. */
export const MODEL_SEED_SLUGS: readonly string[] = MODEL_SEEDS.map((model) => model.slug);

/** Look up a seed by slug. */
export function modelSeedBySlug(slug: string): ModelSeed | null {
  return MODEL_SEEDS.find((model) => model.slug === slug) ?? null;
}

function modelSeedByName(name: string): ModelSeed | null {
  return MODEL_SEEDS.find((model) => model.displayName === name) ?? null;
}

/**
 * Persistable form of a seed. The model store keeps only identity and an
 * enabled flag; richer metadata stays in this registry and is rejoined by id.
 */
export interface LlmModelRow {
  readonly id: string;
  readonly slug: string;
  readonly displayName: string;
  readonly provider: string;
  readonly primaryRole: string;
  readonly contextWindowTokens: number;
  readonly inputPricePerMTokensMicros: number;
  readonly outputPricePerMTokensMicros: number;
  readonly capabilitiesJson: string;
  readonly availability: string;
  readonly isDefault: boolean;
  readonly notes: string;
}

/** Parse a capabilities JSON string defensively (defaults to all false). */
export function parseCapabilities(json: string): ModelCapabilities {
  try {
    const raw: unknown = JSON.parse(json);
    if (typeof raw !== 'object' || raw === null) return { ...CAP_NONE };
    const record = raw as Record<string, unknown>;
    const flag = (key: keyof ModelCapabilities): boolean =>
      typeof record[key] === 'boolean' ? (record[key] as boolean) : false;
    return {
      vision: flag('vision'),
      tools: flag('tools'),
      jsonMode: flag('jsonMode'),
      reasoning: flag('reasoning'),
      cache: flag('cache'),
    };
  } catch {
    return { ...CAP_NONE };
  }
}

function toRole(value: string): ModelRole {
  switch (value) {
    case 'planner':
    case 'parser':
    case 'synthesizer':
    case 'fast':
    case 'reasoner':
    case 'embedder':
      return value;
    default:
      return 'parser';
  }
}

function toAvailability(value: string): ModelAvailability {
  return value === 'unavailable' || value === 'disabled' ? value : 'available';
}

/** Map a rich model row to the wire-facing view. */
export function rowToModelView(row: LlmModelRow): LlmModelView {
  return {
    id: row.id,
    slug: row.slug,
    displayName: row.displayName,
    provider: row.provider,
    primaryRole: toRole(row.primaryRole),
    contextWindowTokens: row.contextWindowTokens,
    inputPricePerMTokensMicros: row.inputPricePerMTokensMicros,
    outputPricePerMTokensMicros: row.outputPricePerMTokensMicros,
    capabilities: parseCapabilities(row.capabilitiesJson),
    availability: toAvailability(row.availability),
    isDefault: row.isDefault,
    notes: row.notes,
  };
}

/** Map a seed to the view shape used before persistence. */
export function seedToModelView(seed: ModelSeed): LlmModelView {
  return {
    id: `seed:${seed.slug}`,
    slug: seed.slug,
    displayName: seed.displayName,
    provider: seed.provider,
    primaryRole: seed.primaryRole,
    contextWindowTokens: seed.contextWindowTokens,
    inputPricePerMTokensMicros: seed.inputPricePerMTokensMicros,
    outputPricePerMTokensMicros: seed.outputPricePerMTokensMicros,
    capabilities: seed.capabilities,
    availability: seed.availability,
    isDefault: seed.isDefault,
    notes: seed.notes,
  };
}

/** Turn a seed into the record stored by the persistence port. */
export function seedToModelRecord(seed: ModelSeed): LlmModelRecord {
  const now = new Date().toISOString();
  return {
    id: seed.slug,
    createdAt: now,
    updatedAt: now,
    provider: seed.provider,
    name: seed.displayName,
    enabled: seed.availability === 'available',
  };
}

/** Rejoin a stored record with its registry metadata to produce a view. */
export function modelViewFromRecord(record: LlmModelRecord): LlmModelView {
  const seed = modelSeedBySlug(record.id) ?? modelSeedByName(record.name);
  const availability: ModelAvailability = record.enabled ? 'available' : 'disabled';
  if (seed !== null) return { ...seedToModelView(seed), id: record.id, availability };
  return {
    id: record.id,
    slug: record.id,
    displayName: record.name,
    provider: record.provider,
    primaryRole: 'parser',
    contextWindowTokens: 128_000,
    inputPricePerMTokensMicros: 600_000,
    outputPricePerMTokensMicros: 2_200_000,
    capabilities: caps({ jsonMode: true }),
    availability,
    isDefault: false,
    notes: '',
  };
}

/** Cost in micro-USD for a call, rounded to the nearest micro-dollar. */
export function computeCallCostMicros(
  inputPricePerMTokensMicros: number,
  outputPricePerMTokensMicros: number,
  tokensIn: number,
  tokensOut: number,
): number {
  const total = (tokensIn * inputPricePerMTokensMicros + tokensOut * outputPricePerMTokensMicros) / 1_000_000;
  return Math.round(Number.isFinite(total) ? total : 0);
}
