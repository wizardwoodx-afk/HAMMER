// Procedural learning helpers.
//
// Trigger signatures cluster repeated attempts, Wilson bounds give a
// conservative confidence estimate, and lifecycle classification maps the
// evidence to a status. No storage is touched here.

import { stableStringify } from '../shared/json';
import { fnv1a } from '../shared/ids';
import { clamp01, roundTo, type CognitionConfig, type JsonObject, type SkillStatus } from './types';

/** Argument keys that must not influence a trigger signature. */
const VOLATILE_KEYS: ReadonlySet<string> = new Set([
  'attempt', 'attempts', 'startedat', 'finishedat', 'callid', 'id', 'ts',
  'deadline', 'deadlineat', 'nonce', 'seed', 'timestamp', 'traceid', 'spanid',
  'requestid', 'correlationid', 'random', 'now',
]);

/** Canonical signature for one repeated attempt. */
export function triggerSignature(tool: string, args?: JsonObject): string {
  const clean = tool.trim().toLowerCase();
  const payload: JsonObject = {};
  if (args !== undefined && args !== null && typeof args === 'object') {
    for (const [key, value] of Object.entries(args)) {
      if (VOLATILE_KEYS.has(key.toLowerCase())) continue;
      payload[key] = value;
    }
  }
  return `${clean}::${(fnv1a(stableStringify(payload)) >>> 0).toString(36)}`;
}

/** Wilson score interval lower bound for a success rate. */
export function wilsonLowerBound(successes: number, observations: number, z: number = 1.96): number {
  const n = Math.max(0, observations);
  if (n === 0) return 0;
  const s = Math.min(n, Math.max(0, successes));
  const p = s / n;
  const zz = Math.max(0, z * z);
  if (zz === 0) return roundTo(clamp01(p), 4);
  const denominator = 1 + zz / n;
  const center = (p + zz / (2 * n)) / denominator;
  const half = (z / denominator) * Math.sqrt((p * (1 - p)) / n + zz / (4 * n * n));
  return roundTo(clamp01(center - half), 4);
}

/** Maximum-likelihood success rate. */
export function successRateOf(successes: number, observations: number): number {
  const n = Math.max(0, observations);
  if (n === 0) return 0;
  return roundTo(clamp01(Math.min(n, Math.max(0, successes)) / n), 4);
}

/** Evidence used by lifecycle classification. */
export interface SkillEvidence {
  readonly successes: number;
  readonly observations: number;
  readonly confidence: number;
  readonly status: SkillStatus;
}

/** Recompute a procedure's lifecycle status from its evidence. */
export function classifySkill(row: SkillEvidence, config: CognitionConfig): SkillStatus {
  if (row.status === 'retired') return 'retired';
  const n = row.observations;
  const rate = successRateOf(row.successes, n);
  if (n >= config.skillDemoteObservations && rate < config.skillDemoteSuccessRate) return 'demoted';
  if (n >= config.skillMasterObservations && row.confidence >= config.skillMasterConfidence) return 'mastered';
  if (n >= config.skillPromoteObservations && row.confidence >= config.skillPromoteConfidence) return 'active';
  return 'candidate';
}

/** Recompute confidence from successes and observations. */
export function confidenceOf(successes: number, observations: number, z?: number): number {
  return wilsonLowerBound(successes, observations, z);
}
