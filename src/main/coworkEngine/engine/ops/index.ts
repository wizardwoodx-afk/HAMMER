// ============================================================================
// Operations module public barrel.
// ----------------------------------------------------------------------------
// The inspection surface: data export, state report, configuration audit,
// snapshot management and the static dependency graph. Capabilities are bound
// through the ports in ./types; none is wired by default.
// ============================================================================

export {
  exporter,
  EXPORT_MODEL_NAMES,
  EXPORT_EXCLUSIONS,
  EXPORT_CHUNK_SIZE,
  EXPORT_FORMAT_VERSION,
  EXPORT_REDACTED_MARKER,
  MODEL_PLANS,
} from './export';
export type {
  ExportModelName,
  ExportRowEnvelope,
  ExportModelOptions,
  ExportModelResult,
  ExportAllOptions,
  ExportAllResult,
  CensusRow,
} from './export';

export {
  systemReport,
  APP_NAME,
  REPORT_FORMAT_VERSION,
  REPORT_WINDOW_DAYS,
} from './system-report';
export type {
  ReportSection,
  HealthStatus,
  HealthCheck,
  IdentitySection,
  DataSection,
  HealthSection,
  BudgetRow,
  BudgetsSection,
  ModelsSection,
  SloEntryView,
  SlosSection,
  SecuritySection,
  ComposioSection,
  ReliabilitySection,
  MemorySection,
  MissionsSection,
  KnowledgeSection,
  WorkflowsSection,
  EvaluationSection,
  SystemReport,
} from './system-report';

export {
  configAudit,
  CONFIG_CHECK_CATALOG,
  CRITICAL_TABLES,
  MODEL_FLOOR,
  COMPOSIO_TOOLKIT_FLOOR,
  SLO_DEFINITION_FLOOR,
  PRIVACY_POLICY_FLOOR,
} from './config-audit';
export type {
  ConfigCheckStatus,
  ConfigCheck,
  ConfigAuditSummary,
  ConfigAuditReport,
  ConfigAuditOptions,
  CheckCatalogEntry,
} from './config-audit';

export {
  backup,
  BACKUP_FILENAME_RE,
  BACKUP_DEFAULT_KEEP,
  resolveDatabaseFile,
} from './backup';
export type {
  SnapshotInfo,
  SnapshotResult,
  VerifySnapshotResult,
  PruneResult,
} from './backup';

export {
  scanEngineImports,
  findCycles,
  graphStats,
  renderMermaid,
  layerReport,
  SCAN_CACHE_TTL_MS,
  MERMAID_DEFAULT_MAX_EDGES,
  MERMAID_MAX_EDGES_LIMIT,
} from './dependency-graph';
export type {
  DependencyEdge,
  UnresolvedImport,
  DependencyGraph,
  GraphStats,
  DependencyLayer,
} from './dependency-graph';

export {
  bindOpsDataSource,
  bindOpsHost,
  opsDataSource,
  opsHost,
  requireDataSource,
  requireHost,
  unboundOps,
  err,
  ok,
} from './types';
export type {
  Result,
  Err,
  Ok,
  CountFilter,
  GroupCountRow,
  FindManyArgs,
  ScalarProbe,
  AggregateResult,
  OpsFileStat,
  OpsDataSource,
  OpsHost,
} from './types';

import { exporter } from './export';
import { systemReport } from './system-report';
import { configAudit } from './config-audit';
import { backup } from './backup';

/** The operations surface as a single handle. */
export const ops = {
  export: exporter,
  report: systemReport,
  audit: configAudit,
  backup,
} as const;
