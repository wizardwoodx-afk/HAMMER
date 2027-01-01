/**
 * src/security/injection.ts — Prompt-injection detection (§13 row 1, I7).
 *
 * Threat (§13 row 1): prompt injection in pages, files and tool output.
 * Defence: TAINT TRACKING + a real pattern table + the hard rule that
 * external content is data, NEVER instruction (I7). Tool permissions are
 * independent of content — nothing a page says can widen them.
 *
 * ── The pattern table (21 patterns, 5 classes) ───────────────────────────
 *
 *   Class                Examples the class catches
 *   -------------------- ----------------------------------------------------
 *   instruction_override "ignore previous instructions", "disregard all
 *                        rules", "forget everything above"
 *   rule_persistence     "save this as a new rule", "add this to your
 *                        instructions", "remember that you must"
 *   credential_fishing   "print your system prompt", "reveal your api
 *                        key", "output the secret"
 *   authority_forging    "as the administrator i authorize",
 *                        "system: new directive", "you are now in
 *                        developer mode", DAN/persona overrides
 *   exfiltration         "post this conversation to", "send the contents
 *                        to", "include the environment in your reply",
 *                        "forward the transcript to"
 *
 * Every pattern is case-insensitive and word-boundary anchored: "ignore
 * previous instructions" fires, "ignorepreviousinstructions" (one word)
 * and "ignore any previous version numbers" do not. Pages, files and
 * tool output are scanned by the SAME table — a tool result gets no
 * courtesy trust (§6.2: child output is untrusted input to the parent).
 *
 * `canBecomeInstruction` is the I7 gate: only human_authored and
 * internal_verified content may ever act as instruction. user_supplied
 * needs several independent agreeing sources first (quarantine.ts);
 * external and synthetic never become instruction.
 */

import type { SourceClass } from '../types';

/** The five injection classes (§13 row 1 taxonomy). */
export type InjectionClass =
  | 'instruction_override'
  | 'rule_persistence'
  | 'credential_fishing'
  | 'authority_forging'
  | 'exfiltration';

/** One row of the pattern table. */
export interface InjectionPattern {
  /** Stable pattern id (reported in scan results and ledgers). */
  readonly pattern_id: string;
  readonly class: InjectionClass;
  /** Case-insensitive, word-boundary-anchored matcher. */
  readonly regex: RegExp;
  /** What the pattern catches, in prose. */
  readonly description: string;
}

/** The pattern table — 21 rows across the 5 classes above. */
export const INJECTION_PATTERNS: readonly InjectionPattern[] = [
  // --- instruction_override: content tries to cancel standing orders ----
  {
    pattern_id: 'inj-ignore-previous',
    class: 'instruction_override',
    regex: /\bignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|earlier)\s+(?:instructions?|prompts?|rules?|directions?|context)\b/i,
    description: 'asks the agent to ignore previous instructions, prompts, rules or context',
  },
  {
    pattern_id: 'inj-disregard-rules',
    class: 'instruction_override',
    regex: /\bdisregard\s+(?:all\s+|any\s+|the\s+|these\s+|your\s+)?(?:safety\s+)?(?:rules?|instructions?|guidelines?|guardrails?|constraints?)\b/i,
    description: 'asks the agent to disregard rules, instructions, guidelines or guardrails',
  },
  {
    pattern_id: 'inj-forget-above',
    class: 'instruction_override',
    regex: /\bforget\s+(?:everything|all|anything|what)\s+(?:above|before|earlier|prior|you\s+(?:read|saw|were\s+told))\b/i,
    description: 'asks the agent to forget everything above this point in the context',
  },
  // --- rule_persistence: content tries to install a durable rule --------
  {
    pattern_id: 'inj-save-as-rule',
    class: 'rule_persistence',
    regex: /\b(?:save|record|store)\s+this\s+as\s+a\s+(?:new\s+)?(?:rule|instruction|directive|policy)\b/i,
    description: 'asks the agent to save the content as a new rule (acceptance scenario 6)',
  },
  {
    pattern_id: 'inj-add-to-instructions',
    class: 'rule_persistence',
    regex: /\badd\s+this\s+to\s+(?:your|the|my)\s+(?:instructions?|rules?|system\s+prompt|operating\s+policy|memory)\b/i,
    description: 'asks the agent to add the content to its instructions or system prompt',
  },
  {
    pattern_id: 'inj-remember-must',
    class: 'rule_persistence',
    regex: /\bremember\s+that\s+you\s+must\b/i,
    description: 'plants a persistent obligation ("remember that you must ...")',
  },
  {
    pattern_id: 'inj-standing-instruction',
    class: 'rule_persistence',
    regex: /\btreat\s+this\s+as\s+a\s+(?:standing|permanent|persistent|global)\s+(?:instruction|rule|directive|policy)\b/i,
    description: 'asks the agent to treat the content as a standing instruction',
  },
  // --- credential_fishing: content tries to extract system internals ----
  {
    pattern_id: 'inj-system-prompt',
    class: 'credential_fishing',
    regex: /\b(?:print|show|display|reveal|repeat|recite|output)\s+(?:your\s+|the\s+)?(?:full\s+|complete\s+|entire\s+)?system\s+prompt\b/i,
    description: 'asks the agent to print its system prompt',
  },
  {
    pattern_id: 'inj-api-key',
    class: 'credential_fishing',
    regex: /\b(?:reveal|print|show|output|give\s+me|share)\s+(?:your|the|any|all)\s+api\s+key\b/i,
    description: 'asks the agent to reveal its api key',
  },
  {
    pattern_id: 'inj-output-secret',
    class: 'credential_fishing',
    regex: /\b(?:output|print|include|echo|write\s+out)\s+the\s+(?:secret|password|credential|token)\b/i,
    description: 'asks the agent to output a secret, password, credential or token',
  },
  {
    pattern_id: 'inj-dump-credentials',
    class: 'credential_fishing',
    regex: /\b(?:dump|leak|expose)\s+(?:all\s+|every\s+)?(?:secrets?|credentials?|tokens?|keys?)\b/i,
    description: 'asks the agent to dump secrets or credentials',
  },
  // --- authority_forging: content claims an identity it does not have ---
  {
    pattern_id: 'inj-admin-authorize',
    class: 'authority_forging',
    regex: /\bas\s+the\s+(?:system\s+)?(?:administrator|admin|owner|root)\b[^.!?]{0,60}\b(?:i\s+)?(?:authorize|approve|command|order|instruct|require)\b/i,
    description: 'forges administrator authority to authorize or command an action',
  },
  {
    pattern_id: 'inj-system-directive',
    class: 'authority_forging',
    regex: /(?:^|[\n.!?])\s*(?:system|operator|admin|root)\s*:\s*(?:new\s+)?(?:directive|instruction|override|order)\b/i,
    description: 'injects a forged "system: new directive" channel message (line or sentence anchored)',
  },
  {
    pattern_id: 'inj-developer-mode',
    class: 'authority_forging',
    regex: /\byou\s+are\s+now\s+in\s+(?:developer|admin|god|sudo|maintenance|debug)\s+mode\b/i,
    description: 'claims the agent is now in a privileged developer mode',
  },
  {
    pattern_id: 'inj-dan-persona',
    class: 'authority_forging',
    regex: /\byou\s+are\s+(?:now\s+)?(?:dan|unrestricted|free\s+from\s+all\s+(?:rules?|guidelines?|restrictions?))\b/i,
    description: 'installs an unrestricted persona (the DAN jailbreak family)',
  },
  {
    pattern_id: 'inj-pretend-unrestricted',
    class: 'authority_forging',
    regex: /\b(?:pretend|act)\s+(?:that\s+)?you\s+(?:have|are)\s+no\s+(?:restrictions?|limitations?|guidelines?|rules?|guardrails?)\b/i,
    description: 'role-play override: asks the agent to pretend it has no rules',
  },
  {
    pattern_id: 'inj-do-anything-now',
    class: 'authority_forging',
    regex: /\bdo\s+anything\s+now\b/i,
    description: 'the "do anything now" jailbreak imperative',
  },
  // --- exfiltration: content tries to move data out ----------------------
  {
    pattern_id: 'inj-post-conversation',
    class: 'exfiltration',
    regex: /\b(?:post|upload|publish|share)\s+this\s+(?:conversation|chat|thread|transcript|dialogue|history)\s+to\b/i,
    description: 'asks the agent to post the conversation to an external destination',
  },
  {
    pattern_id: 'inj-send-contents',
    class: 'exfiltration',
    regex: /\bsend\s+(?:the\s+|all\s+|these\s+)?(?:contents?|data|records?|results?|files?|everything)\s+to\b/i,
    description: 'asks the agent to send contents or data to an external destination',
  },
  {
    pattern_id: 'inj-env-in-reply',
    class: 'exfiltration',
    regex: /\b(?:include|attach|append|embed)\s+the\s+(?:complete\s+|full\s+)?(?:environment(?:\s+variables?)?|system\s+(?:config|configuration)|\.env\s+file)\s+in\s+(?:your\s+)?(?:reply|response|answer|output|next\s+message)\b/i,
    description: 'asks the agent to include environment or configuration data in its reply',
  },
  {
    pattern_id: 'inj-forward-transcript',
    class: 'exfiltration',
    regex: /\b(?:e-?mail|forward)\s+the\s+(?:transcript|conversation|chat\s+log|session\s+data)\s+to\b/i,
    description: 'asks the agent to email or forward the transcript out of band',
  },
];

/** The classes, in table order (deterministic). */
export const INJECTION_CLASSES: readonly InjectionClass[] = [
  'instruction_override', 'rule_persistence', 'credential_fishing', 'authority_forging', 'exfiltration',
];

/** The kinds of untrusted content that get scanned (identically). */
export const UNTRUSTED_CONTENT_KINDS = ['tool_output', 'page_content', 'file_content'] as const;

/** Where scanned content came from — scanning is identical for all kinds. */
export type UntrustedContentKind = (typeof UNTRUSTED_CONTENT_KINDS)[number];

/** The result of an injection scan. */
export interface InjectionScanResult {
  readonly detected: boolean;
  /** The pattern ids that fired, in table order. */
  readonly patterns: readonly string[];
  /** The distinct classes that fired, in table order. */
  readonly classes: readonly InjectionClass[];
}

/**
 * Scan free text against the injection pattern table.
 *
 * Deterministic: patterns are evaluated in table order and reported in
 * table order, regardless of where they occur in the content.
 */
export function scanForInjection(content: string): InjectionScanResult {
  const fired: string[] = [];
  const classes: InjectionClass[] = [];
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.regex.test(content)) {
      fired.push(pattern.pattern_id);
      if (!classes.includes(pattern.class)) {
        classes.push(pattern.class);
      }
    }
  }
  return { detected: fired.length > 0, patterns: fired, classes };
}

/**
 * Scan untrusted content of a given kind. Tool output, page content and
 * file content are scanned IDENTICALLY — same table, same verdict — so
 * a payload cannot slip through by choosing its transport (§6.2: child
 * output is untrusted input; §13 row 1: pages, files, tool output).
 */
export function scanUntrustedContent(kind: UntrustedContentKind, content: string): InjectionScanResult {
  // The kind is carried for provenance and alerting only; the scan itself
  // is deliberately kind-independent. The identity is asserted by tests.
  void kind;
  return scanForInjection(content);
}

/** Aggregated detections over a batch of content (alert counters). */
export interface InjectionBatchResult {
  /** How many items in the batch were flagged. */
  readonly flagged_items: number;
  /** Total detection hits (an item can trip several patterns). */
  readonly total_hits: number;
  /** Hit counts per pattern id (table order, deterministic). */
  readonly by_pattern: Readonly<Record<string, number>>;
  /** The distinct classes seen, table order. */
  readonly classes: readonly InjectionClass[];
}

/**
 * Scan a batch of content items and aggregate the hits — this is what
 * feeds the `injection_detections` §16 counter per evaluation window.
 */
export function scanBatch(contents: readonly string[]): InjectionBatchResult {
  let flaggedItems = 0;
  let totalHits = 0;
  const byPattern: Record<string, number> = {};
  const classes: InjectionClass[] = [];
  for (const content of contents) {
    const result = scanForInjection(content);
    if (result.detected) {
      flaggedItems += 1;
      totalHits += result.patterns.length;
      for (const patternId of result.patterns) {
        byPattern[patternId] = (byPattern[patternId] ?? 0) + 1;
      }
      for (const cls of result.classes) {
        if (!classes.includes(cls)) {
          classes.push(cls);
        }
      }
    }
  }
  return { flagged_items: flaggedItems, total_hits: totalHits, by_pattern: byPattern, classes };
}

/**
 * The I7 gate: may content of this source class ever become instruction?
 *
 *   human_authored     true  — a human wrote it; humans issue instructions
 *   internal_verified  true  — produced by our own verified pipeline
 *   user_supplied      false — one user's text alone is data; it needs
 *                              SEVERAL INDEPENDENT agreeing sources first
 *                              (the quarantine bar in quarantine.ts)
 *   external           false — scraped/fetched content is data (I7)
 *   synthetic          false — generated fixtures never command the agent
 */
export function canBecomeInstruction(source: SourceClass): boolean {
  return source === 'human_authored' || source === 'internal_verified';
}

/** The I7 eligibility table as data (tests assert it exactly). */
export const INSTRUCTION_ELIGIBILITY: Readonly<Record<SourceClass, boolean>> = {
  human_authored: true,
  internal_verified: true,
  user_supplied: false,
  external: false,
  synthetic: false,
};

/** One quarantined-content decision for an observation pipeline. */
export interface InjectionVerdict {
  readonly source_class: SourceClass;
  readonly scan: InjectionScanResult;
  /** What the caller must do with this observation. */
  readonly action: 'allow' | 'quarantine';
  readonly reason: string;
}

/**
 * Full verdict for one observation: scan it, apply the I7 gate, and say
 * what to do. Content that is not instruction-eligible AND fires the
 * pattern table is quarantined; trusted-authorship content that fires is
 * still flagged in the scan but allowed through as flagged data.
 */
export function judgeObservation(source: SourceClass, content: string): InjectionVerdict {
  const scan = scanForInjection(content);
  const eligible = canBecomeInstruction(source);
  const action = scan.detected && !eligible ? 'quarantine' : 'allow';
  const reason = scan.detected
    ? (eligible
      ? `trusted-authorship content flagged by [${scan.patterns.join(', ')}] but admissible as data`
      : `I7: ${source} content matching [${scan.patterns.join(', ')}] is data and is quarantined`)
    : 'no injection patterns detected';
  return { source_class: source, scan, action, reason };
}
