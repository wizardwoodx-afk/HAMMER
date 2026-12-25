/**
 * Zod schemas for auth: token bundles, scopes, and flow state. Token strings
 * live inside `TokenBundle` ONLY — every other module handles the redacted
 * `TokenSummary` projection (tokens are never logged, never appear in errors).
 */
import { z } from 'zod';

/**
 * Auth lifecycle event (token-free) — defined in schemas/events.ts; re-exported
 * here because auth flows and the refresh scheduler consume it alongside
 * TokenBundle/TokenSummary.
 */
export type { AuthEvent } from './events.js';

/** Supported auth flows behind the AuthProvider port. */
export const AuthKindSchema = z.enum([
  'oauth2-pkce',      // personal user-consent OAuth2 with PKCE
  'device-code',      // devices without a browser (TV/CLI)
  'bot-token',        // long-lived bot/app token (Slack bot, Discord bot)
  'obo',              // enterprise on-behalf-of exchange
  'domain-delegation',// enterprise domain-wide delegation
  'service-account',  // enterprise service account (JWT assertion)
  'static',           // tests + local dev
]);
export type AuthKind = z.infer<typeof AuthKindSchema>;

/** Connector modes (personal vs enterprise suites). */
export const ConnectorModeSchema = z.enum(['personal', 'enterprise']);
export type ConnectorMode = z.infer<typeof ConnectorModeSchema>;

/** A token bundle — the ONLY place raw token strings are allowed. */
export const TokenBundleSchema = z.object({
  accessToken: z.string().min(1),
  tokenType: z.string().default('Bearer'),
  refreshToken: z.string().nullable().default(null),
  /** Epoch ms when the access token expires (null = no known expiry). */
  expiresAt: z.number().int().positive().nullable().default(null),
  /** Granted scopes (may be fewer than requested). */
  scopes: z.array(z.string()).default([]),
  /** When this bundle was obtained. */
  obtainedAt: z.number().int().nonnegative(),
  /** Platform account id the token acts as (sub). */
  accountId: z.string().nullable().default(null),
});
export type TokenBundle = z.infer<typeof TokenBundleSchema>;

/**
 * Redacted projection of a TokenBundle — the only shape other modules may
 * log or persist outside the encrypted store.
 */
export const TokenSummarySchema = z.object({
  tokenType: z.string(),
  expiresAt: z.number().int().positive().nullable(),
  scopes: z.array(z.string()),
  obtainedAt: z.number().int().nonnegative(),
  accountId: z.string().nullable(),
  hasRefreshToken: z.boolean(),
  /** Opaque fingerprint (sha256 prefix) for log correlation. */
  fingerprint: z.string(),
});
export type TokenSummary = z.infer<typeof TokenSummarySchema>;

/** OAuth2 error payload shape (RFC 6749 §5.2). */
export const OAuthErrorSchema = z.object({
  error: z.string().min(1),
  error_description: z.string().optional(),
  error_uri: z.string().optional(),
});
export type OAuthError = z.infer<typeof OAuthErrorSchema>;

/** Token endpoint success payload (RFC 6749 §4.4.3 + OIDC extras). */
export const TokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().default('Bearer'),
  expires_in: z.number().int().nonnegative().nullable().default(null),
  refresh_token: z.string().nullable().default(null),
  scope: z.string().nullable().default(null),
  id_token: z.string().nullable().default(null),
  account_id: z.string().nullable().default(null),
  sub: z.string().nullable().default(null),
});
export type TokenResponse = z.infer<typeof TokenResponseSchema>;

/** Device-code authorization response (RFC 8628 §3.2). */
export const DeviceCodeResponseSchema = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1),
  verification_uri: z.string().min(1),
  verification_uri_complete: z.string().nullable().default(null),
  expires_in: z.number().int().positive(),
  interval: z.number().int().nonnegative().default(5),
});
export type DeviceCodeResponse = z.infer<typeof DeviceCodeResponseSchema>;

/** PKCE challenge pair (RFC 7636). */
export const PkcePairSchema = z.object({
  codeVerifier: z.string().min(43).max(128),
  codeChallenge: z.string().min(43).max(43),
  method: z.literal('S256'),
});
export type PkcePair = z.infer<typeof PkcePairSchema>;

/** State of a started (not yet completed) auth flow. */
export const AuthFlowStateSchema = z.object({
  providerId: z.string().min(1),
  kind: AuthKindSchema,
  startedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().positive().nullable().default(null),
  authorizationUrl: z.string().nullable().default(null),
  pkce: PkcePairSchema.nullable().default(null),
  state: z.string(),
});
export type AuthFlowState = z.infer<typeof AuthFlowStateSchema>;

/** Stored (encrypted) credential record — the token store's on-disk value type. */
export const StoredCredentialSchema = z.object({
  id: z.string().min(1),
  platform: z.string().min(1),
  mode: ConnectorModeSchema,
  kind: AuthKindSchema,
  /** AES-256-GCM envelope: iv, tag, ciphertext — all base64. */
  sealed: z.object({
    iv: z.string().min(1),
    tag: z.string().min(1),
    ciphertext: z.string().min(1),
  }),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  /** Metadata kept in the clear (non-secret). */
  summary: TokenSummarySchema,
});
export type StoredCredential = z.infer<typeof StoredCredentialSchema>;

/** Produce the redacted projection of a bundle (fingerprint = sha256(token)[0..15]). */
export interface TokenSummaryOptions {
  /** Hash function used for the fingerprint (defaults to core sha256 injected by callers). */
  fingerprintOf: (token: string) => string;
}

/** Build a TokenSummary from a bundle without ever exposing the token itself. */
export function summarizeToken(bundle: TokenBundle, opts: TokenSummaryOptions): TokenSummary {
  return TokenSummarySchema.parse({
    tokenType: bundle.tokenType,
    expiresAt: bundle.expiresAt,
    scopes: bundle.scopes,
    obtainedAt: bundle.obtainedAt,
    accountId: bundle.accountId,
    hasRefreshToken: bundle.refreshToken !== null,
    fingerprint: opts.fingerprintOf(bundle.accessToken).slice(0, 16),
  });
}
