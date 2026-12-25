/**
 * Google Workspace admin-consent scope registry (enterprise connector): every
 * OAuth scope the connector may request, classified by whether Workspace
 * admins must pre-authorize it (domain-wide delegation console entry) before
 * the service account can use it on behalf of users. Fail-closed: requesting
 * an unregistered scope throws before any token is minted.
 */
import { ConnectorValidationError } from '../../core/errors/index.js';

/** Google's OAuth2 token endpoint (jwt-bearer grants). */
export const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';

/** Registry entry for one Google API scope. */
export interface ScopeRegistryEntry {
  scope: string;
  /** API surface the scope belongs to. */
  service: 'gmail' | 'drive' | 'calendar' | 'chat' | 'directory' | 'cloud-platform';
  /** True when the DWD console (admin) must pre-authorize the client id for this scope. */
  adminConsentRequired: boolean;
  description: string;
}

/**
 * The scope registry. DWD-relevant scopes are admin-consent-required: a
 * Workspace admin must authorize the service-account client id with exactly
 * these scopes in Admin Console → Security → API Controls → Domain-wide
 * Delegation (see enterprise/README.md).
 */
export const GOOGLE_SCOPE_REGISTRY: Readonly<Record<string, ScopeRegistryEntry>> = {
  // Gmail
  'https://www.googleapis.com/auth/gmail.send': { scope: 'https://www.googleapis.com/auth/gmail.send', service: 'gmail', adminConsentRequired: true, description: 'Send mail as delegated users' },
  'https://www.googleapis.com/auth/gmail.readonly': { scope: 'https://www.googleapis.com/auth/gmail.readonly', service: 'gmail', adminConsentRequired: true, description: 'Read delegated mailboxes' },
  'https://www.googleapis.com/auth/gmail.modify': { scope: 'https://www.googleapis.com/auth/gmail.modify', service: 'gmail', adminConsentRequired: true, description: 'Read + label + mark mail' },
  'https://www.googleapis.com/auth/gmail.labels': { scope: 'https://www.googleapis.com/auth/gmail.labels', service: 'gmail', adminConsentRequired: true, description: 'Manage mailbox labels' },
  // Drive
  'https://www.googleapis.com/auth/drive.readonly': { scope: 'https://www.googleapis.com/auth/drive.readonly', service: 'drive', adminConsentRequired: true, description: 'Read Drive incl. shared drives' },
  'https://www.googleapis.com/auth/drive': { scope: 'https://www.googleapis.com/auth/drive', service: 'drive', adminConsentRequired: true, description: 'Full Drive access' },
  'https://www.googleapis.com/auth/drive.file': { scope: 'https://www.googleapis.com/auth/drive.file', service: 'drive', adminConsentRequired: false, description: 'Per-file access created by the app' },
  // Calendar
  'https://www.googleapis.com/auth/calendar': { scope: 'https://www.googleapis.com/auth/calendar', service: 'calendar', adminConsentRequired: true, description: 'Manage delegated calendars' },
  'https://www.googleapis.com/auth/calendar.readonly': { scope: 'https://www.googleapis.com/auth/calendar.readonly', service: 'calendar', adminConsentRequired: true, description: 'Read delegated calendars' },
  'https://www.googleapis.com/auth/calendar.events': { scope: 'https://www.googleapis.com/auth/calendar.events', service: 'calendar', adminConsentRequired: true, description: 'Manage events on delegated calendars' },
  // Chat (app auth — no DWD needed)
  'https://www.googleapis.com/auth/chat.bot': { scope: 'https://www.googleapis.com/auth/chat.bot', service: 'chat', adminConsentRequired: false, description: 'Chat app (service account) auth' },
  'https://www.googleapis.com/auth/chat.spaces': { scope: 'https://www.googleapis.com/auth/chat.spaces', service: 'chat', adminConsentRequired: false, description: 'Chat spaces read' },
  // Directory (admin only — always admin consent)
  'https://www.googleapis.com/auth/admin.directory.user.readonly': { scope: 'https://www.googleapis.com/auth/admin.directory.user.readonly', service: 'directory', adminConsentRequired: true, description: 'Read domain users (admin)' },
  'https://www.googleapis.com/auth/admin.directory.group.readonly': { scope: 'https://www.googleapis.com/auth/admin.directory.group.readonly', service: 'directory', adminConsentRequired: true, description: 'Read domain groups (admin)' },
  'https://www.googleapis.com/auth/cloud-platform': { scope: 'https://www.googleapis.com/auth/cloud-platform', service: 'cloud-platform', adminConsentRequired: true, description: 'Cloud platform umbrella scope' },
};

/** Result of a scope validation run. */
export interface ScopeValidation {
  ok: boolean;
  /** Scopes cleared for use (validated). */
  allowed: string[];
  /** Scopes rejected (not in the registry). */
  unknown: string[];
  /** Scopes that require admin console pre-authorization. */
  adminConsent: string[];
}

/**
 * Validate a scope set against the registry. `requireRegistered` rejects
 * unknown scopes (fail-closed, default true) — a typo'd scope must never
 * silently reach the token endpoint (Google would mint a token without the
 * intended permission and calls would 403 downstream).
 */
export function validateScopes(scopes: readonly string[], requireRegistered = true): ScopeValidation {
  const allowed: string[] = [];
  const unknown: string[] = [];
  const adminConsent: string[] = [];
  for (const scope of scopes) {
    const entry = GOOGLE_SCOPE_REGISTRY[scope];
    if (entry === undefined) {
      if (requireRegistered) {
        throw new ConnectorValidationError(
          `google scope '${scope}' is not in the admin-consent registry (add it to GOOGLE_SCOPE_REGISTRY after admin review)`,
          'google-workspace',
          [{ path: 'scopes', message: `unregistered scope: ${scope}` }],
        );
      }
      unknown.push(scope);
      continue;
    }
    allowed.push(scope);
    if (entry.adminConsentRequired) adminConsent.push(scope);
  }
  return { ok: unknown.length === 0, allowed, unknown, adminConsent };
}

/** Registry lookup (null when unknown). */
export function scopeEntry(scope: string): ScopeRegistryEntry | null {
  return GOOGLE_SCOPE_REGISTRY[scope] ?? null;
}
