/**
 * SelfImpulse OS — connectors/providers/index
 *
 * The provider registry — every `ConnectionProvider` in the shared schema
 * maps to exactly one adapter. Adapters are stateless enough to be shared
 * process-wide (their in-memory derived-marker registry is per-adapter;
 * the disconnect sweep consults the same instances it is constructed
 * with). `providerFor` is the single lookup entry point everything else
 * (the connection flow, the sweep, the UI) goes through.
 */

import type { ConnectionProvider } from "@/main/os/schemas/shared";
import type { ConnectorProviderAdapter } from "../types";
import { GoogleWorkspaceAdapter } from "./google";
import { SlackAdapter } from "./slack";
import { GithubAdapter } from "./github";
import { MicrosoftAdapter } from "./microsoft";
import { NotionAdapter } from "./notion";
import { TravelAdapter } from "./travel";
import { BankAdapter } from "./bank";
import { MailAdapter } from "./mail";

/**
 * All provider adapters, keyed by the frozen `ConnectionProvider` union.
 * Registry order is display order (the connections screen iterates it).
 */
export const PROVIDERS: Record<ConnectionProvider, ConnectorProviderAdapter> = {
  google: new GoogleWorkspaceAdapter(),
  microsoft: new MicrosoftAdapter(),
  slack: new SlackAdapter(),
  github: new GithubAdapter(),
  notion: new NotionAdapter(),
  travel: new TravelAdapter(),
  bank: new BankAdapter(),
  mail: new MailAdapter(),
};

/**
 * Look up one provider's adapter. Unknown providers are refused with
 * OsError('not_found') — the union is closed and the connections surface
 * only ever iterates `PROVIDERS`.
 */
export function providerFor(provider: ConnectionProvider): ConnectorProviderAdapter {
  const adapter = PROVIDERS[provider];
  if (adapter === undefined) {
    throw new Error(`no provider adapter registered for '${provider}'`);
  }
  return adapter;
}

/* Re-export each adapter class for callers that construct their own
 * clock-bound instance (tests, simulations, per-session diagnostics). */
export { GoogleWorkspaceAdapter, GoogleMockServer, GOOGLE_DEFAULT_SCOPES } from "./google";
export { SlackAdapter, SlackMockServer, SLACK_DEFAULT_SCOPES } from "./slack";
export { GithubAdapter, GithubMockServer, GITHUB_DEFAULT_SCOPES } from "./github";
export { MicrosoftAdapter, MicrosoftMockServer, MICROSOFT_DEFAULT_SCOPES } from "./microsoft";
export { NotionAdapter, NotionMockServer, NOTION_DEFAULT_SCOPES } from "./notion";
export { TravelAdapter, TravelMockServer, TRAVEL_DEFAULT_SCOPES } from "./travel";
export { BankAdapter, BankMockServer, BANK_DEFAULT_SCOPES } from "./bank";
export { MailAdapter, MailMockServer, MAIL_DEFAULT_SCOPES } from "./mail";
export { DERIVED_DATA_TTL_DAYS } from "./support";
