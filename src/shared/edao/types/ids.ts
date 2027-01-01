/**
 * shared/types/ids.ts — The ID prefix registry.
 *
 * Every record in EDAO gets a prefixed, deterministic, sequence-backed id
 * (`prefix_seq36`). The prefix makes logs, traces and API responses
 * self-describing: an `agt_` is always an agent instance, an `evt_` always
 * a bus event, a `tpl_` always a template. Builders MUST NOT invent new
 * prefixes ad hoc — add them here first (this file is foundation; propose
 * additions in your report instead of editing).
 */

/** Prefix → record kind. Keys are also the `newId` generic parameter. */
export const ID_PREFIXES = {
  agent: 'agt',
  template: 'tpl',
  templateVersion: 'tvn',
  spec: 'spc',
  task: 'tsk',
  subtask: 'sub',
  spawn: 'spw',
  event: 'evt',
  envelope: 'env',
  journal: 'jrn',
  epoch: 'epc',
  trigger: 'trg',
  rule: 'rul',
  fire: 'fre',
  cron: 'crn',
  webhook: 'whk',
  lease: 'lse',
  worker: 'wrk',
  queue: 'que',
  grant: 'grt',
  budget: 'bgt',
  ledger: 'ldg',
  tool: 'tol',
  toolCall: 'tcl',
  permission: 'prm',
  checkpoint: 'ckp',
  tombstone: 'tmb',
  incident: 'inc',
  alert: 'alr',
  session: 'ses',
  run: 'run',
  step: 'stp',
  scenario: 'scn',
  snapshot: 'snp',
  simWorld: 'sim',
  correlation: 'cor',
  deadLetter: 'dlq',
  epochTick: 'tck',
  drain: 'drn',
  edge: 'edg',
} as const;

export type IdPrefix = keyof typeof ID_PREFIXES;
export type PrefixedId = string;

/** ISO-8601 UTC timestamp string. */
export type Iso8601 = string;
