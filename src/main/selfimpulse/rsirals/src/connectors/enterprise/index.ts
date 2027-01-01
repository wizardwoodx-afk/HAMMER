/**
 * Enterprise-mode connectors barrel + registry wiring: the shared tenant
 * context / client / safety foundation plus the nine enterprise platforms
 * (Microsoft Graph, Google Workspace, Slack Enterprise Grid, WhatsApp Cloud,
 * Salesforce, HubSpot, Jira, GitHub App/Enterprise, Notion). Each platform is
 * re-exported under its namespace (their helper names intentionally
 * collide — `extractInjection` et al. — so the barrel keeps them separated);
 * every platform also stays importable standalone via its own sub-barrel.
 * `registerEnterpriseConnectors` plugs each platform (factory + capabilities)
 * into the core ConnectorRegistry so `registry.create(id, 'enterprise', …)`
 * works. Chat-channel platforms are enabled by default; the ToS-sensitive
 * customer-contact (whatsapp-cloud) and allowlist-gated (notion-enterprise)
 * surfaces are registered but opt-in.
 */
export * from './tenant.js';
export * from './client.js';
export * from './safety.js';
export * as msgraph from './msgraph/index.js';
export * as googleWorkspace from './google-workspace/index.js';
export * as slackEnterprise from './slack-enterprise/index.js';
export * as whatsappCloud from './whatsapp-cloud/index.js';
export * as salesforce from './salesforce/index.js';
export * as hubspot from './hubspot/index.js';
export * as jira from './jira/index.js';
export * as githubEnterprise from './github-enterprise/index.js';
export * as notionEnterprise from './notion-enterprise/index.js';

import type { ConnectorRegistration } from '../core/registry/registry.js';
import type { ConnectorRegistry } from '../core/registry/registry.js';
import type { AuthProvider, AuthProviderContext, AuthProviderFactory } from '../core/ports.js';
import { BotTokenProvider } from '../core/auth/bot-token.js';
import * as msgraph from './msgraph/index.js';
import * as googleWorkspace from './google-workspace/index.js';
import * as slackEnterprise from './slack-enterprise/index.js';
import * as whatsappCloud from './whatsapp-cloud/index.js';
import * as salesforce from './salesforce/index.js';
import * as hubspot from './hubspot/index.js';
import * as jira from './jira/index.js';
import * as githubEnterprise from './github-enterprise/index.js';
import * as notionEnterprise from './notion-enterprise/index.js';

/** Default message-length used for the channel platforms' capability rows. */
const DEFAULT_MAX_MESSAGE_LENGTH = 4_096;

/**
 * Bot-token auth factory for the platforms whose enterprise credential is a
 * static system token (Slack org app, WhatsApp Cloud bearer).
 */
function botTokenAuthFactory(platformId: string): AuthProviderFactory {
  return (ctx: AuthProviderContext): AuthProvider => {
    const token = typeof ctx.config['botToken'] === 'string' ? (ctx.config['botToken'] as string) : typeof ctx.config['accessToken'] === 'string' ? (ctx.config['accessToken'] as string) : '';
    if (token.length === 0) {
      throw new Error(`connector '${platformId}' requires a botToken (or accessToken) in authConfig`);
    }
    return new BotTokenProvider({ providerId: `bot:${platformId}`, platformId, token });
  };
}

/** The nine enterprise connector registrations (id → registration). */
export function enterpriseConnectorRegistrations(): Record<string, ConnectorRegistration> {
  return {
    msgraph: {
      id: 'msgraph',
      modes: ['enterprise'],
      factory: msgraph.msgraphConnectorFactory,
      capabilities: msgraph.msgraphCapabilities(4_096),
      enabledByDefault: true,
    },
    'google-workspace': {
      id: 'google-workspace',
      modes: ['enterprise'],
      factory: googleWorkspace.googleWorkspaceConnectorFactory,
      capabilities: googleWorkspace.googleWorkspaceCapabilities(4_096),
      enabledByDefault: true,
    },
    'slack-enterprise': {
      id: 'slack-enterprise',
      modes: ['enterprise'],
      factory: slackEnterprise.slackEnterpriseConnectorFactory,
      capabilities: slackEnterprise.slackEnterpriseCapabilities(DEFAULT_MAX_MESSAGE_LENGTH),
      authFactory: botTokenAuthFactory('slack-enterprise'),
      enabledByDefault: true,
    },
    'whatsapp-cloud': {
      id: 'whatsapp-cloud',
      modes: ['enterprise'],
      factory: whatsappCloud.whatsappCloudConnectorFactory,
      capabilities: whatsappCloud.whatsappCloudCapabilities(4_096),
      authFactory: botTokenAuthFactory('whatsapp-cloud'),
      enabledByDefault: false, // ToS-sensitive customer-contact surface: opt-in
    },
    salesforce: {
      id: 'salesforce',
      modes: ['enterprise'],
      factory: salesforce.salesforceConnectorFactory,
      capabilities: salesforce.salesforceCapabilities(),
      enabledByDefault: true,
    },
    hubspot: {
      id: 'hubspot',
      modes: ['enterprise'],
      factory: hubspot.hubspotConnectorFactory,
      capabilities: hubspot.hubspotCapabilities(),
      enabledByDefault: true,
    },
    jira: {
      id: 'jira',
      modes: ['enterprise'],
      factory: jira.jiraConnectorFactory,
      capabilities: jira.jiraCapabilities(),
      enabledByDefault: true,
    },
    'github-enterprise': {
      id: 'github-enterprise',
      modes: ['enterprise'],
      factory: githubEnterprise.githubEnterpriseConnectorFactory,
      capabilities: githubEnterprise.githubEnterpriseCapabilities(),
      enabledByDefault: true,
    },
    'notion-enterprise': {
      id: 'notion-enterprise',
      modes: ['enterprise'],
      factory: notionEnterprise.notionEnterpriseConnectorFactory,
      capabilities: notionEnterprise.notionEnterpriseCapabilities(),
      enabledByDefault: false, // allowlist must be configured first: opt-in
    },
  };
}

/**
 * Register all nine enterprise connectors on a core ConnectorRegistry.
 * Returns the ids registered (whatsapp-cloud + notion-enterprise stay
 * disabled-by-default — enabling requires instance config).
 */
export function registerEnterpriseConnectors(registry: ConnectorRegistry): string[] {
  const registrations = enterpriseConnectorRegistrations();
  for (const registration of Object.values(registrations)) {
    registry.register(registration);
  }
  return Object.keys(registrations);
}

/** The metadata descriptors of all nine enterprise platforms. */
export function enterpriseMetadata(): ReturnType<typeof msgraph.msgraphMetadata>[] {
  return [
    msgraph.msgraphMetadata(),
    googleWorkspace.googleWorkspaceMetadata(),
    slackEnterprise.slackEnterpriseMetadata(),
    whatsappCloud.whatsappCloudMetadata(),
    salesforce.salesforceMetadata(),
    hubspot.hubspotMetadata(),
    jira.jiraMetadata(),
    githubEnterprise.githubEnterpriseMetadata(),
    notionEnterprise.notionEnterpriseMetadata(),
  ];
}

/**
 * Minimal example configs for the nine platforms (auth credentials live in
 * authConfig; the per-app setup runbook is enterprise/README.md).
 */
export function enterpriseDefaultConfigs(): Record<string, Record<string, unknown>> {
  return {
    msgraph: {
      entraTenantId: '00000000-0000-0000-0000-000000000000',
      clientId: 'app-registration-client-id',
      clientSecret: 'secret',
      notificationUrl: null,
      webhookSecret: 'rsirals-msgraph-webhook-secret',
    },
    'google-workspace': {
      serviceAccountEmail: 'sa-placeholder@project.iam.gserviceaccount.com',
      domain: 'example.com',
      defaultDelegatedUser: 'agent@example.com',
    },
    'slack-enterprise': { orgId: 'T-ENTERPRISE-GRID', signingSecret: 'placeholder' },
    'whatsapp-cloud': {
      phoneNumberId: '000000000000000',
      wabaId: '000000000000000',
      appSecret: 'placeholder',
      verifyToken: 'placeholder',
    },
    salesforce: { consumerKey: 'placeholder', apiUser: 'integration@example.com' },
    hubspot: { clientId: 'placeholder', clientSecret: 'placeholder', refreshToken: 'placeholder', webhookSecret: 'placeholder', portalId: '12345678' },
    jira: { siteBase: 'https://acme.atlassian.net', webhookSecret: 'placeholder' },
    'github-enterprise': { appId: 1, org: 'acme', webhookSecret: 'placeholder' },
    'notion-enterprise': { clientId: 'placeholder', clientSecret: 'placeholder', refreshToken: 'placeholder', allowedDatabases: [] },
  };
}
