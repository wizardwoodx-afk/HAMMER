/**
 * Sandbox resource limits + validation. CPU time, wall-clock time, memory
 * (via ulimit exec wrappers on POSIX), fd count, output size, and process
 * count. Limits are validated at construction (no zero/negative) and
 * translated into `ulimit`-style shell preambles and Node spawn options.
 */
import { SandboxPolicyError } from '../errors.js';

export interface ResourceLimits {
  /** Wall-clock timeout in ms (hard kill). */
  timeoutMs: number;
  /** Max CPU time in ms (ulimit -t, seconds granularity). */
  cpuTimeMs?: number;
  /** Max memory in MB (ulimit -v approximation). */
  memoryMb?: number;
  /** Max open file descriptors (ulimit -n). */
  maxFileDescriptors?: number;
  /** Max stdout+stderr bytes. */
  maxOutputBytes: number;
  /** Max input bytes piped to stdin. */
  maxInputBytes?: number;
  /** Max spawned processes (ulimit -u where available). */
  maxProcesses?: number;
}

/** Validate limits; throws SandboxPolicyError on invalid values. */
export function validateLimits(limits: ResourceLimits): void {
  if (!Number.isFinite(limits.timeoutMs) || limits.timeoutMs <= 0) {
    throw new SandboxPolicyError('timeoutMs must be positive', { timeoutMs: limits.timeoutMs });
  }
  if (!Number.isFinite(limits.maxOutputBytes) || limits.maxOutputBytes <= 0) {
    throw new SandboxPolicyError('maxOutputBytes must be positive', { maxOutputBytes: limits.maxOutputBytes });
  }
  if (limits.maxOutputBytes > 64 * 1024 * 1024) {
    throw new SandboxPolicyError('maxOutputBytes exceeds 64MiB safety ceiling', { maxOutputBytes: limits.maxOutputBytes });
  }
  const optional: Array<[string, number | undefined]> = [['cpuTimeMs', limits.cpuTimeMs], ['memoryMb', limits.memoryMb], ['maxFileDescriptors', limits.maxFileDescriptors], ['maxProcesses', limits.maxProcesses], ['maxInputBytes', limits.maxInputBytes]];
  for (const [name, v] of optional) {
    if (v !== undefined && (!Number.isFinite(v) || v <= 0)) {
      throw new SandboxPolicyError(`${name} must be positive when set`, { value: v });
    }
  }
}

/** Generate a POSIX ulimit preamble for `sh -c` execution. */
export function ulimitPreamble(limits: ResourceLimits): string {
  const parts: string[] = [];
  if (limits.cpuTimeMs !== undefined) parts.push(`ulimit -t ${Math.max(1, Math.ceil(limits.cpuTimeMs / 1000))}`);
  if (limits.memoryMb !== undefined) parts.push(`ulimit -v ${Math.round(limits.memoryMb * 1024)}`);
  if (limits.maxFileDescriptors !== undefined) parts.push(`ulimit -n ${Math.floor(limits.maxFileDescriptors)}`);
  if (limits.maxProcesses !== undefined) parts.push(`ulimit -u ${Math.floor(limits.maxProcesses)}`);
  if (limits.maxInputBytes !== undefined) parts.push(`ulimit -f ${Math.max(1, Math.ceil(limits.maxInputBytes / 1024))}`);
  return parts.length > 0 ? parts.join('; ') + '; ' : '';
}

/** Clamp an output buffer to maxOutputBytes, tracking truncation. */
export function capOutput(buf: Buffer, maxBytes: number): { text: string; truncated: boolean; bytes: number } {
  if (buf.length <= maxBytes) return { text: buf.toString('utf8'), truncated: false, bytes: buf.length };
  return { text: buf.subarray(0, maxBytes).toString('utf8'), truncated: true, bytes: maxBytes };
}

/** Safe environment for child processes: minimal, allowlisted keys. */
export function sanitizeEnv(extra: Record<string, string> = {}): Record<string, string> {
  const allowedKeys = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'NODE_OPTIONS'];
  const env: Record<string, string> = {};
  for (const k of allowedKeys) {
    const v = process.env[k];
    if (v !== undefined && k !== 'NODE_OPTIONS') env[k] = v;
  }
  for (const [k, v] of Object.entries(extra)) {
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) env[k] = v;
  }
  return env;
}
