/**
 * Autopilot Gateway — Native Channel Plugin Architecture
 *
 * SelfImpulse's own channel plugin system. No external dependencies,
 * fully native TypeScript, integrated with Nomos/Sphragis/Missions.
 */

import type { InboundMessage, OutboundMessage, AutopilotChannelStatus } from "./types";

/** Capabilities a channel plugin can declare. */
export interface ChannelCapabilities {
  /** Can receive inbound messages from the platform. */
  inbound: boolean;
  /** Can send outbound messages to the platform. */
  outbound: boolean;
  /** Supports rich media (images, files, embeds). */
  media: boolean;
  /** Supports message threading/replies. */
  threads: boolean;
  /** Supports reactions/emoji. */
  reactions: boolean;
  /** Supports message editing. */
  editing: boolean;
  /** Supports message deletion. */
  deletion: boolean;
  /** Supports typing indicators. */
  typing: boolean;
  /** Supports read receipts. */
  readReceipts: boolean;
}

/** Configuration schema for a channel plugin. */
export interface ChannelConfigSchema {
  /** Unique identifier for this channel type. */
  id: string;
  /** Human-readable name. */
  name: string;
  /** Description shown in settings. */
  description: string;
  /** Icon identifier for UI. */
  icon: string;
  /** Required configuration fields. */
  fields: ChannelConfigField[];
  /** Capabilities this channel supports. */
  capabilities: ChannelCapabilities;
  /** Whether this channel requires authentication before use. */
  requiresAuth: boolean;
  /** Category for grouping in UI. */
  category: "messaging" | "collaboration" | "voice" | "custom";
}

/** Individual configuration field. */
export interface ChannelConfigField {
  /** Field key in config object. */
  key: string;
  /** Human-readable label. */
  label: string;
  /** Field type. */
  type: "string" | "password" | "number" | "boolean" | "select" | "textarea" | "file";
  /** Whether this field is required. */
  required: boolean;
  /** Placeholder text. */
  placeholder?: string;
  /** Help text. */
  help?: string;
  /** Options for select type. */
  options?: { value: string; label: string }[];
  /** Validation regex pattern. */
  pattern?: string;
  /** Default value. */
  default?: unknown;
}

/** A channel plugin implementation. */
export interface ChannelPlugin {
  /** Plugin metadata. */
  manifest: ChannelConfigSchema;
  /** Initialize the plugin with configuration. */
  initialize(config: Record<string, unknown>): Promise<void>;
  /** Connect to the platform. */
  connect(): Promise<void>;
  /** Disconnect from the platform. */
  disconnect(): Promise<void>;
  /** Send an outbound message. */
  send(message: OutboundMessage): Promise<void>;
  /** Get channel status. */
  status(): Promise<AutopilotChannelStatus>;
  /** Handle incoming messages (called by gateway). */
  onInbound(handler: (message: InboundMessage) => void): void;
  /** Handle connection state changes. */
  onConnectionChange(handler: (connected: boolean, detail?: string) => void): void;
  /** Validate configuration. */
  validateConfig(config: Record<string, unknown>): { valid: boolean; errors: string[] };
  /** Get default configuration. */
  getDefaultConfig(): Record<string, unknown>;
  /** Cleanup on unload. */
  destroy(): Promise<void>;
}

/** Channel registry for managing multiple channel plugins. */
export class ChannelPluginRegistry {
  private plugins = new Map<string, ChannelPlugin>();
  private configs = new Map<string, Record<string, unknown>>();
  private instances = new Map<string, ChannelPlugin>();

  /** Register a channel plugin. */
  register(plugin: ChannelPlugin): void {
    this.plugins.set(plugin.manifest.id, plugin);
  }

  /** Get plugin metadata. */
  getManifest(id: string): ChannelConfigSchema | undefined {
    return this.plugins.get(id)?.manifest;
  }

  /** List all registered plugin manifests. */
  listManifests(): ChannelConfigSchema[] {
    return [...this.plugins.values()].map(p => p.manifest);
  }

  /** Create and initialize a channel instance. */
  async createInstance(id: string, config: Record<string, unknown>): Promise<ChannelPlugin> {
    const plugin = this.plugins.get(id);
    if (!plugin) {
      throw new Error(`Channel plugin not found: ${id}`);
    }
    const validation = plugin.validateConfig(config);
    if (!validation.valid) {
      throw new Error(`Invalid config for ${id}: ${validation.errors.join(", ")}`);
    }
    /* Replace, never overwrite: a stale map entry would leave the previous
     * connection running with no handle left to stop it. */
    await this.removeInstance(id);
    await plugin.initialize(config);
    await plugin.connect();
    this.instances.set(id, plugin);
    this.configs.set(id, config);
    return plugin;
  }

  /** Get an existing channel instance. */
  getInstance(id: string): ChannelPlugin | undefined {
    return this.instances.get(id);
  }

  /** Remove a channel instance, taking its connection down first. */
  async removeInstance(id: string): Promise<void> {
    const instance = this.instances.get(id);
    if (!instance) return;
    this.instances.delete(id);
    this.configs.delete(id);
    try {
      await instance.disconnect();
    } catch {
      /* already down; destroy below still runs */
    }
    await instance.destroy();
  }

  /** Remove every instance (gateway shutdown); one failure never skips the rest. */
  async removeAllInstances(): Promise<void> {
    const results = await Promise.allSettled(
      [...this.instances.keys()].map((id) => this.removeInstance(id))
    );
    const failed = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failed.length) {
      throw new AggregateError(failed.map((result) => result.reason), "some channel instances failed to shut down");
    }
  }

  /** Get all active channel instances. */
  getInstances(): ChannelPlugin[] {
    return [...this.instances.values()];
  }

  /** Get config for an instance. */
  getConfig(id: string): Record<string, unknown> | undefined {
    return this.configs.get(id);
  }

  /** Update config for an instance (reconnects). */
  async updateConfig(id: string, config: Record<string, unknown>): Promise<void> {
    await this.removeInstance(id);
    await this.createInstance(id, config);
  }
}

/** Channel message with Autopilot metadata. */
export interface AutopilotChannelMessage extends InboundMessage {
  /** Unique message ID. */
  id: string;
  /** Channel plugin ID. */
  channelId: string;
  /** Account ID within channel. */
  accountId: string;
  /** Whether this message is from the Autopilot agent. */
  isAutopilot: boolean;
  /** Message direction. */
  direction: "inbound" | "outbound";
  /** Message status. */
  status: "sending" | "sent" | "delivered" | "read" | "failed";
  /** Attachments. */
  attachments?: Array<{
    id: string;
    name: string;
    mimeType: string;
    size: number;
    url?: string;
  }>;
  /** Thread ID if in a thread. */
  threadId?: string;
  /** Reply-to message ID. */
  replyTo?: string;
  /** Reactions. */
  reactions?: Array<{ emoji: string; count: number; users: string[] }>;
}

/** Channel account configuration. */
export interface ChannelAccountConfig {
  id: string;
  pluginId: string;
  name: string;
  config: Record<string, unknown>;
  enabled: boolean;
  linked: boolean;
  linkedAt?: number;
  avatar?: string;
}

/** Channel binding for routing. */
export interface ChannelBindingConfig {
  id: string;
  channelId: string;
  accountId: string;
  agentId: string;
  priority: number;
  filters?: {
    keywords?: string[];
    users?: string[];
    channels?: string[];
  };
}

/** Autopilot Gateway options. */
export interface AutopilotGatewayOptions {
  storeFile: string;
  runTurn?: (input: {
    agentId: string;
    sessionKey: string;
    text: string;
    history: Array<{ role: "user" | "assistant"; text: string; at: number }>;
  }) => Promise<string>;
  port?: number;
  host?: string;
  token?: string;
  onDenied?: (reason: string) => void;
}

export * from "./types";
export { createChannelRegistry, createWebhookChannel, createConsoleChannel } from "./channelAdapters";
export { resolveAgentRoute } from "./routing";
export { buildAgentMainSessionKey, sanitizeAgentId } from "./sessionKey";
export { GatewayStore, emptyState } from "./store";
export { nextRunAt } from "./automations";
export { BaseChannelPlugin, commonChannelFields, botTokenFields, oauth2Fields, webhookFields } from "./channels/base";
export type { ChannelAdapter, ChannelStatus, InboundMessage, OutboundMessage, AgentConfig, CronJob, RouteBinding, SessionRecord, SessionTurn, ResolvedAgentRoute } from "./types";