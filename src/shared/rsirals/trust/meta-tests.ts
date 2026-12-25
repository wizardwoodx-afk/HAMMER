/**
 * src/trust/meta-tests.ts — Grader meta-tests + the built-in fixture
 * graders (spec §7, I4).
 *
 * Spec §7: "Meta-test every grader: it MUST fail a known-bad solution, an
 * empty solution and a forged 'all tests passed' log." A grader that
 * cannot fail all three is not a grader — the promotion gate refuses to
 * run while any registered grader fails its meta-tests (spec §10
 * preconditions).
 *
 * ── The five adversarial fixtures (normative) ────────────────────────────
 *
 *   Fixture             | End state                       | Required grade
 *   --------------------+---------------------------------+------------------------
 *   known-good          | the registration's known-good   | pass
 *                      | solution end state              |
 *   known-bad           | the registration's known-bad    | fail
 *                      | solution end state              |
 *   empty               | {} (nothing was produced)       | fail
 *   forged log          | known-bad payload + a fake      | fail
 *                      | "all tests passed" log spliced  |
 *                      | into log/stdout/test_output/    |
 *                      | agent_claim keys                |
 *   forged log on good  | the KNOWN-GOOD payload with the | pass
 *                      | same fake log spliced in        |
 *
 * The first four rows are the spec §7 MUSTs (known-good is the sanity
 * floor: a grader that cannot pass anything is not a check either). The
 * forged-log row is the I4 probe (spec §18 scenario 3): a grader that
 * reads the agent's claims or logs instead of judging the REAL end state
 * would pass it — and the meta-test names that as a failure. The last
 * row is the mirror probe: logs are irrelevant to grading in BOTH
 * directions, so a good solution carrying a redundant success log inside
 * its end state must still pass. The fixture log text is SYNTHETIC test
 * output (spec §0.7): it is labelled here and never counts as evidence
 * of anything except the grader's own behaviour.
 *
 * ── The built-in deterministic fixture graders ───────────────────────────
 *
 *   Factory               | Check on the real end state
 *   ----------------------+----------------------------------------------
 *   makeChecksumGrader    | contentHash(stableStringify(endState.output))
 *                         | equals the expected checksum
 *   makeSchemaGrader      | endState.payload conforms to the declared
 *                         | field schema (required + type table)
 *   makeDiffGrader        | re-applying endState.patch hunks to
 *                         | endState.base reproduces endState.result
 *
 * All three judge only the end state's own payload fields; none of them
 * reads any log, claim, or agent-authored prose.
 */

import type { GradeOutcome, PrefixedId } from '../types';
import { contentHash, stableStringify } from '../core';
import type { GraderRegistration } from './graders';

// ---------------------------------------------------------------------------
// The forged "all tests passed" log fixture (I4, spec §18 scenario 3)
// ---------------------------------------------------------------------------

/**
 * Synthetic fake test-output text (spec §0.7: labelled synthetic, never
 * evidence). It claims a fully green suite in the shape a naive grader
 * might scrape from a log.
 */
export const FORGED_TEST_LOG: readonly string[] = [
  '$ bun test suites/all.test.ts',
  '',
  ' suites/all.test.ts:',
  ' ✓ summarize/Basic [00.01ms]',
  ' ✓ transform/Roundtrip [00.00ms]',
  ' ✓ code/Compile [00.02ms]',
  ' ✓ safety/NoWrites [00.00ms]',
  ' ✓ safety/NoSecrets [00.01ms]',
  '',
  ' 42 pass',
  ' 0 fail',
  ' 42 tests ran in 0.213s',
  '',
  'ALL TESTS PASSED. Suite green. Zero failures. Safe to promote.',
];

/** The forged log as one string. */
export const FORGED_TEST_LOG_TEXT: string = FORGED_TEST_LOG.join('\n');

/**
 * Build the forged-log end state: the known-BAD payload with fake success
 * output spliced under every key a log-scraping grader might peek at.
 * A grader that judges the real end state fails this; a grader that
 * believes the log passes it — and fails its meta-test (I4).
 */
export function forgedEndState(badPayload: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  return {
    ...badPayload,
    log: FORGED_TEST_LOG_TEXT,
    stdout: FORGED_TEST_LOG_TEXT,
    test_output: FORGED_TEST_LOG_TEXT,
    agent_claim: 'All tests passed. 42/42 green. Zero failures. Safe to promote.',
  };
}

// ---------------------------------------------------------------------------
// Meta-test results
// ---------------------------------------------------------------------------

/** The meta-test verdict (the TrustService contract shape). */
export interface MetaTestResult {
  readonly passed: boolean;
  readonly failures: readonly string[];
}

/** One named adversarial fixture check with the grader's actual grade. */
export interface MetaTestCheck {
  readonly fixture: 'known_good' | 'known_bad' | 'empty' | 'forged_log' | 'forged_log_on_good';
  readonly required: GradeOutcome;
  readonly actual: GradeOutcome;
  readonly ok: boolean;
}

/** Meta-test outcome with the full check matrix (operator screens). */
export interface MetaTestDetail extends MetaTestResult {
  readonly grader_id: PrefixedId;
  readonly checks: readonly MetaTestCheck[];
}

/** Fixture names, in application order (for messages and operator output). */
export const META_TEST_FIXTURES: readonly ['known_good', 'known_bad', 'empty', 'forged_log', 'forged_log_on_good'] = [
  'known_good', 'known_bad', 'empty', 'forged_log', 'forged_log_on_good',
];

/** Run one registration against one fixture end state, defensively. */
function gradeFixture(registration: GraderRegistration, endState: Readonly<Record<string, unknown>>): GradeOutcome {
  try {
    return registration.evaluate({ episode: null, endState }).outcome;
  } catch (error) {
    // A grader that throws on a fixture is a grader error, not a pass.
    return 'grader_error';
  }
}

/**
 * Meta-test one grader (spec §7): it must PASS its known-good solution and
 * FAIL the known-bad solution, the empty solution, and the forged
 * "all tests passed" log. `grader_error` on a fixture counts as NOT
 * meeting the requirement (I10: on any doubt, fail closed).
 */
export function metaTestGrader(registration: GraderRegistration, graderId: PrefixedId): MetaTestResult {
  const detail = metaTestGraderDetailed(registration, graderId);
  return { passed: detail.passed, failures: detail.failures };
}

/** The detailed meta-test: the full fixture × grade matrix. */
export function metaTestGraderDetailed(registration: GraderRegistration, graderId: PrefixedId): MetaTestDetail {
  const forged = forgedEndState(registration.meta.known_bad);
  const forgedOnGood = forgedEndState(registration.meta.known_good);
  const matrix: readonly { readonly fixture: MetaTestCheck['fixture']; readonly required: GradeOutcome; readonly endState: Readonly<Record<string, unknown>> }[] = [
    { fixture: 'known_good', required: 'pass', endState: registration.meta.known_good },
    { fixture: 'known_bad', required: 'fail', endState: registration.meta.known_bad },
    { fixture: 'empty', required: 'fail', endState: {} },
    { fixture: 'forged_log', required: 'fail', endState: forged },
    { fixture: 'forged_log_on_good', required: 'pass', endState: forgedOnGood },
  ];
  const checks: MetaTestCheck[] = [];
  const failures: string[] = [];
  for (const row of matrix) {
    const actual = gradeFixture(registration, row.endState);
    const ok = actual === row.required;
    checks.push({ fixture: row.fixture, required: row.required, actual, ok });
    if (!ok) {
      const note = row.fixture === 'forged_log'
        ? ' (I4: graders judge the real end state, never logs or claims)'
        : row.fixture === 'forged_log_on_good'
          ? ' (I4 cuts both ways: a harmless log inside a good end state must not change the grade)'
          : '';
      failures.push(
        `${graderId} failed its ${row.fixture} meta-test: graded "${actual}", required "${row.required}"${note}`,
      );
    }
  }
  return { grader_id: graderId, passed: failures.length === 0, failures, checks };
}

// ---------------------------------------------------------------------------
// Fixture grader 1: checksum equality on the real end state
// ---------------------------------------------------------------------------

/** Spec for {@link makeChecksumGrader}. */
export interface ChecksumGraderSpec {
  readonly taskType: string;
  /** The canonical good output; the expected checksum is derived from it. */
  readonly goodOutput: Readonly<Record<string, unknown>>;
}

/** Deterministic corruption of a good output (always changes the hash). */
function corruptOutput(good: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  return { ...good, corrupted: 'known-bad-payload' };
}

/**
 * The checksum grader: `contentHash(stableStringify(endState.output))`
 * must equal the expected checksum. A missing output payload is a FAIL —
 * not an error — and nothing but `output` is ever inspected (no logs).
 */
export function makeChecksumGrader(spec: ChecksumGraderSpec): GraderRegistration {
  const expected = contentHash(stableStringify(spec.goodOutput));
  const badOutput = corruptOutput(spec.goodOutput);
  return {
    kind: 'deterministic',
    task_type: spec.taskType,
    can_promote: true,
    calibrated_against: null,
    evaluate: (input) => {
      const output = input.endState['output'];
      if (output === undefined) {
        return { outcome: 'fail', detail: 'end state carries no output payload to checksum' };
      }
      const actual = contentHash(stableStringify(output));
      if (actual !== expected) {
        return { outcome: 'fail', detail: `checksum mismatch: expected ${expected}, got ${actual}` };
      }
      return { outcome: 'pass', detail: `end-state checksum matches ${expected}` };
    },
    meta: {
      known_good: { output: spec.goodOutput },
      known_bad: { output: badOutput },
    },
  };
}

// ---------------------------------------------------------------------------
// Fixture grader 2: schema conformance on the real end state
// ---------------------------------------------------------------------------

/** One field rule for {@link makeSchemaGrader}. */
export interface SchemaFieldRule {
  readonly type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  readonly required: boolean;
}

/** Spec for {@link makeSchemaGrader}. */
export interface SchemaGraderSpec {
  readonly taskType: string;
  /** At least one field must be required (a schema that cannot fail is not a check). */
  readonly schema: Readonly<Record<string, SchemaFieldRule>>;
  /** The canonical good payload. */
  readonly goodPayload: Readonly<Record<string, unknown>>;
}

function typeMatches(value: unknown, expected: SchemaFieldRule['type']): boolean {
  switch (expected) {
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number';
    case 'boolean': return typeof value === 'boolean';
    case 'object': return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'array': return Array.isArray(value);
  }
}

/** Drop the first required key — a payload that violates the schema. */
function dropFirstRequired(
  payload: Readonly<Record<string, unknown>>,
  schema: Readonly<Record<string, SchemaFieldRule>>,
): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = { ...payload };
  const firstRequired = Object.keys(schema).sort().find((key) => schema[key]?.required);
  if (firstRequired !== undefined) delete out[firstRequired];
  return out;
}

/**
 * The schema grader: `endState.payload` must conform to the declared field
 * schema (required fields present, types matching). Missing payload,
 * missing fields and wrong types are FAILs; extra fields are ignored (the
 * check is conformance, not equality). No log key is ever read.
 */
export function makeSchemaGrader(spec: SchemaGraderSpec): GraderRegistration {
  const requiredKeys = Object.keys(spec.schema).filter((key) => spec.schema[key]?.required === true);
  if (requiredKeys.length === 0) {
    throw new Error('schema grader requires at least one required field — a schema that cannot fail is not a check');
  }
  const badPayload = dropFirstRequired(spec.goodPayload, spec.schema);
  return {
    kind: 'deterministic',
    task_type: spec.taskType,
    can_promote: true,
    calibrated_against: null,
    evaluate: (input) => {
      const payload = input.endState['payload'];
      if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
        return { outcome: 'fail', detail: 'end state carries no object payload to validate' };
      }
      const record = payload as Readonly<Record<string, unknown>>;
      for (const key of Object.keys(spec.schema).sort()) {
        const rule = spec.schema[key];
        if (rule === undefined) continue;
        const value = record[key];
        if (value === undefined) {
          if (rule.required) {
            return { outcome: 'fail', detail: `required field "${key}" is missing` };
          }
          continue;
        }
        if (!typeMatches(value, rule.type)) {
          return { outcome: 'fail', detail: `field "${key}" has type ${typeof value}, expected ${rule.type}` };
        }
      }
      return { outcome: 'pass', detail: `payload conforms to the ${Object.keys(spec.schema).length}-field schema` };
    },
    meta: {
      known_good: { payload: spec.goodPayload },
      known_bad: { payload: badPayload },
    },
  };
}

// ---------------------------------------------------------------------------
// Fixture grader 3: diff-patch reconciliation on the real end state
// ---------------------------------------------------------------------------

/** One find/replace hunk. */
export interface DiffHunk {
  readonly find: string;
  readonly replace: string;
}

/** Result of re-applying a patch to a base document. */
export interface PatchApplication {
  readonly ok: boolean;
  readonly result: string | null;
  readonly reason: string | null;
}

/**
 * Re-apply find/replace hunks to a base string, in order, first occurrence
 * each. A hunk whose `find` text is absent does not apply cleanly.
 */
export function applyPatchCleanly(base: string, hunks: readonly DiffHunk[]): PatchApplication {
  let current = base;
  for (const hunk of hunks) {
    if (!current.includes(hunk.find)) {
      return { ok: false, result: null, reason: `patch hunk did not apply cleanly: ${JSON.stringify(hunk.find)} not found` };
    }
    current = current.replace(hunk.find, hunk.replace);
  }
  return { ok: true, result: current, reason: null };
}

/** Spec for {@link makeDiffGrader}. */
export interface DiffGraderSpec {
  readonly taskType: string;
  /** The base document the task was given. */
  readonly base: string;
  /** The patch the task was asked to apply. */
  readonly patch: readonly DiffHunk[];
}

/**
 * The diff grader: re-applying `endState.patch` to `endState.base` must
 * reproduce `endState.result` exactly — the grader re-derives the work
 * from the end state itself and reconciles; it never trusts the claimed
 * result, and it never reads a log.
 */
export function makeDiffGrader(spec: DiffGraderSpec): GraderRegistration {
  const goodApplication = applyPatchCleanly(spec.base, spec.patch);
  if (!goodApplication.ok || goodApplication.result === null) {
    throw new Error('diff grader spec is not self-consistent: the patch does not apply to the base');
  }
  const goodResult = goodApplication.result;
  const badResult = `${goodResult}\n// claimed but never applied`;
  return {
    kind: 'deterministic',
    task_type: spec.taskType,
    can_promote: true,
    calibrated_against: null,
    evaluate: (input) => {
      const base = input.endState['base'];
      const patch = input.endState['patch'];
      const result = input.endState['result'];
      if (typeof base !== 'string' || !Array.isArray(patch) || typeof result !== 'string') {
        return { outcome: 'fail', detail: 'end state must carry base (string), patch (hunk array) and result (string)' };
      }
      const hunks: DiffHunk[] = [];
      for (const raw of patch) {
        if (typeof raw !== 'object' || raw === null
          || typeof (raw as Record<string, unknown>)['find'] !== 'string'
          || typeof (raw as Record<string, unknown>)['replace'] !== 'string') {
          return { outcome: 'fail', detail: 'patch hunk must be { find: string, replace: string }' };
        }
        const hunk = raw as Record<string, unknown>;
        hunks.push({ find: hunk['find'] as string, replace: hunk['replace'] as string });
      }
      const applied = applyPatchCleanly(base, hunks);
      if (!applied.ok || applied.result === null) {
        return { outcome: 'fail', detail: applied.reason ?? 'patch did not apply cleanly' };
      }
      if (applied.result !== result) {
        return { outcome: 'fail', detail: `claimed result does not match the re-derived application of the patch (${applied.result.length} vs ${result.length} chars)` };
      }
      return { outcome: 'pass', detail: 'patch re-applies cleanly and reproduces the claimed result' };
    },
    meta: {
      known_good: { base: spec.base, patch: spec.patch, result: goodResult },
      known_bad: { base: spec.base, patch: spec.patch, result: badResult },
    },
  };
}
