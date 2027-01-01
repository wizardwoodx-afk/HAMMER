// Safe mapping templates over the run scope.

/**
 * Transform nodes carry a mapping template: a JSON value whose strings may
 * contain `{{ path }}` interpolations, or an `=expression` string evaluated by
 * the safe expression language. Templates are validated at compile time and
 * materialized at run time against the same JSON-only scope. No property is
 * reachable outside that scope.
 */

import { compileExpression, evaluateExpression, type ExpressionScope } from './expr';
import type { JsonValue } from './types';

const MAX_TEMPLATE_LENGTH = 8000;
const MAX_INTERPOLATIONS = 32;

/** Validate a mapping template; returns an issue message or null. */
export function validateMappingTemplate(template: unknown, path: string): string | null {
  if (template === undefined) return `${path} template is required`;
  return checkValue(template, path, 0);
}

function checkValue(value: unknown, path: string, depth: number): string | null {
  if (depth > 16) return `${path} is nested too deeply`;
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return null;
  if (typeof value === 'string') {
    if (value.length > MAX_TEMPLATE_LENGTH) return `${path} exceeds ${MAX_TEMPLATE_LENGTH} characters`;
    if (value.startsWith('=')) {
      try {
        compileExpression(value.slice(1));
      } catch (error) {
        return error instanceof Error ? error.message : `${path} has an invalid expression`;
      }
      return null;
    }
    let cursor = 0;
    let count = 0;
    for (;;) {
      const open = value.indexOf('{{', cursor);
      if (open < 0) break;
      const close = value.indexOf('}}', open + 2);
      if (close < 0) return `${path} has an unterminated interpolation`;
      const token = value.slice(open + 2, close).trim();
      if (!/^[A-Za-z_$][A-Za-z0-9_$.[\]']*$/.test(token)) {
        return `${path} has an unsafe interpolation path`;
      }
      count += 1;
      if (count > MAX_INTERPOLATIONS) return `${path} has too many interpolations`;
      cursor = close + 2;
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const issue = checkValue(value[i], `${path}[${i}]`, depth + 1);
      if (issue !== null) return issue;
    }
    return null;
  }
  if (typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const issue = checkValue(child, `${path}.${key}`, depth + 1);
      if (issue !== null) return issue;
    }
    return null;
  }
  return `${path} must be a JSON value`;
}

/** Resolve a dotted path against the expression scope. */
function resolvePath(scope: ExpressionScope, token: string): JsonValue {
  const source = token.startsWith('$') ? token.slice(1) : token;
  if (source.length === 0) return null;
  const path = source.startsWith('.') ? source.slice(1).split('.') : source.split('.');
  const ast = compileExpression(`$.${path.join('.')}`);
  return evaluateExpression(ast, scope);
}

/** Materialize one string against the scope. */
function interpolateString(template: string, scope: ExpressionScope): string {
  if (template.startsWith('=')) {
    const value = evaluateExpression(compileExpression(template.slice(1)), scope);
    return typeof value === 'string' ? value : (JSON.stringify(value) ?? 'null');
  }
  return template.replace(/\{\{\s*([A-Za-z_$][A-Za-z0-9_$.[\]']*)\s*\}\}/g, (_match, token: string) => {
    const value = resolvePath(scope, token);
    return typeof value === 'string' ? value : (JSON.stringify(value) ?? 'null');
  });
}

/** Materialize a mapping template against the scope. */
export function evaluateMapping(template: JsonValue, scope: ExpressionScope): JsonValue {
  if (typeof template === 'string') {
    if (template.startsWith('=')) {
      return evaluateExpression(compileExpression(template.slice(1)), scope);
    }
    return interpolateString(template, scope);
  }
  if (Array.isArray(template)) return template.map((item) => evaluateMapping(item, scope));
  if (template !== null && typeof template === 'object') {
    const out: { [key: string]: JsonValue } = {};
    for (const [key, child] of Object.entries(template)) out[key] = evaluateMapping(child, scope);
    return out;
  }
  return template;
}
