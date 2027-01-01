// L3 base types + deterministic helpers. The shared rsirals-core Trajectory
// is episode-centric; L3 curates a flattened step-stream view, so this module
// declares the canonical L3-facing records (single source for the module).
// Cross-module conversion happens at the engine boundary (engine-adapters).

import { AbortedError } from './errors.js';

export type TaskId = string;
export type TrajectoryId = string;
export type SkillId = string;
export type AgentRoleName = string;

/** A single step inside an agent trajectory. */
export interface TrajectoryStep {
  readonly index: number;
  readonly role: AgentRoleName;
  readonly action: string;
  readonly observation?: string;
  readonly thought?: string;
  readonly tokensIn: number;
  readonly tokensOut: number;
}

/** Outcome of a scored episode. */
export interface Outcome {
  readonly success: boolean;
  readonly score: number; // normalized 0..1
  readonly verifierPass?: boolean;
  readonly qualityScore?: number;
}

/** Canonical L3 trajectory record flowing through curation/distillation. */
export interface Trajectory {
  readonly id: TrajectoryId;
  readonly taskId: TaskId;
  readonly steps: readonly TrajectoryStep[];
  readonly outcome: Outcome;
  readonly tokensSpent: number;
  readonly createdAt: number;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

/** Task fed to teams / rollouts / curation. */
export interface Task {
  readonly id: TaskId;
  readonly description: string;
  readonly domain?: string;
  readonly difficulty?: 'easy' | 'medium' | 'hard';
  readonly input?: Readonly<Record<string, unknown>>;
  readonly expected?: string;
}

/** Rough token estimate (chars/4) — consistent across modules. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Monotonic id generator, process-local. */
let idCounter = 0;
export function newId(prefix: string): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}`;
}

/** FNV-1a 32-bit hash — deterministic across processes. */
export function fnv1a(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Deterministic seeded RNG (mulberry32) for reproducible evolution. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

export function mean(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

export function checkAbort(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new AbortedError();
}
