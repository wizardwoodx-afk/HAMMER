/**
 * Source credibility model.
 *
 * Every source gets a 0..1 score built from four explainable components:
 * domain tier, recency, corroboration and retraction. A bare number is not
 * actionable, so each component records its value, weight and a plain
 * explanation. The blend is a weight-normalized mean and every function here
 * is pure.
 */

import type {
  CredibilityComponent,
  DomainTier,
  SourceKind,
} from "./types";
import { clamp01 } from "./textstats";

const MS_PER_DAY = 86_400_000;

const TIER_DOMAINS: Readonly<Record<DomainTier, readonly string[]>> = Object.freeze({
  primary_official: Object.freeze([
    "who.int", "un.org", "ec.europa.eu", "europa.eu", "gov", "mil", "gov.uk",
    "gov.au", "gov.ca", "gov.in", "gov.cn", "state.gov", "treasury.gov",
    "federalreserve.gov", "imf.org", "worldbank.org", "oecd.org", "wto.org",
    "census.gov", "bls.gov", "nist.gov", "nasa.gov", "noaa.gov", "cdc.gov",
    "fda.gov", "sec.gov", "ecb.europa.eu", "bis.org",
  ]),
  academic: Object.freeze([
    "arxiv.org", "nature.com", "science.org", "sciencedirect.com", "springer.com",
    "wiley.com", "acm.org", "ieee.org", "plos.org", "pnas.org", "cell.com",
    "thelancet.com", "bmj.com", "nejm.org", "jamanetwork.com", "apa.org",
    "ssrn.com", "jstor.org", "cambridge.org", "oup.com", "mit.edu", "berkeley.edu",
    "stanford.edu", "harvard.edu",
  ]),
  reference: Object.freeze([
    "wikipedia.org", "britannica.com", "oxfordreference.com", "gutenberg.org",
    "wikidata.org", "merriam-webster.com", "oed.com", "plato.stanford.edu", "wolfram.com",
  ]),
  press_major: Object.freeze([
    "nytimes.com", "theguardian.com", "reuters.com", "apnews.com", "bbc.com",
    "bbc.co.uk", "ft.com", "wsj.com", "economist.com", "bloomberg.com",
    "washingtonpost.com", "financialtimes.com", "aljazeera.com", "dw.com",
    "lemonde.fr", "spiegel.de", "cnbc.com", "npr.org", "pbs.org", "theatlantic.com",
    "time.com", "newsweek.com", "afp.com",
  ]),
  press_regional: Object.freeze([
    "usnews.com", "chicagotribune.com", "latimes.com", "sfchronicle.com",
    "bostonglobe.com", "dallasnews.com", "seattletimes.com", "telegraph.co.uk",
    "independent.co.uk", "standard.co.uk", "cbc.ca", "smh.com.au", "theage.com.au",
  ]),
  industry: Object.freeze([
    "gartner.com", "forrester.com", "idc.com", "mckinsey.com", "bcg.com",
    "deloitte.com", "pwc.com", "statista.com", "crunchbase.com", "cbinsights.com",
    "similarweb.com", "pewresearch.org", "yougov.com", "nielsen.com", "gallup.com",
  ]),
  blog: Object.freeze([
    "medium.com", "substack.com", "wordpress.com", "blogspot.com", "ghost.io",
    "hashnode.dev", "dev.to", "hackernoon.com", "towardsdatascience.com",
  ]),
  community: Object.freeze([
    "reddit.com", "quora.com", "stackexchange.com", "stackoverflow.com",
    "news.ycombinator.com", "twitter.com", "x.com", "facebook.com",
    "tiktok.com", "discord.com", "mastodon.social", "tumblr.com",
  ]),
  unknown: Object.freeze([]),
});

/** Base prior per tier. */
export const TIER_PRIORS: Readonly<Record<DomainTier, number>> = Object.freeze({
  primary_official: 0.95,
  academic: 0.9,
  reference: 0.78,
  press_major: 0.8,
  press_regional: 0.62,
  industry: 0.6,
  blog: 0.4,
  community: 0.28,
  unknown: 0.45,
});

const TLD_PRIORS: readonly { readonly suffix: string; readonly tier: DomainTier }[] = Object.freeze([
  { suffix: ".gov", tier: "primary_official" },
  { suffix: ".mil", tier: "primary_official" },
  { suffix: ".edu", tier: "academic" },
  { suffix: ".ac.uk", tier: "academic" },
  { suffix: ".edu.au", tier: "academic" },
  { suffix: ".org", tier: "industry" },
]);

/** Best-effort hostname of a URL. */
export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/**
 * Registrable domain of a hostname. Public-suffix multi-part entries such as
 * `co.uk` are handled with a short table; anything else uses the last two
 * labels.
 */
export function registrableDomain(host: string | null): string | null {
  if (host === null) return null;
  const parts = host.toLowerCase().split(".").filter((part) => part.length > 0);
  if (parts.length === 0) return null;
  const multiSuffix = ["co.uk", "org.uk", "ac.uk", "gov.uk", "edu.au", "com.au"];
  for (const suffix of multiSuffix) {
    if (host.toLowerCase().endsWith(`.${suffix}`) && parts.length >= 3) {
      return `${parts[parts.length - 3]}.${suffix}`;
    }
  }
  if (parts.length === 1) return parts[0] ?? null;
  return `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
}

/** Resolve the trust tier of a URL, or of a non-web source kind. */
export function resolveDomainTier(url: string | null, kind: SourceKind): DomainTier {
  if (url !== null) {
    const domain = registrableDomain(hostOf(url));
    if (domain !== null) {
      for (const [tier, domains] of Object.entries(TIER_DOMAINS) as readonly [
        DomainTier,
        readonly string[],
      ][]) {
        if (domains.includes(domain)) return tier;
      }
      for (const [tier, domains] of Object.entries(TIER_DOMAINS) as readonly [
        DomainTier,
        readonly string[],
      ][]) {
        if (domains.some((entry) => domain.endsWith(`.${entry}`))) return tier;
      }
      for (const { suffix, tier } of TLD_PRIORS) {
        if (domain.endsWith(suffix)) return tier;
      }
      return "unknown";
    }
    return "unknown";
  }
  if (kind === "document" || kind === "dataset") return "reference";
  if (kind === "paste" || kind === "transcript") return "community";
  return "unknown";
}

/** Domain-tier component. */
export function domainTierComponent(
  input: { readonly url: string | null; readonly kind: SourceKind },
  weight: number,
): { component: CredibilityComponent; tier: DomainTier; prior: number } {
  const tier = resolveDomainTier(input.url, input.kind);
  const prior = TIER_PRIORS[tier];
  return {
    tier,
    prior,
    component: {
      code: "domain_tier",
      label: "Domain tier",
      value: prior,
      weight,
      detail: input.url !== null
        ? `${tier} prior from ${registrableDomain(hostOf(input.url)) ?? input.url}`
        : `${tier} prior from source kind '${input.kind}'`,
    },
  };
}

/** Recency component: exponential decay with a configurable half-life. */
export function recencyComponent(
  publishedAt: number | null,
  now: number,
  halfLifeDays: number,
  weight: number,
): CredibilityComponent {
  if (publishedAt === null || !Number.isFinite(publishedAt) || publishedAt <= 0) {
    return {
      code: "recency",
      label: "Recency",
      value: 0.45,
      weight,
      detail: "publication date unknown — decayed to the unknown-age floor",
    };
  }
  const ageDays = Math.max(0, (now - publishedAt) / MS_PER_DAY);
  const halfLife = Math.max(1, halfLifeDays);
  return {
    code: "recency",
    label: "Recency",
    value: clamp01(Math.pow(0.5, ageDays / halfLife)),
    weight,
    detail: `published ${Math.round(ageDays)}d ago; score halves every ${halfLife}d`,
  };
}

/** Corroboration component: a saturating, log-shaped bonus. */
export function corroborationComponent(
  corroborations: number,
  saturation: number,
  weight: number,
): CredibilityComponent {
  const sat = Math.max(1, saturation);
  const capped = Math.min(corroborations, sat);
  return {
    code: "corroboration",
    label: "Corroboration",
    value: clamp01(0.35 * (Math.log2(1 + capped) / Math.log2(1 + sat))),
    weight,
    detail: `${corroborations} independent corroborating source(s) (saturates at ${sat})`,
  };
}

/** Retraction and source-independence component. */
export function retractionComponent(
  retracted: boolean,
  kind: SourceKind,
  weight: number,
): CredibilityComponent {
  if (retracted) {
    return {
      code: "retraction",
      label: "Retraction",
      value: 0.02,
      weight,
      detail: "source flagged retracted",
    };
  }
  if (kind === "paste" || kind === "transcript") {
    return {
      code: "retraction",
      label: "Retraction",
      value: 0.75,
      weight,
      detail: `weak source independence (${kind}) — haircut`,
    };
  }
  return {
    code: "retraction",
    label: "Retraction",
    value: 1,
    weight,
    detail: "no retraction, source independence acceptable",
  };
}

/** Input for scoring one source. */
export interface SourceScoreInput {
  readonly url: string | null;
  readonly kind: SourceKind;
  readonly publishedAt: number | null;
  readonly retracted: boolean;
  readonly corroborations: number;
  readonly now: number;
}

/** Output of scoring one source. */
export interface SourceScoreOutput {
  readonly score: number;
  readonly tier: DomainTier;
  readonly components: readonly CredibilityComponent[];
  readonly explanation: string;
}

/** Score one source with a weight-normalized blend of four components. */
export function scoreSource(
  input: SourceScoreInput,
  weights: {
    readonly domainTier: number;
    readonly recency: number;
    readonly corroboration: number;
    readonly retraction: number;
  },
  corroborationSaturation: number,
  recencyHalfLifeDays: number,
): SourceScoreOutput {
  const tierPart = domainTierComponent({ url: input.url, kind: input.kind }, weights.domainTier);
  const recency = recencyComponent(input.publishedAt, input.now, recencyHalfLifeDays, weights.recency);
  const corroboration = corroborationComponent(input.corroborations, corroborationSaturation, weights.corroboration);
  const retraction = retractionComponent(input.retracted, input.kind, weights.retraction);

  const components: CredibilityComponent[] = [tierPart.component, recency, corroboration, retraction];
  const totalWeight = components.reduce((sum, component) => sum + component.weight, 0);
  let blended = totalWeight === 0
    ? 0
    : components.reduce((sum, component) => sum + component.value * component.weight, 0) / totalWeight;
  if (input.retracted) blended = Math.min(blended, 0.05);

  const score = clamp01(blended);
  const weakest = [...components].sort((a, b) => a.value - b.value)[0];
  const explanation =
    `score ${score.toFixed(2)} — ${tierPart.tier} domain prior ${tierPart.prior.toFixed(2)}, ` +
    `recency ${recency.value.toFixed(2)}, corroboration ${corroboration.value.toFixed(2)}, ` +
    `${retraction.detail}; weakest component: ${weakest?.code ?? "none"} (${weakest?.value.toFixed(2) ?? "0"})`;

  return { score, tier: tierPart.tier, components, explanation };
}
