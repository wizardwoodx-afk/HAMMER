/**
 * Connector lifecycle: what disconnect means.
 *
 * Disconnecting revokes local grants immediately — the account stops being
 * usable for sync in the same call. What happens to already-indexed content
 * follows the user's explicit deletion choice and the current consent policy:
 * purge removes it and the connector's sync memory, retain-per-consent keeps
 * it under the consent rules that governed its capture. Neither choice
 * silently retains content for future cloud inference.
 *
 * The knowledge side is reached through narrow ports, not a package import,
 * so connectors and knowledge stay decoupled.
 */

import type { ConnectorAccount, DisconnectChoice } from "@co-think/contracts";
import type { ConnectorRepository } from "@co-think/storage";

/** The knowledge source registry, seen from the connector side. */
export interface SourceRevoker {
  revoke(sourceId: string, now: string): unknown;
}

/** The vault's purge path for one source's content. */
export interface ContentPurger {
  purge(sourceId: string): number;
}

export interface LifecycleOptions {
  readonly accounts: ConnectorRepository;
  readonly sourceRevoker?: SourceRevoker | null;
  readonly contentPurger?: ContentPurger | null;
}

export interface DisconnectResult {
  readonly account: ConnectorAccount | null;
  readonly revokedGrants: boolean;
  readonly revokedSource: boolean;
  readonly purgedItems: number;
}

export class ConnectorLifecycle {
  private readonly accounts: ConnectorRepository;
  private readonly sourceRevoker: SourceRevoker | null;
  private readonly contentPurger: ContentPurger | null;

  constructor(options: LifecycleOptions) {
    this.accounts = options.accounts;
    this.sourceRevoker = options.sourceRevoker ?? null;
    this.contentPurger = options.contentPurger ?? null;
  }

  /**
   * Disconnect an account. Grants die immediately; the deletion choice is
   * honored in the same call. A missing account is not an error — the call
   * reports what actually happened.
   */
  disconnect(accountId: string, choice: DisconnectChoice, now: string): DisconnectResult {
    const account = this.accounts.get(accountId);
    if (account === null) {
      return { account: null, revokedGrants: false, revokedSource: false, purgedItems: 0 };
    }

    // Immediate revocation: status first, scopes emptied, no further sync.
    this.accounts.setStatus(accountId, "disconnected", now, null);
    this.accounts.setScopes(accountId, [], now);

    let revokedSource = false;
    let purgedItems = 0;
    const sourceId = `connector:${account.connectorId}:${account.id}`;

    if (choice === "purge") {
      if (this.contentPurger !== null) {
        purgedItems = this.contentPurger.purge(sourceId);
      }
      if (this.sourceRevoker !== null) {
        this.sourceRevoker.revoke(sourceId, now);
        revokedSource = true;
      }
    }
    // retain-per-consent: indexed content stays under its consent policy and
    // expires by its own retention rules; nothing else to do here.

    return {
      account: this.accounts.get(accountId),
      revokedGrants: true,
      revokedSource,
      purgedItems,
    };
  }
}
