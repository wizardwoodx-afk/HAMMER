/**
 * Per-platform scope registry: canonical OAuth scope catalogs for every
 * platform the connector suites target, with capability→scope requirements
 * (what a connector must request to enable `sendMessage`, `listChannels`,
 * `reactions`, …), scope unions and diffs for consent screens.
 */
import { ValidationError } from '../../../core/errors/index.js';

/** One scope descriptor. */
export interface ScopeInfo {
  /** Scope string as sent to the platform. */
  scope: string;
  /** Human description. */
  description: string;
  /** Which connector capability requires it. */
  capability: string;
}

/** Platform scope catalog. */
export interface PlatformScopes {
  platform: string;
  /** All known scopes for the platform. */
  scopes: readonly ScopeInfo[];
  /** Default set requested for a full-featured personal connector. */
  defaultPersonal: readonly string[];
  /** Default set requested for enterprise connectors (admin consent). */
  defaultEnterprise: readonly string[];
}

/* ---------------- Slack ---------------- */

const SLACK: PlatformScopes = {
  platform: 'slack',
  scopes: [
    { scope: 'chat:write', description: 'Send messages as the app', capability: 'sendMessages' },
    { scope: 'app_mentions:read', description: 'Read @app mentions', capability: 'receiveMessages' },
    { scope: 'channels:history', description: 'Read public channel history', capability: 'history' },
    { scope: 'groups:history', description: 'Read private channel history', capability: 'history' },
    { scope: 'im:history', description: 'Read DM history', capability: 'history' },
    { scope: 'channels:read', description: 'List public channels', capability: 'channelEnumeration' },
    { scope: 'users:read', description: 'Resolve user mentions', capability: 'mentionLookup' },
    { scope: 'reactions:write', description: 'Add/remove reactions', capability: 'reactions' },
    { scope: 'reactions:read', description: 'Read reactions', capability: 'reactions' },
    { scope: 'files:read', description: 'Read shared files', capability: 'fileUpload' },
    { scope: 'files:write', description: 'Upload files', capability: 'fileUpload' },
    { scope: 'team.billing:read', description: 'Workspace billing (enterprise)', capability: 'dataRecords' },
  ],
  defaultPersonal: ['chat:write', 'app_mentions:read', 'channels:history', 'im:history', 'channels:read', 'users:read', 'reactions:write', 'files:write'],
  defaultEnterprise: ['chat:write', 'app_mentions:read', 'channels:read', 'users:read', 'reactions:write', 'files:write', 'team.billing:read'],
};

/* ---------------- Discord ---------------- */

const DISCORD: PlatformScopes = {
  platform: 'discord',
  scopes: [
    { scope: 'bot', description: 'Bot identity (required)', capability: 'sendMessages' },
    { scope: 'applications.commands', description: 'Slash-command interactions', capability: 'sendMessages' },
    { scope: 'identify', description: 'Resolve own user', capability: 'mentionLookup' },
    { scope: 'guilds', description: 'List servers', capability: 'channelEnumeration' },
    { scope: 'messages.read', description: 'Read messages (user token)', capability: 'receiveMessages' },
    { scope: 'email', description: 'Contact email (enterprise onboarding)', capability: 'dataRecords' },
  ],
  defaultPersonal: ['bot', 'applications.commands', 'identify', 'guilds'],
  defaultEnterprise: ['bot', 'applications.commands', 'identify', 'guilds', 'email'],
};

/* ---------------- Telegram ---------------- */

const TELEGRAM: PlatformScopes = {
  platform: 'telegram',
  scopes: [
    { scope: 'bot', description: 'Bot token scope (all bot API)', capability: 'sendMessages' },
    { scope: 'read:messages', description: 'Receive updates', capability: 'receiveMessages' },
  ],
  defaultPersonal: ['bot', 'read:messages'],
  defaultEnterprise: ['bot', 'read:messages'],
};

/* ---------------- WhatsApp ---------------- */

const WHATSAPP: PlatformScopes = {
  platform: 'whatsapp',
  scopes: [
    { scope: 'whatsapp_business_messaging', description: 'Send business messages', capability: 'sendMessages' },
    { scope: 'whatsapp_business_management', description: 'Manage media + phone numbers', capability: 'fileUpload' },
  ],
  defaultPersonal: ['whatsapp_business_messaging'],
  defaultEnterprise: ['whatsapp_business_messaging', 'whatsapp_business_management'],
};

/* ---------------- Matrix ---------------- */

const MATRIX: PlatformScopes = {
  platform: 'matrix',
  scopes: [
    // Matrix has no OAuth scope strings; granular permissions are room-level.
    { scope: 'm.login.application_service', description: 'Application-service style access', capability: 'sendMessages' },
    { scope: 'm.login.token', description: 'Token-based login', capability: 'sendMessages' },
  ],
  defaultPersonal: ['m.login.token'],
  defaultEnterprise: ['m.login.application_service'],
};

/* ---------------- Microsoft Graph (enterprise) ---------------- */

const GRAPH: PlatformScopes = {
  platform: 'msgraph',
  scopes: [
    { scope: 'https://graph.microsoft.com/.default', description: 'Default tenant scopes (v2 endpoint)', capability: 'dataRecords' },
    { scope: 'https://graph.microsoft.com/ChannelMessage.ReadWrite.All', description: 'Read + write Teams channel messages', capability: 'sendMessages' },
    { scope: 'https://graph.microsoft.com/ChannelMessage.Read.All', description: 'Read Teams channel messages', capability: 'receiveMessages' },
    { scope: 'https://graph.microsoft.com/Tasks.ReadWrite', description: 'Read + write Planner tasks', capability: 'dataRecords' },
    { scope: 'https://graph.microsoft.com/Files.ReadWrite.All', description: 'Read + write SharePoint files', capability: 'fileUpload' },
    { scope: 'https://graph.microsoft.com/Presence.Read.All', description: 'Read all users presence', capability: 'presence' },
  ],
  defaultPersonal: [],
  defaultEnterprise: ['https://graph.microsoft.com/.default'],
};

/* ---------------- Google Workspace (enterprise) ---------------- */

const GOOGLE: PlatformScopes = {
  platform: 'google',
  scopes: [
    { scope: 'https://www.googleapis.com/auth/chat.bot', description: 'Chat app identity (service account)', capability: 'sendMessages' },
    { scope: 'https://www.googleapis.com/auth/chat.messages', description: 'Read + write Chat messages', capability: 'sendMessages' },
    { scope: 'https://www.googleapis.com/auth/tasks', description: 'Google Tasks', capability: 'dataRecords' },
    { scope: 'https://www.googleapis.com/auth/calendar', description: 'Google Calendar events', capability: 'dataRecords' },
    { scope: 'https://www.googleapis.com/auth/drive', description: 'Google Drive files', capability: 'fileUpload' },
    { scope: 'https://www.googleapis.com/auth/admin.directory.user.readonly', description: 'Directory users (DWD)', capability: 'mentionLookup' },
  ],
  defaultPersonal: ['https://www.googleapis.com/auth/chat.messages', 'https://www.googleapis.com/auth/tasks'],
  defaultEnterprise: ['https://www.googleapis.com/auth/chat.bot', 'https://www.googleapis.com/auth/calendar', 'https://www.googleapis.com/auth/drive'],
};

/* ---------------- GitHub / Atlassian / Notion (data platforms) ---------------- */

const GITHUB: PlatformScopes = {
  platform: 'github',
  scopes: [
    { scope: 'repo', description: 'Repositories (issues = tickets)', capability: 'dataRecords' },
    { scope: 'read:org', description: 'Org membership', capability: 'channelEnumeration' },
    { scope: 'workflow', description: 'Actions workflows', capability: 'dataRecords' },
  ],
  defaultPersonal: ['repo'],
  defaultEnterprise: ['repo', 'read:org'],
};

const JIRA: PlatformScopes = {
  platform: 'jira',
  scopes: [
    { scope: 'read:jira-work', description: 'Read issues', capability: 'dataRecords' },
    { scope: 'write:jira-work', description: 'Create/edit issues', capability: 'dataRecords' },
    { scope: 'read:jira-user', description: 'User lookup', capability: 'mentionLookup' },
    { scope: 'manage:jira-project', description: 'Administer projects', capability: 'dataRecords' },
  ],
  defaultPersonal: ['read:jira-work', 'write:jira-work'],
  defaultEnterprise: ['read:jira-work', 'write:jira-work', 'read:jira-user', 'manage:jira-project'],
};

const LINEAR: PlatformScopes = {
  platform: 'linear',
  scopes: [
    { scope: 'issues:create', description: 'Create issues', capability: 'dataRecords' },
    { scope: 'issues:read', description: 'Read issues', capability: 'dataRecords' },
    { scope: 'issues:edit', description: 'Edit issues', capability: 'dataRecords' },
  ],
  defaultPersonal: ['issues:read', 'issues:create', 'issues:edit'],
  defaultEnterprise: ['issues:read', 'issues:create', 'issues:edit'],
};

const NOTION: PlatformScopes = {
  platform: 'notion',
  scopes: [
    { scope: 'read-content', description: 'Read pages/databases', capability: 'dataRecords' },
    { scope: 'insert-content', description: 'Create pages', capability: 'dataRecords' },
    { scope: 'update-content', description: 'Update pages', capability: 'dataRecords' },
  ],
  defaultPersonal: ['read-content'],
  defaultEnterprise: ['read-content', 'insert-content', 'update-content'],
};

/** The registry. */
export const SCOPE_REGISTRY: Readonly<Record<string, PlatformScopes>> = {
  slack: SLACK,
  discord: DISCORD,
  telegram: TELEGRAM,
  whatsapp: WHATSAPP,
  matrix: MATRIX,
  msgraph: GRAPH,
  google: GOOGLE,
  github: GITHUB,
  jira: JIRA,
  linear: LINEAR,
  notion: NOTION,
};

/** Look up a platform catalog (throws on unknown platform). */
export function scopesFor(platform: string): PlatformScopes {
  const entry = SCOPE_REGISTRY[platform];
  if (!entry) throw new ValidationError(`no scope registry for platform '${platform}'`, { platform });
  return entry;
}

/** Scopes required to enable the given capabilities on a platform. */
export function requiredScopes(platform: string, capabilities: readonly string[]): string[] {
  const catalog = scopesFor(platform);
  return catalog.scopes
    .filter((s) => capabilities.includes(s.capability))
    .map((s) => s.scope);
}

/** Union of scope lists, deduplicated (order preserved). */
export function unionScopes(...lists: readonly (readonly string[])[]): string[] {
  const out: string[] = [];
  for (const list of lists) {
    for (const s of list) {
      if (!out.includes(s)) out.push(s);
    }
  }
  return out;
}

/** Scopes present in `granted` but missing from `required`. */
export function missingScopes(required: readonly string[], granted: readonly string[]): string[] {
  return required.filter((s) => !granted.includes(s));
}

/** Default scopes for a platform + mode. */
export function defaultScopes(platform: string, mode: 'personal' | 'enterprise'): readonly string[] {
  const catalog = scopesFor(platform);
  return mode === 'enterprise' ? catalog.defaultEnterprise : catalog.defaultPersonal;
}
