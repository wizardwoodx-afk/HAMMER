/**
 * Connector registry: instantiate by id + mode, capability discovery,
 * config-driven enablement, lifecycle management, and health aggregation into
 * the existing core HealthRegistry (one probe per live connector instance).
 */
import { ValidationError } from '../../../core/errors/index.js';
import type { HealthRegistry } from '../../../core/health/index.js';
import { ConnectorNotFoundError, ConnectorError } from '../errors/index.js';
import type {
  AppConnector,
  AuthProvider,
  AuthProviderContext,
  AuthProviderFactory,
  ConnectorCapabilities,
  ConnectorContext,
  ConnectorFactory,
  ConnectorMode,
} from '../ports.js';
import type { ConnectorEvent } from '../schemas/events.js';
import type { TokenBundle } from '../schemas/auth.js';

/** A connector registration entry. */
export interface ConnectorRegistration {
  /** Platform id ('slack', 'jira'...). */
  id: string;
  /** Modes this platform supports (personal and/or enterprise). */
  modes: readonly ConnectorMode[];
  /** Factory producing connector instances. */
  factory: ConnectorFactory;
  /** Static capability defaults (the instance's own win at runtime). */
  capabilities: ConnectorCapabilities;
  /** Optional auth provider factory (default: required in config). */
  authFactory?: AuthProviderFactory;
  /** Whether the platform is enabled by default (config can flip it). */
  enabledByDefault: boolean;
}

/** Per-instance config record. */
export interface ConnectorInstanceConfig {
  /** Raw platform config (schema-validated by the platform suite). */
  config: Record<string, unknown>;
  /** Explicit enable/disable override (default: registration default). */
  enabled?: boolean;
  /** Pre-built auth provider (takes precedence over authFactory). */
  authProvider?: AuthProvider;
  /** Auth provider config (for authFactory). */
  authConfig?: Record<string, unknown>;
  /** Event sink receiving every ConnectorEvent. */
  onEvent?: (event: ConnectorEvent) => void;
}

/** Live instance record. */
export interface LiveConnector {
  /** Instance key `${id}:${mode}:${seq}`. */
  instanceKey: string;
  mode: ConnectorMode;
  connector: AppConnector;
  createdAt: number;
  connected: boolean;
}

/** Registry options. */
export interface ConnectorRegistryOptions {
  /** Global enable flag (default true). */
  enabled?: boolean;
  /** Clock. */
  now?: () => number;
  /** Shared auth factories by provider kind (e.g. 'oauth2-pkce'). */
  authFactories?: Readonly<Record<string, AuthProviderFactory>>;
}

/**
 * ConnectorRegistry — the composition root of the connectors module.
 *
 * - `register` declares platforms + factories + capability metadata.
 * - `create(id, mode, config)` instantiates (config-driven enablement:
 *   disabled connectors throw FEATURE-style errors).
 * - `connectAll/disconnectAll` manage lifecycles.
 * - `registerHealthProbe` wires one HealthRegistry probe per live connector
 *   ('connector.<id>.<mode>.<seq>'), so aggregated health is visible through
 *   the existing core health system.
 */
export class ConnectorRegistry {
  private readonly registrations = new Map<string, ConnectorRegistration>();
  private readonly instances = new Map<string, LiveConnector>();
  private seq = 0;
  private readonly now: () => number;
  private readonly enabled: boolean;
  private readonly authFactories: Readonly<Record<string, AuthProviderFactory>>;

  constructor(opts: ConnectorRegistryOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.enabled = opts.enabled ?? true;
    this.authFactories = opts.authFactories ?? {};
  }

  /** Register (or replace) a platform. */
  register(reg: ConnectorRegistration): this {
    if (reg.modes.length === 0) {
      throw new ValidationError(`registration for '${reg.id}' must declare at least one mode`);
    }
    this.registrations.set(reg.id, reg);
    return this;
  }

  /** Whether a platform is registered. */
  has(id: string): boolean {
    return this.registrations.has(id);
  }

  /** All registered platform ids. */
  ids(): string[] {
    return [...this.registrations.keys()];
  }

  /** Capability discovery for a platform+mode (throws when unknown). */
  capabilities(id: string, mode: ConnectorMode): ConnectorCapabilities {
    const reg = this.requireRegistration(id, mode);
    return reg.capabilities;
  }

  /** True when platform+mode supports a capability flag. */
  supports(id: string, mode: ConnectorMode, capability: keyof ConnectorCapabilities): boolean {
    return this.capabilities(id, mode)[capability] === true;
  }

  /** Effective enablement: global flag AND registration AND instance override. */
  isEnabled(id: string, mode: ConnectorMode, instanceConfig?: ConnectorInstanceConfig): boolean {
    const reg = this.registrations.get(id);
    if (!reg || !reg.modes.includes(mode)) return false;
    if (!this.enabled) return false;
    if (instanceConfig?.enabled !== undefined) return instanceConfig.enabled;
    return reg.enabledByDefault;
  }

  /** Instantiate a connector (does NOT connect). */
  create(id: string, mode: ConnectorMode, config: ConnectorInstanceConfig): AppConnector {
    const reg = this.requireRegistration(id, mode);
    if (!this.isEnabled(id, mode, config)) {
      throw new ConnectorError(
        `connector '${id}' (${mode}) is disabled by configuration`,
        'CONNECTOR_STATE',
        id,
        { mode, reason: 'disabled' },
        false,
      );
    }
    const auth = config.authProvider ?? this.buildAuth(reg, mode, config);
    const instanceKey = `${id}:${mode}:${++this.seq}`;
    const ctx: ConnectorContext = {
      instanceId: instanceKey,
      auth,
      config: config.config,
      emit: (event: ConnectorEvent): void => {
        config.onEvent?.(event);
      },
    };
    const connector = reg.factory(ctx);
    this.instances.set(instanceKey, {
      instanceKey,
      mode,
      connector,
      createdAt: this.now(),
      connected: false,
    });
    return connector;
  }

  /** Build an auth provider via registration authFactory or kind registry. */
  private buildAuth(reg: ConnectorRegistration, mode: ConnectorMode, config: ConnectorInstanceConfig): AuthProvider {
    const factory = reg.authFactory ?? this.authFactories['default'];
    if (!factory) {
      throw new ConnectorError(
        `connector '${reg.id}' (${mode}) requires an auth provider: pass authProvider or authConfig`,
        'CONNECTOR_STATE',
        reg.id,
        { mode, reason: 'missing-auth' },
        false,
      );
    }
    const ctx: AuthProviderContext = {
      platformId: reg.id,
      mode,
      config: config.authConfig ?? config.config,
    };
    return factory(ctx);
  }

  /** Connect one live instance. */
  async connect(instanceKey: string, signal?: AbortSignal): Promise<void> {
    const live = this.instances.get(instanceKey);
    if (!live) throw new ConnectorNotFoundError(instanceKey, '');
    await live.connector.connect(signal);
    live.connected = true;
  }

  /** Disconnect one live instance. */
  async disconnect(instanceKey: string, reason?: string): Promise<void> {
    const live = this.instances.get(instanceKey);
    if (!live) return;
    await live.connector.disconnect(reason);
    live.connected = false;
  }

  /** Connect every live instance (best effort; resolves with failures). */
  async connectAll(signal?: AbortSignal): Promise<Array<{ instanceKey: string; error: string }>> {
    const failures: Array<{ instanceKey: string; error: string }> = [];
    await Promise.all(
      [...this.instances.values()].map(async (live) => {
        try {
          await this.connect(live.instanceKey, signal);
        } catch (e) {
          failures.push({ instanceKey: live.instanceKey, error: e instanceof Error ? e.message : String(e) });
        }
      }),
    );
    return failures;
  }

  /** Disconnect every live instance (best effort). */
  async disconnectAll(reason?: string): Promise<void> {
    await Promise.all([...this.instances.keys()].map((key) => this.disconnect(key, reason)));
  }

  /** Live instance keys (+ platform filter). */
  instanceKeys(platform?: string): string[] {
    return [...this.instances.keys()].filter((k) => platform === undefined || k.startsWith(`${platform}:`));
  }

  /** Get a live instance's connector. */
  get(instanceKey: string): AppConnector | null {
    return this.instances.get(instanceKey)?.connector ?? null;
  }

  /** Tear down one instance (disconnect + forget). */
  async destroy(instanceKey: string, reason?: string): Promise<boolean> {
    await this.disconnect(instanceKey, reason);
    return this.instances.delete(instanceKey);
  }

  /** Health of all live connectors (calls each connector's health()). */
  async healthAll(signal?: AbortSignal): Promise<Array<{ instanceKey: string; status: string; detail?: string }>> {
    const out: Array<{ instanceKey: string; status: string; detail?: string }> = [];
    await Promise.all(
      [...this.instances.values()].map(async (live) => {
        try {
          const h = await live.connector.health(signal);
          out.push({ instanceKey: live.instanceKey, status: h.status, detail: h.detail });
        } catch (e) {
          out.push({ instanceKey: live.instanceKey, status: 'unhealthy', detail: e instanceof Error ? e.message : String(e) });
        }
      }),
    );
    return out;
  }

  /**
   * Register one health probe per live connector into the existing core
   * HealthRegistry ('connector.<id>.<mode>.<seq>'). Returns the probe names.
   */
  registerHealthProbes(health: HealthRegistry): string[] {
    const names: string[] = [];
    for (const live of this.instances.values()) {
      const name = `connector.${live.instanceKey.replaceAll(':', '.')}`;
      health.register({
        name,
        tags: ['connector'],
        check: async () => {
          const h = await live.connector.health();
          return { status: h.status, detail: h.detail };
        },
      });
      names.push(name);
    }
    return names;
  }

  private requireRegistration(id: string, mode: ConnectorMode): ConnectorRegistration {
    const reg = this.registrations.get(id);
    if (!reg) throw new ConnectorNotFoundError(id, mode);
    if (!reg.modes.includes(mode)) {
      throw new ConnectorError(
        `connector '${id}' does not support mode '${mode}' (supports: ${reg.modes.join(', ')})`,
        'CONNECTOR_NOT_FOUND',
        id,
        { mode },
        false,
      );
    }
    return reg;
  }

  /** Static token bundle helper for factories that pre-validate credentials. */
  static validateTokenBundle(bundle: TokenBundle): void {
    if (bundle.accessToken.length === 0) {
      throw new ValidationError('token bundle must carry a non-empty accessToken');
    }
  }
}
