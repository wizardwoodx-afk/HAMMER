import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import path from 'node:path';

import type {
  AggregateResult,
  CountFilter,
  FindManyArgs,
  GroupCountRow,
  OpsDataSource,
  OpsFileStat,
  OpsHost,
  ScalarProbe,
} from './types';
import { bindOpsDataSource, bindOpsHost } from './types';
import { configAudit, CRITICAL_TABLES } from './config-audit';
import { exporter, EXPORT_REDACTED_MARKER } from './export';
import { backup } from './backup';
import { findCycles, graphStats, layerReport, renderMermaid, scanEngineImports } from './dependency-graph';
import type { DependencyGraph } from './dependency-graph';
import { systemReport } from './system-report';

const NOW = 1_735_689_600_000;
const CHAIN = {
  valid: true,
  rowsExamined: 12,
  firstBrokenSeq: null,
  genesisHash: 'genesis',
  headHash: 'abcdef1234567890',
  verifiedAt: new Date(NOW).toISOString(),
};

function makeHost(overrides: {
  env?: Record<string, string>;
  files?: Record<string, string>;
  filesMap?: Map<string, string>;
  mtimes?: Record<string, number>;
  dirs?: string[];
} = {}): OpsHost {
  const env = overrides.env ?? {};
  const files = overrides.filesMap ?? new Map<string, string>(Object.entries(overrides.files ?? {}));
  const mtimes = new Map<string, number>(Object.entries(overrides.mtimes ?? {}));
  const dirs = new Set<string>(overrides.dirs ?? ['/data', '/src', '/src/lib', '/src/lib/engine']);

  const stat = async (p: string): Promise<OpsFileStat> => {
    if (files.has(p)) {
      return { size: files.get(p)!.length, isFile: true, mtimeMs: mtimes.get(p) ?? NOW };
    }
    if (dirs.has(p)) return { size: 0, isFile: false, mtimeMs: 0 };
    throw new Error(`ENOENT: ${p}`);
  };

  return {
    now: () => NOW,
    getenv: (name) => env[name],
    cwd: () => '/work',
    platform: () => 'test-platform',
    nodeVersion: () => '20.0.0',
    bunVersion: () => null,
    pid: () => 42,
    uptimeSeconds: () => 125,
    timezone: () => 'UTC',
    utcOffsetMinutes: () => 0,
    sha256File: async (p) => {
      const content = files.get(p);
      if (content === undefined) throw new Error(`ENOENT: ${p}`);
      return createHash('sha256').update(content).digest('hex');
    },
    stat,
    readdir: async (p) => {
      const names = new Set<string>();
      for (const full of [...files.keys(), ...dirs]) {
        if (path.posix.dirname(full) === p) names.add(path.posix.basename(full));
      }
      return [...names].sort();
    },
    readFile: async (p) => {
      const content = files.get(p);
      if (content === undefined) throw new Error(`ENOENT: ${p}`);
      return content;
    },
    mkdir: async (p) => {
      dirs.add(p);
    },
    unlink: async (p) => {
      if (!files.delete(p)) throw new Error(`ENOENT: ${p}`);
    },
    requireWritable: async (p) => {
      if (!dirs.has(p)) throw new Error(`EACCES: ${p}`);
    },
    resolvePath: (base, input) =>
      path.posix.isAbsolute(input) ? path.posix.normalize(input) : path.posix.resolve(base, input),
    dirname: (p) => path.posix.dirname(p),
    basename: (p) => path.posix.basename(p),
    isAbsolute: (p) => path.posix.isAbsolute(p),
    joinPath: (...parts) => path.posix.join(...parts),
    base64Encode: (bytes) => Buffer.from(bytes).toString('base64'),
  };
}

function compare(a: unknown, b: unknown): number {
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

function matchesFilter(row: Record<string, unknown>, filter: CountFilter): boolean {
  const value = row[filter.field];
  if (filter.op === 'isNull') return value === null || value === undefined;
  if (filter.op === 'eq') return value === filter.value;
  if (filter.op === 'lt') return compare(value, filter.value) < 0;
  return compare(value, filter.value) >= 0;
}

function makeSource(overrides: {
  counts?: Record<string, number>;
  rows?: Record<string, Record<string, unknown>[]>;
  tables?: string[];
  scalars?: Partial<Record<ScalarProbe, number>>;
  onVacuum?: (target: string) => void;
} = {}): OpsDataSource {
  const counts = overrides.counts ?? {};
  const rows = overrides.rows ?? {};
  const tables = overrides.tables ?? [...CRITICAL_TABLES];
  const scalars = overrides.scalars ?? {};
  const written = new Map<string, string>();

  const filtered = (model: string, args?: FindManyArgs): Record<string, unknown>[] => {
    let result = (rows[model] ?? []).map((row) => ({ ...row }));
    const where = (args?.where ?? {}) as Record<string, unknown>;
    for (const [key, expected] of Object.entries(where)) {
      const raw = rowValue(expected);
      result = result.filter((row) => {
        const actual = row[key];
        if (raw !== undefined && typeof raw === 'object' && raw !== null && 'gte' in raw) {
          return compare(actual, (raw as { gte: unknown }).gte) >= 0;
        }
        return actual === raw;
      });
    }
    for (const spec of args?.orderBy ?? []) {
      const [key, direction] = Object.entries(spec)[0] ?? [];
      if (key === undefined) continue;
      result.sort((a, b) => (direction === 'desc' ? compare(b[key], a[key]) : compare(a[key], b[key])));
    }
    if (args?.cursor !== undefined) {
      const index = result.findIndex((row) =>
        Object.entries(args.cursor!).every(([key, value]) => row[key] === value),
      );
      result = result.slice(index + 1);
    }
    if (args?.take !== undefined) result = result.slice(0, args.take);
    return result;
  };

  return {
    now: () => NOW,
    count: async (model, filter) => {
      if (filter === undefined) return counts[model] ?? 0;
      return (rows[model] ?? []).filter((row) => matchesFilter(row, filter)).length;
    },
    findMany: async (model, args) => filtered(model, args),
    findFirst: async (model, args) => filtered(model, args)[0] ?? null,
    groupCount: async (model, field, filter): Promise<GroupCountRow[]> => {
      const sourceRows = (rows[model] ?? []).filter((row) =>
        Object.entries(filter ?? {}).every(([key, value]) => row[key] === value),
      );
      const map = new Map<string, { value: unknown; count: number }>();
      for (const row of sourceRows) {
        const key = String(row[field]);
        const entry = map.get(key) ?? { value: row[field], count: 0 };
        entry.count += 1;
        map.set(key, entry);
      }
      return [...map.values()] as GroupCountRow[];
    },
    listTableNames: async () => tables,
    scalar: async (probe) => scalars[probe] ?? 0,
    aggregate: async (model, filter, sumField): Promise<AggregateResult> => {
      const sourceRows = (rows[model] ?? []).filter((row) =>
        Object.entries(filter ?? {}).every(([key, expected]) => {
          const raw = rowValue(expected);
          if (raw !== undefined && typeof raw === 'object' && raw !== null && 'gte' in raw) {
            return compare(row[key], (raw as { gte: unknown }).gte) >= 0;
          }
          return row[key] === raw;
        }),
      );
      return {
        count: sourceRows.length,
        sum: sourceRows.reduce((total, row) => total + (typeof row[sumField] === 'number' ? (row[sumField] as number) : 0), 0),
      };
    },
    vacuumInto: async (target) => {
      written.set(target, 'consistent-image');
      overrides.onVacuum?.(target);
    },
    auditChain: async () => CHAIN,
  };
}

function rowValue(value: unknown): unknown {
  return value;
}

function graphOf(nodes: string[], edges: Array<[string, string]>, barrels: string[] = []): DependencyGraph {
  return {
    rootDir: '/src',
    nodes,
    edges: edges.map(([from, to]) => ({ from, to })),
    barrels,
    unresolved: [],
  };
}

function bindDefault(): void {
  const files = new Map<string, string>([
    ['/data/app.db', 'app-db'],
    ['/data/backup-20250101T090000-000.db', 'aaa'],
    ['/data/backup-20250102T090000-000.db', 'bb'],
  ]);
  bindOpsHost(
    makeHost({
      env: { DATABASE_URL: 'file:/data/app.db', NODE_ENV: 'test' },
      filesMap: files,
      mtimes: {
        '/data/backup-20250101T090000-000.db': 1_735_689_600_000,
        '/data/backup-20250102T090000-000.db': 1_736_467_200_000,
      },
    }),
  );
  bindOpsDataSource(
    makeSource({
      counts: { Workspace: 0, LlmModel: 8, ComposioToolkit: 60, SloDefinition: 5, PrivacyPolicy: 5 },
      onVacuum: (target) => files.set(target, 'consistent-image'),
      rows: {
        Workspace: [{ id: 'w1' }],
        LlmModel: [
          { slug: 'a', primaryRole: 'planner', availability: 'available', isDefault: true },
          { slug: 'b', primaryRole: 'fast', availability: 'disabled', isDefault: false },
        ],
        SloDefinition: [{ name: 'latency', subsystem: 'api_surface', status: 'ok', good: 9, total: 10, targetRatio: 0.9, burnRate: 0.1 }],
        CoreMemoryBlock: [{ label: 'persona', title: 'P', content: 'abcd', charLimit: 10 }],
        EvalRun: [{ id: 'ev1', name: 'run-1', status: 'completed', scenarioCount: 3, durationMs: 50, createdAt: new Date(NOW) }],
        EvalResult: [{ runId: 'ev1', verdict: 'pass' }, { runId: 'ev1', verdict: 'partial' }],
        ComposioExecution: [{ id: 'x1', argsJson: 'secret', model: 'ComposioExecution' }],
      },
    }),
  );
}

afterEach(() => {
  bindOpsHost(null);
  bindOpsDataSource(null);
});

describe('config audit', () => {
  beforeEach(bindDefault);

  it('reports findings and computes the triage score', async () => {
    const report = await configAudit.run();
    expect(report.ok).toBe(true);
    if (!report.ok) return;
    const status = Object.fromEntries(report.value.checks.map((check) => [check.check, check.status]));
    expect(status.database_url).toBe('pass');
    expect(status.schema_tables).toBe('pass');
    expect(status.db_bootstrap).toBe('fail');
    expect(status.env_composio_key).toBe('warn');
    expect(status.env_master_key).toBe('warn');
    expect(status.db_models).toBe('pass');
    expect(report.value.checks).toHaveLength(12);
    expect(report.value.summary).toEqual({ score: 0.1, passes: 9, warns: 2, fails: 1 });
  });

  it('runs a validated subset in catalog order and rejects unknown ids', async () => {
    const subset = await configAudit.run({ checks: ['db_bootstrap', 'env_composio_key'] });
    expect(subset.ok).toBe(true);
    if (!subset.ok) return;
    expect(subset.value.checks.map((check) => check.check)).toEqual(['db_bootstrap', 'env_composio_key']);

    const bad = await configAudit.run({ checks: ['not_a_check'] });
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.error.code).toBe('INVALID_INPUT');
  });

  it('exposes a one-call summary with the check count', async () => {
    const summary = await configAudit.summary();
    expect(summary.ok).toBe(true);
    if (!summary.ok) return;
    expect(summary.value.checks).toBe(12);
    expect(summary.value.score).toBe(0.1);
  });
});

describe('dependency graph', () => {
  it('detects cycles with the first node repeated', () => {
    const cycles = findCycles(graphOf(['a', 'b', 'c', 'd'], [['a', 'b'], ['b', 'c'], ['c', 'a']]));
    expect(cycles).toEqual([['a', 'b', 'c', 'a']]);
  });

  it('computes fan-out, top-imported modules and orphan modules', () => {
    const stats = graphStats(
      graphOf(['a', 'b', 'c', 'd'], [['a', 'b'], ['a', 'c'], ['b', 'c']], ['index']),
    );
    expect(stats.modules).toBe(4);
    expect(stats.edges).toBe(3);
    expect(stats.avgFanOut).toBe(0.75);
    expect(stats.maxFanOut).toEqual({ module: 'a', count: 2 });
    expect(stats.topImported[0]).toEqual({ module: 'c', importers: 2 });
    expect(stats.orphanModules).toEqual(['a', 'd']);
    expect(stats.cycles).toEqual([]);
  });

  it('layers acyclic graphs bottom-up and caps the mermaid rendering', () => {
    const graph = graphOf(['shared', 'mid', 'top'], [['mid', 'shared'], ['top', 'mid']]);
    expect(layerReport(graph)).toEqual([
      { layer: 0, modules: ['shared'] },
      { layer: 1, modules: ['mid'] },
      { layer: 2, modules: ['top'] },
    ]);
    const mermaid = renderMermaid(graph, { maxEdges: 1 });
    expect(mermaid).toContain('graph LR');
    expect(mermaid).toContain('1 more edge(s) omitted (cap 1)');
  });

  it('scans source text for internal edges and barrels', async () => {
    bindOpsHost(
      makeHost({
        env: {},
        dirs: ['/src', '/src/lib', '/src/lib/engine', '/src/lib/engine/shared'],
        files: {
          '/src/lib/engine/index.ts': "export { thing } from './shared/errors';",
          '/src/lib/engine/shared/errors.ts': "import type { X } from './types';\n// import './comments-only';",
          '/src/lib/engine/shared/types.ts': 'export const X = 1;',
        },
      }),
    );
    const scan = await scanEngineImports('/src/lib/engine');
    expect(scan.ok).toBe(true);
    if (!scan.ok) return;
    expect(scan.value.nodes).toContain('index');
    expect(scan.value.nodes).toContain('shared/errors');
    expect(scan.value.barrels).toContain('index');
    expect(scan.value.edges).toContainEqual({ from: 'index', to: 'shared/errors' });
    expect(scan.value.edges).toContainEqual({ from: 'shared/errors', to: 'shared/types' });
    expect(scan.value.unresolved).toEqual([]);
  });
});

describe('export', () => {
  beforeEach(bindDefault);

  it('emits JSONL envelopes and reports truncation past the limit', async () => {
    bindOpsDataSource(makeSource({ rows: { Workspace: [{ id: 'w1' }, { id: 'w2' }, { id: 'w3' }] } }));
    const result = await exporter.exportModel('Workspace', { limit: 2 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.lines).toBe(2);
    expect(result.value.truncated).toBe(true);
    const lines = result.value.payload.trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    const first = JSON.parse(lines[0]!);
    expect(first).toMatchObject({ model: 'Workspace', id: 'w1', data: { id: 'w1' } });
    expect(typeof first.exportedAt).toBe('string');
  });

  it('writes an export manifest with section markers and scrubs raw columns', async () => {
    const result = await exporter.exportAll({ models: ['ComposioExecution', 'AuditLedger'] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const lines = result.value.payload.trimEnd().split('\n').map((line) => JSON.parse(line));
    expect(lines[0]).toMatchObject({ marker: 'export', format: 1, modelCount: 2 });
    expect(lines[0].exclusions).toEqual(['VaultEntry', 'PairingCode']);
    expect(lines.some((line) => line.marker === 'section' && line.model === 'ComposioExecution')).toBe(true);
    expect(lines.some((line) => line.marker === 'section_end' && line.model === 'AuditLedger')).toBe(true);
    expect(lines.at(-1)).toMatchObject({ marker: 'export_end' });
    const scrubbed = lines.find((line) => line.model === 'ComposioExecution' && line.data);
    expect(scrubbed?.data.argsJson).toBe(EXPORT_REDACTED_MARKER);
  });

  it('returns an error when no data source is bound', async () => {
    bindOpsDataSource(null);
    const result = await exporter.census();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('INTERNAL');
  });
});

describe('system report', () => {
  beforeEach(bindDefault);

  it('aggregates all sections from the injected ports', async () => {
    const report = await systemReport.generate();
    expect(report.ok).toBe(true);
    if (!report.ok) return;
    expect(Object.keys(report.value)).toContain('evaluation');
    for (const key of Object.keys(report.value)) {
      if (key === 'generatedAt') continue;
      expect((report.value as unknown as Record<string, { status: string }>)[key]!.status).toBe('ok');
    }
    const identity = report.value.identity;
    expect(identity.status === 'ok' && identity.value.appName).toBe('Work Engine');
    const models = report.value.models;
    expect(models.status === 'ok' && models.value.total).toBe(2);
    const evaluation = report.value.evaluation;
    expect(evaluation.status === 'ok' && evaluation.value.latest?.verdicts).toHaveLength(2);
  });

  it('renders a markdown document with every section heading', async () => {
    const rendered = await systemReport.render();
    expect(rendered.ok).toBe(true);
    if (!rendered.ok) return;
    expect(rendered.value).toContain('# Work Engine — System Report');
    expect(rendered.value).toContain('## 14. Evaluation');
    expect(rendered.value).toContain('VALID');
    expect(rendered.value).not.toContain('Section unavailable');
  });
});

describe('backup', () => {
  beforeEach(bindDefault);

  it('lists snapshots newest first and verifies size, checksum and table count', async () => {
    const listed = await backup.listSnapshots();
    expect(listed.map((info) => info.path)).toEqual([
      '/data/backup-20250102T090000-000.db',
      '/data/backup-20250101T090000-000.db',
    ]);
    const verified = await backup.verifySnapshot('backup-20250101T090000-000.db');
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.value.bytes).toBe(3);
    expect(verified.value.tables).toBe(CRITICAL_TABLES.length);
    expect(verified.value.checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it('prunes older snapshots and collects the kept set', async () => {
    const pruned = await backup.pruneSnapshots(1);
    expect(pruned.ok).toBe(true);
    if (!pruned.ok) return;
    expect(pruned.value.removed).toHaveLength(1);
    expect(pruned.value.kept).toHaveLength(1);
    expect(pruned.value.failed).toEqual([]);
  });

  it('creates a timestamped snapshot through the injected source', async () => {
    const result = await backup.snapshot();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.path).toContain('backup-20250101T000000-000.db');
    expect(result.value.checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects paths that escape the backup directory', async () => {
    const result = await backup.verifySnapshot('/etc/passwd');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('INVALID_INPUT');
  });
});
