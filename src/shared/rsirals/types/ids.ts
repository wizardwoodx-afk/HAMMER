/**
 * shared/types/ids.ts — The RSIRALS ID prefix registry (spec §4).
 *
 * Every record carries a prefixed, sequence-backed id. The prefix makes
 * ledger entries, passports and evidence self-describing in operator
 * output and API responses.
 */

export const ID_PREFIXES = {
  task: 'tsk',
  episode: 'epi',
  decision: 'dec',
  observation: 'obs',
  case: 'case',
  passport: 'pas',
  candidate: 'cnd',
  evidence: 'evd',
  release: 'rel',
  ledger: 'ldg',
  arm: 'arm',
  tenant: 'tnt',
  artifact: 'art',
  grader: 'grd',
  holdout: 'hld',
  sandbox: 'sbx',
  run: 'run',
  improver: 'imp',
  alert: 'alr',
  operator: 'op',
  lease: 'lse',
  snapshot: 'snp',
  requisition: 'req',
  epoch: 'epo',
  query: 'qry',
} as const;

export type IdPrefix = keyof typeof ID_PREFIXES;

/** ISO-8601 UTC timestamp. */
export type Iso8601 = string;

/** A prefixed record id (`tsk_000012`). */
export type PrefixedId = string;
