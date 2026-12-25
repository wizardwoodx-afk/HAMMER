/**
 * Autopilot Channel Registry — loads and manages all native channel plugins.
 */
import { ChannelPluginRegistry } from "../plugins";
import type { ChannelConfigSchema } from "../plugins";
import { DiscordChannelPlugin } from "./discord";
import { SlackChannelPlugin } from "./slack";
import { TelegramChannelPlugin } from "./telegram";
import { WhatsAppChannelPlugin } from "./whatsapp";
import { SignalChannelPlugin } from "./signal";
import { MatrixChannelPlugin } from "./matrix";
import { GoogleChatChannelPlugin } from "./googlechat";
import { TeamsChannelPlugin } from "./teams";
import { IMessageChannelPlugin } from "./imessage";

/** Create and populate the channel plugin registry. */
export function createChannelPluginRegistry(): ChannelPluginRegistry {
  const registry = new ChannelPluginRegistry();

  // Register all native channel plugins
  registry.register(new DiscordChannelPlugin());
  registry.register(new SlackChannelPlugin());
  registry.register(new TelegramChannelPlugin());
  registry.register(new WhatsAppChannelPlugin());
  registry.register(new SignalChannelPlugin());
  registry.register(new MatrixChannelPlugin());
  registry.register(new GoogleChatChannelPlugin());
  registry.register(new TeamsChannelPlugin());
  registry.register(new IMessageChannelPlugin());

  return registry;
}



/** Get all available channel manifests for the Settings UI. */
export function getAvailableChannels(): ChannelConfigSchema[] {
  const registry = createChannelPluginRegistry();
  return registry.listManifests();
}

/** Get a channel manifest by ID. */
export function getChannelManifest(id: string): ChannelConfigSchema | undefined {
  const registry = createChannelPluginRegistry();
  return registry.getManifest(id);
}

export { ChannelPluginRegistry } from "../plugins";
export type {
  ChannelPlugin,
  ChannelConfigSchema,
  ChannelConfigField,
  ChannelCapabilities,
  ChannelStatus,
  InboundMessage,
  OutboundMessage,
  AutopilotChannelStatus,
  AutopilotChannelMessage,
  ChannelAccountConfig,
  ChannelBindingConfig,
  AutopilotGatewayOptions,
} from "../plugins";
export { DiscordChannelPlugin } from "./discord";
export { SlackChannelPlugin } from "./slack";
export { TelegramChannelPlugin } from "./telegram";
export { WhatsAppChannelPlugin } from "./whatsapp";
export { SignalChannelPlugin } from "./signal";
export { MatrixChannelPlugin } from "./matrix";
export { GoogleChatChannelPlugin } from "./googlechat";
export { TeamsChannelPlugin } from "./teams";
export { IMessageChannelPlugin } from "./imessage";