// ============================================================================
// Local contracts for the operations module.
// ----------------------------------------------------------------------------
// The result envelope re-pins the shared Result error type onto DomainError.
// Data access and host capabilities are injected: nothing is bound by default,
// so a data-backed call reports an explicit error until a host supplies one.
// ============================================================================

import type { DomainError } from '../shared/wireErrors';
import type { AuditChainVerification } from '../shared/apiContracts';
import type { Result as SharedResult } from '../shared/result';
import { err, ok } from '../shared/result';
import { domainError } from '../shared/wireErrors';

/** Result envelope whose error channel defaults to `DomainError`. */
export type Result<T, E = DomainError> = SharedResult<T, E>;
export { err, ok };
export type { Err, Ok } from '../shared/result';

/** A row filter used by count/group probes. */
export interface CountFilter {
  readonly field: string;
  readonly op: 'lt' | 'gte' | 'eq' | 'isNull';
  readonly value?: unknown;
}

/** One grouped count row. `filtered` is the count under the secondary filter. */
export interface GroupCountRow {
  readonly value: unknown;
  readonly count: number;
  readonly filtered?: number;
}

/** Arguments accepted by a findMany probe. */
export interface FindManyArgs {
  readonly where?: Record<string, unknown>;
  readonly orderBy?: ReadonlyArray<Record<string, 'asc' | 'desc'>>;
  readonly take?: number;
  readonly skip?: number;
  readonly cursor?: Record<string, unknown>;
}

/** Named integrity scalars used by the config auditor. */
export type ScalarProbe = 'detachedRuns' | 'orphanSnapshots' | 'orphanMissionTasks' | 'danglingParents';

/** Result of a count-plus-sum aggregate. */
export interface AggregateResult {
  readonly count: number;
  readonly sum: number;
}

/** A snapshot stat returned by the host file system. */
export interface OpsFileStat {
  readonly size: number;
  readonly isFile: boolean;
  readonly mtimeMs: number;
}

/**
 * Persistence port for the operations surface.
 *
 * The module owns no client. Every method is optional to bind, and callers
 * that need data must check `opsDataSource()` or use `requireDataSource()`.
 */
export interface OpsDataSource {
  /** Current wall-clock milliseconds, supplied by the host. */
  now(): number;
  /** Count rows of a model, optionally filtered. */
  count(model: string, filter?: CountFilter): Promise<number>;
  /** Read rows of a model. */
  findMany(model: string, args?: FindManyArgs): Promise<Record<string, unknown>[]>;
  /** Count rows grouped by a field, with an optional secondary filter. */
  groupCount(model: string, field: string, filter?: Record<string, unknown>): Promise<GroupCountRow[]>;
  /** Names of every table in the backing store. */
  listTableNames(): Promise<string[]>;
  /** One named referential-integrity scalar. */
  scalar(probe: ScalarProbe): Promise<number>;
  /** Count rows and sum a numeric field. */
  aggregate(model: string, filter: Record<string, unknown> | undefined, sumField: string): Promise<AggregateResult>;
  /** First row of a model under the given ordering, or null. */
  findFirst(model: string, args?: FindManyArgs): Promise<Record<string, unknown> | null>;
  /** Write a consistent snapshot image to a host-chosen path. */
  vacuumInto(targetPath: string): Promise<void>;
  /** Current verification state of the audit hash chain. */
  auditChain(): Promise<AuditChainVerification>;
}

/** Clock, environment and file-system capabilities the reporting tools use. */
export interface OpsHost {
  now(): number;
  getenv(name: string): string | undefined;
  cwd(): string;
  platform(): string;
  nodeVersion(): string;
  bunVersion(): string | null;
  pid(): number;
  uptimeSeconds(): number;
  timezone(): string;
  utcOffsetMinutes(): number;
  sha256File(path: string): Promise<string>;
  stat(path: string): Promise<OpsFileStat>;
  readdir(path: string): Promise<string[]>;
  readFile(path: string): Promise<string>;
  mkdir(dir: string): Promise<void>;
  unlink(path: string): Promise<void>;
  requireWritable(dir: string): Promise<void>;
  resolvePath(base: string, input: string): string;
  dirname(path: string): string;
  basename(path: string): string;
  isAbsolute(path: string): boolean;
  joinPath(...parts: string[]): string;
  base64Encode(bytes: Uint8Array): string;
}

let boundDataSource: OpsDataSource | null = null;
let boundHost: OpsHost | null = null;

/** Bind the data-source port. Passing null detaches it again. */
export function bindOpsDataSource(source: OpsDataSource | null): void {
  boundDataSource = source;
}

/** The currently bound data source, or null when none was supplied. */
export function opsDataSource(): OpsDataSource | null {
  return boundDataSource;
}

/** Bind the host capabilities. Passing null detaches them again. */
export function bindOpsHost(host: OpsHost | null): void {
  boundHost = host;
}

/** The currently bound host, or null when none was supplied. */
export function opsHost(): OpsHost | null {
  return boundHost;
}

/** Error returned while a named capability is unbound. */
export function unboundOps(component: string): DomainError {
  return domainError('INTERNAL', `No ${component} is bound to the operations module.`, {
    details: { component },
  });
}

/** Resolve the bound data source or return a DomainError. */
export function requireDataSource(): Result<OpsDataSource> {
  const source = boundDataSource;
  return source === null ? err(unboundOps('data source')) : ok(source);
}

/** Resolve the bound host or return a DomainError. */
export function requireHost(): Result<OpsHost> {
  const host = boundHost;
  return host === null ? err(unboundOps('host')) : ok(host);
}
