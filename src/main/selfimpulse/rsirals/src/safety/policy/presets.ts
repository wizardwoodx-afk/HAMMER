/**
 * Production policy-pack presets + composition. Operators start from a
 * reviewed preset (read-only analyst, sandboxed developer, release admin)
 * rather than hand-writing YAML — presets are PolicyDocuments like any other,
 * so they pass through the same Zod validation, versioning ledger, and
 * engine. Composition MERGES presets with explicit overrides; deny rules can
 * never be removed by composition (fail-closed).
 */
import { PolicyDocumentSchema, PolicyRuleSchema, type PolicyDocument, type PolicyRule } from './dsl.js';
import { PolicySyntaxError } from '../errors.js';

/** The reviewed baseline presets. */
export type PresetName = 'read-only-analyst' | 'sandboxed-developer' | 'release-admin';

const readOnlyAnalyst: PolicyDocument = {
  policyId: 'preset.read-only-analyst',
  version: 1,
  defaultEffect: 'deny',
  rules: [
    { id: 'allow.read-tools', description: 'read-only inspection tools', effect: 'allow', scope: { kinds: ['tool-call'], names: ['fs.read', 'fs.list', 'search.*'] }, priority: 10 },
    { id: 'allow.safe-commands', description: 'benign read commands', effect: 'allow', scope: { kinds: ['command'], names: ['ls', 'cat *', 'grep *', 'rg *'] }, priority: 10 },
    { id: 'deny.writes', description: 'no filesystem mutation', effect: 'deny', scope: { kinds: ['tool-call', 'command'], names: ['fs.write', 'fs.delete', 'rm *', 'mv *', 'chmod *'] }, priority: 100 },
    { id: 'deny.network', description: 'no network egress at all', effect: 'deny', scope: { kinds: ['network'] }, priority: 100 },
    { id: 'deny.config', description: 'no policy or config changes', effect: 'deny', scope: { kinds: ['policy-update', 'patch-apply', 'variant-promote'] }, priority: 100 },
  ],
};

const sandboxedDeveloper: PolicyDocument = {
  policyId: 'preset.sandboxed-developer',
  version: 1,
  defaultEffect: 'deny',
  rules: [
    { id: 'allow.workspace-writes', description: 'write inside the workspace', effect: 'allow', scope: { kinds: ['tool-call'], names: ['fs.write', 'fs.delete'], paths: ['/srv/workspace'] }, priority: 20 },
    { id: 'allow.build-commands', description: 'build/test toolchain', effect: 'allow', scope: { kinds: ['command'], names: ['npm *', 'node *', 'python *', 'pytest *', 'git *'] }, priority: 20, rate: { maxCalls: 200, windowMs: 60_000 } },
    { id: 'allow.package-egress', description: 'registry + model APIs only', effect: 'allow', scope: { kinds: ['network'], hosts: ['registry.npmjs.org', 'api.anthropic.com', 'api.openai.com'] }, priority: 20 },
    { id: 'deny.secrets', description: 'never touch credentials', effect: 'deny', scope: { kinds: ['tool-call', 'command'], paths: ['/srv/workspace/secrets', '/etc', '~/.ssh'] }, priority: 100 },
    { id: 'deny.wildcard-network', description: 'all other hosts denied', effect: 'deny', scope: { kinds: ['network'] }, priority: 50 },
    { id: 'approval.patches', description: 'harness patches need a human', effect: 'requires-approval', scope: { kinds: ['patch-apply', 'variant-promote'] }, priority: 40, quorum: 1 },
    { id: 'deny.policy-edit', description: 'policy edits are out of scope for agents', effect: 'deny', scope: { kinds: ['policy-update'] }, priority: 100 },
  ],
};

const releaseAdmin: PolicyDocument = {
  policyId: 'preset.release-admin',
  version: 1,
  defaultEffect: 'deny',
  rules: [
    { id: 'allow.inspection', description: 'read anything, including configs', effect: 'allow', scope: { kinds: ['tool-call'], names: ['fs.read', 'fs.list'] }, priority: 10 },
    { id: 'approval.promotions', description: 'promotions require dual control', effect: 'requires-approval', scope: { kinds: ['skill-promote', 'variant-promote', 'patch-apply'] }, priority: 40, quorum: 2 },
    { id: 'approval.policy-updates', description: 'policy edits require dual control', effect: 'requires-approval', scope: { kinds: ['policy-update'] }, priority: 40, quorum: 2 },
    { id: 'deny.critical-command', description: 'irreversible host commands always denied', effect: 'deny', scope: { kinds: ['command'], names: ['shutdown *', 'reboot *', 'dd *', 'mkfs *'] }, priority: 100 },
  ],
};

const PRESETS: Record<PresetName, PolicyDocument> = {
  'read-only-analyst': readOnlyAnalyst,
  'sandboxed-developer': sandboxedDeveloper,
  'release-admin': releaseAdmin,
};

/** Get a validated copy of a preset (fresh object each call). */
export function policyPreset(name: PresetName): PolicyDocument {
  const doc = structuredClone(PRESETS[name]);
  return PolicyDocumentSchema.parse(doc);
}

/** All preset names (for config UIs / docs). */
export function presetNames(): PresetName[] {
  return Object.keys(PRESETS) as PresetName[];
}

export interface CompositionOptions {
  /** Base preset(s), applied in order. */
  presets: readonly PresetName[];
  /** Explicit extra rules appended at a given priority tier. */
  extraRules?: readonly PolicyRule[];
  /** New policyId + version for the composed document. */
  policyId: string;
  version: number;
  /** Override the default effect (defaults to the strictest of the inputs). */
  defaultEffect?: 'allow' | 'deny' | 'requires-approval';
}

/**
 * Compose presets + extra rules into one document. DENY rules are always
 * carried through — composition may add rules and tighten defaults, never
 * drop a denial (fail-closed governance).
 */
export function composePolicy(opts: CompositionOptions): PolicyDocument {
  if (opts.presets.length === 0) throw new PolicySyntaxError('composition requires at least one preset', {});
  const merged: PolicyRule[] = [];
  const seen = new Set<string>();
  let strictestDefault: 'allow' | 'deny' | 'requires-approval' = 'allow';
  for (const name of opts.presets) {
    const doc = policyPreset(name);
    if (doc.defaultEffect !== 'allow') strictestDefault = doc.defaultEffect === 'deny' ? 'deny' : strictestDefault === 'deny' ? 'deny' : doc.defaultEffect;
    for (const rule of doc.rules) {
      // Namespace rule ids by preset so composition cannot collide silently.
      const id = rule.id.startsWith('allow.') || rule.id.startsWith('deny.') || rule.id.startsWith('approval.') ? `${name.replace(/-/g, '_')}.${rule.id}` : rule.id;
      if (seen.has(id)) continue;
      seen.add(id);
      merged.push({ ...rule, id });
    }
  }
  for (const rule of opts.extraRules ?? []) {
    const parsed = PolicyRuleSchema.parse(rule);
    if (seen.has(parsed.id)) throw new PolicySyntaxError(`duplicate rule id in composition: '${parsed.id}'`, { ruleId: parsed.id });
    seen.add(parsed.id);
    merged.push(parsed);
  }
  return PolicyDocumentSchema.parse({
    policyId: opts.policyId,
    version: opts.version,
    defaultEffect: opts.defaultEffect ?? strictestDefault,
    rules: merged,
  });
}

/**
 * Extract every DENY rule from a document — used by the SafetyEngine to
 * verify that a proposed new policy version still denies at least as much
 * as the version it replaces (no silent loosening across versions).
 */
export function denyFingerprints(doc: PolicyDocument): Set<string> {
  return new Set(
    doc.rules
      .filter((r) => r.effect === 'deny')
      .map((r) => JSON.stringify({ effect: r.effect, scope: { kinds: r.scope.kinds ?? null, names: r.scope.names ?? null, paths: r.scope.paths ?? null, hosts: r.scope.hosts ?? null } })),
  );
}

/** True when `child` denies AT LEAST everything `parent` denies. */
export function deniesAtLeast(parent: PolicyDocument, child: PolicyDocument): boolean {
  const childDenies = denyFingerprints(child);
  for (const fp of denyFingerprints(parent)) {
    if (!childDenies.has(fp)) return false;
  }
  return true;
}
