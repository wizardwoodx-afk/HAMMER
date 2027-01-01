/**
 * SelfImpulse OS — kernel/config
 *
 * Single place where runtime knobs live. Defaults are production-sane;
 * overrides arrive via SELFIMPULSE_OS_* env vars (never per-request).
 * The data root defaults to `.data/os` inside the project; production
 * deployments point it at a dedicated encrypted volume.
 */

import type { Space } from "./space";

export interface OsLimits {
  /** Max agent-loop steps per task before forced stop. */
  maxSteps: number;
  /** Max tool calls per task. */
  maxToolCalls: number;
  /** Wall-clock budget per task, ms. */
  maxTaskMs: number;
  /** Max model spend per task, in recorded cost units (see model/budget). */
  maxTaskCostUnits: number;
  /** Identical consecutive failures tolerated before auto-stop. */
  identicalFailureLimit: number;
  /** Max memories recalled into one context build. */
  recallWindow: number;
  /** Max messages kept in the rolling context window. */
  contextTurns: number;
  /** Approval lifetime before it expires and must be re-requested. */
  approvalTtlMs: number;
  /** Checkpoint cadence for long tasks. */
  checkpointEverySteps: number;
}

export interface OsConfig {
  dataRoot: string;
  /** Master secret source for per-space key derivation (hex/base64). */
  keySecret: string;
  /** 'sim' always; 'zai' when the sandbox SDK is healthy; 'openai' for BYO. */
  modelDriver: "sim" | "zai" | "openai";
  modelBaseUrl: string | undefined;
  modelApiKey: string | undefined;
  limits: OsLimits;
  /** Screen-share privacy defaults (Home hides first, always). */
  shareHideDefault: boolean;
  /** Quiet hours defaults for Home notifications. */
  quietHours: { startHour: number; endHour: number };
}

const DEFAULT_LIMITS: OsLimits = {
  maxSteps: 24,
  maxToolCalls: 40,
  maxTaskMs: 300_000,
  maxTaskCostUnits: 5_000,
  identicalFailureLimit: 3,
  recallWindow: 8,
  contextTurns: 12,
  approvalTtlMs: 15 * 60_000,
  checkpointEverySteps: 6,
};

function envStr(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : undefined;
}

function envNum(name: string, fallback: number): number {
  const v = process.env[name];
  const n = v ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

/** Resolve config once per process (memoised; env is read at first call). */
let cached: OsConfig | null = null;

export function osConfig(): OsConfig {
  if (cached) return cached;
  const driverEnv = envStr("SELFIMPULSE_OS_MODEL");
  const driver: OsConfig["modelDriver"] =
    driverEnv === "zai" || driverEnv === "openai" || driverEnv === "sim" ? driverEnv : "zai";
  cached = {
    dataRoot: envStr("SELFIMPULSE_OS_DATA") ?? ".data/os",
    keySecret: envStr("SELFIMPULSE_OS_KEY") ?? "selfimpulse-dev-root-secret",
    modelDriver: driver,
    modelBaseUrl: envStr("SELFIMPULSE_OS_MODEL_URL"),
    modelApiKey: envStr("SELFIMPULSE_OS_MODEL_KEY"),
    limits: {
      ...DEFAULT_LIMITS,
      maxSteps: envNum("SELFIMPULSE_OS_MAX_STEPS", DEFAULT_LIMITS.maxSteps),
      maxToolCalls: envNum("SELFIMPULSE_OS_MAX_TOOLS", DEFAULT_LIMITS.maxToolCalls),
      maxTaskMs: envNum("SELFIMPULSE_OS_MAX_MS", DEFAULT_LIMITS.maxTaskMs),
      maxTaskCostUnits: envNum("SELFIMPULSE_OS_MAX_COST", DEFAULT_LIMITS.maxTaskCostUnits),
    },
    shareHideDefault: true,
    quietHours: { startHour: 22, endHour: 7 },
  };
  return cached;
}

/** Storage root for one space — the physical edge of the wall. */
export function spaceDataRoot(dataRoot: string, space: Space): string {
  return `${dataRoot.replace(/\/$/, "")}/${space}`;
}
