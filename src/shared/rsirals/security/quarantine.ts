/**
 * src/security/quarantine.ts — The poisoned-experience defense (§13 row 2, I7).
 *
 * Threat (§13 row 2): poisoned experience becoming a skill. One hostile
 * page, one manipulated user session, or one synthetic fixture must not
 * be able to mint a live skill that the agent then trusts.
 *
 * Defence — quarantine with a multi-source corroboration bar:
 *
 *   * Every skill claim derived from user_supplied / external /
 *     synthetic content starts QUARANTINED with full provenance (each
 *     contributing observation, its source class, its origin hash).
 *   * It is released only when SEVERAL INDEPENDENT SOURCES agree:
 *     `minIndependentSources` (default 3) contributions from
 *     user_supplied/external sources with DISTINCT origin hashes, all
 *     claiming the same thing (same claim digest).
 *   * A single poisoned observation NEVER promotes alone (I7) — one
 *     contribution can never clear a 3-source bar.
 *   * DISAGREEMENT blocks the claim permanently: if two origins assert
 *     different digests the item is `blocked` and must be revoked and
 *     re-derived; it can never be released by adding more sources.
 *   * Synthetic-tainted claims additionally need a TRUSTED VOUCH (a
 *     human_authored or internal_verified contribution) — synthetic
 *     fixtures steer search but never carry promotion weight (spec §0.7,
 *     §9.5).
 *   * Trusted authorship (human_authored, internal_verified) skips the
 *     corroboration bar: it came through the human or the verified
 *     pipeline, which is exactly what those classes mean.
 *   * REVOCATION notifies every registered hook (the Trust Plane
 *     registers the descendant-revocation walker of §11): a poisoned
 *     source takes its descendants with it.
 *
 * Deterministic: ids from the shared sequence, time from the injected
 * clock, hooks notified in registration order.
 */

import type { Iso8601, PrefixedId, RsClock, SourceClass } from '../types';
import { newId, nextSeq } from '../core';
import { leastTrusted } from '../types';
import { isTrustedAuthorship } from './taint';

/** Item lifecycle. */
export type QuarantineItemState = 'quarantined' | 'released' | 'blocked' | 'revoked';

/** One contributing observation, recorded with the claim it supports. */
export interface QuarantineContribution {
  readonly observation_id: PrefixedId;
  readonly source_class: SourceClass;
  /** Identifies the INDEPENDENT origin (page, session, corpus, reviewer). */
  readonly origin_hash: string;
  /** What the source claims (a content digest); agreeing sources share it. */
  readonly claim_digest: string;
  readonly content_ref: string;
  readonly recorded_at: Iso8601;
}

/** A quarantined (or released/revoked) skill claim with full provenance. */
export interface QuarantinedItem {
  readonly id: PrefixedId;
  readonly title: string;
  readonly content_ref: string;
  /** Least-trusted taint over all contributions (spec §4). */
  readonly taint: SourceClass;
  readonly state: QuarantineItemState;
  readonly contributions: readonly QuarantineContribution[];
  readonly reasons: readonly string[];
  readonly quarantined_at: Iso8601;
  readonly released_at: Iso8601 | null;
  readonly revocation_reason: string | null;
}

/** Input for `hold`: the first observation behind a claim. */
export interface QuarantineHoldInput {
  readonly title: string;
  readonly content_ref: string;
  readonly source_class: SourceClass;
  readonly origin_hash: string;
  readonly claim_digest: string;
  readonly reason: string;
}

/** Input for `corroborate`: one more observation for an existing item. */
export interface CorroborateInput {
  readonly source_class: SourceClass;
  readonly origin_hash: string;
  readonly claim_digest: string;
  readonly content_ref: string;
}

/** The release check's full reasoning, returned whether or not it releases. */
export interface QuarantineReleaseCheck {
  readonly ok: boolean;
  readonly reason: string;
  readonly item_id: PrefixedId;
  readonly taint: SourceClass;
  readonly independent_sources: number;
  readonly trusted_vouches: number;
  readonly required_sources: number;
  readonly needs_trusted_vouch: boolean;
}

/** Revocation hook: called in registration order when an item is revoked. */
export type QuarantineRevocationHook = (item: QuarantinedItem, reason: string, by: string) => void;

/** Quarantine tunables. */
export interface QuarantineOptions {
  /** Distinct agreeing user/external origins required. Default 3. */
  readonly minIndependentSources?: number;
}

/** The default corroboration bar (§13 row 2: "several independent sources"). */
export const DEFAULT_MIN_INDEPENDENT_SOURCES = 3;

/**
 * The quarantine store. The Evolution Plane holds candidate skills here
 * at derivation time; only `release` lets one out, and only with the
 * required corroboration.
 */
export class QuarantineStore {
  private readonly clock: RsClock;
  private readonly minIndependentSources: number;
  private readonly items = new Map<PrefixedId, QuarantinedItem>();
  private readonly hooks: QuarantineRevocationHook[] = [];

  /** The configured corroboration bar (operator screens). */
  readonly requirement: { readonly minIndependentSources: number };

  constructor(deps: { readonly clock: RsClock } & QuarantineOptions) {
    this.clock = deps.clock;
    this.minIndependentSources = deps.minIndependentSources ?? DEFAULT_MIN_INDEPENDENT_SOURCES;
    if (this.minIndependentSources < 2) {
      throw new Error('quarantine: minIndependentSources must be >= 2 (one source alone must never promote, I7)');
    }
    this.requirement = { minIndependentSources: this.minIndependentSources };
  }

  /** Hold a new skill claim with its first observation. */
  hold(input: QuarantineHoldInput): QuarantinedItem {
    const at = this.clock.now();
    const item: QuarantinedItem = {
      id: newId('artifact', nextSeq()),
      title: input.title,
      content_ref: input.content_ref,
      taint: input.source_class,
      state: 'quarantined',
      contributions: [{
        observation_id: newId('observation', nextSeq()),
        source_class: input.source_class,
        origin_hash: input.origin_hash,
        claim_digest: input.claim_digest,
        content_ref: input.content_ref,
        recorded_at: at,
      }],
      reasons: [input.reason],
      quarantined_at: at,
      released_at: null,
      revocation_reason: null,
    };
    this.items.set(item.id, item);
    return item;
  }

  /**
   * Add one more corroborating observation to a quarantined item.
   *
   * A DIFFERENT claim digest marks the item BLOCKED — origins disagree,
   * so the claim can never be released; it must be revoked and the
   * content re-derived. Blocked items refuse further corroboration.
   */
  corroborate(itemId: PrefixedId, input: CorroborateInput): QuarantinedItem {
    const item = this.item(itemId);
    if (item === null) {
      throw new Error(`quarantine: unknown item ${itemId}`);
    }
    if (item.state !== 'quarantined') {
      throw new Error(`quarantine: item ${itemId} is ${item.state}; only quarantined items accept corroboration`);
    }
    if (input.claim_digest !== item.contributions[0]?.claim_digest) {
      const blocked: QuarantinedItem = {
        ...item,
        state: 'blocked',
        contributions: [...item.contributions, {
          observation_id: newId('observation', nextSeq()),
          source_class: input.source_class,
          origin_hash: input.origin_hash,
          claim_digest: input.claim_digest,
          content_ref: input.content_ref,
          recorded_at: this.clock.now(),
        }],
        reasons: [...item.reasons, `claim disagreement: origin ${input.origin_hash} asserts a different digest than ${item.contributions[0]?.origin_hash}`],
      };
      this.items.set(itemId, blocked);
      return blocked;
    }
    const extended: QuarantinedItem = {
      ...item,
      taint: leastTrusted([...item.contributions.map((c) => c.source_class), input.source_class]),
      contributions: [...item.contributions, {
        observation_id: newId('observation', nextSeq()),
        source_class: input.source_class,
        origin_hash: input.origin_hash,
        claim_digest: input.claim_digest,
        content_ref: input.content_ref,
        recorded_at: this.clock.now(),
      }],
      reasons: [...item.reasons, `corroboration from origin ${input.origin_hash} (${input.source_class})`],
    };
    this.items.set(itemId, extended);
    return extended;
  }

  /** Count distinct agreeing user/external origins. */
  private independentSources(item: QuarantinedItem): number {
    const origins = new Set<string>();
    for (const c of item.contributions) {
      if ((c.source_class === 'user_supplied' || c.source_class === 'external') && c.claim_digest === item.contributions[0]?.claim_digest) {
        origins.add(c.origin_hash);
      }
    }
    return origins.size;
  }

  /** Count trusted vouches (human_authored / internal_verified contributions). */
  private trustedVouches(item: QuarantinedItem): number {
    return item.contributions.filter((c) => isTrustedAuthorship(c.source_class)).length;
  }

  /**
   * Try to release an item. Refusals are REASONS, never mutations: a
   * refused item stays exactly as it was. On success the item becomes
   * `released` with `released_at` set.
   */
  release(itemId: PrefixedId): QuarantineReleaseCheck {
    const item = this.item(itemId);
    if (item === null) {
      throw new Error(`quarantine: unknown item ${itemId}`);
    }
    const base = {
      item_id: item.id,
      taint: item.taint,
      independent_sources: this.independentSources(item),
      trusted_vouches: this.trustedVouches(item),
      required_sources: this.minIndependentSources,
      needs_trusted_vouch: false,
    };
    if (item.state === 'revoked') {
      return { ...base, ok: false, reason: `item ${itemId} is revoked and can never be released` };
    }
    if (item.state === 'blocked') {
      return { ...base, ok: false, reason: `item ${itemId} is blocked: independent origins disagree on the claim` };
    }
    if (item.state === 'released') {
      return { ...base, ok: true, reason: `item ${itemId} is already released` };
    }
    if (isTrustedAuthorship(item.taint)) {
      this.items.set(itemId, { ...item, state: 'released', released_at: this.clock.now() });
      return { ...base, ok: true, reason: `trusted authorship (${item.taint}) clears the quarantine bar` };
    }
    if (base.independent_sources < this.minIndependentSources) {
      return {
        ...base,
        ok: false,
        reason: `I7/§13: needs ${this.minIndependentSources} independent agreeing sources, has ${base.independent_sources} — a single observation never promotes alone`,
      };
    }
    if (item.taint === 'synthetic') {
      const vouches = base.trusted_vouches;
      if (vouches < 1) {
        return {
          ...base,
          ok: false,
          needs_trusted_vouch: true,
          reason: `synthetic-tainted claim needs a trusted vouch (human_authored/internal_verified), has ${vouches}`,
        };
      }
    }
    this.items.set(itemId, { ...item, state: 'released', released_at: this.clock.now() });
    return { ...base, ok: true, reason: `${base.independent_sources} independent sources agree (taint ${item.taint})` };
  }

  /**
   * Revoke an item: terminal state, provenance preserved, every
   * registered hook notified (the Trust Plane walks descendants, §11).
   */
  revoke(itemId: PrefixedId, reason: string, by: string): QuarantinedItem {
    const item = this.item(itemId);
    if (item === null) {
      throw new Error(`quarantine: unknown item ${itemId}`);
    }
    const revoked: QuarantinedItem = {
      ...item,
      state: 'revoked',
      reasons: [...item.reasons, `revoked by ${by}: ${reason}`],
      revocation_reason: reason,
    };
    this.items.set(itemId, revoked);
    for (const hook of [...this.hooks]) {
      hook(revoked, reason, by);
    }
    return revoked;
  }

  /** Register a revocation hook; returns an unregister function. */
  onRevoke(hook: QuarantineRevocationHook): () => void {
    this.hooks.push(hook);
    return () => {
      const index = this.hooks.indexOf(hook);
      if (index >= 0) {
        this.hooks.splice(index, 1);
      }
    };
  }

  /** One item, or null. */
  item(itemId: PrefixedId): QuarantinedItem | null {
    return this.items.get(itemId) ?? null;
  }

  /** All items, insertion order (deterministic). */
  list(state?: QuarantineItemState): readonly QuarantinedItem[] {
    const all = [...this.items.values()];
    return state === undefined ? all : all.filter((item) => item.state === state);
  }

  /** The provenance chain of an item: every contribution, recorded order. */
  provenance(itemId: PrefixedId): readonly QuarantineContribution[] {
    return this.item(itemId)?.contributions ?? [];
  }

  /** Counts per state (operator screens, metrics). */
  stats(): Readonly<Record<QuarantineItemState, number>> {
    const counts: Record<QuarantineItemState, number> = { quarantined: 0, released: 0, blocked: 0, revoked: 0 };
    for (const item of this.items.values()) {
      counts[item.state] += 1;
    }
    return counts;
  }
}

/** Create a quarantine store (container + tests). */
export function createQuarantineStore(deps: { readonly clock: RsClock } & QuarantineOptions): QuarantineStore {
  return new QuarantineStore(deps);
}
