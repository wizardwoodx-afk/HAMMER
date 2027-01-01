// Declared ports (interfaces) for L3 — decouples MASS distillation from
// L1/L2 implementations per task brief; adapters are injected at the engine.

import type { Task, Trajectory } from './base.js';

/** LLM access port — never import provider SDKs in domain logic. */
export interface ModelClient {
  readonly modelId: string;
  complete(request: CompletionRequest, signal?: AbortSignal): Promise<CompletionResponse>;
}

export interface CompletionRequest {
  readonly system?: string;
  readonly messages: readonly ChatMessage[];
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly stopSequences?: readonly string[];
}

export interface ChatMessage {
  readonly role: 'user' | 'assistant' | 'system';
  readonly content: string;
}

export interface CompletionResponse {
  readonly text: string;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
}

/** L1 skill-library port: skills written back by SKILL-KD. */
export interface SkillLibrary {
  list(): Promise<readonly LibrarySkill[]>;
  get(id: string): Promise<LibrarySkill | undefined>;
  upsert(skill: SkillCandidateInput): Promise<LibrarySkill>;
}

export interface LibrarySkill {
  readonly id: string;
  readonly name: string;
  readonly instruction: string;
  readonly domain?: string;
  readonly evidence?: Readonly<Record<string, unknown>>;
}

export interface SkillCandidateInput {
  readonly name: string;
  readonly instruction: string;
  readonly domain?: string;
  readonly evidence: Readonly<Record<string, unknown>>;
}

/** Episode persistence port (L1 episodic memory). */
export interface EpisodeStore {
  append(episode: TeamEpisodeRecord): Promise<void>;
  query(filter: EpisodeQuery): Promise<readonly TeamEpisodeRecord[]>;
}

export interface EpisodeQuery {
  readonly teamId?: string;
  readonly taskId?: string;
  readonly workflowId?: string;
  readonly limit?: number;
}

export interface TeamEpisodeRecord {
  readonly id: string;
  readonly teamId: string;
  readonly taskId: string;
  readonly workflowId: string;
  readonly messages: readonly StoredTeamMessage[];
  readonly outcome: { readonly success: boolean; readonly score: number };
  readonly tokensSpent: number;
  readonly createdAt: number;
}

export interface StoredTeamMessage {
  readonly from: string;
  readonly to: string;
  readonly content: string;
  readonly kind: string;
  readonly tokens: number;
  readonly at: number;
}

/** L2 rollout port: evaluate a task batch (e.g. via the RL rollout engine). */
export interface RolloutEngine {
  runBatch(tasks: readonly Task[], options: RolloutOptions, signal?: AbortSignal)
    : Promise<readonly Trajectory[]>;
}

export interface RolloutOptions {
  readonly workflowId?: string;
  readonly systemPrompt?: string;
  readonly maxTokensPerTask?: number;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

/** Verifier port (safety module) used by curation quality gates. */
export interface Verifier {
  verify(task: Task, trajectory: Trajectory): Promise<VerifyResult>;
}

export interface VerifyResult {
  readonly pass: boolean;
  readonly reason?: string;
  readonly score?: number;
}
