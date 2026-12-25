/**
 * Harness prompt-template rendering (L4): mustache-lite `{{slot}}`
 * interpolation with strict slot validation so a variant with a malformed
 * template fails at validation time, not mid-episode.
 */

const SLOT_RE = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;

/** Extract slot names from a template (deduplicated, in order). */
export function extractSlots(template: string): string[] {
  const slots: string[] = [];
  for (const m of template.matchAll(SLOT_RE)) {
    const name = m[1]!;
    if (!slots.includes(name)) slots.push(name);
  }
  return slots;
}

/** Validate that every slot in `template` is provided by `available`. */
export function validateTemplate(template: string, available: ReadonlySet<string>): { ok: boolean; missing: string[] } {
  const missing = extractSlots(template).filter((s) => !available.has(s));
  return { ok: missing.length === 0, missing };
}

/**
 * Render a template. Unknown slots throw; values are stringified without
 * HTML escaping (LLM prompts are not HTML). Supports `{{slot}}` and
 * `{{#if slot}}...{{/if}}` conditional blocks.
 */
export function renderTemplate(template: string, vars: Record<string, unknown>): string {
  // conditional blocks first
  let out = template.replace(/\{\{#if\s+([a-zA-Z0-9_.]+)\s*\}\}([\s\S]*?)\{\{\/if\}\}/g, (_m, name: string, body: string) => {
    const v = resolveVar(vars, name);
    return truthy(v) ? body : '';
  });
  out = out.replace(SLOT_RE, (_m, name: string) => {
    const v = resolveVar(vars, name);
    if (v === undefined) throw new Error(`template slot '${name}' has no value`);
    if (v === null) return '';
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
  });
  return out;
}

/** Render with defaults: missing slots render as empty string instead of throwing. */
export function renderTemplateLenient(template: string, vars: Record<string, unknown>): string {
  return template.replace(/\{\{#if\s+([a-zA-Z0-9_.]+)\s*\}\}([\s\S]*?)\{\{\/if\}\}/g, (_m, name: string, body: string) => {
    const v = resolveVar(vars, name);
    return truthy(v) ? body : '';
  }).replace(SLOT_RE, (_m, name: string) => {
    const v = resolveVar(vars, name);
    if (v === null || v === undefined) return '';
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
  });
}

function truthy(v: unknown): boolean {
  return v !== undefined && v !== null && v !== false && v !== '' && !(Array.isArray(v) && v.length === 0);
}

/** Resolve dotted paths ('a.b.c') against nested vars. */
function resolveVar(vars: Record<string, unknown>, path: string): unknown {
  let cursor: unknown = vars;
  for (const seg of path.split('.')) {
    if (cursor === null || typeof cursor !== 'object') return undefined;
    cursor = (cursor as Record<string, unknown>)[seg];
  }
  return cursor;
}
