/**
 * msgraph barrel: Microsoft Graph enterprise connector (Teams + Outlook
 * Mail + Calendar + OneDrive/SharePoint) — app registration auth
 * (client-credentials + OBO), $batch orchestration, delta queries,
 * change-notification webhooks with validation handshake, and consistency
 * level headers. Import-standalone per connectors conventions.
 */
export * from './schemas.js';
export * from './auth.js';
export * from './graph-client.js';
export * from './mapper.js';
export * from './teams.js';
export * from './mail.js';
export * from './calendar.js';
export * from './files.js';
export * from './connector.js';
