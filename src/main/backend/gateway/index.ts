/**
 * The local gateway — receives channel messages, runs the turn, and replies back out.
 *
 * SelfImpulse's own implementation of the gateway concept: a local service that
 * receives messages from channels (Discord, Slack, Telegram, WhatsApp, Signal,
 * Matrix, Google Chat, Teams, iMessage), routes each one to an agent, runs the
 * turn through Autopilot Core, and sends the reply back out. Runs inside this
 * app's main process — no CLI, no external service, no external dependencies.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual as cryptoTimingSafeEqual } from "node:crypto";
import { createChannelRegistry as createAdapterRegistry, createConsoleChannel, createWebhookChannel } from "./channelAdapters";
import { resolveAgentRoute } from "./routing";
import { buildAgentMainSessionKey, sanitizeAgentId } from "./sessionKey";
import { GatewayStore, type CoworkSessionRecord } from "./store";
import { bridgeChannelPlugins, type BridgeFailures } from "./channelBridge";
import { nextRunAt } from "./automations";
import { createChannelPluginRegistry, getAvailableChannels } from "./channels/index";
import type {
  AgentConfig,
  ChannelAdapter,
  CronJob,
  InboundMessage,
  OutboundMessage,
  ResolvedAgentRoute,
  RouteBinding,
  SessionRecord,
  SessionTurn,
  ChannelConfigSchema,
  AutopilotChannelStatus,
} from "./plugins";
import type { ChannelPluginRegistry } from "./plugins";

export type TurnRunner = (input: {
  agentId: string;
  sessionKey: string;
  text: string;
  history: SessionTurn[];
}) => Promise<string>;

export type GatewayOptions = {
  storeFile: string;
  runTurn?: TurnRunner;
  port?: number;
  host?: string;
  token?: string;
  onDenied?: (reason: string) => void;
};

/**
 * What the host supplies at start-up via initialize(). `permissions` is
 * deliberately absent: the only rule the engine can act on is whether a
 * shell is allowed, resolved to a boolean by the host. This class is the
 * single gateway implementation.
 */
export interface CoworkRuntimeConfig {
  workspace: string;
  allowShell: boolean;
  provider: {
    id: string;
    kind: 'anthropic' | 'openai' | 'custom';
    baseUrl: string | null;
    apiKey: string;
    model: string;
  };
  mode: 'cowork' | 'autopilot';
  runTurn: TurnRunner;
}

export interface CoworkRunOptions {
  objective: string;
  sessionKey?: string;
  mode?: "cowork";
  teamSize?: number;
  approvalPolicy?: "strict" | "lenient";
  checkpointInterval?: number;
  onEvent?: (event: CoworkEngineEvent) => void;
}

export interface CoworkEngineEvent {
  type: "team_formed" | "task_created" | "task_started" | "task_completed" | "approval_requested" | "approval_received" | "checkpoint" | "complete" | "error";
  timestamp: string;
  payload: Record<string, unknown>;
  sessionKey?: string;
}

export interface CoworkSessionInfo {
  key: string;
  objective: string;
  mode: string;
  status: CoworkSessionRecord['status'];
  teamSize: number;
  createdAt: string;
  updatedAt: string;
  tasksCompleted: number;
  tasksTotal: number;
}

export interface ChannelInstanceInfo {
  pluginId: string;
  accountId: string;
  config: Record<string, unknown>;
  connected: boolean;
  status: AutopilotChannelStatus;
  manifest: ChannelConfigSchema;
}

export class CoworkGateway {
  readonly store: GatewayStore;
  readonly channels = createAdapterRegistry();
  readonly channelPlugins: ChannelPluginRegistry;
  private runner: TurnRunner;
  private server: { close(cb?: () => void): void } | null = null;
  private timer: NodeJS.Timeout | null = null;
  /* Re-entrancy guard: the 30s interval must never overlap a tick whose
   * runner is still in flight (the same due set would run twice). */
  private ticking = false;
  private host: string;
  private requestedPort: number;
  private token: string;
  private onDenied: ((reason: string) => void) | undefined;
  readonly webhook: ChannelAdapter;
  private channelInstances = new Map<string, ChannelInstanceInfo>();
  /* Cowork runtime (initialize()): provider/runner wiring + program sessions. */
  private runtime: CoworkRuntimeConfig | null = null;
  private coworkSessions = new Map<string, CoworkSessionRecord>();
  private channelFailures: BridgeFailures[] = [];

  constructor(options: GatewayOptions) {
    this.store = new GatewayStore(options.storeFile);
    this.runner = options.runTurn ?? noopTurnRunner;
    this.host = options.host ?? "127.0.0.1";
    this.requestedPort = options.port ?? 0;
    this.token = options.token ?? "";
    this.onDenied = options.onDenied;
    this.channelPlugins = createChannelPluginRegistry();

    this.webhook = createWebhookChannel({
      onMessage: (message) => {
        this.dispatchInbound(message);
      },
    });
    this.channels.register(this.webhook);
    this.channels.register(createConsoleChannel());

    if (!this.store.get().agents.length) {
      this.store.upsertAgent({
        id: "main",
        name: "SelfImpulse",
        enabled: true,
        createdAt: Date.now(),
      });
    }

    // Load persisted channel instances
    this.loadChannelInstances();
  }

  private loadChannelInstances(): void {
    const state = this.store.get();
    const channelConfigs = state.channelConfig ?? {};

    for (const [instanceId, config] of Object.entries(channelConfigs)) {
      const pluginId = config.pluginId as string;
      if (!pluginId) continue;

      const plugin = this.channelPlugins.getInstance(pluginId);
      if (!plugin) continue;

      // The instance will be initialized on gateway start
      this.channelInstances.set(instanceId, {
        pluginId,
        accountId: config.accountId as string,
        config,
        connected: false,
        status: {
          id: pluginId,
          name: config.name as string ?? pluginId,
          connected: false,
          linkState: "not-linked",
          accounts: [],
          pluginId,
          state: "unconfigured",
        },
        manifest: plugin.manifest,
      });
    }
  }

  async initializeChannels(): Promise<void> {
    for (const [instanceId, info] of this.channelInstances) {
      try {
        const plugin = this.channelPlugins.getInstance(info.pluginId);
        if (plugin) {
          await plugin.initialize(info.config);
          await plugin.connect();
          info.connected = true;
          info.status = await plugin.status();
          info.status.pluginId = info.pluginId;
          info.status.state = info.connected ? "connected" : "disconnected";
          console.log(`[Autopilot:Gateway] Channel ${info.pluginId} (${instanceId}) connected`);
        }
      } catch (error) {
        console.error(`[Autopilot:Gateway] Failed to connect channel ${instanceId}:`, error);
info.connected = false;
          info.status = {
            ...info.status,
            connected: false,
            linkState: "not-linked",
            detail: error instanceof Error ? error.message : String(error),
            pluginId: info.pluginId,
            state: "error",
          };
      }
    }
  }

  async shutdownChannels(): Promise<void> {
    for (const info of this.channelInstances.values()) {
      info.connected = false;
    }
    /* Drop the bridged adapter entries too, then destroy every plugin
     * instance (including ones created after boot by configureChannel):
     * a stopped gateway must own no live connection. */
    for (const plugin of this.channelPlugins.getInstances()) {
      this.channels.remove(plugin.manifest.id);
    }
    try {
      await this.channelPlugins.removeAllInstances();
    } catch (error) {
      console.error('[Autopilot:Gateway] Failed to shut channels down cleanly:', error);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Agents, bindings                                                   */
  /* ---------------------------------------------------------------- */

  agents(): AgentConfig[] {
    return this.store.get().agents;
  }

  upsertAgent(agent: Partial<AgentConfig> & { name: string }): AgentConfig {
    const id = sanitizeAgentId(agent.id);
    const existing = this.store.get().agents.find((a) => a.id === id);
    const next: AgentConfig = {
      id,
      name: agent.name,
      workspace: agent.workspace ?? existing?.workspace,
      model: agent.model ?? existing?.model,
      enabled: agent.enabled ?? existing?.enabled ?? true,
      createdAt: existing?.createdAt ?? Date.now(),
    };
    this.store.upsertAgent(next);
    return next;
  }

  removeAgent(id: string) {
    this.store.removeAgent(sanitizeAgentId(id));
  }

  bindings(): RouteBinding[] {
    return this.store.get().bindings;
  }

  upsertBinding(binding: Partial<RouteBinding> & { agentId: string }): RouteBinding {
    const next: RouteBinding = {
      id: binding.id ?? `bind_${Date.now().toString(36)}`,
      agentId: sanitizeAgentId(binding.agentId),
      channel: binding.channel ?? "webhook",
      accountId: binding.accountId,
      peerKind: binding.peerKind,
      peerId: binding.peerId,
      priority: binding.priority ?? 0,
    };
    this.store.upsertBinding(next);
    return next;
  }

  removeBinding(id: string) {
    this.store.removeBinding(id);
  }

  /* ---------------------------------------------------------------- */
  /* Channel Instances                                                  */
  /* ---------------------------------------------------------------- */

  getChannelInstances(): ChannelInstanceInfo[] {
    return [...this.channelInstances.values()];
  }

  getChannelInstance(instanceId: string): ChannelInstanceInfo | undefined {
    return this.channelInstances.get(instanceId);
  }

  async createChannelInstance(
    instanceId: string,
    pluginId: string,
    accountId: string,
    config: Record<string, unknown>
  ): Promise<ChannelInstanceInfo> {
    const manifest = this.channelPlugins.getManifest(pluginId);
    if (!manifest) {
      throw new Error(`Channel plugin not found: ${pluginId}`);
    }

    const plugin = await this.channelPlugins.createInstance(pluginId, config);
    await plugin.connect();

    const info: ChannelInstanceInfo = {
      pluginId,
      accountId,
      config,
      connected: true,
      status: await plugin.status(),
      manifest,
    };

    this.channelInstances.set(instanceId, info);

    // Persist to store
    const state = this.store.get();
    const channelConfig = { ...state.channelConfig, [instanceId]: { ...config, pluginId, accountId, name: manifest.name } };
    this.store.patch({ channelConfig });

    // Register message handler
    plugin.onInbound((message) => {
      this.dispatchInbound({
        ...message,
        channel: pluginId,
        accountId,
      });
    });

    return info;
  }

  async updateChannelInstance(instanceId: string, config: Record<string, unknown>): Promise<void> {
    const info = this.channelInstances.get(instanceId);
    if (!info) throw new Error(`Channel instance not found: ${instanceId}`);

    await this.removeChannelInstance(instanceId);
    await this.createChannelInstance(instanceId, info.pluginId, info.accountId, config);
  }

  async removeChannelInstance(instanceId: string): Promise<void> {
    const info = this.channelInstances.get(instanceId);
    if (!info) return;

    const plugin = this.channelPlugins.getInstance(info.pluginId);
    if (plugin) {
      await plugin.disconnect();
      await this.channelPlugins.removeInstance(info.pluginId);
    }

    this.channelInstances.delete(instanceId);

    const state = this.store.get();
    const channelConfig = { ...state.channelConfig };
    delete channelConfig[instanceId];
    this.store.patch({ channelConfig });
  }

  async getChannelStatuses(): Promise<AutopilotChannelStatus[]> {
    const statuses: AutopilotChannelStatus[] = [];

    for (const info of this.channelInstances.values()) {
      const plugin = this.channelPlugins.getInstance(info.pluginId);
      if (plugin) {
        info.status = await plugin.status();
        info.connected = info.status.connected;
      }
      statuses.push({
        ...info.status,
        pluginId: info.pluginId,
        state: info.connected ? "connected" : "disconnected",
      } as AutopilotChannelStatus);
    }

    return statuses;
  }

  getAvailableChannelManifests(): ChannelConfigSchema[] {
    return getAvailableChannels();
  }

  /* ---------------------------------------------------------------- */
  /* Routing and turns                                                 */
  /* ---------------------------------------------------------------- */

  route(message: InboundMessage): ResolvedAgentRoute {
    const state = this.store.get();
    return resolveAgentRoute({
      channel: message.channel,
      accountId: message.accountId,
      peer: message.peer,
      agents: state.agents,
      bindings: state.bindings,
      identityLinks: (state.channelConfig.identityLinks as Record<string, string[]>) || undefined,
    });
  }

  /**
   * Fire-and-forget entry for channel adapters: `void handleInbound(...)`
   * turned every runner/send failure into an unhandled rejection in main.
   * This wrapper logs and emits instead of leaking.
   */
  private dispatchInbound(message: InboundMessage): void {
    void this.handleInbound(message).catch((err) => {
      console.error(
        "[gateway] inbound handling failed:",
        err instanceof Error ? err.message : String(err)
      );
      this.emit("gateway:inbound-error", {
        channel: message.channel,
        error: err instanceof Error ? err.message : String(err)
      });
    });
  }

  async handleInbound(message: InboundMessage): Promise<{ route: ResolvedAgentRoute; reply: string } | null> {
    const route = this.route(message);
    const session = this.ensureSession(route, message);
    const reply = await this.runner({
      agentId: route.agentId,
      sessionKey: route.sessionKey,
      text: message.text,
      history: session.turns,
    });
    this.appendTurn(session, { role: "user", text: message.text });
    this.appendTurn(session, { role: "assistant", text: reply });

    const outbound: OutboundMessage = {
      channel: route.channel,
      accountId: route.accountId,
      peer: message.peer,
      text: reply,
    };
    const adapter = this.channels.get(route.channel);
    if (adapter) await adapter.send(outbound);
    return { route, reply };
  }

  private ensureSession(route: ResolvedAgentRoute, message: InboundMessage): SessionRecord {
    const existing = this.store.session(route.sessionKey);
    if (existing) return existing;
    const session: SessionRecord = {
      key: route.sessionKey,
      agentId: route.agentId,
      channel: route.channel,
      accountId: route.accountId,
      peer: message.peer,
      title: message.text.slice(0, 60),
      turns: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.store.putSession(session);
    return session;
  }

  private appendTurn(session: SessionRecord, turn: { role: "user" | "assistant"; text: string }) {
    const full: SessionTurn = {
      id: `turn_${Date.now().toString(36)}`,
      kind: "visible",
      phase: "completed",
      role: turn.role,
      text: turn.text.slice(0, 32_000),
      at: Date.now(),
    };
    /* Re-read the latest stored session instead of spreading the caller's
     * snapshot: two concurrent inbound messages on one session used to
     * race on stale snapshots and silently lose a turn. History is also
     * bounded (last 200 turns) rather than growing forever. */
    const latest = this.store.get().sessions.find((s) => s.key === session.key) ?? session;
    const turns = [...latest.turns, full].slice(-200);
    this.store.putSession({ ...latest, turns, updatedAt: Date.now() });
  }

  sessions(): SessionRecord[] {
    return [...this.store.get().sessions].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /* ---------------------------------------------------------------- */
  /* Automations                                                       */
  /* ---------------------------------------------------------------- */

  automations(): CronJob[] {
    return this.store.get().automations;
  }

  upsertAutomation(job: Partial<CronJob> & { prompt: string }): CronJob {
    const id = job.id ?? `job_${Date.now().toString(36)}`;
    const existing = this.store.get().automations.find((j) => j.id === id);
    const schedule = job.schedule ?? existing?.schedule ?? "0 9 * * *";
    /* The HTTP surface accepts arbitrary JSON, so a numeric/object schedule
     * used to reach nextRunAt() and throw there (crashing startup reschedule
     * or rejecting the tick). Refuse it at the door instead. */
    if (typeof schedule !== "string" || schedule.trim().length === 0) {
      throw new Error("An automation needs a cron schedule string.");
    }
    const next: CronJob = {
      id,
      agentId: sanitizeAgentId(job.agentId ?? existing?.agentId ?? "main"),
      sessionKey: job.sessionKey ?? existing?.sessionKey ?? buildAgentMainSessionKey({ agentId: job.agentId ?? "main" }),
      prompt: job.prompt,
      schedule,
      enabled: job.enabled ?? existing?.enabled ?? true,
      family: job.family ?? existing?.family,
      lastRunAt: existing?.lastRunAt,
      nextRunAt: existing?.nextRunAt,
      lastStatus: existing?.lastStatus,
      createdAt: existing?.createdAt ?? Date.now(),
    };
    const jobs = [...this.store.get().automations];
    const i = jobs.findIndex((j) => j.id === id);
    if (i === -1) jobs.push(next);
    else jobs[i] = next;
    this.store.setAutomations(jobs);
    this.reschedule();
    return next;
  }

  removeAutomation(id: string) {
    this.store.setAutomations(this.store.get().automations.filter((j) => j.id !== id));
    this.reschedule();
  }

  reschedule() {
    const now = new Date();
    const jobs = this.store.get().automations.map((j) => ({ ...j, nextRunAt: nextRunAt(j, now) }));
    this.store.setAutomations(jobs);
  }

  async tick(): Promise<CronJob[]> {
    if (this.ticking) return [];
    this.ticking = true;
    try {
      const now = Date.now();
      const due = this.store.get().automations.filter((j) => j.enabled && j.nextRunAt && j.nextRunAt <= now);
      for (const job of due) {
        /* Claim the slot BEFORE running: persist the advanced nextRunAt
         * first, so a concurrent tick (or a restart mid-run) cannot fire
         * the same slot twice. The outcome write below only stamps
         * lastRunAt/lastStatus on the claimed row. */
        const claimedNextRunAt = nextRunAt(job, new Date(now + 1000));
        this.store.setAutomations(
          this.store.get().automations.map((j) =>
            j.id === job.id ? { ...j, nextRunAt: claimedNextRunAt } : j,
          ),
        );
        try {
          const reply = await this.runner({
            agentId: job.agentId,
            sessionKey: job.sessionKey,
            text: job.prompt,
            history: [],
          });
          this.store.setAutomations(
            this.store.get().automations.map((j) =>
              j.id === job.id ? { ...j, lastRunAt: now, lastStatus: "ok" } : j,
            ),
          );
          this.emit("gateway:automation", { job: job.id, ok: true, reply: reply.slice(0, 200) });
        } catch (err) {
          this.store.setAutomations(
            this.store.get().automations.map((j) =>
              j.id === job.id ? { ...j, lastRunAt: now, lastStatus: "failed" } : j,
            ),
          );
          this.emit("gateway:automation", { job: job.id, ok: false, error: String(err) });
        }
      }
      return due;
    } finally {
      this.ticking = false;
    }
  }

  /* ---------------------------------------------------------------- */
  /* Channels                                                          */
  /* ---------------------------------------------------------------- */

  registerChannel(adapter: ChannelAdapter) {
    this.channels.register(adapter);
    adapter.onMessage?.((message) => {
      this.dispatchInbound(message);
    });
  }

async channelStatus(): Promise<AutopilotChannelStatus[]> {
      const instances = await this.getChannelStatuses();
      /* Bridged adapters (initialize()/configureChannel) are a second way a
       * platform connects; their live entries and startup failures merge in
       * here so a configured-but-failing platform is never reported absent. */
      const known = new Set(instances.map((s) => s.id));
      const extra: AutopilotChannelStatus[] = [];
      for (const live of await this.channels.status()) {
        if (known.has(live.id)) continue;
        known.add(live.id);
        extra.push({
          ...live,
          accounts: live.accounts.map((account) => ({
            ...account,
            name: account.label ?? account.id
          })),
          pluginId: live.id,
          state: live.connected ? "connected" : "disconnected"
        });
      }
      for (const failure of this.channelFailures) {
        if (known.has(failure.id)) continue;
        known.add(failure.id);
        extra.push({
          id: failure.id,
          name: failure.id,
          connected: false,
          linkState: "unknown",
          detail: failure.reason,
          accounts: [],
          pluginId: failure.id,
          state: "error",
          error: failure.reason
        });
      }
      return [...instances, ...extra];
    }

  /* ---------------------------------------------------------------- */
  /* Cowork runtime: initialize, bridged channels, program sessions    */
  /* ---------------------------------------------------------------- */

  /**
   * Wire the host's provider + real turn runner into this gateway and bring
   * the configured channels up as bridged adapters. Scheduling starts here
   * (not in the HTTP listen callback): automations run whether or not
   * anything opened a port. Safe to call on an instance that also serves
   * HTTP via start() — the tick timer is started at most once.
   */
  async initialize(config: CoworkRuntimeConfig): Promise<void> {
    this.runtime = config;
    this.runner = config.runTurn;
    this.reschedule();
    if (!this.timer) {
      this.timer = setInterval(() => {
        void this.tick().catch((error: unknown) => {
          console.error("[gateway] automation tick failed:", error);
        });
      }, 30_000);
      if (typeof this.timer.unref === "function") this.timer.unref();
    }
    /* Channels are awaited, not fired and forgotten: an engine that reports
     * itself initialized while its channels are still registering answers
     * the settings pane with "not connected", and an inbound message
     * arriving in that window is lost outright. The bridge records a
     * platform it cannot start as a failure instead of throwing. */
    await this.startConfiguredChannels();
    console.log('[SelfImpulse:Cowork] Engine initialized');
  }

  /**
   * Bring up every channel the user configured, as bridged adapters through
   * the shared plugin registry. Distinct from initializeChannels() (the
   * instance-CRUD path used by start()): bridging is what initialize() and
   * configureChannel() drive; instances are what the HTTP CRUD manages.
   */
  async startConfiguredChannels(): Promise<{ started: string[]; failed: BridgeFailures[] }> {
    const { adapters, failed } = await bridgeChannelPlugins(this.channelPlugins, this.store.get().channelConfig);
    this.channelFailures = failed;
    for (const adapter of adapters) this.registerChannel(adapter);
    if (failed.length) {
      console.warn('[SelfImpulse:Cowork] channels that did not start: ' + failed.map((f) => f.id + ': ' + f.reason).join('; '));
    }
    return { started: adapters.map((adapter) => adapter.id), failed };
  }

  /**
   * Save a platform's configuration and bring it up immediately, so
   * connecting a channel is one action rather than "edit the file and
   * restart the app". A platform that refuses to start comes back with its
   * reason instead of being swallowed.
   */
  async configureChannel(
    id: string,
    config: Record<string, unknown>
  ): Promise<{ ok: true; adapter: ChannelAdapter } | { ok: false; reason: string }> {
    this.store.setChannelConfig(id, config);
    await this.disconnectChannel(id);
    const { adapters, failed } = await bridgeChannelPlugins(this.channelPlugins, { [id]: config });
    this.channelFailures = [...this.channelFailures.filter((f) => f.id !== id), ...failed];
    const adapter = adapters[0];
    if (!adapter) return { ok: false, reason: failed[0]?.reason ?? "no adapter was created" };
    this.registerChannel(adapter);
    return { ok: true, adapter };
  }

  /** Take one bridged platform down without disturbing the others. The
   *  stored configuration survives: disconnecting is not forgetting. */
  async disconnectChannel(id: string): Promise<void> {
    this.channels.remove(id);
    await this.channelPlugins.removeInstance(id);
    this.channelFailures = this.channelFailures.filter((f) => f.id !== id);
  }

  async createCoworkSession(options: CoworkRunOptions): Promise<{ sessionKey: string; result: string }> {
    const sessionKey = options.sessionKey ?? `cowork_${Date.now().toString(36)}`;

    const sessionState: CoworkSessionRecord = {
      sessionKey,
      objective: options.objective,
      teamSize: options.teamSize ?? 3,
      approvalPolicy: options.approvalPolicy ?? "lenient",
      checkpointInterval: options.checkpointInterval ?? 300000,
      status: "running",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      tasksCompleted: 0,
      tasksTotal: 0,
      artifacts: [],
    };
    this.coworkSessions.set(sessionKey, sessionState);

    options.onEvent?.({
      type: "team_formed",
      timestamp: new Date().toISOString(),
      payload: { objective: options.objective, teamSize: options.teamSize ?? 3 },
      sessionKey,
    });

    const sessionKeyForRunner = `cowork_${sessionKey}`;
    const response = await this.runner({
      agentId: "cowork-main",
      sessionKey: sessionKeyForRunner,
      text: options.objective,
      history: [],
    });

    const settled = this.coworkSessions.get(sessionKey);
    if (settled) {
      settled.status = "completed";
      settled.updatedAt = Date.now();
      settled.tasksCompleted = 1;
      settled.tasksTotal = 1;
      settled.artifacts = [{ type: "text", content: response }];
    }

    /* Persist the in-memory session: it carries the ids minted at creation,
     * its artifacts and its task counts. Rebuilding the record here would
     * mint fresh ids on every write and drop what the turn produced. */
    const state = this.store.get();
    const coworkSessions = { ...(state.coworkSessions ?? {}) };
    if (settled) coworkSessions[sessionKey] = settled;
    this.store.patch({ coworkSessions });

    options.onEvent?.({
      type: "complete",
      timestamp: new Date().toISOString(),
      payload: { response },
      sessionKey,
    });

    return { sessionKey, result: response };
  }

  async cancelCoworkSession(sessionKey: string): Promise<void> {
    const session = this.coworkSessions.get(sessionKey);
    if (session) {
      session.status = "cancelled";
      session.updatedAt = Date.now();
    }
  }

  getCoworkSessions(): CoworkSessionInfo[] {
    return Array.from(this.coworkSessions.entries()).map(([key, session]) => ({
      key,
      objective: session.objective,
      mode: "cowork",
      status: session.status,
      teamSize: session.teamSize,
      createdAt: new Date(session.createdAt).toISOString(),
      updatedAt: new Date(session.updatedAt).toISOString(),
      tasksCompleted: session.tasksCompleted,
      tasksTotal: session.tasksTotal,
    }));
  }

  async getCoworkStatus(sessionKey: string): Promise<CoworkSessionInfo | null> {
    const session = this.coworkSessions.get(sessionKey);
    if (!session) return null;
    return {
      key: sessionKey,
      objective: session.objective,
      mode: "cowork",
      status: session.status,
      teamSize: session.teamSize,
      createdAt: new Date(session.createdAt).toISOString(),
      updatedAt: new Date(session.updatedAt).toISOString(),
      tasksCompleted: session.tasksCompleted,
      tasksTotal: session.tasksTotal,
    };
  }

  /** Compatibility alias: the former engine named its teardown shutdown(). */
  async shutdown(): Promise<void> {
    await this.stop();
  }

  /* ---------------------------------------------------------------- */
  /* Lifecycle                                                         */
  /* ---------------------------------------------------------------- */

  private emit(event: string, payload: unknown) {
    this.emitter?.(event, payload);
  }

  emitter: ((event: string, payload: unknown) => void) | null = null;

  async start(): Promise<{ port: number; url: string }> {
    if (this.server) return Promise.resolve(this.address());

    if (!this.token) {
      throw new Error(
        'Gateway HTTP surface refused to start: no gateway token was supplied.'
      );
    }

    // Initialize channel plugins
    await this.initializeChannels();

    return new Promise((resolve, reject) => {
      const server = createServer((req: IncomingMessage, res: ServerResponse) =>
        this.handleHttp(req as unknown as HttpRequest, res as unknown as HttpResponse),
      );
      server.on("error", reject);
      server.listen(this.requestedPort, this.host, () => {
        this.server = server;
        this.reschedule();
        /* initialize() may already have started the tick timer; starting a
         * second interval would double-fire ticks (the claim-before-run in
         * tick() keeps it correct, but one timer is enough). */
        if (!this.timer) {
          this.timer = setInterval(() => {
            void this.tick().catch((error: unknown) => {
              console.error("[gateway] automation tick failed:", error);
            });
          }, 30_000);
          if (typeof this.timer.unref === "function") this.timer.unref();
        }
        resolve(this.address());
      });
    });
  }

  address() {
    const addr = this.server && (this.server as unknown as { address(): { port: number } }).address();
    const port = typeof addr === "object" && addr ? addr.port : this.requestedPort;
    return { port, url: `http://${this.host}:${port}` };
  }

  async stop() {
    await this.shutdownChannels();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.server) {
      const server = this.server as { close(cb?: () => void): void; closeAllConnections?: () => void };
      /* Idle keep-alive sockets otherwise stall close() indefinitely:
       * destroy them, and never wait forever for the callback. */
      server.closeAllConnections?.();
      await Promise.race([
        new Promise<void>((resolve) => server.close(() => resolve())),
        new Promise<void>((resolve) => setTimeout(resolve, 5000))
      ]);
      this.server = null;
    }
  }

  /* ---------------------------------------------------------------- */
  /* The local HTTP surface                                             */
  /* ---------------------------------------------------------------- */

  private async handleHttp(req: HttpRequest, res: HttpResponse) {
    const url = new URL(req.url || "/", `http://${this.host}`);
    const json = (code: number, body: unknown) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };

    try {
      const host = String(req.headers?.host || "").split(":")[0].toLowerCase();
      if (host && !["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)) {
        this.onDenied?.(`bad host: ${host}`);
        return json(403, { error: "forbidden" });
      }

      const auth = String(req.headers?.authorization || "");
      if (this.token) {
        const presented = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
        const expected = this.token;
        const ok =
          presented.length === expected.length &&
          presented.length > 0 &&
          timingSafeEqual(presented, expected);
        if (!ok) {
          this.onDenied?.("bad token");
          return json(401, { error: "unauthorized" });
        }
      }

      if (url.pathname === "/health") return json(200, { ok: true, ...this.address() });

      if (url.pathname === "/agents" && req.method === "GET") {
        return json(200, { agents: this.agents() });
      }
      if (url.pathname === "/agents" && req.method === "POST") {
        const body = await readBody<Partial<AgentConfig> & { name: string }>(req);
        return json(200, { agent: this.upsertAgent(body) });
      }

      if (url.pathname === "/bindings" && req.method === "GET") {
        return json(200, { bindings: this.bindings() });
      }
      if (url.pathname === "/bindings" && req.method === "POST") {
        const body = await readBody<Partial<RouteBinding> & { agentId: string }>(req);
        return json(200, { binding: this.upsertBinding(body) });
      }

      if (url.pathname === "/channels" && req.method === "GET") {
        const statuses = await this.getChannelStatuses();
        return json(200, { channels: statuses });
      }
      if (url.pathname === "/channels" && req.method === "POST") {
        const body = await readBody<{
          instanceId?: string;
          pluginId: string;
          accountId: string;
          config: Record<string, unknown>;
        }>(req);
        const instanceId = body.instanceId ?? `chan_${Date.now().toString(36)}`;
        const info = await this.createChannelInstance(instanceId, body.pluginId, body.accountId, body.config);
        return json(200, { channel: info });
      }
      if (url.pathname.match(/^\/channels\/[^/]+$/) && req.method === "DELETE") {
        const instanceId = url.pathname.split("/")[2];
        await this.removeChannelInstance(instanceId);
        return json(200, { ok: true });
      }
      if (url.pathname.match(/^\/channels\/[^/]+\/status$/) && req.method === "GET") {
        const instanceId = url.pathname.split("/")[2];
        const info = this.channelInstances.get(instanceId);
        if (!info) return json(404, { error: "not found" });
        const plugin = this.channelPlugins.getInstance(info.pluginId);
        const status = plugin ? await plugin.status() : info.status;
        return json(200, { status });
      }
      if (url.pathname === "/channels/manifests" && req.method === "GET") {
        return json(200, { manifests: this.getAvailableChannelManifests() });
      }

      if (url.pathname === "/sessions" && req.method === "GET") {
        return json(200, { sessions: this.sessions() });
      }

      if (url.pathname === "/automations" && req.method === "GET") {
        return json(200, { automations: this.automations() });
      }
      if (url.pathname === "/automations" && req.method === "POST") {
        const body = await readBody<Partial<CronJob> & { prompt: string }>(req);
        return json(200, { automation: this.upsertAutomation(body) });
      }

      if (url.pathname === "/messages" && req.method === "POST") {
        const body = await readBody<{
          channel?: string;
          accountId?: string;
          peerKind?: import("./types").ChatType;
          peerId?: unknown;
          text?: unknown;
        }>(req);
        const message: InboundMessage = {
          messageId: `msg_${Date.now().toString(36)}`,
          channel: body.channel || "webhook",
          accountId: body.accountId || "default",
          peer: { kind: body.peerKind || "direct", id: String(body.peerId || "local") },
          text: String(body.text || ""),
          receivedAt: Date.now(),
        };
        const result = await this.handleInbound(message);
        return json(200, { ok: true, route: result?.route, reply: result?.reply });
      }

      // Channel webhook endpoints
      if (url.pathname.startsWith("/webhook/")) {
        const channelId = url.pathname.split("/")[2];
        const info = this.channelInstances.get(channelId);
        if (!info) return json(404, { error: "channel not found" });
        const plugin = this.channelPlugins.getInstance(info.pluginId);
        if (plugin && "handleWebhook" in plugin) {
          const body = await readBody<Record<string, unknown>>(req);
          await (plugin as unknown as { handleWebhook: (body: unknown) => Promise<void> }).handleWebhook(body);
          return json(200, { ok: true });
        }
        return json(404, { error: "webhook not supported for this channel" });
      }

      // iMessage QR code endpoint
      if (url.pathname === "/imessage/qr" && req.method === "GET") {
        const info = this.channelInstances.get("imessage");
        if (info) {
          const plugin = this.channelPlugins.getInstance("imessage") as unknown as { getQRCode?: () => unknown };
          if (plugin && typeof plugin.getQRCode === "function") {
            const qr = plugin.getQRCode();
            return json(200, { qrCode: qr });
          }
        }
        return json(404, { error: "iMessage not configured" });
      }

      if (url.pathname === "/cowork/sessions" && req.method === "GET") {
        return json(200, { sessions: this.getCoworkSessions() });
      }
      if (url.pathname === "/cowork/sessions" && req.method === "POST") {
        const body = await readBody<Parameters<this["createCoworkSession"]>[0]>(req);
        const result = await this.createCoworkSession(body);
        return json(200, { session: result });
      }
      if (url.pathname?.startsWith("/cowork/sessions/") && req.method === "DELETE") {
        const sessionKey = url.pathname.split("/")[3];
        await this.cancelCoworkSession(sessionKey);
        return json(200, { ok: true });
      }
      if (url.pathname?.startsWith("/cowork/sessions/") && req.method === "GET") {
        const sessionKey = url.pathname.split("/")[3];
        const status = await this.getCoworkStatus(sessionKey);
        if (!status) return json(404, { error: "not found" });
        return json(200, { status });
      }

      return json(404, { error: "not found" });
    } catch (err) {
      const status = err instanceof HttpBodyError ? err.status : 500;
      if (status >= 500) {
        /* Server-side detail stays in the log; clients get a generic
         * error (raw String(err) leaked internals before). */
        console.error("[gateway] http handler failed:", err instanceof Error ? err.message : String(err));
        return json(500, { error: "internal error" });
      }
      return json(status, { error: err instanceof Error ? err.message : "bad request" });
    }
  }
}

type HttpRequest = {
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  [Symbol.asyncIterator](): AsyncIterator<Buffer>;
  [key: string]: unknown;
};
type HttpResponse = { writeHead(code: number, headers: Record<string, string>): void; end(body?: string): void };

function timingSafeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return cryptoTimingSafeEqual(bufA, bufB);
}

const MAX_HTTP_BODY_BYTES = 1024 * 1024;

class HttpBodyError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readBody<T>(req: HttpRequest): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const c of req) {
    total += c.length;
    /* Bounded body: an unbounded read lets any local caller OOM the
     * gateway with one request. 413 over 1 MB. */
    if (total > MAX_HTTP_BODY_BYTES) {
      throw new HttpBodyError(413, "request body too large");
    }
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {} as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    /* Malformed JSON is a 400, not an empty object silently creating
     * default-valued records downstream. */
    throw new HttpBodyError(400, "invalid JSON body");
  }
}

const noopTurnRunner: TurnRunner = async () => "";

export { createChannelRegistry, createWebhookChannel, createConsoleChannel } from "./channelAdapters";
export { resolveAgentRoute, pickFirstExistingAgentId } from "./routing";
export { buildAgentSessionKey, buildAgentPeerSessionKey, sanitizeAgentId } from "./sessionKey";
export { GatewayStore, emptyState } from "./store";
export { matchesCron, nextRunAt, fingerprintCronJobRows } from "./automations";
export * from "./types";
export * from "./plugins";