/**
 * triggers/packs/index.ts — The domain trigger-rule pack library.
 *
 * Capability 3 ships a rule ENGINE; this module ships the RULES. A
 * {@link TriggerPack} is a curated, operator-ready bundle of production
 * trigger rules for ONE operational domain — incident response, SRE,
 * fintech fraud, content moderation, e-commerce operations, supply
 * chain, security SOC, data quality, customer support and ML ops — plus
 * a set of annotated {@link PackExampleEvent} records that pin the exact
 * match/no-match behaviour of every rule for the test suite.
 *
 * Contracts this library honors:
 *
 *   - Every rule is a {@link TriggerRuleSeed}: exactly the fields
 *     `TriggerService.register` consumes minus `createdBy`, which the
 *     seeding API injects. The registry assigns `triggerId`, `createdAt`
 *     and zeroed `stats` — seeds never fabricate them.
 *   - Every condition compiles in the platform's real condition DSL
 *     (`parseExpression` with zero errors) and evaluates against the
 *     documented payload schema of its event family with zero soft or
 *     hard evaluation errors. Event-kind conditions reference ONLY
 *     `event.*` paths (the example payloads fully define them); cron and
 *     threshold conditions reference `metrics.*` gauges, because their
 *     evaluation context carries a null event.
 *   - Every event name is platform vocabulary: first-class names
 *     (`incident.opened`, `alert.raised`, …) keep their exact spelling,
 *     domain names live under the reserved `custom.` namespace
 *     (`custom.transaction.flagged`, `custom.model.drift`, …) exactly
 *     the way the simulation world publishes its own domain events.
 *   - Every render.templateSlug is one of the 24 base library slugs,
 *     every override path is compiler-legal, and every render's
 *     contextPaths cover the template's required prompt placeholders
 *     ({{mission}} plus the archetype's own variable), so fires compile
 *     through the real registry with no missing-var warnings.
 *   - Event-kind renders embed at least one per-record identifier in
 *     the instruction template, so two different events never render
 *     the same mission and the dedup stage never collapses distinct
 *     work onto one signature.
 *
 * Seeding is bootstrap-shaped, mirroring `seedLibraryInto`: seeding the
 * same pack twice into one service throws `EDAO_CONFLICT` (detected by
 * rule-name collision), and {@link seedAllPacks} returns the number of
 * rules it registered.
 */

import type {
  AgentEventName, EventPriority, TriggerRule, TriggerRuleInput, TriggerService,
} from '../../types';
import { EdaoError } from '../../types';

import { incidentResponsePack } from './incident-response';
import { sreOperationsPack } from './sre-operations';
import { fintechFraudPack } from './fintech-fraud';
import { contentModerationPack } from './content-moderation';
import { ecommerceOpsPack } from './ecommerce-ops';
import { supplyChainPack } from './supply-chain';
import { securitySocPack } from './security-soc';
import { dataQualityPack } from './data-quality';
import { customerSupportPack } from './customer-support';
import { mlOpsPack } from './ml-ops';

/** -----------------------------------------------------------------------
 * Seed + example contracts
 * --------------------------------------------------------------------- */

/**
 * One pack rule as data: a full `TriggerRuleInput` minus `createdBy`
 * (the seeding operator), which {@link seedPackInto} injects. The
 * trigger registry owns `triggerId`, `createdAt` and `stats`.
 */
export type TriggerRuleSeed = Omit<TriggerRuleInput, 'createdBy'>;

/**
 * One annotated example event: a realistic bus record plus the exact
 * match expectations the test suite asserts. `mustMatch` names every
 * pack rule that MUST fire for this event; `mustNotMatch` names rules
 * that MUST NOT (either their pattern misses the event, or their
 * condition rejects it). Every rule whose pattern AND tenant accept the
 * event name MUST appear in exactly one of the two lists.
 */
export interface PackExampleEvent {
  /** Stable id for test failure messages ('sev1-checkout-outage'). */
  readonly exampleId: string;
  /** One sentence: the real-world happening this record encodes. */
  readonly description: string;
  /** The bus event name (platform vocabulary, `custom.*` for domains). */
  readonly name: AgentEventName;
  /** The full payload per the family's documented schema. */
  readonly payload: Readonly<Record<string, unknown>>;
  /** Bus delivery priority for the record (default 'standard'). */
  readonly priority?: EventPriority;
  /** Rule names that must pattern+condition match and FIRE. */
  readonly mustMatch: readonly string[];
  /** Rule names that must not fire (pattern miss or condition false). */
  readonly mustNotMatch: readonly string[];
}

/** One curated domain bundle: rules plus annotated example events. */
export interface TriggerPack {
  /** Kebab pack id ('incident-response'); also the rule-name prefix. */
  readonly packId: string;
  /** Human pack title ('Incident Response Pack'). */
  readonly name: string;
  /** Two or three sentences: the operational domain and stance. */
  readonly description: string;
  /** The owning domain label ('observability', 'trust-and-safety'). */
  readonly domain: string;
  /** Free-form discovery tags. */
  readonly tags: readonly string[];
  /** The pack's rules, in the order seeding registers them. */
  readonly rules: readonly TriggerRuleSeed[];
  /** Annotated example events powering the pack's test matrix. */
  readonly exampleEvents: readonly PackExampleEvent[];
}

/** -----------------------------------------------------------------------
 * The registry
 * --------------------------------------------------------------------- */

/** Every domain pack, in stable registration order. */
export const PACKS: readonly TriggerPack[] = [
  incidentResponsePack,
  sreOperationsPack,
  fintechFraudPack,
  contentModerationPack,
  ecommerceOpsPack,
  supplyChainPack,
  securitySocPack,
  dataQualityPack,
  customerSupportPack,
  mlOpsPack,
];

/** Look up one pack by its id; null when no such pack exists. */
export function packById(packId: string): TriggerPack | null {
  return PACKS.find((pack) => pack.packId === packId) ?? null;
}

/** All packs in stable registration order (a defensive copy of PACKS). */
export function allPacks(): readonly TriggerPack[] {
  return [...PACKS];
}

/** Every rule of every pack, each tagged with its owning packId. */
export function allPackRules(): readonly (TriggerRuleSeed & { readonly packId: string })[] {
  const out: (TriggerRuleSeed & { readonly packId: string })[] = [];
  for (const pack of PACKS) {
    for (const rule of pack.rules) out.push({ ...rule, packId: pack.packId });
  }
  return out;
}

/** How many rules one pack declares; throws EDAO_NOT_FOUND for unknown ids. */
export function packRuleCount(packId: string): number {
  const pack = packById(packId);
  if (pack === null) {
    throw new EdaoError('EDAO_NOT_FOUND', `unknown trigger pack "${packId}"`, { packId });
  }
  return pack.rules.length;
}

/** -----------------------------------------------------------------------
 * Seeding API
 * --------------------------------------------------------------------- */

/** Options for {@link seedPackInto} and {@link seedAllPacks}. */
export interface PackSeedOptions {
  /** The operator credited on every registered rule (default 'pack-seeder'). */
  readonly createdBy?: string;
}

/**
 * Register every rule of one pack into a live trigger service, in pack
 * order. Returns the registered rules. Seeding a pack that is already
 * present (detected by rule-name collision) throws `EDAO_CONFLICT`, and
 * an unknown packId throws `EDAO_NOT_FOUND` — seeding is a bootstrap
 * operation, never an upsert.
 */
export function seedPackInto(
  triggers: TriggerService,
  packId: string,
  options?: PackSeedOptions,
): readonly TriggerRule[] {
  const pack = packById(packId);
  if (pack === null) {
    throw new EdaoError('EDAO_NOT_FOUND', `unknown trigger pack "${packId}"`, { packId });
  }
  const createdBy = options?.createdBy ?? 'pack-seeder';
  const existing = new Set(triggers.list().map((rule) => rule.name));
  const collisions = pack.rules.filter((rule) => existing.has(rule.name));
  if (collisions.length > 0) {
    throw new EdaoError(
      'EDAO_CONFLICT',
      `trigger pack "${packId}" is already seeded (${collisions.length} rule-name collisions, e.g. "${collisions[0]?.name ?? '??'}")`,
      { packId, collisions: collisions.map((rule) => rule.name) },
    );
  }
  const registered = pack.rules.map((rule) =>
    triggers.register({ ...rule, createdBy }));
  return registered;
}

/**
 * Seed every pack into a live trigger service and return how many rules
 * were registered. Stops at the first failure (a half-seeded platform
 * is a broken platform; the caller retries from scratch).
 */
export function seedAllPacks(triggers: TriggerService, options?: PackSeedOptions): number {
  let seeded = 0;
  for (const pack of PACKS) {
    seeded += seedPackInto(triggers, pack.packId, options).length;
  }
  return seeded;
}
