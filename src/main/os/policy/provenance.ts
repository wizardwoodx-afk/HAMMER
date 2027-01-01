/**
 * SelfImpulse OS — policy/provenance
 *
 * The content pedigree of a tool call. Every fragment that reaches a tool's
 * arguments carries an origin: 'user' (typed by the human) and 'agent'
 * (composed by the engine itself) are TRUSTED; 'file', 'email', 'web' and
 * 'connector' are UNTRUSTED — text that arrived from outside and may be
 * trying to steer the agent (OWASP LLM01 / ASI06). The policy engine
 * escalates a tool's level when untrusted tags ride along on an action with
 * external effect, and the injection scanner uses the same origins to decide
 * what blocks.
 */

import { createHash } from "node:crypto";
import type { Clock } from "../kernel/clock";
import { systemClock } from "../kernel/clock";
import type { ProvenanceLedger, ProvenanceTag } from "./types";

/** Origins whose content the engine treats as trusted — the two principals. */
export const TRUSTED_ORIGINS: readonly ProvenanceTag["origin"][] = ["user", "agent"] as const;

/** True when an origin is one of the two trusted principals (user / agent). */
export function isTrustedOrigin(origin: ProvenanceTag["origin"]): boolean {
  return TRUSTED_ORIGINS.includes(origin);
}

/** The untrusted tail of a ledger — tags with a file/email/web/connector origin. */
export function untrustedTags(ledger: ProvenanceLedger): readonly ProvenanceTag[] {
  return ledger.filter((tag) => !isTrustedOrigin(tag.origin));
}

/** True when at least one tag in the ledger has an untrusted origin. */
export function hasUntrustedProvenance(ledger: ProvenanceLedger): boolean {
  return untrustedTags(ledger).length > 0;
}

/** Content-blind ref for user text: a sha256 prefix — never the text itself. */
function blindRef(text: string): string {
  const digest = createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
  return `user-msg:${digest}`;
}

/**
 * ProvenanceBuilder — the ledger the agent loop maintains for one tool call.
 * Seed it with the user's own message (trusted), then append one tag per
 * external fragment that flowed into the arguments (tool results, files,
 * fetched pages, connector data). The policy engine reads the finished
 * ledger at check time; keeping one builder per call keeps blame exact.
 */
export class ProvenanceBuilder {
  private readonly tags: ProvenanceTag[] = [];

  /** Injectable clock stamps every tag's `at` (ISO). */
  constructor(private readonly clock: Clock = systemClock) {}

  /**
   * Record the user's own message as trusted origin. The ref is a blind
   * digest of the text (content-blind by construction — never the text).
   */
  seedWithUserMessage(text: string): ProvenanceTag {
    return this.push({ origin: "user", ref: blindRef(text), at: this.clock.iso() });
  }

  /** Record a file-sourced fragment (ref: file id or vault path). */
  addFile(ref: string): ProvenanceTag {
    return this.push({ origin: "file", ref, at: this.clock.iso() });
  }

  /** Record an email-sourced fragment (ref: thread / message id). */
  addEmail(ref: string): ProvenanceTag {
    return this.push({ origin: "email", ref, at: this.clock.iso() });
  }

  /** Record a web-sourced fragment (ref: page url or fetch id). */
  addWeb(ref: string): ProvenanceTag {
    return this.push({ origin: "web", ref, at: this.clock.iso() });
  }

  /** Record a connector-sourced fragment (ref: provider + object id). */
  addConnector(ref: string): ProvenanceTag {
    return this.push({ origin: "connector", ref, at: this.clock.iso() });
  }

  /** Append an arbitrary tag — future origins without editing this class. */
  addTag(tag: ProvenanceTag): ProvenanceTag {
    return this.push({ ...tag });
  }

  /** Immutable copy of the ledger built so far. */
  ledger(): ProvenanceLedger {
    return [...this.tags];
  }

  /** How many tags are recorded. */
  size(): number {
    return this.tags.length;
  }

  /** Drop every tag (builders are per-call, but tests reuse them). */
  reset(): void {
    this.tags.length = 0;
  }

  /** Internal append — every public adder routes through here. */
  private push(tag: ProvenanceTag): ProvenanceTag {
    this.tags.push(tag);
    return tag;
  }
}

/** One-tag trusted ledger: the user said it directly. */
export function userLedger(ref: string, clock: Clock = systemClock): ProvenanceLedger {
  return [{ origin: "user", ref, at: clock.iso() }];
}

/** One-tag trusted ledger: the agent composed it itself. */
export function agentLedger(ref: string, clock: Clock = systemClock): ProvenanceLedger {
  return [{ origin: "agent", ref, at: clock.iso() }];
}

/**
 * Scan a tool call's arguments against the ledger and return the subset of
 * tags relevant to those args. Conservative first cut: every tag is assumed
 * relevant, so the full ledger comes back unchanged. Future refinement will
 * walk the arg structure and match values back to the refs that produced
 * them, narrowing the escalation to the fragments actually used.
 */
export function scanArgsForUntrusted(args: unknown, ledger: ProvenanceLedger): ProvenanceLedger {
  void args; // reserved for the structural arg→ref matcher (see doc above)
  return ledger;
}
