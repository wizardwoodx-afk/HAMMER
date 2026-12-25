import { describe, expect, it } from 'vitest';

import {
  combineLabels,
  computeExposure,
  DESTINATION_CLASSES,
  evaluateEffectTarget,
  EXPOSURE_MITIGATIONS,
  formatTrustLabel,
  isAtLeastAsTrusted,
  isUntrusted,
  joinWithOperation,
  LABEL_REDACTION_POSTURES,
  LABEL_TRUST_ORDER,
  labelRank,
  labelZone,
  latticeConsistencyIssues,
  parseTrustLabel,
  parseTrustLabelResult,
  propagationMatrixEntries,
  propagationMatrixIssues,
  propagationReason,
  propagationVerdict,
  redactJson,
  redactJsonForLabel,
  redactionPostureIssues,
  redactionRulesForLabel,
  redactText,
  redactTextForLabel,
  UNKNOWN_LABEL_FALLBACK,
  untrustedReasons,
  weakestLabel,
} from './index';
import type { DestinationClass, TrustLabel } from './index';

const LABELS: readonly TrustLabel[] = [
  'trusted_user_input',
  'app_derived',
  'sandbox_output',
  'document_content',
  'connector_content',
  'web_content',
  'model_output',
];

const CONTROL_FLOW: readonly DestinationClass[] = [
  'effect_target',
  'instruction_field',
  'tool_choice',
  'permission',
  'schedule',
  'commitment',
];

/** One line carrying a trigger for every selectable rule. */
const ALL_CARRIERS =
  'contact ops@example.com or 442079460958; card 4111 1111 1111 1111; ' +
  'key sk-test1234567890abcdefgh; node 8.8.8.8; see /home/alice/notes.txt';

const ids = (rules: readonly { readonly id: string }[]): readonly string[] => rules.map((rule) => rule.id);

describe('trust label lattice', () => {
  it('is a stable total order with distinct ranks from 0 to 6', () => {
    expect(LABEL_TRUST_ORDER).toEqual(LABELS);
    expect(LABELS.map(labelRank)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('weakestLabel picks the less-trusted side and comparisons agree', () => {
    expect(weakestLabel('trusted_user_input', 'model_output')).toBe('model_output');
    expect(weakestLabel('app_derived', 'document_content')).toBe('document_content');
    expect(weakestLabel('web_content', 'web_content')).toBe('web_content');
    expect(weakestLabel('model_output', 'trusted_user_input')).toBe('model_output');
    expect(isAtLeastAsTrusted('trusted_user_input', 'model_output')).toBe(true);
    expect(isAtLeastAsTrusted('model_output', 'trusted_user_input')).toBe(false);
  });

  it('latticeConsistencyIssues proves the rank table agrees with the algebra', () => {
    expect(latticeConsistencyIssues()).toEqual([]);
  });

  it('untrusted membership, reasons, zones, parse and format', () => {
    expect(isUntrusted('model_output')).toBe(true);
    expect(isUntrusted('sandbox_output')).toBe(true);
    expect(isUntrusted('trusted_user_input')).toBe(false);
    expect(isUntrusted('app_derived')).toBe(false);
    expect(untrustedReasons('trusted_user_input')).toEqual([]);
    expect(untrustedReasons('web_content').length).toBeGreaterThanOrEqual(3);
    expect(labelZone('connector_content')).toBe('external');
    expect(labelZone('document_content')).toBe('Z5');
    expect(labelZone('app_derived')).toBe('Z3');
    expect(parseTrustLabel('model_output')).toBe('model_output');
    expect(parseTrustLabel('hacker_output')).toBeUndefined();
    expect(formatTrustLabel('trusted_user_input')).toContain('rank 0');
    expect(formatTrustLabel('trusted_user_input')).toContain('Z0');
    expect(formatTrustLabel('model_output')).toContain('zone Z4');
  });

  it('parseTrustLabelResult uses the Result adapter for untrusted strings', () => {
    const good = parseTrustLabelResult('web_content');
    expect(good.ok).toBe(true);
    if (good.ok) expect(good.value).toBe('web_content');

    const bad = parseTrustLabelResult('forged');
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error.code).toBe('INVALID_INPUT');
      expect(bad.error.retryable).toBe(false);
    }
  });
});

describe('static label algebra', () => {
  it('combineLabels folds to the weakest member; mixing never upgrades', () => {
    expect(combineLabels(['trusted_user_input', 'document_content', 'web_content'])).toBe('web_content');
    expect(combineLabels(['app_derived'])).toBe('app_derived');
    expect(combineLabels(['trusted_user_input', 'app_derived'])).toBe('app_derived');
  });

  it('an empty label list fails closed to the least-trusted label', () => {
    expect(combineLabels([])).toBe('model_output');
    expect(combineLabels([])).toBe(UNKNOWN_LABEL_FALLBACK);
  });

  it('joinWithOperation keeps the operation label with no inputs, else weakest wins', () => {
    expect(joinWithOperation('app_derived', [])).toBe('app_derived');
    expect(joinWithOperation('app_derived', ['trusted_user_input'])).toBe('app_derived');
    expect(joinWithOperation('app_derived', ['web_content'])).toBe('web_content');
    expect(joinWithOperation('trusted_user_input', ['model_output'])).toBe('model_output');
  });
});

describe('propagation matrix', () => {
  it('is total: seven labels by eleven destinations, every cell a valid verdict', () => {
    expect(propagationMatrixIssues()).toEqual([]);
    const entries = propagationMatrixEntries();
    expect(entries).toHaveLength(LABELS.length * DESTINATION_CLASSES.length);
    for (const entry of entries) {
      expect(['allow', 'resolver_required', 'never']).toContain(entry.verdict);
    }
  });

  it('trusted labels are allowed everywhere and untrusted labels never hold control flow', () => {
    for (const destination of DESTINATION_CLASSES) {
      expect(propagationVerdict('trusted_user_input', destination)).toBe('allow');
      expect(propagationVerdict('app_derived', destination)).toBe('allow');
    }
    for (const label of LABELS) {
      if (label === 'trusted_user_input' || label === 'app_derived') {
        continue;
      }
      for (const destination of CONTROL_FLOW) {
        expect(propagationVerdict(label, destination)).not.toBe('allow');
      }
    }
  });

  it('model output on an effect target is never, resolver or not', () => {
    expect(propagationVerdict('model_output', 'effect_target')).toBe('never');
    expect(propagationReason('model_output', 'effect_target')).toContain('regardless of any resolver');
    expect(propagationVerdict('model_output', 'artifact_body')).toBe('allow');
    expect(propagationVerdict('model_output', 'model_prompt_data')).toBe('allow');
    expect(propagationVerdict('model_output', 'display_only')).toBe('allow');
  });

  it('document, connector, web and sandbox targets require a resolver', () => {
    for (const label of ['sandbox_output', 'document_content', 'connector_content', 'web_content'] as const) {
      expect(propagationVerdict(label, 'effect_target')).toBe('resolver_required');
      expect(propagationVerdict(label, 'artifact_body')).toBe('allow');
    }
    expect(propagationVerdict('document_content', 'retrieval_index')).toBe('allow');
    expect(propagationVerdict('document_content', 'memory_record')).toBe('resolver_required');
    expect(propagationVerdict('model_output', 'retrieval_index')).toBe('resolver_required');
  });

  it('every untrusted restricted cell has a specific reason', () => {
    for (const entry of propagationMatrixEntries()) {
      if (
        entry.verdict === 'allow' ||
        entry.label === 'trusted_user_input' ||
        entry.label === 'app_derived'
      ) {
        continue;
      }
      const reason = propagationReason(entry.label, entry.destination);
      expect(reason.length).toBeGreaterThan(10);
      expect(reason).not.toMatch(/has verdict/);
    }
  });
});

describe('effect-target rule', () => {
  it('a declared resolver satisfies resolver_required cells only', () => {
    const resolved = evaluateEffectTarget({
      label: 'document_content',
      destination: 'effect_target',
      resolverDeclared: true,
    });
    expect(resolved.verdict).toBe('allow');
    expect(resolved.via).toBe('resolver');
    expect(resolved.cell).toBe('resolver_required');

    const unresolved = evaluateEffectTarget({
      label: 'document_content',
      destination: 'effect_target',
    });
    expect(unresolved.verdict).toBe('resolver_required');
    expect(unresolved.via).toBe('denied');
    expect(unresolved.reason).toContain('no deterministic resolver or explicit user confirmation');
  });

  it('never cells stay never even with a resolver', () => {
    const decision = evaluateEffectTarget({
      label: 'model_output',
      destination: 'effect_target',
      resolverDeclared: true,
    });
    expect(decision.verdict).toBe('never');
    expect(decision.via).toBe('denied');
    expect(decision.cell).toBe('never');
  });

  it('allow cells pass through directly and unknown destinations fail closed', () => {
    const direct = evaluateEffectTarget({ label: 'app_derived', destination: 'effect_target' });
    expect(direct.verdict).toBe('allow');
    expect(direct.via).toBe('direct');

    const hostile = evaluateEffectTarget({
      label: 'document_content',
      destination: 'ghost_destination' as unknown as DestinationClass,
    });
    expect(hostile.verdict).toBe('never');
    expect(hostile.cell).toBe('never');
  });

  it('untrusted text never becomes instructions, tools, permissions, schedules or commitments', () => {
    const untrusted = ['sandbox_output', 'document_content', 'connector_content', 'web_content', 'model_output'] as const;
    const control = ['instruction_field', 'tool_choice', 'permission', 'schedule', 'commitment'] as const;
    for (const label of untrusted) {
      for (const destination of control) {
        expect(evaluateEffectTarget({ label, destination }).verdict).toBe('never');
      }
    }
  });
});

describe('exposure classifier', () => {
  it('zero or one axis is low, two axes are medium', () => {
    expect(computeExposure({ confidentialReads: false, untrustedIngestion: false, egressOrWrite: false }).classification).toBe('low');
    expect(computeExposure({ confidentialReads: true, untrustedIngestion: false, egressOrWrite: false }).classification).toBe('low');

    const two = computeExposure({ confidentialReads: true, untrustedIngestion: true, egressOrWrite: false });
    expect(two.classification).toBe('medium');
    expect(two.mitigationDeclared).toBeNull();
    expect(two.reasons.some((line) => line.includes('two trifecta axes'))).toBe(true);
  });

  it('all three axes without a mitigation is high and demands one', () => {
    const report = computeExposure({
      confidentialReads: true,
      untrustedIngestion: true,
      egressOrWrite: true,
    });
    expect(report.classification).toBe('high');
    expect(report.readsConfidential).toBe(true);
    expect(report.ingestsUntrusted).toBe(true);
    expect(report.hasEgressOrWrite).toBe(true);
    expect(report.mitigationDeclared).toBeNull();
    expect(report.reasons.some((line) => line.includes('must not dispatch'))).toBe(true);
    expect(report.reasons[report.reasons.length - 1]).toContain('must not dispatch');
  });

  it('each declared mitigation downgrades the trifecta to medium', () => {
    for (const mitigation of EXPOSURE_MITIGATIONS) {
      const report = computeExposure({
        confidentialReads: true,
        untrustedIngestion: true,
        egressOrWrite: true,
        mitigationDeclared: mitigation,
      });
      expect(report.classification).toBe('medium');
      expect(report.mitigationDeclared).toBe(mitigation);
      expect(report.reasons.some((line) => line.includes(`downgraded to medium by declared mitigation "${mitigation}"`))).toBe(true);
    }
  });

  it('reports are deterministic and cover each present axis', () => {
    const input = { confidentialReads: true, untrustedIngestion: false, egressOrWrite: true } as const;
    const first = computeExposure(input);
    expect(first).toEqual(computeExposure(input));
    expect(first.classification).toBe('medium');
    expect(first.reasons).toContain('the fragment reads confidential-or-above data');
    expect(first.reasons).toContain('the fragment can send data out or write externally');
    expect(first.reasons.some((line) => line.includes('ingests untrusted'))).toBe(false);
  });
});

describe('label-aware redaction', () => {
  it('redactText masks every carrier and reports the applied rule ids', () => {
    const result = redactText(ALL_CARRIERS);
    expect(result.text).toContain('[EMAIL]');
    expect(result.text).toContain('[PHONE]');
    expect(result.text).toContain('[CARD]');
    expect(result.text).toContain('[IP]');
    expect(result.text).toContain('[API_KEY]');
    expect(result.text).toContain('[FILE_PATH]');
    expect(result.text).not.toContain('ops@example.com');
    expect(new Set(result.applied)).toEqual(
      new Set(['email', 'phone', 'credit_card', 'openai_api_key', 'ipv4', 'file-path-external']),
    );
  });

  it('trusted_user_input masks credential shapes only', () => {
    const result = redactTextForLabel(ALL_CARRIERS, 'trusted_user_input');
    expect(result.text).toContain('[API_KEY]');
    expect(result.text).toContain('ops@example.com');
    expect(result.text).toContain('8.8.8.8');
    expect(result.text).toContain('442079460958');
    expect(result.text).not.toContain('[EMAIL]');
    expect(new Set(result.applied)).toEqual(new Set(['openai_api_key']));
    expect(result.label).toBe('trusted_user_input');
  });

  it('app_derived adds public IP masking, sandbox_output adds email and phone', () => {
    const derived = redactTextForLabel(ALL_CARRIERS, 'app_derived');
    expect(new Set(derived.applied)).toEqual(new Set(['openai_api_key', 'ipv4']));

    const sandbox = redactTextForLabel(ALL_CARRIERS, 'sandbox_output');
    expect(sandbox.text).toContain('[EMAIL]');
    expect(sandbox.text).toContain('[PHONE]');
    expect(new Set(sandbox.applied)).toEqual(new Set(['openai_api_key', 'ipv4', 'email', 'phone']));
  });

  it('postures are monotone in the lattice and the self-check is clean', () => {
    expect(redactionPostureIssues()).toEqual([]);
    expect(ids(redactionRulesForLabel('trusted_user_input'))).toEqual(LABEL_REDACTION_POSTURES.trusted_user_input);
    expect(ids(redactionRulesForLabel('model_output'))).toEqual(ids(redactionRulesForLabel('web_content')));
    let previous = 0;
    for (const label of LABEL_TRUST_ORDER) {
      const current = LABEL_REDACTION_POSTURES[label].length;
      expect(current).toBeGreaterThanOrEqual(previous);
      previous = current;
    }
  });

  it('keepDomains and allowedRoots preserve explicitly safe values', () => {
    const mails = redactText('mail a@corp.example or b@evil.example', { keepDomains: ['corp.example'] });
    expect(mails.text).toContain('a@corp.example');
    expect(mails.text).toContain('[EMAIL]');
    expect(mails.text).not.toContain('b@evil.example');

    const paths = redactText('see /home/alice/notes.txt and /home/eve/x.txt', {
      allowedRoots: ['/home/alice'],
    });
    expect(paths.text).toContain('/home/alice/notes.txt');
    expect(paths.text).toContain('[FILE_PATH]');
    expect(paths.text).not.toContain('/home/eve/x.txt');
  });

  it('JSON scrubbing preserves shape and redaction is deterministic', () => {
    const json = redactJsonForLabel(
      { a: ['ops@example.com'], b: ['/home/alice/notes.txt'], c: 7 },
      'web_content',
    );
    expect(json.value).toEqual({ a: ['[EMAIL]'], b: ['[FILE_PATH]'], c: 7 });
    expect(new Set(json.applied)).toEqual(new Set(['email', 'file-path-external']));
    expect(json.label).toBe('web_content');
    expect(redactTextForLabel(ALL_CARRIERS, 'model_output')).toEqual(
      redactTextForLabel(ALL_CARRIERS, 'model_output'),
    );
    expect(redactJson({ a: ['ops@example.com'], b: 42, c: null }).value).toEqual({
      a: ['[EMAIL]'],
      b: 42,
      c: null,
    });
  });
});
