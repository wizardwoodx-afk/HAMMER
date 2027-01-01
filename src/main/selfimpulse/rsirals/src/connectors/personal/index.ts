/**
 * Personal-mode MESSAGING connectors barrel + registry wiring: the shared
 * PlatformClient port / safety helpers plus the five chat platforms
 * (Slack, Discord, Telegram, WhatsApp, Matrix). `registerMessagingConnectors`
 * plugs each platform (factory + capabilities + auth defaults) into the core
 * ConnectorRegistry so `registry.create('slack', 'personal', …)` works.
 */
export * from './platform-client.js';
export * from './connector-base.js';
export * from './ws-adapter.js';
export * from './slack/index.js';
export * from './discord/index.js';
export * from './telegram/index.js';
export * from './whatsapp/index.js';
export * from './matrix/index.js';

import type { ConnectorRegistration } from '../core/registry/registry.js';
import type { ConnectorRegistry } from '../core/registry/registry.js';
import { slackCapabilities, slackConnectorFactory, slackMetadata } from './slack/index.js';
import { discordCapabilities, discordConnectorFactory, discordMetadata } from './discord/index.js';
import { telegramCapabilities, telegramConnectorFactory, telegramMetadata } from './telegram/index.js';
import { whatsappCapabilities, whatsappConnectorFactory, whatsappMetadata } from './whatsapp/index.js';
import { matrixCapabilities, matrixConnectorFactory, matrixMetadata } from './matrix/index.js';
import type { AuthProvider, AuthProviderContext, AuthProviderFactory } from '../core/ports.js';
import { BotTokenProvider } from '../core/auth/bot-token.js';

/** Default personal auth factories: bot-token platforms use the core provider. */
function botTokenAuthFactory(platformId: string): AuthProviderFactory {
  return (ctx: AuthProviderContext): AuthProvider => {
    const token = typeof ctx.config['botToken'] === 'string' ? ctx.config['botToken'] : typeof ctx.config['accessToken'] === 'string' ? ctx.config['accessToken'] : '';
    if (token.length === 0) {
      throw new Error(`connector '${platformId}' requires a botToken (or accessToken) in authConfig`);
    }
    return new BotTokenProvider({ providerId: `bot:${platformId}`, platformId, token });
  };
}

/** The five messaging connector registrations (id → registration). */
export function messagingConnectorRegistrations(): Record<string, ConnectorRegistration> {
  return {
    slack: {
      id: 'slack',
      modes: ['personal'],
      factory: slackConnectorFactory,
      capabilities: slackCapabilities(4000),
      authFactory: botTokenAuthFactory('slack'),
      enabledByDefault: true,
    },
    discord: {
      id: 'discord',
      modes: ['personal'],
      factory: discordConnectorFactory,
      capabilities: discordCapabilities(2000),
      authFactory: botTokenAuthFactory('discord'),
      enabledByDefault: true,
    },
    telegram: {
      id: 'telegram',
      modes: ['personal'],
      factory: telegramConnectorFactory,
      capabilities: telegramCapabilities(4096),
      authFactory: botTokenAuthFactory('telegram'),
      enabledByDefault: true,
    },
    whatsapp: {
      id: 'whatsapp',
      modes: ['personal'],
      factory: whatsappConnectorFactory,
      capabilities: whatsappCapabilities(65_536),
      authFactory: botTokenAuthFactory('whatsapp'),
      enabledByDefault: false, // ToS-risk platform: opt-in only
    },
    matrix: {
      id: 'matrix',
      modes: ['personal'],
      factory: matrixConnectorFactory,
      capabilities: matrixCapabilities(32_768),
      authFactory: botTokenAuthFactory('matrix'),
      enabledByDefault: true,
    },
  };
}

/**
 * Register all five messaging connectors on a core ConnectorRegistry.
 * Returns the ids registered. WhatsApp is registered but disabled by
 * default (ToS-risk banner — see WHATSAPP_TOS_RISK_BANNER).
 */
export function registerMessagingConnectors(registry: ConnectorRegistry): string[] {
  const registrations = messagingConnectorRegistrations();
  for (const registration of Object.values(registrations)) {
    registry.register(registration);
  }
  return Object.keys(registrations);
}

/** The metadata descriptors of all five messaging platforms. */
export function messagingMetadata(): ReturnType<typeof slackMetadata>[] {
  return [slackMetadata(), discordMetadata(), telegramMetadata(), whatsappMetadata(), matrixMetadata()];
}
