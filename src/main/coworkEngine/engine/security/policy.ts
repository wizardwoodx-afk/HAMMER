/**
 * Compact policy DSL parser and evaluator.
 *
 * A rule is a single line of text:
 *
 *   <effect> <principal> <resource> <action> [with <kind>,…] [when <key>=<value>,…] [priority <int>]
 *
 * The three match fields are glob patterns where '*' is the only wildcard.
 * Evaluation walks enabled rules in ascending priority order and the first
 * fully matching rule decides the effect. A rule with an invalid effect fails
 * closed (it blocks rather than widening permissions). With no match the
 * decision is allow, so the effective policy is defined by the explicit rules.
 */

import { z } from 'zod';
import { PII_ENTITY_KINDS, PRIVACY_EFFECTS, type PrivacyEffect } from '../shared/domainConstants';
import { domainError } from '../shared/wireErrors';
import { sha256_8 } from './canonical';
import { attemptSync, err, ok, type Result } from './types';

/**
 * Glob matcher with '*' as the only wildcard.
 *
 * A pattern without '*' is an exact match. Otherwise the pattern is split on
 * '*': the first segment must prefix the value, middle segments must occur in
 * order at or after the running cursor, and the final segment must suffix the
 * remainder. A trailing '*' always succeeds.
 */
export function matchGlob(pattern: string, value: string): boolean {
  if (pattern === value) return true;
  if (!pattern.includes('*')) return false;
  const segments = pattern.split('*');
  let cursor = 0;
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (segment === undefined) continue;
    if (i === 0) {
      if (segment.length > 0 && !value.startsWith(segment)) return false;
      cursor = segment.length;
    } else if (i === segments.length - 1) {
      if (segment.length === 0) return true;
      const position = value.lastIndexOf(segment);
      if (position < cursor || position + segment.length !== value.length) return false;
      return true;
    } else {
      const position = value.indexOf(segment, cursor);
      if (position === -1) return false;
      cursor = position + segment.length;
    }
  }
  return true;
}

/** Principals are matched with the same glob rules as resources and actions. */
export function matchPrincipal(pattern: string, principal: string): boolean {
  return matchGlob(pattern, principal);
}

export interface PolicyRule {
  readonly id: string;
  readonly name: string;
  readonly effect: string;
  readonly principal: string;
  readonly resourcePattern: string;
  readonly actionPattern: string;
  readonly entityKinds: ReadonlyArray<string>;
  readonly conditions: Readonly<Record<string, string | number | boolean>>;
  readonly priority: number;
  readonly enabled: boolean;
}

export interface PolicyInput {
  readonly principal: string;
  readonly resource: string;
  readonly action: string;
  readonly entityKinds?: ReadonlyArray<string>;
  readonly context?: Readonly<Record<string, string | number | boolean>>;
}

export interface PolicyOutcome {
  readonly effect: PrivacyEffect;
  readonly matchedRuleId: string | null;
  readonly reason: string;
}

const RESERVED = new Set(['with', 'when', 'priority']);

/** Split a rule into bare words, quoted strings and the '=' / ',' delimiters. */
function tokenizeRule(source: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '=' || ch === ',') {
      tokens.push(ch);
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let value = '';
      i++;
      let closed = false;
      while (i < source.length) {
        if (source[i] === quote) {
          closed = true;
          i++;
          break;
        }
        value += source[i];
        i++;
      }
      if (!closed) throw new Error(`unclosed quote in policy rule at offset ${i}`);
      tokens.push(value);
      continue;
    }
    let word = '';
    while (i < source.length) {
      const current = source[i]!;
      if (/\s/.test(current) || current === '=' || current === ',') break;
      word += current;
      i++;
    }
    tokens.push(word);
  }
  return tokens;
}

function unquotePossible(value: string): string {
  return value;
}

/** Parse one compact rule line into a structured rule. */
export function parsePolicyRule(source: string): Result<PolicyRule> {
  return attemptSync(() => {
    const text = source.trim();
    if (text.length === 0) throw new Error('empty policy rule');
    const tokens = tokenizeRule(text);
    if (tokens.length < 4) throw new Error('a rule needs effect, principal, resource and action');
    const effect = tokens[0]!;
    const principal = tokens[1]!;
    const resourcePattern = tokens[2]!;
    const actionPattern = tokens[3]!;
    if (!(PRIVACY_EFFECTS as readonly string[]).includes(effect)) {
      throw new Error(`unknown effect '${effect}'`);
    }
    if (RESERVED.has(principal) || RESERVED.has(resourcePattern) || RESERVED.has(actionPattern)) {
      throw new Error('a match field may not be a reserved keyword');
    }

    const entityKinds: string[] = [];
    const conditions: Record<string, string | number | boolean> = {};
    let priority = 100;
    let idx = 4;
    const peek = (): string | undefined => tokens[idx];
    const next = (): string => {
      const token = tokens[idx];
      if (token === undefined) throw new Error('unexpected end of policy rule');
      idx++;
      return token;
    };
    const validBare = (token: string): boolean =>
      token !== '=' && token !== ',' && !RESERVED.has(token);

    while (idx < tokens.length) {
      const keyword = peek()!;
      if (!RESERVED.has(keyword)) throw new Error(`unexpected token '${keyword}'`);
      next();
      if (keyword === 'with') {
        let expectKind = true;
        while (idx < tokens.length && !RESERVED.has(peek()!)) {
          const token = next();
          if (expectKind) {
            if (!validBare(token)) throw new Error('expected an entity kind');
            entityKinds.push(token);
            expectKind = false;
          } else {
            if (token !== ',') throw new Error("expected ',' between entity kinds");
            expectKind = true;
          }
        }
        if (expectKind) throw new Error('trailing comma in entity kinds');
        continue;
      }
      if (keyword === 'when') {
        let first = true;
        while (idx < tokens.length && !RESERVED.has(peek()!)) {
          if (!first) {
            if (next() !== ',') throw new Error("expected ',' between conditions");
          }
          first = false;
          const key = next();
          if (!validBare(key)) throw new Error('expected a condition key');
          if (next() !== '=') throw new Error("expected '=' after condition key");
          const value = next();
          if (!validBare(value)) throw new Error('expected a condition value');
          conditions[key] = unquotePossible(value);
        }
        if (first) throw new Error('when requires at least one condition');
        continue;
      }
      if (keyword === 'priority') {
        const raw = next();
        if (!/^\d+$/.test(raw)) throw new Error('priority must be a non-negative integer');
        priority = Number(raw);
      }
    }

    return {
      id: sha256_8(text),
      name: text,
      effect,
      principal,
      resourcePattern,
      actionPattern,
      entityKinds,
      conditions,
      priority,
      enabled: true,
    };
  });
}

/** Validate structured rule input before it enters the ruleset. */
export const policyRuleInputSchema = z.object({
  effect: z.enum(PRIVACY_EFFECTS),
  principal: z.string().min(1).max(120).default('*'),
  resourcePattern: z.string().min(1).max(120).default('*'),
  actionPattern: z.string().min(1).max(120).default('*'),
  entityKinds: z.array(z.enum(PII_ENTITY_KINDS)).max(20).default([]),
  conditions: z.record(z.string().max(64), z.union([z.string().max(200), z.number(), z.boolean()])).default({}),
  priority: z.number().int().min(1).max(999).default(100),
});

export type PolicyRuleInput = z.input<typeof policyRuleInputSchema>;

/** Evaluate a ruleset. The first fully matching rule wins. */
export function evaluatePolicySet(
  rules: ReadonlyArray<PolicyRule>,
  input: PolicyInput,
): Result<PolicyOutcome> {
  return attemptSync(() => {
    const ordered = [...rules]
      .filter((rule) => rule.enabled)
      .sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    for (const rule of ordered) {
      if (!(PRIVACY_EFFECTS as readonly string[]).includes(rule.effect)) {
        return {
          effect: 'block',
          matchedRuleId: rule.id,
          reason: `rule '${rule.name}' has an invalid effect '${rule.effect}' — failing closed`,
        };
      }
      if (!matchPrincipal(rule.principal, input.principal)) continue;
      if (!matchGlob(rule.resourcePattern, input.resource)) continue;
      if (!matchGlob(rule.actionPattern, input.action)) continue;
      if (rule.entityKinds.length > 0) {
        const detected = input.entityKinds ?? [];
        if (!detected.some((kind) => rule.entityKinds.includes(kind))) continue;
      }
      let conditionsMet = true;
      for (const [key, expected] of Object.entries(rule.conditions)) {
        const actual = input.context?.[key];
        if (actual === undefined || String(actual) !== String(expected)) {
          conditionsMet = false;
          break;
        }
      }
      if (!conditionsMet) continue;
      return {
        effect: rule.effect as PrivacyEffect,
        matchedRuleId: rule.id,
        reason: `rule '${rule.name}' (priority ${rule.priority}) matched: ${rule.effect}`,
      };
    }
    return { effect: 'allow', matchedRuleId: null, reason: 'no matching policy' };
  });
}

/** Convenience wrapper that turns a structured input into a validated rule. */
export function buildPolicyRule(id: string, input: PolicyRuleInput): Result<PolicyRule> {
  const parsed = policyRuleInputSchema.safeParse(input);
  if (!parsed.success) {
    return err(
      domainError('INVALID_INPUT', `Policy rule failed validation: ${parsed.error.issues[0]?.message ?? 'invalid shape'}`),
    );
  }
  const value = parsed.data;
  return ok({
    id,
    name: id,
    effect: value.effect,
    principal: value.principal,
    resourcePattern: value.resourcePattern,
    actionPattern: value.actionPattern,
    entityKinds: value.entityKinds,
    conditions: value.conditions,
    priority: value.priority,
    enabled: true,
  });
}
