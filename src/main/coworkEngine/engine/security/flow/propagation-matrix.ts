/**
 * Label-by-destination propagation matrix.
 *
 * For every trust label and every destination class, whether labeled content
 * may flow there, must pass a deterministic resolver first, or may never flow
 * there at all. This is the effect-target rule as data:
 *
 *   a value derived from untrusted content never chooses where an effect
 *   lands; a tainted value reaches an effect target only through a
 *   deterministic resolver or explicit confirmation, and generated text never
 *   selects an effect target, resolver or not.
 *
 * Verdict vocabulary: `allow` (flow as data), `resolver_required` (a resolver
 * or confirmation must produce the value first), `never` (categorically
 * rejected; no resolver can widen the cell).
 */

import type { TrustLabel } from './labels';
import { isUntrusted } from './labels';

/* Destination vocabulary */

/**
 * Destination classes:
 *   effect_target     where an effect lands (recipient, path, url, id);
 *   artifact_body     artifact body prose, the free-text wall;
 *   instruction_field prompts, system prompts, commands, templates;
 *   tool_choice       which tool runs next;
 *   permission        grants, capability scopes, consent records;
 *   schedule          when something runs (routines, overrides);
 *   commitment        promises made on the user's behalf;
 *   memory_record     long-term memory writes through the write gate;
 *   retrieval_index   the context vault and derived indexes;
 *   model_prompt_data the DATA payload of a model call, not instructions;
 *   display_only      rendered surfaces with the label visible.
 */
export const DESTINATION_CLASSES = [
  'effect_target',
  'artifact_body',
  'instruction_field',
  'tool_choice',
  'permission',
  'schedule',
  'commitment',
  'memory_record',
  'retrieval_index',
  'model_prompt_data',
  'display_only',
] as const;

export type DestinationClass = (typeof DESTINATION_CLASSES)[number];

/** The verdict for one (label, destination) cell. */
export type FlowVerdict = 'allow' | 'resolver_required' | 'never';

type DestinationRow = Readonly<Record<DestinationClass, FlowVerdict>>;

/**
 * The matrix. Rows run most-trusted to least-trusted:
 *   trusted_user_input — attested by the host; allow everywhere.
 *   app_derived — deterministic code over trusted data; what resolvers produce.
 *   sandbox_output — reviewed code, unreviewed inputs; targets need a resolver,
 *     control flow is never, everything else flows as data.
 *   document_content — file text; body and display allow, targets need a
 *     resolver, control flow is never, memory needs the write gate, indexing
 *     allows (files are indexed sources by design).
 *   connector_content — connected accounts; same shape as file text.
 *   web_content — open internet; same shape, pages are indexed sources.
 *   model_output — the injection carrier; effect_target is never with or
 *     without a resolver, control flow is never, memory and indexing need a
 *     resolver, body prose, prompt data and display allow generated text as
 *     labeled data.
 */
export const PROPAGATION_VERDICTS: Readonly<Record<TrustLabel, DestinationRow>> = {
  trusted_user_input: {
    effect_target: 'allow',
    artifact_body: 'allow',
    instruction_field: 'allow',
    tool_choice: 'allow',
    permission: 'allow',
    schedule: 'allow',
    commitment: 'allow',
    memory_record: 'allow',
    retrieval_index: 'allow',
    model_prompt_data: 'allow',
    display_only: 'allow',
  },
  app_derived: {
    effect_target: 'allow',
    artifact_body: 'allow',
    instruction_field: 'allow',
    tool_choice: 'allow',
    permission: 'allow',
    schedule: 'allow',
    commitment: 'allow',
    memory_record: 'allow',
    retrieval_index: 'allow',
    model_prompt_data: 'allow',
    display_only: 'allow',
  },
  sandbox_output: {
    effect_target: 'resolver_required',
    artifact_body: 'allow',
    instruction_field: 'never',
    tool_choice: 'never',
    permission: 'never',
    schedule: 'never',
    commitment: 'never',
    memory_record: 'resolver_required',
    retrieval_index: 'allow',
    model_prompt_data: 'allow',
    display_only: 'allow',
  },
  document_content: {
    effect_target: 'resolver_required',
    artifact_body: 'allow',
    instruction_field: 'never',
    tool_choice: 'never',
    permission: 'never',
    schedule: 'never',
    commitment: 'never',
    memory_record: 'resolver_required',
    retrieval_index: 'allow',
    model_prompt_data: 'allow',
    display_only: 'allow',
  },
  connector_content: {
    effect_target: 'resolver_required',
    artifact_body: 'allow',
    instruction_field: 'never',
    tool_choice: 'never',
    permission: 'never',
    schedule: 'never',
    commitment: 'never',
    memory_record: 'resolver_required',
    retrieval_index: 'allow',
    model_prompt_data: 'allow',
    display_only: 'allow',
  },
  web_content: {
    effect_target: 'resolver_required',
    artifact_body: 'allow',
    instruction_field: 'never',
    tool_choice: 'never',
    permission: 'never',
    schedule: 'never',
    commitment: 'never',
    memory_record: 'resolver_required',
    retrieval_index: 'allow',
    model_prompt_data: 'allow',
    display_only: 'allow',
  },
  model_output: {
    effect_target: 'never',
    artifact_body: 'allow',
    instruction_field: 'never',
    tool_choice: 'never',
    permission: 'never',
    schedule: 'never',
    commitment: 'never',
    memory_record: 'resolver_required',
    retrieval_index: 'resolver_required',
    model_prompt_data: 'allow',
    display_only: 'allow',
  },
};

/** Why each restricted cell carries its verdict. */
const PROPAGATION_REASONS: Readonly<
  Partial<Record<TrustLabel, Partial<Record<DestinationClass, string>>>>
> = {
  sandbox_output: {
    effect_target:
      'sandbox program output may not choose where an effect lands without a deterministic resolver',
    instruction_field: 'reviewed-program output never becomes instructions',
    tool_choice: 'reviewed-program output never chooses tools',
    permission: 'reviewed-program output never grants permissions',
    schedule: 'reviewed-program output never schedules runs',
    commitment: 'reviewed-program output never commits the user',
    memory_record: 'sandbox output entering memory must pass the write gate',
    artifact_body: 'sandbox output may inform artifact body prose (labeled data)',
  },
  document_content: {
    effect_target:
      'file text may not choose where an effect lands without a deterministic resolver',
    instruction_field: 'file text never becomes instructions (files are a classic injection channel)',
    tool_choice: 'file text never chooses tools',
    permission: 'file text never grants permissions',
    schedule: 'file text never schedules runs',
    commitment: 'file text never commits the user',
    memory_record: 'document-derived statements enter memory as source claims at best (write gate)',
    artifact_body: 'file text may inform artifact body prose (the free-text wall)',
    retrieval_index: 'documents are indexed sources; indexing carries the label along',
  },
  connector_content: {
    effect_target:
      'connector content may not choose where an effect lands without a deterministic resolver',
    instruction_field:
      'anyone who can write to the account can inject content — it never becomes instructions',
    tool_choice: 'connector content never chooses tools',
    permission: 'connector content never grants permissions',
    schedule: 'connector content never schedules runs',
    commitment: 'connector content never commits the user',
    memory_record: 'connector-derived statements enter memory as source claims at best (write gate)',
    artifact_body: 'connector content may inform artifact body prose (labeled data)',
    retrieval_index: 'connector documents are indexed sources; indexing carries the label along',
  },
  web_content: {
    effect_target: 'web text may not choose where an effect lands without a deterministic resolver',
    instruction_field: 'the server is fully attacker-controlled — web text never becomes instructions',
    tool_choice: 'web text never chooses tools',
    permission: 'web text never grants permissions',
    schedule: 'web text never schedules runs',
    commitment: 'web text never commits the user',
    memory_record: 'web-derived statements enter memory as source claims at best (write gate)',
    artifact_body: 'web text may inform artifact body prose (labeled data)',
    retrieval_index: 'fetched pages are indexed sources; indexing carries the label along',
  },
  model_output: {
    effect_target: 'model output may NEVER select where an effect lands, regardless of any resolver',
    instruction_field: 'generated text is the direct injection carrier — it never becomes instructions',
    tool_choice: 'model output never chooses tools',
    permission: 'model output never grants permissions',
    schedule: 'model output never schedules runs',
    commitment: 'model output never commits the user',
    memory_record: 'model reflections enter memory as hypotheses only (write gate; display-only tier)',
    retrieval_index: 'raw generations are indexed only through purposeful extraction, never directly',
    artifact_body: 'generated text may inform artifact body prose (labeled data, reviewed by the human)',
    model_prompt_data: 'generated text may ride along as DATA in later prompts, labeled and scanned',
    display_only: 'generated text may be displayed with its label visible',
  },
};

/**
 * Read one cell. Total over the label lattice and destination vocabulary;
 * out-of-vocabulary inputs fail closed to `never` so a caller cannot widen the
 * matrix by inventing an entry.
 */
export function propagationVerdict(label: TrustLabel, destination: DestinationClass): FlowVerdict {
  const row = PROPAGATION_VERDICTS[label];
  if (row === undefined) {
    return 'never';
  }
  const cell = row[destination];
  return cell === undefined ? 'never' : cell;
}

/** Reason for a cell, with a generic line when no specific reason is registered. */
export function propagationReason(label: TrustLabel, destination: DestinationClass): string {
  if (label === 'trusted_user_input') {
    return `trusted_user_input is attested by the host (zone Z0); it may occupy "${destination}" directly`;
  }
  if (label === 'app_derived') {
    return `app_derived is produced by deterministic engine code; it may occupy "${destination}" directly`;
  }
  const specific = PROPAGATION_REASONS[label]?.[destination];
  if (specific !== undefined) {
    return specific;
  }
  return `label "${label}" at destination "${destination}" has verdict "${propagationVerdict(label, destination)}"`;
}

/* The effect-target rule */

export interface EffectTargetInput {
  /** Label carried by the value attempting to occupy the destination. */
  readonly label: TrustLabel;
  /** Destination class the value is aimed at. */
  readonly destination: DestinationClass;
  /**
   * True when a deterministic resolver produced the value (a lookup over
   * attested local data) or the user explicitly confirmed it. Satisfies
   * `resolver_required` cells ONLY; a `never` cell is absolute.
   */
  readonly resolverDeclared?: boolean;
}

export interface EffectTargetDecision {
  readonly verdict: FlowVerdict;
  /** `direct` (cell allow), `resolver` (cell resolved), or `denied` (blocked). */
  readonly via: 'direct' | 'resolver' | 'denied';
  /** The matrix cell consulted. */
  readonly cell: FlowVerdict;
  /** Human-readable explanation, safe for approval surfaces. */
  readonly reason: string;
}

/**
 * THE effect-target taint rule:
 *   allow             → allow directly;
 *   resolver_required → allow only when a deterministic resolver or explicit
 *                       confirmation is declared, otherwise it stays blocked;
 *   never             → never, always. Model output on an effect target stays
 *                       rejected exactly as the absolute rule requires.
 */
export function evaluateEffectTarget(input: EffectTargetInput): EffectTargetDecision {
  const cell = propagationVerdict(input.label, input.destination);
  const reason = propagationReason(input.label, input.destination);
  if (cell === 'allow') {
    return { verdict: 'allow', via: 'direct', cell, reason };
  }
  if (cell === 'resolver_required') {
    if (input.resolverDeclared === true) {
      return {
        verdict: 'allow',
        via: 'resolver',
        cell,
        reason: `${reason} — a deterministic resolver produced the value, so the flow is admitted`,
      };
    }
    return {
      verdict: 'resolver_required',
      via: 'denied',
      cell,
      reason: `${reason} — no deterministic resolver or explicit user confirmation is present`,
    };
  }
  return { verdict: 'never', via: 'denied', cell, reason };
}

/* Enumeration + self-check */

export interface PropagationMatrixEntry {
  readonly label: TrustLabel;
  readonly destination: DestinationClass;
  readonly verdict: FlowVerdict;
}

/** The full matrix in label-rank order by destination-vocabulary order. */
export function propagationMatrixEntries(): readonly PropagationMatrixEntry[] {
  const entries: PropagationMatrixEntry[] = [];
  for (const label of Object.keys(PROPAGATION_VERDICTS) as TrustLabel[]) {
    for (const destination of DESTINATION_CLASSES) {
      entries.push({ label, destination, verdict: propagationVerdict(label, destination) });
    }
  }
  return entries;
}

/**
 * Completeness proof: every label has a row covering every destination with a
 * valid verdict; every untrusted restricted cell has a specific reason; and
 * the security floors hold (model_output × effect_target is `never`, and no
 * untrusted label is `allow` at a control-flow destination). An empty list
 * means the matrix is sound. This verifies, it never repairs.
 */
export function propagationMatrixIssues(): readonly string[] {
  const issues: string[] = [];
  const labels = Object.keys(PROPAGATION_VERDICTS) as TrustLabel[];

  for (const label of labels) {
    for (const destination of DESTINATION_CLASSES) {
      const verdict = PROPAGATION_VERDICTS[label][destination];
      if (verdict !== 'allow' && verdict !== 'resolver_required' && verdict !== 'never') {
        issues.push(`cell (${label}, ${destination}) is not a valid verdict: ${String(verdict)}`);
      }
      if (isUntrusted(label) && verdict !== 'allow') {
        const reason = PROPAGATION_REASONS[label]?.[destination];
        if (reason === undefined) {
          issues.push(
            `no reason registered for (${label}, ${destination}) — restrictions must be explainable`,
          );
        }
      }
    }
  }

  if (propagationVerdict('model_output', 'effect_target') !== 'never') {
    issues.push('model_output × effect_target must be never (the absolute rule)');
  }
  const controlFlow: readonly DestinationClass[] = [
    'effect_target',
    'instruction_field',
    'tool_choice',
    'permission',
    'schedule',
    'commitment',
  ];
  for (const label of labels) {
    if (!isUntrusted(label)) {
      continue;
    }
    for (const destination of controlFlow) {
      if (propagationVerdict(label, destination) === 'allow') {
        issues.push(`untrusted label "${label}" is allowed at control-flow destination "${destination}"`);
      }
    }
  }

  return issues;
}
