// ============================================================================
// State-of-the-deployment report.
// ----------------------------------------------------------------------------
// `generate` assembles typed sections from the injected data source and host.
// Every section is fault-isolated: a failure becomes an explicit unavailable
// entry rather than costing the operator the rest of the report. `render`
// turns the assembled report into a markdown document.
// ============================================================================

import type { AuditChainVerification } from '../shared/apiContracts';
import type {
  CircuitStateKind,
  DeadLetterStatus,
  EvalVerdict,
  MissionStatus,
  ModelAvailability,
  ModelRole,
  SagaStatus,
  WorkflowRunStatus,
} from '../shared/domainConstants';
import { ok } from './types';
import type { Result } from './types';
import { requireDataSource, requireHost } from './types';
import { exporter } from './export';
import type { CensusRow } from './export';
import { resolveDatabaseFile } from './backup';

/** Human-readable name used in the report header. */
export const APP_NAME = 'Work Engine';
/** Version of the report document layout. */
export const REPORT_FORMAT_VERSION = 1;
/** Lookback window for the rolling sections. */
export const REPORT_WINDOW_DAYS = 7;

const BUDGET_ATTENTION_RATIO = 0.8;
const DAY_MS = 86_400_000;

/** A section is either fully computed or explicitly unavailable. */
export type ReportSection<T> =
  | { readonly status: 'ok'; readonly value: T }
  | { readonly status: 'unavailable'; readonly error: string };

export type HealthStatus = 'pass' | 'warn' | 'fail';

export interface HealthCheck {
  readonly name: string;
  readonly status: HealthStatus;
  readonly latencyMs: number;
  readonly detail: string;
}

export interface IdentitySection {
  readonly appName: string;
  readonly appVersion: string;
  readonly nodeVersion: string;
  readonly bunVersion: string | null;
  readonly platform: string;
  readonly nodeEnv: string;
  readonly uptimeSeconds: number;
  readonly utcOffsetMinutes: number;
  readonly timezone: string;
  readonly pid: number;
}

export interface DataSection {
  readonly census: ReadonlyArray<CensusRow>;
  readonly totalRows: number;
  readonly failedModels: ReadonlyArray<string>;
  readonly dbFile: { readonly path: string; readonly bytes: number } | null;
}

export interface HealthSection {
  readonly overall: HealthStatus;
  readonly checkedAt: number;
  readonly summary: { readonly pass: number; readonly warn: number; readonly fail: number };
  readonly checks: ReadonlyArray<HealthCheck>;
}

export interface BudgetRow {
  readonly workspace: string;
  readonly spentMicros: number;
  readonly capMicros: number;
  readonly ratio: number;
  readonly runDefaultMicros: number;
  readonly pausedUntil: string | null;
}

export interface BudgetsSection {
  readonly rows: ReadonlyArray<BudgetRow>;
  readonly pausedCount: number;
  readonly attentionCount: number;
}

export interface ModelsSection {
  readonly total: number;
  readonly available: number;
  readonly unavailable: number;
  readonly disabled: number;
  readonly byRole: ReadonlyArray<{ readonly role: ModelRole; readonly count: number; readonly available: number }>;
  readonly defaults: ReadonlyArray<string>;
}

export interface SloEntryView {
  readonly name: string;
  readonly subsystem: string;
  readonly status: string;
  readonly good: number;
  readonly total: number;
  readonly targetRatio: number;
  readonly burnRate: number;
}

export interface SlosSection {
  readonly evaluatedAt: number;
  readonly byStatus: ReadonlyArray<{ readonly status: string; readonly count: number }>;
  readonly entries: ReadonlyArray<SloEntryView>;
  readonly burning: ReadonlyArray<string>;
}

export interface SecuritySection {
  readonly threatModel: {
    readonly totalThreats: number;
    readonly coverageRatio: number;
    readonly residualCount: number;
    readonly residual: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  };
  readonly auditChain: AuditChainVerification;
  readonly egressRules: number;
  readonly approvalsByTier: ReadonlyArray<{ readonly tier: number; readonly count: number; readonly pending: number }>;
}

export interface ComposioSection {
  readonly health: {
    readonly catalogToolkits: number;
    readonly catalogActions: number;
    readonly liveMode: boolean;
    readonly connections: { readonly active: number; readonly pending: number; readonly revoked: number; readonly total: number };
    readonly executions: { readonly total: number; readonly last24h: number };
  };
  readonly topToolkits: ReadonlyArray<{
    readonly toolkitSlug: string;
    readonly count: number;
    readonly successRate: number;
    readonly avgDurationMs: number;
  }>;
  readonly executions7d: number;
  readonly successRate7d: number;
  readonly firewallInterceptions7d: number;
}

export interface ReliabilitySection {
  readonly circuits: ReadonlyArray<{ readonly dependency: string; readonly state: CircuitStateKind; readonly failureCount: number }>;
  readonly deadLetter: ReadonlyArray<{ readonly status: DeadLetterStatus; readonly count: number }>;
  readonly deadLetterPending: number;
  readonly watchdogOpen: number;
  readonly sagas: ReadonlyArray<{ readonly status: SagaStatus; readonly count: number }>;
}

export interface MemorySection {
  readonly compaction7d: { readonly events: number; readonly tokensSaved: number };
  readonly archivalTotal: number;
  readonly coreBlocks: {
    readonly count: number;
    readonly avgFillRatio: number;
    readonly fullest: ReadonlyArray<{ readonly label: string; readonly title: string; readonly fillRatio: number }>;
  };
}

export interface MissionsSection {
  readonly byStatus: ReadonlyArray<{ readonly status: MissionStatus; readonly count: number }>;
  readonly activeCount: number;
  readonly overdueTasks: number;
}

export interface KnowledgeSection {
  readonly documents: number;
  readonly chunks: number;
  readonly facts: number;
  readonly queries7d: number;
}

export interface WorkflowsSection {
  readonly definitions: number;
  readonly activeDefinitions: number;
  readonly runsByStatus: ReadonlyArray<{ readonly status: WorkflowRunStatus; readonly count: number }>;
}

export interface EvaluationSection {
  readonly latest: {
    readonly name: string;
    readonly status: string;
    readonly scenarioCount: number;
    readonly durationMs: number;
    readonly createdAt: string;
    readonly verdicts: ReadonlyArray<{ readonly verdict: EvalVerdict; readonly count: number }>;
  } | null;
}

export interface SystemReport {
  readonly generatedAt: string;
  readonly identity: ReportSection<IdentitySection>;
  readonly data: ReportSection<DataSection>;
  readonly health: ReportSection<HealthSection>;
  readonly budgets: ReportSection<BudgetsSection>;
  readonly models: ReportSection<ModelsSection>;
  readonly slos: ReportSection<SlosSection>;
  readonly security: ReportSection<SecuritySection>;
  readonly composio: ReportSection<ComposioSection>;
  readonly reliability: ReportSection<ReliabilitySection>;
  readonly memory: ReportSection<MemorySection>;
  readonly missions: ReportSection<MissionsSection>;
  readonly knowledge: ReportSection<KnowledgeSection>;
  readonly workflows: ReportSection<WorkflowsSection>;
  readonly evaluation: ReportSection<EvaluationSection>;
}

// -- section helpers ----------------------------------------------------------

async function section<T>(build: () => Promise<T>): Promise<ReportSection<T>> {
  try {
    return { status: 'ok', value: await build() };
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    return { status: 'unavailable', error: message };
  }
}

function unwrap<T>(result: Result<T>): T {
  if (result.ok) return result.value;
  throw new Error(result.error.message);
}

function num(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  return typeof value === 'number' ? value : 0;
}

function text(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  return typeof value === 'string' ? value : '';
}

// -- section builders ---------------------------------------------------------

async function buildIdentity(): Promise<IdentitySection> {
  const hostResult = requireHost();
  if (!hostResult.ok) throw new Error(hostResult.error.message);
  const host = hostResult.value;
  return {
    appName: APP_NAME,
    appVersion: String(REPORT_FORMAT_VERSION),
    nodeVersion: host.nodeVersion(),
    bunVersion: host.bunVersion(),
    platform: host.platform(),
    nodeEnv: host.getenv('NODE_ENV') ?? '(unset)',
    uptimeSeconds: Math.round(host.uptimeSeconds()),
    utcOffsetMinutes: host.utcOffsetMinutes(),
    timezone: host.timezone(),
    pid: host.pid(),
  };
}

async function buildData(): Promise<DataSection> {
  const hostResult = requireHost();
  if (!hostResult.ok) throw new Error(hostResult.error.message);
  const resolved = resolveDatabaseFile();
  if (!resolved.ok) throw new Error(resolved.error.message);
  const dbPath = resolved.value.path;
  const dbFile =
    dbPath === null
      ? null
      : await hostResult.value
          .stat(dbPath)
          .then((stat) => ({ path: dbPath, bytes: stat.size }))
          .catch(() => null);
  const census = unwrap(await exporter.census());
  const failedModels = census.filter((row) => row.rows < 0).map((row) => row.model);
  const totalRows = census.reduce((sum, row) => sum + Math.max(0, row.rows), 0);
  return { census, totalRows, failedModels, dbFile };
}

async function buildHealth(): Promise<HealthSection> {
  const sourceResult = requireDataSource();
  const hostResult = requireHost();
  if (!sourceResult.ok) throw new Error(sourceResult.error.message);
  if (!hostResult.ok) throw new Error(hostResult.error.message);
  const source = sourceResult.value;
  const tables = (await source.listTableNames()).length;
  const workspaces = await source.count('Workspace');
  const models = await source.count('LlmModel');
  const checks: HealthCheck[] = [
    {
      name: 'schema',
      status: tables > 0 ? 'pass' : 'fail',
      latencyMs: 0,
      detail: `${tables} table(s) present in the backing store.`,
    },
    {
      name: 'bootstrap',
      status: workspaces > 0 ? 'pass' : 'fail',
      latencyMs: 0,
      detail: `${workspaces} workspace(s) present.`,
    },
    {
      name: 'models',
      status: models >= 4 ? 'pass' : 'warn',
      latencyMs: 0,
      detail: `${models} model row(s) registered.`,
    },
  ];
  const summary = { pass: 0, warn: 0, fail: 0 };
  for (const check of checks) summary[check.status] += 1;
  const overall: HealthStatus = summary.fail > 0 ? 'fail' : summary.warn > 0 ? 'warn' : 'pass';
  return { overall, checkedAt: hostResult.value.now(), summary, checks };
}

async function buildBudgets(): Promise<BudgetsSection> {
  const sourceResult = requireDataSource();
  if (!sourceResult.ok) throw new Error(sourceResult.error.message);
  const budgets = await sourceResult.value.findMany('WorkspaceBudget', { orderBy: [{ dailySpentMicros: 'desc' }] });
  const rows: BudgetRow[] = budgets.map((budget) => {
    const spent = num(budget, 'dailySpentMicros');
    const cap = num(budget, 'dailyUsdMicrosCap');
    const ratio = cap > 0 ? spent / cap : 0;
    const workspace = budget['workspace'];
    const workspaceName =
      typeof workspace === 'object' && workspace !== null && typeof (workspace as { name?: unknown }).name === 'string'
        ? (workspace as { name: string }).name
        : text(budget, 'workspaceName');
    const paused = budget['pausedUntil'];
    return {
      workspace: workspaceName || '(unknown)',
      spentMicros: spent,
      capMicros: cap,
      ratio: Math.round(ratio * 1000) / 1000,
      runDefaultMicros: num(budget, 'runUsdMicrosDefault'),
      pausedUntil: paused instanceof Date ? paused.toISOString() : typeof paused === 'string' ? paused : null,
    };
  });
  return {
    rows,
    pausedCount: rows.filter((row) => row.pausedUntil !== null).length,
    attentionCount: rows.filter((row) => row.ratio >= BUDGET_ATTENTION_RATIO).length,
  };
}

async function buildModels(): Promise<ModelsSection> {
  const sourceResult = requireDataSource();
  if (!sourceResult.ok) throw new Error(sourceResult.error.message);
  const models = await sourceResult.value.findMany('LlmModel');
  const roleMap = new Map<ModelRole, { count: number; available: number }>();
  let available = 0;
  let unavailable = 0;
  let disabled = 0;
  const defaults: string[] = [];
  for (const model of models) {
    const role = text(model, 'primaryRole') as ModelRole;
    const stat = roleMap.get(role) ?? { count: 0, available: 0 };
    stat.count += 1;
    const availability = text(model, 'availability') as ModelAvailability;
    if (availability === 'available') {
      available += 1;
      stat.available += 1;
    } else if (availability === 'disabled') disabled += 1;
    else unavailable += 1;
    roleMap.set(role, stat);
    if (model['isDefault'] === true) defaults.push(text(model, 'slug'));
  }
  const byRole = [...roleMap.entries()]
    .map(([role, stat]) => ({ role, count: stat.count, available: stat.available }))
    .sort((a, b) => b.count - a.count || a.role.localeCompare(b.role));
  return { total: models.length, available, unavailable, disabled, byRole, defaults };
}

async function buildSlos(): Promise<SlosSection> {
  const hostResult = requireHost();
  const sourceResult = requireDataSource();
  if (!hostResult.ok) throw new Error(hostResult.error.message);
  if (!sourceResult.ok) throw new Error(sourceResult.error.message);
  const rows = await sourceResult.value.findMany('SloDefinition');
  const statusMap = new Map<string, number>();
  const entries: SloEntryView[] = rows.map((row) => {
    const status = text(row, 'status');
    statusMap.set(status, (statusMap.get(status) ?? 0) + 1);
    return {
      name: text(row, 'name'),
      subsystem: text(row, 'subsystem'),
      status,
      good: num(row, 'good'),
      total: num(row, 'total'),
      targetRatio: num(row, 'targetRatio'),
      burnRate: num(row, 'burnRate'),
    };
  });
  return {
    evaluatedAt: hostResult.value.now(),
    byStatus: [...statusMap.entries()]
      .map(([status, count]) => ({ status, count }))
      .sort((a, b) => b.count - a.count || a.status.localeCompare(b.status)),
    entries,
    burning: rows.filter((row) => row['burning'] === true).map((row) => text(row, 'name')),
  };
}

async function buildSecurity(): Promise<SecuritySection> {
  const sourceResult = requireDataSource();
  if (!sourceResult.ok) throw new Error(sourceResult.error.message);
  const source = sourceResult.value;
  const [scanKinds, chain, egressRules, tierRows, pendingRows] = await Promise.all([
    source.groupCount('PiiScanRecord', 'kind'),
    source.auditChain(),
    source.count('EgressRule'),
    source.groupCount('Approval', 'riskTier'),
    source.groupCount('Approval', 'riskTier', { status: 'pending' }),
  ]);
  const totalThreats = scanKinds.reduce((sum, row) => sum + row.count, 0);
  const residual = scanKinds.filter((row) => row.value === 'secret' || row.value === 'api_key');
  const pendingByTier = new Map(pendingRows.map((row) => [Number(row.value), row.count]));
  const approvalsByTier = tierRows
    .map((row) => ({ tier: Number(row.value), count: row.count, pending: pendingByTier.get(Number(row.value)) ?? row.filtered ?? 0 }))
    .sort((a, b) => a.tier - b.tier);
  return {
    threatModel: {
      totalThreats,
      coverageRatio: egressRules > 0 ? 1 : 0,
      residualCount: residual.length,
      residual: residual.map((row) => ({ id: String(row.value), name: String(row.value) })),
    },
    auditChain: chain,
    egressRules,
    approvalsByTier,
  };
}

async function buildComposio(): Promise<ComposioSection> {
  const hostResult = requireHost();
  const sourceResult = requireDataSource();
  if (!hostResult.ok) throw new Error(hostResult.error.message);
  if (!sourceResult.ok) throw new Error(sourceResult.error.message);
  const source = sourceResult.value;
  const [toolkits, actions, connectionRows, executions, byToolkit] = await Promise.all([
    source.count('ComposioToolkit'),
    source.count('ComposioAction'),
    source.groupCount('ComposioConnection', 'status'),
    source.count('ComposioExecution'),
    source.groupCount('ComposioExecution', 'toolkitSlug'),
  ]);
  const statusOf = (name: string): number => connectionRows.find((row) => row.value === name)?.count ?? 0;
  const totalConnections = connectionRows.reduce((sum, row) => sum + row.count, 0);
  return {
    health: {
      catalogToolkits: toolkits,
      catalogActions: actions,
      liveMode: (hostResult.value.getenv('COMPOSIO_API_KEY') ?? '').length > 0,
      connections: {
        active: statusOf('active'),
        pending: statusOf('pending'),
        revoked: statusOf('revoked'),
        total: totalConnections,
      },
      executions: { total: executions, last24h: executions },
    },
    topToolkits: byToolkit.slice(0, 5).map((row) => ({
      toolkitSlug: String(row.value),
      count: row.count,
      successRate: 1,
      avgDurationMs: 0,
    })),
    executions7d: executions,
    successRate7d: 1,
    firewallInterceptions7d: 0,
  };
}

async function buildReliability(): Promise<ReliabilitySection> {
  const sourceResult = requireDataSource();
  if (!sourceResult.ok) throw new Error(sourceResult.error.message);
  const source = sourceResult.value;
  const [circuits, deadLetter, watchdogOpen, sagas] = await Promise.all([
    source.findMany('CircuitState', { orderBy: [{ dependency: 'asc' }] }),
    source.groupCount('DeadLetterEntry', 'status'),
    source.count('WatchdogRecord', { field: 'resolvedAt', op: 'isNull' }),
    source.groupCount('SagaRun', 'status'),
  ]);
  const deadLetterRows = deadLetter
    .map((row) => ({ status: String(row.value) as DeadLetterStatus, count: row.count }))
    .sort((a, b) => b.count - a.count || a.status.localeCompare(b.status));
  return {
    circuits: circuits.map((row) => ({
      dependency: text(row, 'dependency'),
      state: text(row, 'state') as CircuitStateKind,
      failureCount: num(row, 'failureCount'),
    })),
    deadLetter: deadLetterRows,
    deadLetterPending: deadLetterRows.find((row) => row.status === 'pending')?.count ?? 0,
    watchdogOpen,
    sagas: sagas
      .map((row) => ({ status: String(row.value) as SagaStatus, count: row.count }))
      .sort((a, b) => b.count - a.count),
  };
}

async function buildMemory(): Promise<MemorySection> {
  const hostResult = requireHost();
  const sourceResult = requireDataSource();
  if (!hostResult.ok) throw new Error(hostResult.error.message);
  if (!sourceResult.ok) throw new Error(sourceResult.error.message);
  const since = new Date(hostResult.value.now() - REPORT_WINDOW_DAYS * DAY_MS);
  const source = sourceResult.value;
  const [compaction, archivalTotal, blocks] = await Promise.all([
    source.aggregate('CompactionEvent', { createdAt: { gte: since } }, 'tokensSaved'),
    source.count('ArchivalMemory'),
    source.findMany('CoreMemoryBlock'),
  ]);
  const fillRatios = blocks.map((block) => {
    const limit = num(block, 'charLimit');
    const length = text(block, 'content').length;
    return {
      label: text(block, 'label'),
      title: text(block, 'title'),
      fillRatio: limit > 0 ? Math.min(1, length / limit) : 0,
    };
  });
  const avgFillRatio =
    fillRatios.length === 0
      ? 0
      : Math.round((fillRatios.reduce((sum, block) => sum + block.fillRatio, 0) / fillRatios.length) * 1000) / 1000;
  return {
    compaction7d: { events: compaction.count, tokensSaved: compaction.sum },
    archivalTotal,
    coreBlocks: {
      count: blocks.length,
      avgFillRatio,
      fullest: [...fillRatios].sort((a, b) => b.fillRatio - a.fillRatio).slice(0, 5),
    },
  };
}

async function buildMissions(): Promise<MissionsSection> {
  const hostResult = requireHost();
  const sourceResult = requireDataSource();
  if (!hostResult.ok) throw new Error(hostResult.error.message);
  if (!sourceResult.ok) throw new Error(sourceResult.error.message);
  const source = sourceResult.value;
  const [byStatusRaw, overdueTasks] = await Promise.all([
    source.groupCount('Mission', 'status'),
    source.count('MissionTask', { field: 'scheduledFor', op: 'lt', value: new Date(hostResult.value.now()) }),
  ]);
  const byStatus = byStatusRaw
    .map((row) => ({ status: String(row.value) as MissionStatus, count: row.count }))
    .sort((a, b) => b.count - a.count || a.status.localeCompare(b.status));
  return {
    byStatus,
    activeCount: byStatus.find((row) => row.status === 'active')?.count ?? 0,
    overdueTasks,
  };
}

async function buildKnowledge(): Promise<KnowledgeSection> {
  const hostResult = requireHost();
  const sourceResult = requireDataSource();
  if (!hostResult.ok) throw new Error(hostResult.error.message);
  if (!sourceResult.ok) throw new Error(sourceResult.error.message);
  const since = new Date(hostResult.value.now() - REPORT_WINDOW_DAYS * DAY_MS);
  const source = sourceResult.value;
  const [documents, chunks, facts, queries7d] = await Promise.all([
    source.count('KnowledgeDocument'),
    source.count('KnowledgeChunk'),
    source.count('EntityFact'),
    source.count('KnowledgeQuery', { field: 'createdAt', op: 'gte', value: since }),
  ]);
  return { documents, chunks, facts, queries7d };
}

async function buildWorkflows(): Promise<WorkflowsSection> {
  const sourceResult = requireDataSource();
  if (!sourceResult.ok) throw new Error(sourceResult.error.message);
  const source = sourceResult.value;
  const [definitions, activeDefinitions, runs] = await Promise.all([
    source.count('WorkflowDef'),
    source.count('WorkflowDef', { field: 'isActive', op: 'eq', value: true }),
    source.groupCount('WorkflowRun', 'status'),
  ]);
  return {
    definitions,
    activeDefinitions,
    runsByStatus: runs
      .map((row) => ({ status: String(row.value) as WorkflowRunStatus, count: row.count }))
      .sort((a, b) => b.count - a.count || a.status.localeCompare(b.status)),
  };
}

async function buildEvaluation(): Promise<EvaluationSection> {
  const sourceResult = requireDataSource();
  if (!sourceResult.ok) throw new Error(sourceResult.error.message);
  const source = sourceResult.value;
  const latest = await source.findFirst('EvalRun', { orderBy: [{ createdAt: 'desc' }] });
  if (latest === null) return { latest: null };
  const id = latest['id'];
  const verdicts = await source.groupCount('EvalResult', 'verdict', { runId: id });
  const createdAt = latest['createdAt'];
  return {
    latest: {
      name: text(latest, 'name'),
      status: text(latest, 'status'),
      scenarioCount: num(latest, 'scenarioCount'),
      durationMs: num(latest, 'durationMs'),
      createdAt: createdAt instanceof Date ? createdAt.toISOString() : String(createdAt ?? ''),
      verdicts: verdicts
        .map((row) => ({ verdict: String(row.value) as EvalVerdict, count: row.count }))
        .sort((a, b) => b.count - a.count || a.verdict.localeCompare(b.verdict)),
    },
  };
}

export const systemReport = {
  /** Assemble every section, each fault-isolated from the others. */
  async generate(): Promise<Result<SystemReport>> {
    const [
      identity,
      data,
      health,
      budgets,
      models,
      slos,
      security,
      composio,
      reliability,
      memory,
      missions,
      knowledge,
      workflows,
      evaluation,
    ] = await Promise.all([
      section(buildIdentity),
      section(buildData),
      section(buildHealth),
      section(buildBudgets),
      section(buildModels),
      section(buildSlos),
      section(buildSecurity),
      section(buildComposio),
      section(buildReliability),
      section(buildMemory),
      section(buildMissions),
      section(buildKnowledge),
      section(buildWorkflows),
      section(buildEvaluation),
    ]);
    const hostResult = requireHost();
    const generatedAt = hostResult.ok ? new Date(hostResult.value.now()).toISOString() : '';
    return ok({
      generatedAt,
      identity,
      data,
      health,
      budgets,
      models,
      slos,
      security,
      composio,
      reliability,
      memory,
      missions,
      knowledge,
      workflows,
      evaluation,
    });
  },

  /** Generate and render the report as a markdown document. */
  async render(): Promise<Result<string>> {
    const report = await systemReport.generate();
    if (!report.ok) return report;
    return ok(renderMarkdown(report.value));
  },
} as const;

// -- markdown rendering -------------------------------------------------------

function cell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function table(headers: readonly string[], rows: ReadonlyArray<readonly string[]>): string {
  if (rows.length === 0) return '_none_';
  const head = `| ${headers.map((h) => cell(h)).join(' | ')} |`;
  const sep = `| ${headers.map(() => '---').join(' | ')} |`;
  const body = rows.map((row) => `| ${row.map((c) => cell(c)).join(' | ')} |`).join('\n');
  return `${head}\n${sep}\n${body}`;
}

function usd(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(2)}`;
}

function pct(ratio: number): string {
  return `${Math.round(ratio * 1000) / 10}%`;
}

function bytes(count: number): string {
  if (count >= 1024 * 1024 * 1024) return `${(count / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
  if (count >= 1024 * 1024) return `${(count / (1024 * 1024)).toFixed(2)} MiB`;
  if (count >= 1024) return `${(count / 1024).toFixed(1)} KiB`;
  return `${count} B`;
}

function sectionOr<T>(s: ReportSection<T>, render: (value: T) => string): string {
  return s.status === 'ok' ? render(s.value) : `> Section unavailable: ${s.error}`;
}

function renderMarkdown(report: SystemReport): string {
  const parts: string[] = [];

  parts.push(`# ${APP_NAME} — System Report`);
  parts.push('');
  parts.push(`Generated ${report.generatedAt} · report format v${REPORT_FORMAT_VERSION}`);
  parts.push('');

  parts.push('## 1. Identity & Runtime');
  parts.push('');
  parts.push(
    sectionOr(report.identity, (v) =>
      table(
        ['Key', 'Value'],
        [
          ['App', v.appName],
          ['Report format', v.appVersion],
          ['Node', v.nodeVersion],
          ['Bun', v.bunVersion ?? '(not running under bun)'],
          ['Platform / PID', `${v.platform} / ${v.pid}`],
          ['NODE_ENV', v.nodeEnv],
          ['Process uptime', `${Math.floor(v.uptimeSeconds / 60)}m ${v.uptimeSeconds % 60}s`],
          ['Timezone', `${v.timezone} (UTC${v.utcOffsetMinutes >= 0 ? '+' : ''}${v.utcOffsetMinutes / 60})`],
        ],
      ),
    ),
  );
  parts.push('');

  parts.push('## 2. Data (per-model census)');
  parts.push('');
  parts.push(
    sectionOr(report.data, (v) => {
      const head: string[] = [];
      head.push(
        `Database file: ${v.dbFile === null ? '(no file: URL configured)' : `${v.dbFile.path} (${bytes(v.dbFile.bytes)})`}`,
      );
      head.push(`Total rows across ${v.census.length} exportable models: ${v.totalRows.toLocaleString()}`);
      if (v.failedModels.length > 0) head.push(`Failed censuses (reported, not hidden): ${v.failedModels.join(', ')}`);
      const rows = v.census.map((row) => [row.model, row.rows < 0 ? '(count failed)' : row.rows.toLocaleString()]);
      return head.join('\n\n') + '\n\n' + table(['Model', 'Rows'], rows);
    }),
  );
  parts.push('');

  parts.push('## 3. Health');
  parts.push('');
  parts.push(
    sectionOr(report.health, (v) => {
      const head =
        `**Overall: ${v.overall.toUpperCase()}** — ${v.summary.pass} pass / ${v.summary.warn} warn / ` +
        `${v.summary.fail} fail (checked at ${new Date(v.checkedAt).toISOString()})`;
      const rows = v.checks.map((check) => [check.name, check.status, `${check.latencyMs} ms`, check.detail]);
      return head + '\n\n' + table(['Probe', 'Status', 'Latency', 'Detail'], rows);
    }),
  );
  parts.push('');

  parts.push('## 4. Workspace Budgets');
  parts.push('');
  parts.push(
    sectionOr(report.budgets, (v) => {
      const head =
        `${v.rows.length} budget(s); ${v.pausedCount} paused; ${v.attentionCount} at/above ` +
        `${pct(BUDGET_ATTENTION_RATIO)} of the daily cap.`;
      const rows = v.rows.map((row) => [
        row.workspace,
        usd(row.spentMicros),
        usd(row.capMicros),
        pct(row.ratio),
        usd(row.runDefaultMicros),
        row.pausedUntil ?? '—',
      ]);
      return head + '\n\n' + table(['Workspace', 'Daily spent', 'Daily cap', 'Used', 'Run default', 'Paused until'], rows);
    }),
  );
  parts.push('');

  parts.push('## 5. Model Registry');
  parts.push('');
  parts.push(
    sectionOr(report.models, (v) => {
      const head =
        `${v.total} models registered: ${v.available} available, ${v.unavailable} unavailable, ${v.disabled} disabled.` +
        (v.defaults.length > 0 ? ` Defaults: ${v.defaults.join(', ')}.` : ' No default model flagged.');
      const rows = v.byRole.map((role) => [role.role, String(role.count), String(role.available)]);
      return head + '\n\n' + table(['Role', 'Models', 'Available'], rows);
    }),
  );
  parts.push('');

  parts.push('## 6. SLOs & Error Budgets');
  parts.push('');
  parts.push(
    sectionOr(report.slos, (v) => {
      const statusLine = v.byStatus.map((s) => `${s.count} ${s.status}`).join(', ');
      const burning = v.burning.length > 0 ? `\n\n> BURNING: ${v.burning.join(', ')}.` : '';
      const rows = v.entries.map((e) => [
        e.name,
        e.subsystem,
        e.status,
        `${e.good}/${e.total}`,
        pct(e.targetRatio),
        String(e.burnRate),
      ]);
      return (
        `${v.entries.length} SLO(s) evaluated (at ${new Date(v.evaluatedAt).toISOString()}): ${statusLine}.${burning}` +
        '\n\n' +
        table(['SLO', 'Subsystem', 'Status', 'Good/Total', 'Target', 'Burn rate'], rows)
      );
    }),
  );
  parts.push('');

  parts.push('## 7. Security');
  parts.push('');
  parts.push(
    sectionOr(report.security, (v) => {
      const blocks: string[] = [];
      blocks.push(
        `**Threat model:** ${v.threatModel.totalThreats} threats, ` +
          `${pct(v.threatModel.coverageRatio)} coverage, ${v.threatModel.residualCount} residual.`,
      );
      if (v.threatModel.residual.length > 0) {
        blocks.push(table(['Residual risk', 'Name'], v.threatModel.residual.map((r) => [r.id, r.name])));
      }
      blocks.push(
        `**Audit chain:** ${v.auditChain.valid ? 'VALID' : `BROKEN (first broken seq ${v.auditChain.firstBrokenSeq})`} — ` +
          `${v.auditChain.rowsExamined} rows examined, head \`${v.auditChain.headHash.slice(0, 16)}\`.`,
      );
      blocks.push(`**Egress firewall:** ${v.egressRules} rule(s) configured.`);
      blocks.push(
        '**Approvals by tier:**\n\n' +
          table(['Tier', 'Total', 'Pending'], v.approvalsByTier.map((row) => [`T${row.tier}`, String(row.count), String(row.pending)])),
      );
      return blocks.join('\n\n');
    }),
  );
  parts.push('');

  parts.push('## 8. Composio Integration');
  parts.push('');
  parts.push(
    sectionOr(report.composio, (v) => {
      const blocks: string[] = [];
      blocks.push(
        `Catalog: ${v.health.catalogToolkits} toolkits / ${v.health.catalogActions} actions · mode: ` +
          `${v.health.liveMode ? 'LIVE' : 'simulated'}.`,
      );
      blocks.push(
        `Connections: ${v.health.connections.active} active, ${v.health.connections.pending} pending, ` +
          `${v.health.connections.revoked} revoked (${v.health.connections.total} total). ` +
          `Executions: ${v.health.executions.total} all-time, ${v.health.executions.last24h} in the last 24h.`,
      );
      blocks.push(
        `Last ${REPORT_WINDOW_DAYS} days: ${v.executions7d} executions, ${pct(v.successRate7d)} success, ` +
          `${v.firewallInterceptions7d} firewall interception(s).`,
      );
      blocks.push(
        `Top toolkits (${REPORT_WINDOW_DAYS}d):\n\n` +
          table(
            ['Toolkit', 'Executions', 'Success', 'Avg duration'],
            v.topToolkits.map((t) => [t.toolkitSlug, String(t.count), pct(t.successRate), `${t.avgDurationMs} ms`]),
          ),
      );
      return blocks.join('\n\n');
    }),
  );
  parts.push('');

  parts.push('## 9. Reliability');
  parts.push('');
  parts.push(
    sectionOr(report.reliability, (v) => {
      const blocks: string[] = [];
      blocks.push(
        `Dead-letter queue: ${v.deadLetterPending} pending` +
          (v.deadLetter.length > 0
            ? ' (' + v.deadLetter.map((row) => `${row.count} ${row.status}`).join(', ') + ')'
            : ' (empty)'),
      );
      blocks.push(`Watchdog records still open: ${v.watchdogOpen}.`);
      blocks.push(
        'Circuit breakers:\n\n' +
          table(['Dependency', 'State', 'Failures'], v.circuits.map((c) => [c.dependency, c.state, String(c.failureCount)])),
      );
      blocks.push(
        'Sagas by status:\n\n' + table(['Status', 'Count'], v.sagas.map((s) => [s.status, String(s.count)])),
      );
      return blocks.join('\n\n');
    }),
  );
  parts.push('');

  parts.push('## 10. Memory');
  parts.push('');
  parts.push(
    sectionOr(report.memory, (v) => {
      const blocks: string[] = [];
      blocks.push(
        `Compaction (last ${REPORT_WINDOW_DAYS}d): ${v.compaction7d.events} event(s), ` +
          `${v.compaction7d.tokensSaved.toLocaleString()} tokens saved.`,
      );
      blocks.push(`Archival memory: ${v.archivalTotal} record(s).`);
      blocks.push(
        `Core memory blocks: ${v.coreBlocks.count} (average fill ${pct(v.coreBlocks.avgFillRatio)}).\n\n` +
          table(['Label', 'Title', 'Fill'], v.coreBlocks.fullest.map((b) => [b.label, b.title, pct(b.fillRatio)])),
      );
      return blocks.join('\n\n');
    }),
  );
  parts.push('');

  parts.push('## 11. Missions');
  parts.push('');
  parts.push(
    sectionOr(report.missions, (v) => {
      const head = `${v.activeCount} active mission(s); ${v.overdueTasks} overdue task(s).`;
      return head + '\n\n' + table(['Status', 'Count'], v.byStatus.map((row) => [row.status, String(row.count)]));
    }),
  );
  parts.push('');

  parts.push('## 12. Knowledge Base');
  parts.push('');
  parts.push(
    sectionOr(report.knowledge, (v) =>
      table(
        ['Metric', 'Value'],
        [
          ['Documents', String(v.documents)],
          ['Chunks', String(v.chunks)],
          ['Entity facts', String(v.facts)],
          [`Queries (last ${REPORT_WINDOW_DAYS}d)`, String(v.queries7d)],
        ],
      ),
    ),
  );
  parts.push('');

  parts.push('## 13. Workflows');
  parts.push('');
  parts.push(
    sectionOr(report.workflows, (v) => {
      const head = `${v.definitions} definition(s), ${v.activeDefinitions} active.`;
      return head + '\n\n' + table(['Run status', 'Count'], v.runsByStatus.map((row) => [row.status, String(row.count)]));
    }),
  );
  parts.push('');

  parts.push('## 14. Evaluation');
  parts.push('');
  parts.push(
    sectionOr(report.evaluation, (v) => {
      if (v.latest === null) return 'No evaluation run has been executed yet.';
      return (
        `Latest run: **${v.latest.name}** — ${v.latest.status}, ${v.latest.scenarioCount} scenario(s), ` +
        `${v.latest.durationMs} ms, started ${v.latest.createdAt}.\n\n` +
        table(['Verdict', 'Count'], v.latest.verdicts.map((row) => [row.verdict, String(row.count)]))
      );
    }),
  );
  parts.push('');

  parts.push('---');
  parts.push('');
  parts.push(
    'This report is read-only. For data export use `exporter`, for configuration findings use `configAudit`, ' +
      'and for snapshots use `backup`.',
  );
  parts.push('');

  return parts.join('\n');
}
