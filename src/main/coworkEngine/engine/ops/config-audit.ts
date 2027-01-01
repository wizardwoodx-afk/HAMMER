// ============================================================================
// Configuration and consistency auditor.
// ----------------------------------------------------------------------------
// Each probe returns a pass/warn/fail finding instead of throwing. The audit
// cannot be crashed by the thing it inspects: a failing probe becomes a FAIL
// entry with the error text. Findings are scored for dashboards, while the
// detail strings carry the actual diagnostic content.
// ============================================================================

import { Errors } from '../shared/wireErrors';
import type { Result } from './types';
import { err, ok, requireDataSource, requireHost } from './types';
import { resolveDatabaseFile } from './backup';

export type ConfigCheckStatus = 'pass' | 'warn' | 'fail';

/** One audit finding. */
export interface ConfigCheck {
  readonly check: string;
  readonly status: ConfigCheckStatus;
  readonly detail: string;
}

export interface ConfigAuditSummary {
  readonly score: number;
  readonly passes: number;
  readonly warns: number;
  readonly fails: number;
}

export interface ConfigAuditReport {
  readonly ranAt: string;
  readonly durationMs: number;
  readonly checks: ReadonlyArray<ConfigCheck>;
  readonly summary: ConfigAuditSummary;
}

export interface ConfigAuditOptions {
  /** Run a subset by check id; defaults to all checks in catalog order. */
  readonly checks?: readonly string[];
}

/** Metadata for a check, used to build a menu of runnable ids. */
export interface CheckCatalogEntry {
  readonly id: string;
  readonly area: 'environment' | 'database' | 'schema' | 'security' | 'data-integrity' | 'budgets';
  readonly description: string;
}

/** Tables a functioning deployment cannot run without. */
export const CRITICAL_TABLES: readonly string[] = [
  'Workspace', 'VfsNode', 'FileBlob', 'Snapshot', 'Run', 'RunStep', 'RunCheckpoint',
  'InboxItem', 'Approval', 'AuditLedger', 'EgressRule', 'WorkspaceBudget', 'LlmModel',
  'TelemetryEvent', 'ComposioToolkit', 'ComposioConnection', 'CoreMemoryBlock',
  'Mission', 'KnowledgeDocument', 'WorkflowDef',
] as const;

/** Seed floors: below these, a registry is missing rows. */
export const MODEL_FLOOR = 4;
export const COMPOSIO_TOOLKIT_FLOOR = 50;
export const SLO_DEFINITION_FLOOR = 3;
export const PRIVACY_POLICY_FLOOR = 5;

const MASTER_KEY_MIN_CHARS = 16;

export const CONFIG_CHECK_CATALOG: ReadonlyArray<CheckCatalogEntry> = [
  {
    id: 'database_url',
    area: 'environment',
    description: 'DATABASE_URL is set, uses a file: URL, exists on disk, and its directory is writable.',
  },
  {
    id: 'env_composio_key',
    area: 'environment',
    description: 'COMPOSIO_API_KEY presence. Absent is a warn: integrations run in simulated mode.',
  },
  {
    id: 'env_master_key',
    area: 'security',
    description: 'ATELIER_MASTER_KEY status for durable field-envelope encryption.',
  },
  {
    id: 'env_node_env',
    area: 'environment',
    description: 'NODE_ENV holds a sane value (development | production | test | unset).',
  },
  {
    id: 'db_bootstrap',
    area: 'database',
    description: 'At least one Workspace exists (zero is a hard fail: nothing to serve).',
  },
  {
    id: 'db_models',
    area: 'database',
    description: `LlmModel registry holds at least ${MODEL_FLOOR} rows.`,
  },
  {
    id: 'db_catalog',
    area: 'database',
    description: `ComposioToolkit catalog holds at least ${COMPOSIO_TOOLKIT_FLOOR} rows.`,
  },
  {
    id: 'db_slos',
    area: 'database',
    description: `SloDefinition holds at least ${SLO_DEFINITION_FLOOR} rows.`,
  },
  {
    id: 'db_privacy_policies',
    area: 'database',
    description: `PrivacyPolicy holds at least ${PRIVACY_POLICY_FLOOR} rows.`,
  },
  {
    id: 'schema_tables',
    area: 'schema',
    description: 'All critical tables are present in the backing store (missing tables fail with a list).',
  },
  {
    id: 'data_orphans',
    area: 'data-integrity',
    description: 'No orphaned snapshots, mission tasks or dangling parents; detached runs are a warn.',
  },
  {
    id: 'budget_stale_pause',
    area: 'budgets',
    description: 'No workspace budget is paused until a timestamp in the past.',
  },
] as const;

type CheckRunner = () => Promise<ConfigCheck>;

function messageOf(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown);
}

/** Wrap a probe so a crash degrades to a FAIL finding. */
async function safeCheck(id: string, run: CheckRunner): Promise<ConfigCheck> {
  try {
    return await run();
  } catch (thrown) {
    return { check: id, status: 'fail', detail: `check crashed: ${messageOf(thrown)}` };
  }
}

async function checkDatabaseUrl(): Promise<ConfigCheck> {
  const id = 'database_url';
  const resolved = resolveDatabaseFile();
  if (!resolved.ok) {
    return { check: id, status: 'fail', detail: `DATABASE_URL is unusable: ${resolved.error.message}` };
  }
  const hostResult = requireHost();
  if (!hostResult.ok) {
    return { check: id, status: 'fail', detail: hostResult.error.message };
  }
  const { url, path: dbPath } = resolved.value;
  if (dbPath === null) {
    return {
      check: id,
      status: 'fail',
      detail: `DATABASE_URL '${url}' does not use a file: URL; file-backed storage is required.`,
    };
  }
  const host = hostResult.value;
  try {
    const fileStat = await host.stat(dbPath);
    if (!fileStat.isFile) {
      return { check: id, status: 'fail', detail: `'${dbPath}' exists but is not a regular file.` };
    }
  } catch (thrown) {
    return {
      check: id,
      status: 'fail',
      detail: `Database file '${dbPath}' is missing or unreadable (${messageOf(thrown)}).`,
    };
  }
  try {
    await host.requireWritable(host.dirname(dbPath));
  } catch {
    return {
      check: id,
      status: 'fail',
      detail: `Directory '${host.dirname(dbPath)}' is not writable — snapshot and journal writes will fail.`,
    };
  }
  return {
    check: id,
    status: 'pass',
    detail: `File '${dbPath}' is present and its directory is writable.`,
  };
}

async function checkComposioKey(): Promise<ConfigCheck> {
  const id = 'env_composio_key';
  const hostResult = requireHost();
  if (!hostResult.ok) return { check: id, status: 'fail', detail: hostResult.error.message };
  const key = hostResult.value.getenv('COMPOSIO_API_KEY');
  if (typeof key === 'string' && key.length > 0) {
    return {
      check: id,
      status: 'pass',
      detail: `COMPOSIO_API_KEY is set (${key.length} chars); live integration mode is available.`,
    };
  }
  return {
    check: id,
    status: 'warn',
    detail: 'COMPOSIO_API_KEY is not set — integrations execute in simulated mode (deterministic dry-runs).',
  };
}

async function checkMasterKey(): Promise<ConfigCheck> {
  const id = 'env_master_key';
  const hostResult = requireHost();
  if (!hostResult.ok) return { check: id, status: 'fail', detail: hostResult.error.message };
  const material = hostResult.value.getenv('ATELIER_MASTER_KEY');
  const note =
    'Vault keys derive from a per-boot secret, independent of ATELIER_MASTER_KEY: vault entries are ' +
    're-provisionable across restarts, never decryptable across them.';
  if (typeof material === 'string' && material.length >= MASTER_KEY_MIN_CHARS) {
    return {
      check: id,
      status: 'pass',
      detail: `ATELIER_MASTER_KEY is set (${material.length} chars) — field envelopes survive restarts. ${note}`,
    };
  }
  if (typeof material === 'string' && material.length > 0) {
    return {
      check: id,
      status: 'warn',
      detail:
        `ATELIER_MASTER_KEY is set but shorter than ${MASTER_KEY_MIN_CHARS} chars — a per-boot key is derived ` +
        `instead. Set at least ${MASTER_KEY_MIN_CHARS} chars. ${note}`,
    };
  }
  return {
    check: id,
    status: 'warn',
    detail:
      'ATELIER_MASTER_KEY is not set — field envelopes written by a previous process cannot be decrypted ' +
      `after a restart. Production deployments must set it (>= ${MASTER_KEY_MIN_CHARS} chars). ${note}`,
  };
}

async function checkNodeEnv(): Promise<ConfigCheck> {
  const id = 'env_node_env';
  const hostResult = requireHost();
  if (!hostResult.ok) return { check: id, status: 'fail', detail: hostResult.error.message };
  const value = hostResult.value.getenv('NODE_ENV');
  const sane = value === undefined || value === 'development' || value === 'production' || value === 'test';
  const label = value === undefined ? '(unset)' : value;
  if (sane) {
    return { check: id, status: 'pass', detail: `NODE_ENV is '${label}'.` };
  }
  return { check: id, status: 'warn', detail: `NODE_ENV is '${label}' — expected development, production, test or unset.` };
}

async function censusCheck(
  id: string,
  model: string,
  floor: number,
  label: string,
  remedy: string,
): Promise<ConfigCheck> {
  const sourceResult = requireDataSource();
  if (!sourceResult.ok) return { check: id, status: 'fail', detail: sourceResult.error.message };
  const count = await sourceResult.value.count(model);
  if (count >= floor) {
    return { check: id, status: 'pass', detail: `${count} ${label} rows (floor ${floor}).` };
  }
  return {
    check: id,
    status: 'warn',
    detail: `Only ${count} ${label} rows (floor ${floor}) — ${remedy}.`,
  };
}

async function checkBootstrap(): Promise<ConfigCheck> {
  const id = 'db_bootstrap';
  const sourceResult = requireDataSource();
  if (!sourceResult.ok) return { check: id, status: 'fail', detail: sourceResult.error.message };
  const workspaces = await sourceResult.value.count('Workspace');
  if (workspaces > 0) {
    return { check: id, status: 'pass', detail: `${workspaces} workspace(s) present — bootstrap has run.` };
  }
  return { check: id, status: 'fail', detail: 'Workspace table is empty — there is nothing to serve.' };
}

async function checkSchemaTables(): Promise<ConfigCheck> {
  const id = 'schema_tables';
  const sourceResult = requireDataSource();
  if (!sourceResult.ok) return { check: id, status: 'fail', detail: sourceResult.error.message };
  const present = new Set(await sourceResult.value.listTableNames());
  const missing = CRITICAL_TABLES.filter((table) => !present.has(table));
  if (missing.length === 0) {
    return {
      check: id,
      status: 'pass',
      detail: `All ${CRITICAL_TABLES.length} critical tables present (${present.size} tables total).`,
    };
  }
  return {
    check: id,
    status: 'fail',
    detail: `Schema drift: ${missing.length} critical table(s) missing: ${missing.join(', ')}.`,
  };
}

async function checkOrphans(): Promise<ConfigCheck> {
  const id = 'data_orphans';
  const sourceResult = requireDataSource();
  if (!sourceResult.ok) return { check: id, status: 'fail', detail: sourceResult.error.message };
  const source = sourceResult.value;
  const detached = await source.scalar('detachedRuns');
  const orphanedSnapshots = await source.scalar('orphanSnapshots');
  const orphanedTasks = await source.scalar('orphanMissionTasks');
  const dangling = await source.scalar('danglingParents');
  const violations = orphanedSnapshots + orphanedTasks + dangling;
  if (violations > 0) {
    return {
      check: id,
      status: 'fail',
      detail:
        `Referential violations: ${orphanedSnapshots} snapshot(s) without a workspace, ` +
        `${orphanedTasks} mission task(s) without a mission, ${dangling} node(s) with a dangling parent. ` +
        `Additionally ${detached} run(s) are detached.`,
    };
  }
  if (detached > 0) {
    return {
      check: id,
      status: 'warn',
      detail: `${detached} run(s) have no workspace — legitimate after a workspace delete, but absent from scoped views.`,
    };
  }
  return { check: id, status: 'pass', detail: 'No detached runs, orphaned snapshots, orphaned tasks or dangling parents.' };
}

async function checkStalePauses(): Promise<ConfigCheck> {
  const id = 'budget_stale_pause';
  const sourceResult = requireDataSource();
  const hostResult = requireHost();
  if (!sourceResult.ok) return { check: id, status: 'fail', detail: sourceResult.error.message };
  if (!hostResult.ok) return { check: id, status: 'fail', detail: hostResult.error.message };
  const stale = await sourceResult.value.count('WorkspaceBudget', {
    field: 'pausedUntil',
    op: 'lt',
    value: new Date(hostResult.value.now()),
  });
  if (stale === 0) {
    return { check: id, status: 'pass', detail: 'No workspace budget is paused until a past timestamp.' };
  }
  return {
    check: id,
    status: 'warn',
    detail: `${stale} workspace budget(s) have pausedUntil in the past — the pause window expired but was not lifted.`,
  };
}

const CHECK_RUNNERS: Readonly<Record<string, CheckRunner>> = {
  database_url: checkDatabaseUrl,
  env_composio_key: checkComposioKey,
  env_master_key: checkMasterKey,
  env_node_env: checkNodeEnv,
  db_bootstrap: checkBootstrap,
  db_models: () => censusCheck('db_models', 'LlmModel', MODEL_FLOOR, 'LlmModel', 're-run the model seed'),
  db_catalog: () =>
    censusCheck('db_catalog', 'ComposioToolkit', COMPOSIO_TOOLKIT_FLOOR, 'ComposioToolkit', 'finish the catalog sync'),
  db_slos: () => censusCheck('db_slos', 'SloDefinition', SLO_DEFINITION_FLOOR, 'SloDefinition', 'seed the baseline SLOs'),
  db_privacy_policies: () =>
    censusCheck('db_privacy_policies', 'PrivacyPolicy', PRIVACY_POLICY_FLOOR, 'PrivacyPolicy', 'seed the baseline policies'),
  schema_tables: checkSchemaTables,
  data_orphans: checkOrphans,
  budget_stale_pause: checkStalePauses,
} as const;

function summarize(checks: ReadonlyArray<ConfigCheck>): ConfigAuditSummary {
  let passes = 0;
  let warns = 0;
  let fails = 0;
  for (const check of checks) {
    if (check.status === 'pass') passes += 1;
    else if (check.status === 'warn') warns += 1;
    else fails += 1;
  }
  const score = Math.max(0, Math.min(1, 1 - 0.2 * warns - 0.5 * fails));
  return { score: Math.round(score * 1000) / 1000, passes, warns, fails };
}

export const configAudit = {
  /** Run every check, or a validated subset in canonical catalog order. */
  async run(opts?: ConfigAuditOptions): Promise<Result<ConfigAuditReport>> {
    const hostResult = requireHost();
    if (!hostResult.ok) return hostResult;
    const requested = opts?.checks;
    let ids: string[];
    if (requested === undefined) {
      ids = CONFIG_CHECK_CATALOG.map((entry) => entry.id);
    } else {
      if (!Array.isArray(requested) || requested.some((id) => typeof id !== 'string' || id.length === 0)) {
        return err(Errors.invalidInput('Config audit options rejected: checks must be an array of ids.', 'opts'));
      }
      const known = new Set(CONFIG_CHECK_CATALOG.map((entry) => entry.id));
      const unknown = requested.filter((id) => !known.has(id));
      if (unknown.length > 0) {
        return err(
          Errors.invalidInput(
            `Unknown check id(s): ${unknown.join(', ')}. Valid ids: ${CONFIG_CHECK_CATALOG.map((e) => e.id).join(', ')}.`,
            'checks',
          ),
        );
      }
      ids = [...requested];
    }

    const startedAt = hostResult.value.now();
    const checks: ConfigCheck[] = [];
    for (const id of ids) {
      const runner = CHECK_RUNNERS[id];
      if (runner === undefined) {
        checks.push({ check: id, status: 'fail', detail: 'no runner registered for this check id' });
        continue;
      }
      checks.push(await safeCheck(id, runner));
    }
    return ok({
      ranAt: new Date(hostResult.value.now()).toISOString(),
      durationMs: hostResult.value.now() - startedAt,
      checks,
      summary: summarize(checks),
    });
  },

  /** One-call triage: run everything and return only the score and counts. */
  async summary(): Promise<Result<ConfigAuditSummary & { readonly checks: number }>> {
    const report = await configAudit.run();
    if (!report.ok) return report;
    return ok({ ...report.value.summary, checks: report.value.checks.length });
  },
} as const;
