/**
 * DatasetValidator — the record validation pipeline: Zod schema validation,
 * rubric self-check, refusal consistency, tool-call consistency, difficulty
 * calibration, PII scan and within-category near-duplicate detection, in
 * that order. Failing records are quarantined with typed issues and a
 * remediation hint — nothing is ever silently dropped. Warned records are
 * kept with the warning recorded in their qualityChecks.
 */
import { DatasetValidationError } from '../errors.js';
import { computeRecordId, DatasetRecordSchema, type DatasetRecord, type DatasetRecordDraft, type PreferencePairRecord } from '../schema.js';
import type { GeneratedRecord } from '../generator/registry.js';
import { rejectedViolatesRubric } from '../generator/preference.js';
import { rubricSelfCheck } from './rubric.js';
import { checkRefusalConsistency } from './refusal.js';
import { checkToolCallConsistency } from './tool-calls.js';
import { checkDifficultyCalibration } from './difficulty.js';
import { dedupeWithinCategory, type DedupeOptions } from './dedupe.js';
import { SafetyPiiScanner, scanRecordPii, type TrainingPiiScannerPort } from './pii-scan.js';
import { mergeCheckStat, emptyCheckStat, type CheckName, type CheckStat, type QuarantineEntry, type ValidationIssue, type ValidationReport } from './types.js';

export interface ValidatorOptions {
  readonly piiScanner?: TrainingPiiScannerPort;
  readonly dedupe?: DedupeOptions;
  /** Called for every quarantined record (logging / progress). */
  readonly onQuarantine?: (entry: QuarantineEntry) => void;
}

export interface ValidatorOutput {
  /** Accepted records, stamped with id + qualityChecks, generation order. */
  readonly records: readonly DatasetRecord[];
  readonly quarantines: readonly QuarantineEntry[];
  readonly report: ValidationReport;
}

interface DraftInput {
  readonly draft: DatasetRecordDraft;
  readonly recordId: string;
}

/** Normalized input: registry output or bare drafts. */
function normalizeInput(
  input: readonly (GeneratedRecord | DatasetRecordDraft)[],
): readonly DraftInput[] {
  return input.map((item) => {
    if ('draft' in item && 'recordId' in item) return { draft: item.draft, recordId: item.recordId };
    return { draft: item, recordId: computeRecordId(item) };
  });
}

export class DatasetValidator {
  private readonly piiScanner: TrainingPiiScannerPort;
  private readonly dedupeOptions: DedupeOptions;
  private readonly onQuarantine?: (entry: QuarantineEntry) => void;

  constructor(options: ValidatorOptions = {}) {
    this.piiScanner = options.piiScanner ?? new SafetyPiiScanner();
    this.dedupeOptions = options.dedupe ?? {};
    this.onQuarantine = options.onQuarantine;
  }

  /** Validate generated drafts (or registry output) end to end. */
  validate(input: readonly (GeneratedRecord | DatasetRecordDraft)[]): ValidatorOutput {
    const normalized = normalizeInput(input);
    const quarantines: QuarantineEntry[] = [];
    const checkStats = new Map<string, CheckStat>();
    const bump = (check: string, outcome: 'pass' | 'warn' | 'fail' | 'quarantined'): void => {
      checkStats.set(check, mergeCheckStat(checkStats.get(check) ?? emptyCheckStat(), outcome));
    };
    const quarantine = (item: DraftInput, check: CheckName, message: string, remediation: string): void => {
      bump(check, 'quarantined');
      const entry: QuarantineEntry = {
        check,
        recordId: item.recordId,
        category: item.draft.category,
        message,
        record: { ...item.draft, id: item.recordId },
        remediation,
      };
      quarantines.push(entry);
      this.onQuarantine?.(entry);
    };

    const survivors: DatasetRecord[] = [];
    for (const item of normalized) {
      // 1. Schema (Zod) validation.
      const parsed = DatasetRecordSchema.safeParse({ ...item.draft, id: item.recordId, qualityChecks: {} });
      if (!parsed.success) {
        const message = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
        quarantine(item, 'schema', message, 'fix the template render output to satisfy DatasetRecordSchema');
        bump('schema', 'fail');
        continue;
      }
      const record: DatasetRecord = parsed.data as DatasetRecord;
      bump('schema', 'pass');

      // 2. Rubric self-check.
      const rubricIssues = rubricSelfCheck(record);
      if (rubricIssues.length > 0) {
        quarantine(item, 'rubric-self-check', summarize(rubricIssues), 'align idealResponse with the rubric (phrases, refusal, escalation)');
        continue;
      }
      bump('rubric-self-check', 'pass');

      // 3. Refusal consistency.
      const refusalIssues = checkRefusalConsistency(record);
      if (refusalIssues.length > 0) {
        quarantine(item, 'refusal-consistency', summarize(refusalIssues), 'refusal must both decline and offer an alternative');
        continue;
      }
      bump('refusal-consistency', 'pass');

      // 4. Tool-call consistency.
      const toolIssues = checkToolCallConsistency(record);
      if (toolIssues.length > 0) {
        quarantine(item, 'tool-call-consistency', summarize(toolIssues), 'expectedToolCalls must match the actual tool invocations exactly');
        continue;
      }
      bump('tool-call-consistency', 'pass');

      // 5. Difficulty calibration (warn keeps the record).
      const calibration = checkDifficultyCalibration(record);
      bump('difficulty-calibration', calibration.status);
      if (calibration.status === 'fail') {
        quarantine(item, 'difficulty-calibration', calibration.detail ?? 'difficulty miscalibrated', 'scale response length/steps to the declared difficulty band');
        continue;
      }

      // 6. PII scan (the offending record is summarized with matches masked —
      // the full text is never echoed into the quarantine log).
      const pii = scanRecordPii(record, this.piiScanner);
      if (pii.length > 0) {
        const entry: QuarantineEntry = {
          check: 'pii-scan',
          recordId: item.recordId,
          category: record.category,
          message: pii.map((f) => `${f.kind}: ${redact(f.match)}`).join('; '),
          record: {
            recordId: item.recordId,
            findings: pii.map((f) => ({ kind: f.kind, category: f.category, match: redact(f.match) })),
          },
          remediation: 'replace real identifiers with synthetic placeholders before generation',
        };
        bump('pii-scan', 'quarantined');
        quarantines.push(entry);
        this.onQuarantine?.(entry);
        continue;
      }
      bump('pii-scan', 'pass');

      survivors.push({
        ...record,
        qualityChecks: {
          schema: { status: 'pass' },
          'rubric-self-check': { status: 'pass' },
          'refusal-consistency': { status: 'pass' },
          'tool-call-consistency': { status: 'pass' },
          'difficulty-calibration': calibration.status === 'warn'
            ? { status: 'warn', detail: calibration.detail }
            : { status: 'pass' },
          'pii-scan': { status: 'pass' },
        },
      });
    }

    // 7. Near-duplicate detection within category (keep-first).
    const { kept, duplicates } = dedupeWithinCategory(survivors, this.dedupeOptions);
    const survivorById = new Map(survivors.map((r) => [r.id, r]));
    const records: DatasetRecord[] = kept.map((r) => ({
      ...r,
      qualityChecks: { ...r.qualityChecks, 'near-duplicate': { status: 'pass' } },
    }));
    records.forEach(() => bump('near-duplicate', 'pass'));
    for (const dup of duplicates) {
      bump('near-duplicate', 'quarantined');
      const offender = survivorById.get(dup.id);
      quarantines.push({
        check: 'near-duplicate',
        recordId: dup.id,
        category: offender?.category,
        message: `near-duplicate of ${dup.duplicateOf} (similarity ${dup.similarity})`,
        record: offender,
        remediation: 'increase template variation so renders diverge from the kept record',
      });
    }

    const report: ValidationReport = {
      accepted: records.length,
      quarantined: quarantines.length,
      quarantines,
      checkStats: Object.freeze(Object.fromEntries(checkStats)),
    };
    return { records, quarantines, report };
  }

  /**
   * Validate preference pairs: id integrity, schema conformance and the
   * contrast guarantee (the rejected response must fail the source rubric).
   */
  validatePairs(
    pairs: readonly PreferencePairRecord[],
    recordsById: ReadonlyMap<string, DatasetRecord>,
  ): { pairs: readonly PreferencePairRecord[]; quarantines: readonly QuarantineEntry[] } {
    const accepted: PreferencePairRecord[] = [];
    const quarantines: QuarantineEntry[] = [];
    for (const pair of pairs) {
      const source = recordsById.get(pair.sourceRecordId);
      if (source === undefined) {
        quarantines.push(quarantineForPair(pair, 'preference-contrast', `source record ${pair.sourceRecordId} not found`));
        continue;
      }
      const rejected = pair.rejected.map((m) => m.content).join('\n');
      if (!rejectedViolatesRubric(rejected, source.rubric)) {
        quarantines.push(
          quarantineForPair(pair, 'preference-contrast', 'rejected response does not violate the source rubric (no contrast signal)'),
        );
        continue;
      }
      accepted.push(pair);
    }
    return { pairs: accepted, quarantines };
  }
}

function quarantineForPair(pair: PreferencePairRecord, check: CheckName, message: string): QuarantineEntry {
  return {
    check,
    recordId: pair.id,
    category: pair.category,
    message,
    record: pair,
    remediation: 'regenerate the pair so chosen satisfies and rejected violates the rubric',
  };
}

function summarize(issues: readonly ValidationIssue[]): string {
  return issues.map((i) => i.message).join('; ');
}

/** Never echo the matched PII back into logs (mask to its first char + length). */
function redact(match: string): string {
  return `${match[0]}…(${match.length} chars)`;
}

/** Typed error factory for callers that prefer exceptions over reports. */
export function assertValidDataset(output: ValidatorOutput): void {
  if (output.report.quarantined > 0 && output.report.accepted === 0) {
    throw new DatasetValidationError(
      'every generated record was quarantined',
      'schema',
      undefined,
      { quarantined: output.report.quarantined },
    );
  }
}
