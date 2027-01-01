/**
 * RsiralsSystem: the infra composition root. Assembles config → stores →
 * model clients → tool registry → telemetry → scheduler; exposes health
 * checks, cost/FinOps reporting, and graceful shutdown. Layer modules
 * (L1–L4, agent) attach their engines after construction — infra owns only
 * shared runtime services.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  type RsiralsConfig,
  type EventBus,
  type ModelClient,
  type MetricsRegistry,
  HealthRegistry as HealthRegistryImpl,
  MetricsRegistry as MetricsRegistryImpl,
} from '../../core/index.js';
import { StoreRegistry } from '../persistence/registry.js';
import { BackupManager } from '../persistence/backup.js';
import { Migrator, type Migration } from '../persistence/migrations.js';
import { JsonlStore } from '../persistence/jsonl-store.js';
import { CostLedger } from '../model-clients/pricing.js';
import { buildAllClients } from '../model-clients/factory.js';
import { ProviderRouter } from '../model-clients/router.js';
import { ToolRegistry } from '../mcp-tools/registry.js';
import { defaultToolset } from '../mcp-tools/builtin/index.js';
import { MetricsBridge } from '../telemetry/metrics-bridge.js';
import { FinOpsReporter, type Budget } from '../telemetry/finops.js';
import { EventPipeline } from '../telemetry/events.js';
import { Tracer } from '../telemetry/tracing.js';
import { JsonlSpanExporter } from '../telemetry/exporters.js';
import { CronScheduler } from '../scheduler/cron.js';
import { JobLockManager } from '../scheduler/locking.js';
import { RunHistory } from '../scheduler/history.js';
import { SchedulerService, SCHEDULED_JOBS, DEFAULT_EXPRESSIONS, type JobHandler } from '../scheduler/jobs.js';
import type { RunRecord } from '../scheduler/history.js';
import type { Sandbox } from '../../core/agent/ports.js';

/** Version pins for reproducibility reporting (health + audit). */
export const VERSION_PINS = {
  typescript: '^5.9.0',
  zod: '^4.6.7',
  vitest: '^5.0.5',
  node: '>=20',
  mcpStyle: '@modelcontextprotocol/sdk ^1.32.1 (interface-compatible, not imported)',
  nodeCron: '^3.0.3 (scheduler implemented in infra with injectable clock)',
} as const;

export interface RsiralsSystemOptions {
  config: RsiralsConfig;
  /** Sandbox implementation for tool execution (safety module). */
  sandbox: Sandbox;
  /** Pre-built EventBus (core) for the event pipeline. */
  eventBus: EventBus;
  /** Extra migrations to run at startup. */
  migrations?: Migration[];
  /** FinOps budgets. */
  budgets?: Budget[];
  /** External AbortSignal triggering graceful shutdown. */
  signal?: AbortSignal;
  /** Default host allowlist for http.fetch tool. */
  allowedHosts?: string[];
}

export interface SystemStatus {
  startedAt: number;
  uptimeMs: number;
  runId: string;
  stores: string[];
  clients: string[];
  scheduledJobs: string[];
  versionPins: typeof VERSION_PINS;
}

/**
 * RsiralsSystem wires the whole runtime together and owns lifecycle:
 * start() opens stores, runs migrations, builds clients, registers default
 * jobs; shutdown() stops the scheduler, flushes stores and telemetry, and
 * closes the event pipeline.
 */
export class RsiralsSystem {
  readonly config: RsiralsConfig;
  readonly runId: string;
  readonly stores: StoreRegistry;
  readonly backups: BackupManager;
  readonly ledger: CostLedger;
  readonly clients: ModelClient[];
  readonly clientsById: Map<string, ModelClient>;
  readonly router: ProviderRouter;
  readonly tools: ToolRegistry;
  readonly metrics: MetricsRegistry;
  readonly metricsBridge: MetricsBridge;
  readonly finops: FinOpsReporter;
  readonly tracer: Tracer;
  readonly health: InstanceType<typeof HealthRegistryImpl>;
  readonly eventBus: EventBus;
  readonly pipeline: EventPipeline;
  readonly cron: CronScheduler;
  readonly locks: JobLockManager;
  readonly runHistory: RunHistory;
  readonly scheduler: SchedulerService;
  readonly migrations: Migrator;
  private readonly sandbox: Sandbox;
  private startedAt = 0;
  private shutdownSignal?: AbortSignal;
  private signalHandler?: () => void;

  constructor(private readonly opts: RsiralsSystemOptions) {
    this.config = opts.config;
    this.runId = opts.config.runId ?? `run-${Date.now().toString(36)}`;
    this.sandbox = opts.sandbox;
    const dataDir = path.resolve(this.config.store.dataDir);
    this.stores = new StoreRegistry({
      dataDir,
      backend: this.config.store.backend === 'sqlite-file' ? 'sqlite-file' : 'jsonl',
      fsyncPerAppend: this.config.store.fsyncPerAppend,
      rotationBytes: this.config.store.rotationBytes,
    });
    this.backups = new BackupManager({ dataDir });
    this.ledger = new CostLedger();
    const built = buildAllClients(this.config.models, { ledger: this.ledger });
    this.clients = built.clients;
    this.clientsById = built.byId;
    this.router = new ProviderRouter({ clients: this.clients });
    this.metrics = new MetricsRegistryImpl();
    this.metricsBridge = new MetricsBridge({ registry: this.metrics, defaultLabels: { runId: this.runId } });
    this.finops = new FinOpsReporter(this.ledger, opts.budgets ?? []);
    const spanExporter = this.config.telemetry.enabled
      ? new JsonlSpanExporter({ file: path.join(dataDir, 'telemetry', 'traces.jsonl') })
      : undefined;
    this.tracer = new Tracer({
      serviceName: this.config.telemetry.serviceName,
      sampleRate: this.config.telemetry.sampleRate,
      exporter: spanExporter ? (span) => void spanExporter.export([span]) : undefined,
    });
    this.health = new HealthRegistryImpl();
    this.eventBus = opts.eventBus;
    this.pipeline = new EventPipeline(this.eventBus, { metrics: this.metrics, sinks: [] });
    this.cron = new CronScheduler({
      now: () => Date.now(),
      monotonic: () => performance.now(),
      sleep: (ms, signal) => new Promise((resolve, reject) => {
        const t = setTimeout(resolve, ms);
        signal?.addEventListener('abort', () => {
          clearTimeout(t);
          reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        }, { once: true });
      }),
    });
    this.locks = new JobLockManager({ dir: path.join(dataDir, 'locks') });
    this.runHistory = new RunHistory({
      store: new JsonlStore<RunRecord>({ file: path.join(dataDir, 'scheduler', 'runs.jsonl') }),
    });
    this.scheduler = new SchedulerService({ scheduler: this.cron, locks: this.locks, history: this.runHistory, signal: opts.signal });
    this.migrations = new Migrator({ dataDir, migrations: opts.migrations ?? [] });
    // Tool registry over builtins + sandbox
    this.tools = new ToolRegistry();
    this.tools.registerAll(
      defaultToolset({
        allowedRoots: this.config.safety.sandbox.allowedRoots,
        sandbox: this.sandbox,
        allowedHosts: opts.allowedHosts ?? [],
        denyCommandSubstrings: ['rm -rf /', 'mkfs', 'shutdown'],
      }),
    );
    this.registerHealthProbes();
  }

  /** Start: open stores, run migrations, register default jobs. */
  async start(): Promise<void> {
    if (this.startedAt > 0) return;
    await fs.mkdir(path.resolve(this.config.store.dataDir), { recursive: true });
    await this.migrations.migrate();
    await this.migrations.close();
    await this.stores.open();
    // Register default maintenance jobs (backup snapshot on schedule).
    this.scheduler.addDefaults({
      maintenanceBackup: async () => {
        const snap = await this.backups.snapshot();
        return { snapshot: snap.id, files: snap.files.length, bytes: snap.totalBytes };
      },
    });
    this.startedAt = Date.now();
    this.shutdownSignal = this.opts.signal;
    if (this.shutdownSignal) {
      this.signalHandler = () => void this.shutdown();
      this.shutdownSignal.addEventListener('abort', this.signalHandler, { once: true });
    }
  }

  /** Register an L-layer job handler under the standard name. */
  registerJob(name: keyof typeof SCHEDULED_JOBS, handler: JobHandler, expression?: string): void {
    this.scheduler.add({
      name: SCHEDULED_JOBS[name],
      expression: expression ?? DEFAULT_EXPRESSIONS[name],
      handler,
    });
  }

  /** Health probes for stores, clients, scheduler, FinOps. */
  private registerHealthProbes(): void {
    this.health.register({
      name: 'stores',
      tags: ['critical'],
      check: async () => {
        const ok = (await this.stores.episodes.count()) >= 0;
        return ok ? { status: 'healthy' } : { status: 'unhealthy', detail: 'episode store unreadable' };
      },
    });
    this.health.register({
      name: 'model-clients',
      tags: ['critical'],
      check: async () => {
        const results = await Promise.all(this.clients.map((c) => c.health()));
        const failing = results.filter((r) => !r.ok);
        return failing.length === 0
          ? { status: 'healthy', detail: `${results.length} clients ok` }
          : { status: failing.length === results.length ? 'unhealthy' : 'degraded', detail: failing.map((f) => f.detail).join('; ') };
      },
    });
    this.health.register({
      name: 'scheduler',
      check: async () => ({ status: 'healthy', detail: `${this.scheduler.scheduledJobs().length} jobs scheduled` }),
    });
    this.health.register({
      name: 'finops',
      check: async () => {
        const exceeded = this.finops.checkBudgets().filter((b) => b.level === 'exceeded');
        return exceeded.length > 0
          ? { status: 'degraded', detail: `budget exceeded: ${exceeded.map((b) => b.budget).join(', ')}` }
          : { status: 'healthy' };
      },
    });
  }

  /** Current status snapshot. */
  status(): SystemStatus {
    return {
      startedAt: this.startedAt,
      uptimeMs: this.startedAt > 0 ? Date.now() - this.startedAt : 0,
      runId: this.runId,
      stores: ['episodes', 'skills', 'reflections', 'memory', 'rollouts', 'experience', 'teamEpisodes', 'workflowArchive', 'champions', 'variants', 'approvals'],
      clients: this.clients.map((c) => `${c.id}(${c.model})`),
      scheduledJobs: this.scheduler.scheduledJobs().map((j) => j.job),
      versionPins: VERSION_PINS,
    };
  }

  /**
   * Graceful shutdown: stop scheduler, flush telemetry + stores, close the
   * pipeline. Idempotent.
   */
  async shutdown(): Promise<void> {
    if (this.signalHandler) {
      this.shutdownSignal?.removeEventListener('abort', this.signalHandler);
      this.signalHandler = undefined;
    }
    this.scheduler.shutdown();
    await this.pipeline.close();
    await this.stores.flush();
    await this.stores.close();
    await this.migrations.close();
    this.startedAt = 0;
  }
}
