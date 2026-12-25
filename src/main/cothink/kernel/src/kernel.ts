import { EventBus, EventRecorder } from './bus/event-bus.js';
import { EngineClock } from './clock/clock.js';
import { EngineConfig, loadEngineConfig, validateEngineConfig } from './config/config.js';
import { DiagnosticsHub, type Logger, type HealthReport } from './diagnostics/diagnostics.js';

/** A subsystem registered with the kernel. */
export interface Subsystem {
  /** Unique subsystem name, e.g. "memory". */
  readonly name: string;
  /** Human description shown in health reports. */
  readonly description: string;
  /** Called during boot after the bus is live. */
  start?(): Promise<void> | void;
  /** Called during shutdown before the bus dies. */
  stop?(): Promise<void> | void;
  /** Optional health probe. */
  health?(): HealthReport;
}

/** Kernel runtime states. */
export const KernelState = {
  Created: 'created',
  Booting: 'booting',
  Running: 'running',
  Stopping: 'stopping',
  Stopped: 'stopped',
  Failed: 'failed',
} as const;

export type KernelStateValue = (typeof KernelState)[keyof typeof KernelState];

/** A failed subsystem recorded during boot or runtime. */
export interface SubsystemFailure {
  readonly subsystem: string;
  readonly stage: 'start' | 'stop' | 'health';
  readonly message: string;
  readonly at: number;
}

/** Aggregate kernel status for dashboards. */
export interface KernelStatus {
  readonly state: KernelStateValue;
  readonly version: string;
  readonly startedAt: number | null;
  readonly uptimeMs: number;
  readonly subsystems: readonly { readonly name: string; readonly description: string }[];
  readonly failures: readonly SubsystemFailure[];
}

/** Engine version — kept in sync with package.json. */
export const ENGINE_VERSION = '6.0.0';

/**
 * The Kernel. One instance per process.
 */
export class Kernel {
  private state: KernelStateValue = KernelState.Created;
  private readonly subsystems: Subsystem[] = [];
  private readonly failures: SubsystemFailure[] = [];
  private startedAt: number | null = null;
  private stoppedAt: number | null = null;

  public readonly bus: EventBus;
  public readonly recorder: EventRecorder;
  public readonly clock: EngineClock;
  public readonly config: EngineConfig;
  public readonly diagnostics: DiagnosticsHub;
  public readonly log: Logger;

  constructor(partialConfig?: Partial<EngineConfig>) {
    this.config = loadEngineConfig(partialConfig);
    const validation = validateEngineConfig(this.config);
    if (!validation.valid) {
      throw new Error(`invalid engine config: ${validation.issues.join('; ')}`);
    }
    this.diagnostics = new DiagnosticsHub(this.config.debug);
    this.log = this.diagnostics.logger('kernel');
    this.bus = new EventBus((label, error, name) => {
      this.diagnostics.logger('bus').error(`handler "${label}" failed on ${name}`, error);
    });
    this.recorder = new EventRecorder(this.config.recorderCapacity);
    this.bus.subscribe('*', (event) => {
      this.recorder.record(event);
    }, 'recorder');
    this.clock = new EngineClock();
  }

  /** Register a subsystem. Must be called before boot. */
  register(subsystem: Subsystem): this {
    if (this.state !== KernelState.Created && this.state !== KernelState.Stopped) {
      throw new Error(`cannot register subsystem "${subsystem.name}" while ${this.state}`);
    }
    if (this.subsystems.some((s) => s.name === subsystem.name)) {
      throw new Error(`duplicate subsystem name "${subsystem.name}"`);
    }
    this.subsystems.push(subsystem);
    this.log.debug(`registered subsystem "${subsystem.name}"`);
    return this;
  }

  /** Boot the engine. */
  async boot(): Promise<void> {
    if (this.state !== KernelState.Created && this.state !== KernelState.Stopped) {
      throw new Error(`cannot boot from state ${this.state}`);
    }
    this.state = KernelState.Booting;
    this.log.info(`booting engine v${ENGINE_VERSION}`);
    this.diagnostics.markBoot();

    for (const subsystem of this.subsystems) {
      try {
        if (subsystem.start) {
          await subsystem.start();
        }
        this.bus.publish('kernel.subsystem.started', { name: subsystem.name }, 'kernel');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.failures.push({ subsystem: subsystem.name, stage: 'start', message, at: Date.now() });
        this.log.error(`subsystem "${subsystem.name}" failed to start: ${message}`);
        this.state = KernelState.Failed;
        this.bus.publish('kernel.boot.failed', { subsystem: subsystem.name, message }, 'kernel');
        throw error;
      }
    }

    this.startedAt = this.clock.now();
    this.stoppedAt = null;
    this.state = KernelState.Running;
    this.bus.publish(
      'kernel.booted',
      {
        version: ENGINE_VERSION,
        subsystems: this.subsystems.map((s) => s.name),
      },
      'kernel',
    );
    this.log.info(`engine running with ${this.subsystems.length} subsystems`);
  }

  /** Shut the engine down gracefully. */
  async shutdown(): Promise<void> {
    if (this.state !== KernelState.Running) {
      return;
    }
    this.state = KernelState.Stopping;
    this.log.info('shutting down');
    for (const subsystem of [...this.subsystems].reverse()) {
      try {
        if (subsystem.stop) {
          await subsystem.stop();
        }
        this.bus.publish('kernel.subsystem.stopped', { name: subsystem.name }, 'kernel');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.failures.push({ subsystem: subsystem.name, stage: 'stop', message, at: Date.now() });
        this.log.error(`subsystem "${subsystem.name}" failed to stop: ${message}`);
      }
    }
    this.stoppedAt = this.clock.now();
    this.bus.publish('kernel.stopped', { uptimeMs: this.uptimeMs() }, 'kernel');
    this.bus.close();
    this.state = KernelState.Stopped;
    this.log.info('engine stopped');
  }

  /** Milliseconds since boot. */
  uptimeMs(): number {
    if (this.startedAt === null) return 0;
    return (this.stoppedAt ?? this.clock.now()) - this.startedAt;
  }

  /** Current kernel state. */
  get currentState(): KernelStateValue {
    return this.state;
  }

  /** True when the kernel is running. */
  get running(): boolean {
    return this.state === KernelState.Running;
  }

  /** Aggregate status snapshot. */
  status(): KernelStatus {
    return {
      state: this.state,
      version: ENGINE_VERSION,
      startedAt: this.startedAt,
      uptimeMs: this.uptimeMs(),
      subsystems: this.subsystems.map((s) => ({ name: s.name, description: s.description })),
      failures: [...this.failures],
    };
  }

  /** Health of every subsystem that exposes a probe. */
  health(): { kernel: KernelStateValue; subsystems: Record<string, HealthReport> } {
    const subsystems: Record<string, HealthReport> = {};
    for (const subsystem of this.subsystems) {
      if (subsystem.health) {
        try {
          subsystems[subsystem.name] = subsystem.health();
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          subsystems[subsystem.name] = {
            healthy: false,
            detail: `health probe threw: ${message}`,
          };
        }
      }
    }
    return { kernel: this.state, subsystems };
  }
}
