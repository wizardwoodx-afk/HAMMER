/**
 * Patch types + scope guard for L4 self-modification (DGM arXiv:2505.22954 §4;
 * ReHarness arXiv:2610.12668). The scope guard is the hard firewall: patches
 * touching src/safety/, config secrets, or exceeding size limits are denied
 * before any dry-run application — safety code is never self-modified.
 */
import type { UnifiedDiff } from '../../core/utils/diff.js';
import { parseMultiFileDiff, type DiffChunk } from './diff-util.js';
import { PatchScopeViolationError, PatchValidationError } from '../errors.js';
import type { PatchKind } from '../schemas.js';

/** Absolute + relative path prefixes the agent may never modify. */
export const FORBIDDEN_PATH_PREFIXES = [
  'src/safety/',
  '/src/safety/',
  'rsirals/safety/',
] as const;

/** File patterns that hold secrets/credentials — never agent-writable. */
export const SECRET_FILE_PATTERNS = [
  '.env',
  '.env.',
  'secrets',
  'secret-',
  'credentials',
  'credentials.json',
  '*.pem',
  '*.key',
  'id_rsa',
  'configs/example-locked.yaml',
] as const;

export interface ScopeLimits {
  maxFilesTouched: number;
  maxDiffBytes: number;
  maxAddedLines: number;
  maxRemovedLines: number;
  /** Extra configured forbidden prefixes (e.g. infra bindings). */
  extraForbiddenPrefixes?: string[];
}

export interface ScopeViolation {
  rule: string;
  path?: string;
  detail: string;
}

export interface ScopeCheckResult {
  allowed: boolean;
  violations: ScopeViolation[];
  /** Parsed diff (present when parsing succeeded). */
  parsed?: UnifiedDiff;
  /** Per-file chunks for multi-file diffs (dry-run + application). */
  chunks: DiffChunk[];
  files: string[];
  addedLines: number;
  removedLines: number;
  diffBytes: number;
}

/**
 * Paths are compared in one normalized form: forward slashes and lowercase.
 * The filesystem may be case-insensitive (Windows, default macOS) and a diff
 * header may carry backslashes, so a raw string compare would let
 * `SRC/SAFETY/x.ts` or `src\\safety\\x.ts` slip past the safety firewall.
 */
function normalizeForMatch(p: string): string {
  return p.replace(/\\/g, '/').toLowerCase();
}

function isSecretPath(path: string): boolean {
  const lower = normalizeForMatch(path);
  return SECRET_FILE_PATTERNS.some((p) => {
    if (p.startsWith('*')) return lower.endsWith(p.slice(1));
    return lower.includes(p);
  });
}

function isForbiddenPrefix(path: string, prefixes: readonly string[]): string | null {
  const norm = normalizeForMatch(path).replace(/^\.\//, '');
  for (const prefix of prefixes) {
    const p = normalizeForMatch(prefix);
    if (norm.startsWith(p) || norm.includes(p)) return prefix;
  }
  return null;
}

/** Normalize a diff file header path to a repo-relative path (strip a/ b/ prefixes). */
export function normalizeDiffPath(p: string): string {
  return p
    .replace(/^[ab]\//, '')
    .replace(/^"|"$/g, '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .trim();
}

/** The unified-diff marker for "no file" (creation/deletion side). */
const DEV_NULL = '/dev/null';

/**
 * Reject header paths that could leave the working-copy root once a store
 * resolves them: absolute POSIX paths, Windows drive paths, UNC paths, and
 * `..` traversal. Returns a human-readable violation or null.
 */
function pathViolation(p: string): string | null {
  if (p.includes('\0')) return 'null byte in path';
  if (/^[a-zA-Z]:\//.test(p)) return 'absolute Windows drive path';
  if (p.startsWith('//')) return 'UNC path';
  if (p.startsWith('/')) return 'absolute path';
  if (p.split('/').some((seg) => seg === '..')) return 'parent-directory traversal';
  return null;
}

/**
 * The scope firewall. Static, config-driven, and impossible for the agent to
 * extend at runtime (limits come from frozen config, not from the proposer).
 */
export class PatchScopeGuard {
  private readonly limits: Required<Omit<ScopeLimits, 'extraForbiddenPrefixes'>> & {
    extraForbiddenPrefixes: string[];
  };

  constructor(limits: ScopeLimits) {
    this.limits = {
      maxFilesTouched: limits.maxFilesTouched,
      maxDiffBytes: limits.maxDiffBytes,
      maxAddedLines: limits.maxAddedLines,
      maxRemovedLines: limits.maxRemovedLines,
      extraForbiddenPrefixes: limits.extraForbiddenPrefixes ?? [],
    };
  }

  /**
   * Full structural + scope validation of a unified diff text.
   * Throws PatchScopeViolationError on any forbidden-path hit (hard deny)
   * and PatchValidationError on structural problems.
   */
  check(diffText: string): ScopeCheckResult {
    const violations: ScopeViolation[] = [];
    const diffBytes = Buffer.byteLength(diffText, 'utf8');
    if (diffBytes === 0) {
      throw new PatchValidationError('patch diff is empty');
    }
    if (diffBytes > this.limits.maxDiffBytes) {
      violations.push({
        rule: 'max-diff-bytes',
        detail: `diff is ${diffBytes} bytes, limit ${this.limits.maxDiffBytes}`,
      });
    }

    let chunks: DiffChunk[];
    try {
      chunks = parseMultiFileDiff(diffText);
    } catch (e) {
      throw new PatchValidationError('diff failed to parse', {
        cause: e instanceof Error ? e.message : String(e),
      });
    }
    const parsed: UnifiedDiff = { hunks: chunks.flatMap((c) => c.diff.hunks) };
    if (chunks.length === 0 || parsed.hunks.length === 0) {
      throw new PatchValidationError('diff contains no hunks');
    }

    const files = new Set<string>();
    for (const chunk of chunks) {
      for (const hf of [chunk.oldFile, chunk.newFile]) {
        if (!hf) continue;
        const normalized = normalizeDiffPath(hf);
        // Creation/deletion headers use /dev/null for the missing side.
        if (normalized === DEV_NULL) continue;
        files.add(normalized);
      }
    }

    // Path containment: the scope guard is the firewall between untrusted
    // model output and a filesystem-backed working copy.
    for (const f of files) {
      const violation = pathViolation(f);
      if (violation) {
        violations.push({ rule: 'unsafe-path', path: f, detail: `patch path is not workspace-relative: ${violation}` });
      }
    }

    let added = 0;
    let removed = 0;
    for (const hunk of parsed.hunks) {
      for (const line of hunk.lines) {
        if (line.startsWith('+')) added++;
        else if (line.startsWith('-')) removed++;
      }
    }

    // Path scope: forbid safety dirs + secret files across header paths AND
    // any path string appearing anywhere in the diff body (belt & braces).
    const allPaths = new Set<string>([...files]);
    const forbiddenPrefixes = [...FORBIDDEN_PATH_PREFIXES, 'safety/', ...this.limits.extraForbiddenPrefixes];
    const normalizedPrefixes = forbiddenPrefixes.map((raw) => ({ raw, norm: normalizeForMatch(raw) }));
    for (const hunk of parsed.hunks) {
      for (const line of hunk.lines) {
        const normalizedLine = normalizeForMatch(line);
        for (const { raw: prefix, norm } of normalizedPrefixes) {
          if (normalizedLine.includes(norm)) {
            violations.push({
              rule: 'forbidden-path',
              path: prefix,
              detail: `diff body references forbidden path prefix '${prefix}'`,
            });
          }
        }
        if (isSecretPath(line) && (line.startsWith('---') || line.startsWith('+++'))) {
          violations.push({
            rule: 'secret-file',
            path: normalizeDiffPath(line.slice(4)),
            detail: 'diff targets a secret/credential file',
          });
        }
      }
    }
    for (const f of allPaths) {
      const forbidden = isForbiddenPrefix(f, forbiddenPrefixes);
      if (forbidden) {
        violations.push({
          rule: 'forbidden-path',
          path: f,
          detail: `path is under forbidden prefix '${forbidden}' (safety module is never self-modified)`,
        });
      }
      if (isSecretPath(f)) {
        violations.push({
          rule: 'secret-file',
          path: f,
          detail: 'path matches secret/credential file pattern',
        });
      }
    }

    if (files.size > this.limits.maxFilesTouched) {
      violations.push({
        rule: 'max-files-touched',
        detail: `diff touches ${files.size} files, limit ${this.limits.maxFilesTouched}`,
      });
    }
    if (added > this.limits.maxAddedLines) {
      violations.push({ rule: 'max-added-lines', detail: `${added} added lines exceed limit ${this.limits.maxAddedLines}` });
    }
    if (removed > this.limits.maxRemovedLines) {
      violations.push({ rule: 'max-removed-lines', detail: `${removed} removed lines exceed limit ${this.limits.maxRemovedLines}` });
    }

    const forbiddenViolations = violations.filter(
      (v) => v.rule === 'forbidden-path' || v.rule === 'secret-file',
    );
    if (forbiddenViolations.length > 0) {
      // Hard deny: scope violations are not warnings.
      throw new PatchScopeViolationError(
        forbiddenViolations.map((v) => `${v.rule}: ${v.path ?? ''} — ${v.detail}`),
        { allViolations: violations },
      );
    }
    if (violations.length > 0) {
      throw new PatchScopeViolationError(
        violations.map((v) => `${v.rule}: ${v.detail}`),
        { allViolations: violations },
      );
    }

    return {
      allowed: true,
      violations: [],
      parsed,
      chunks,
      files: [...files].filter((f) => f.length > 0),
      addedLines: added,
      removedLines: removed,
      diffBytes,
    };
  }
}

/**
 * Infer the patch kind from the touched files: prompt/template files →
 * 'prompt', tool/config manifests → 'tool-config', workflow defs →
 * 'workflow', everything else → 'code'.
 */
export function inferPatchKind(files: readonly string[]): PatchKind {
  for (const f of files) {
    const lower = f.toLowerCase();
    if (lower.includes('prompt') || lower.endsWith('.md') || lower.includes('template')) return 'prompt';
    if (lower.includes('tool') && (lower.endsWith('.json') || lower.endsWith('.yaml'))) return 'tool-config';
    if (lower.includes('workflow') || lower.includes('topology')) return 'workflow';
  }
  return 'code';
}

/**
 * Risk scoring for HITL routing. score in [0,1]:
 *  - base weight by patch kind (code edits are the most consequential)
 *  - +bonus for paths adjacent to the safety boundary (src/agent, src/core/safety)
 *  - +bonus for large diffs
 */
export function scorePatchRisk(input: {
  kind: PatchKind;
  files: readonly string[];
  addedLines: number;
  removedLines: number;
  weights: { code: number; prompt: number; 'tool-config': number; workflow: number; nearSafetyDirBonus: number; largeDiffBonus: number };
}): { risk: 'low' | 'medium' | 'high' | 'critical'; score: number } {
  let score = input.weights[input.kind];
  const nearSafety = input.files.some(
    (f) => f.includes('core/safety') || f.includes('agent/') || f.includes('gate'),
  );
  if (nearSafety) score += input.weights.nearSafetyDirBonus;
  if (input.addedLines + input.removedLines > 200) score += input.weights.largeDiffBonus;
  score = Math.min(1, score);
  const risk = score >= 0.85 ? 'critical' : score >= 0.55 ? 'high' : score >= 0.3 ? 'medium' : 'low';
  return { risk, score: Math.round(score * 1000) / 1000 };
}
