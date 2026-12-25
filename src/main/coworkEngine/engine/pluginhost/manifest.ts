// Manifest and bundle validation. The manifest is the trust boundary's front
// door: it declares identity, capability requests, engine compatibility, the
// entry graph and the tools a plugin exposes. Validation is collect-all so a
// caller sees every problem in one pass. A request may be risky but valid;
// narrowing it to a grant is a separate decision.

import { budgetRequestIssues } from './budgets';
import { PLUGIN_ERROR_CODES } from './errors';
import { canonicalJson, isFiniteNumber, isJsonArray, isJsonObject, isString, isStringArray } from './json';
import { isValidName, isValidPluginId, isValidTag, isValidVersion, namespaceEscapeIssue } from './ids';
import { engineRangeSatisfies, isParseableRange, PLUGIN_HOST_ENGINE_VERSION } from './semver';
import type {
  CapabilityRequest, JsonObject, JsonValue, OpNode, PluginBundle,
  PluginGraph, PluginManifest
} from './types';
import { CAPABILITY_NAMES, OP_KIND_CAPABILITY, OP_KINDS } from './types';

export interface ManifestIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export interface ManifestValidationOptions {
  /** Engine version checked against `compat.engine` (default: this host's line). */
  readonly engineVersion?: string;
}

export type ManifestValidation =
  | { readonly ok: true; readonly manifest: PluginManifest }
  | { readonly ok: false; readonly issues: readonly ManifestIssue[] };

export type BundleValidation =
  | { readonly ok: true; readonly bundle: PluginBundle }
  | { readonly ok: false; readonly issues: readonly ManifestIssue[] };

const RISK_LEVELS: readonly string[] = Object.freeze(['low', 'medium', 'high']);
const TOOL_CATEGORIES: readonly string[] = Object.freeze([
  'data', 'text', 'analysis', 'integration', 'system', 'communication', 'navigation'
]);
const PARAM_TYPES: readonly string[] = Object.freeze([
  'string', 'number', 'boolean', 'enum', 'path', 'json', 'url', 'secret_ref'
]);
const LOOPBACK_HOSTS: readonly string[] = Object.freeze(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function validateManifest(
  value: JsonValue | undefined,
  options: ManifestValidationOptions = {}
): ManifestValidation {
  const issues: ManifestIssue[] = [];
  const issue = (path: string, code: string, message: string): void => {
    issues.push({ path, code, message });
  };
  const engineVersion = options.engineVersion ?? PLUGIN_HOST_ENGINE_VERSION;

  if (!isJsonObject(value)) {
    return { ok: false, issues: [{ path: '$', code: 'not_object', message: 'manifest must be a JSON object' }] };
  }
  const manifest = value as JsonObject;

  const id = manifest['id'];
  if (!isString(id)) issue('id', 'missing', 'id (plugin slug) is required');
  else if (!isValidPluginId(id)) {
    issue('id', 'bad_slug', "id must match [a-z][a-z0-9-]{1,63}, be lowercase, and not be the reserved name 'host'");
  }

  const version = manifest['version'];
  if (!isString(version)) issue('version', 'missing', 'version (semver) is required');
  else if (!isValidVersion(version)) issue('version', 'bad_semver', `version must be semver like 1.0.0 (got '${version}')`);

  requireString(manifest, 'displayName', issues, 1, 128);
  requireString(manifest, 'description', issues, 1, 2048);
  requireString(manifest, 'author', issues, 1, 128);

  const homepage = manifest['homepage'];
  if (homepage !== undefined && !isString(homepage)) issue('homepage', 'bad_type', 'homepage must be a string when present');

  const capabilities = manifest['capabilities'];
  if (capabilities === undefined) issue('capabilities', 'missing', 'capabilities array is required (may be empty)');
  else if (!isJsonArray(capabilities)) issue('capabilities', 'bad_type', 'capabilities must be an array');
  else {
    const seen = new Set<string>();
    capabilities.forEach((capability, index) => {
      const path = `capabilities[${index}]`;
      if (!isJsonObject(capability)) {
        issue(path, 'bad_type', 'each capability request must be an object');
        return;
      }
      const name = capability['capability'];
      if (!isString(name) || !CAPABILITY_NAMES.includes(name as CapabilityRequest['capability'])) {
        issue(`${path}.capability`, 'unknown_capability', `capability must be one of: ${CAPABILITY_NAMES.join(', ')}`);
        return;
      }
      if (seen.has(name)) issue(path, 'duplicate', `duplicate capability request for '${name}'`);
      seen.add(name);
      issues.push(...validateCapabilityRequest(isString(id) ? id : undefined, name, capability, path));
    });
  }

  const compat = manifest['compat'];
  if (!isJsonObject(compat)) issue('compat', 'missing', 'compat object with an engine range is required');
  else {
    const engine = compat['engine'];
    if (!isString(engine) || engine.length === 0) issue('compat.engine', 'missing', 'compat.engine range string is required');
    else if (!isParseableRange(engine)) issue('compat.engine', 'bad_range', `compat.engine is not a parseable semver range (got '${engine}')`);
    else if (!engineRangeSatisfies(engine, engineVersion)) {
      issue(
        'compat.engine', PLUGIN_ERROR_CODES.engineIncompatible,
        `plugin requires engine '${engine}' but this host is ${engineVersion}`
      );
    }
  }

  const entry = manifest['entry'];
  if (!isJsonObject(entry)) issue('entry', 'missing', 'entry descriptor is required');
  else {
    if (entry['kind'] !== 'op-graph') {
      issue('entry.kind', 'bad_kind', "entry.kind must be 'op-graph' — plugins are data-driven graphs, not executables");
    }
    const main = entry['main'];
    if (!isString(main) || !isValidName(main)) issue('entry.main', 'bad_name', 'entry.main must name a graph (lowercase dotted/hyphen slug)');
    for (const hook of ['onActivate', 'onDeactivate', 'onMessage'] as const) {
      const hookValue = entry[hook];
      if (hookValue !== undefined && (!isString(hookValue) || !isValidName(hookValue))) {
        issue(`entry.${hook}`, 'bad_name', `entry.${hook} must name a graph when present`);
      }
    }
  }

  const tools = manifest['tools'];
  if (tools === undefined) issue('tools', 'missing', 'tools array is required (may be empty)');
  else if (!isJsonArray(tools)) issue('tools', 'bad_type', 'tools must be an array');
  else {
    const seenNames = new Set<string>();
    tools.forEach((tool, index) => issues.push(...validateTool(tool, `tools[${index}]`, seenNames)));
  }

  const tags = manifest['tags'];
  if (tags !== undefined) {
    if (!isStringArray(tags)) issue('tags', 'bad_type', 'tags must be an array of strings');
    else {
      tags.forEach((tag, index) => {
        if (!isValidTag(tag)) issue(`tags[${index}]`, 'bad_tag', `tag must be a lowercase slug (got '${tag}')`);
      });
    }
  }

  const budgets = manifest['budgets'];
  if (budgets !== undefined) {
    if (!isJsonObject(budgets)) issue('budgets', 'bad_type', 'budgets must be an object when present');
    else {
      for (const message of budgetRequestIssues(budgets as Record<string, number>)) {
        issue('budgets', 'budget_clamped', message);
      }
    }
  }

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, manifest: value as unknown as PluginManifest };
}

function validateCapabilityRequest(
  pluginId: string | undefined, name: string, capability: JsonObject, path: string
): ManifestIssue[] {
  const issues: ManifestIssue[] = [];
  const issue = (p: string, code: string, message: string): void => { issues.push({ path: p, code, message }); };

  switch (name) {
    case 'storage': {
      const namespace = capability['namespace'];
      if (!isString(namespace)) issue(`${path}.namespace`, 'missing', 'storage.namespace is required');
      else if (pluginId !== undefined) {
        const escape = namespaceEscapeIssue(pluginId, namespace);
        if (escape !== null) issue(`${path}.namespace`, 'namespace_escape', escape);
      }
      const maxEntries = capability['maxEntries'];
      if (maxEntries !== undefined && (!isFiniteNumber(maxEntries) || maxEntries < 1 || maxEntries > 100_000)) {
        issue(`${path}.maxEntries`, 'bad_range', 'storage.maxEntries must be a number in [1, 100000]');
      }
      break;
    }
    case 'timer': {
      const maxDelayMs = capability['maxDelayMs'];
      if (!isFiniteNumber(maxDelayMs) || maxDelayMs < 1 || maxDelayMs > 60_000) {
        issue(`${path}.maxDelayMs`, 'bad_range', 'timer.maxDelayMs must be a number in [1, 60000]');
      }
      const maxPending = capability['maxPending'];
      if (maxPending !== undefined && (!isFiniteNumber(maxPending) || maxPending < 1 || maxPending > 64)) {
        issue(`${path}.maxPending`, 'bad_range', 'timer.maxPending must be a number in [1, 64]');
      }
      break;
    }
    case 'net-loopback': {
      const prefixes = capability['urlPrefixes'];
      if (!isStringArray(prefixes) || prefixes.length === 0) {
        issue(`${path}.urlPrefixes`, 'missing', 'net-loopback requires a non-empty urlPrefixes allowlist');
        break;
      }
      prefixes.forEach((prefix, index) => {
        if (parseLoopbackPrefix(prefix) === null) {
          issue(
            `${path}.urlPrefixes[${index}]`, 'not_loopback',
            `prefix '${prefix}' is not a loopback http(s) prefix (host must be 127.0.0.1, localhost, or [::1])`
          );
        }
      });
      const quota = capability['maxRequestsPerInvoke'];
      if (quota !== undefined && (!isFiniteNumber(quota) || quota < 1 || quota > 64)) {
        issue(`${path}.maxRequestsPerInvoke`, 'bad_range', 'net-loopback.maxRequestsPerInvoke must be in [1, 64]');
      }
      break;
    }
    case 'tools': {
      const allow = capability['allow'];
      if (!isStringArray(allow) || allow.length === 0) {
        issue(`${path}.allow`, 'missing', 'tools requires a non-empty allow list of host tool names');
        break;
      }
      allow.forEach((tool, index) => {
        if (!tool.startsWith('host.')) issue(`${path}.allow[${index}]`, 'bad_name', `host tool names must be prefixed 'host.' (got '${tool}')`);
      });
      break;
    }
    case 'events': {
      const publish = capability['publish'];
      const subscribe = capability['subscribe'];
      if (!isStringArray(publish)) issue(`${path}.publish`, 'missing', 'events.publish must be an array of topic patterns');
      if (!isStringArray(subscribe)) issue(`${path}.subscribe`, 'missing', 'events.subscribe must be an array of topic patterns');
      const checkPatterns = (patterns: string[], prefix: string): void => {
        patterns.forEach((pattern, index) => {
          if (!isValidTopicPattern(pattern)) {
            issue(`${prefix}[${index}]`, 'bad_topic', `topic pattern '${pattern}' must use [a-z0-9._-] segments with * / # wildcards`);
          }
        });
      };
      if (isStringArray(publish)) checkPatterns(publish, `${path}.publish`);
      if (isStringArray(subscribe)) checkPatterns(subscribe, `${path}.subscribe`);
      break;
    }
    case 'secrets-ref': {
      const refs = capability['refs'];
      if (!isStringArray(refs)) {
        issue(`${path}.refs`, 'missing', 'secrets-ref requires an explicit refs list');
        break;
      }
      refs.forEach((ref, index) => {
        if (!ref.startsWith('sec_')) issue(`${path}.refs[${index}]`, 'bad_ref', `vault refs must be prefixed 'sec_' (got '${ref}')`);
      });
      break;
    }
  }
  return issues;
}

function isValidTopicPattern(pattern: string): boolean {
  if (pattern.length === 0 || pattern.length > 128) return false;
  const segments = pattern.split('.');
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (segment === '*' || segment === '#') {
      if (segment === '#' && i !== segments.length - 1) return false;
      continue;
    }
    if (!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(segment)) return false;
  }
  return true;
}

function parseLoopbackPrefix(prefix: string): { readonly scheme: string; readonly port: string | null } | null {
  if (!prefix.startsWith('http://') && !prefix.startsWith('https://')) return null;
  const scheme = prefix.startsWith('https://') ? 'https' : 'http';
  const rest = prefix.slice(scheme.length + 3);
  const slash = rest.indexOf('/');
  const authority = slash === -1 ? rest : rest.slice(0, slash);
  if (slash === 0) return null;
  const colon = authority.lastIndexOf(':');
  const host = colon === -1 ? authority : authority.slice(0, colon);
  const port = colon === -1 ? null : authority.slice(colon + 1);
  if (!LOOPBACK_HOSTS.includes(host.toLowerCase())) return null;
  if (port !== null && !/^\d{1,5}$/.test(port)) return null;
  return { scheme, port };
}

function validateTool(tool: JsonValue, path: string, seenNames: Set<string>): ManifestIssue[] {
  const issues: ManifestIssue[] = [];
  const issue = (p: string, code: string, message: string): void => { issues.push({ path: p, code, message }); };
  if (!isJsonObject(tool)) {
    issue(path, 'bad_type', 'tool declaration must be an object');
    return issues;
  }
  const name = tool['name'];
  if (!isString(name)) issue(`${path}.name`, 'missing', 'tool name is required');
  else if (!isValidName(name)) issue(`${path}.name`, 'bad_name', `tool name must be a lowercase dotted/hyphen slug (got '${name}')`);
  else if (seenNames.has(name)) issue(`${path}.name`, 'duplicate', `duplicate tool name '${name}' within the plugin`);
  else seenNames.add(name);

  requireString(tool, 'description', issues, 1, 1024, path);

  const graph = tool['graph'];
  if (!isString(graph) || !isValidName(graph)) issue(`${path}.graph`, 'bad_name', 'tool.graph must name a graph in this bundle');

  const riskClass = tool['riskClass'];
  if (!isString(riskClass) || !RISK_LEVELS.includes(riskClass)) {
    issue(`${path}.riskClass`, 'bad_risk', `riskClass must be one of: ${RISK_LEVELS.join(', ')}`);
  }

  if (typeof tool['readOnly'] !== 'boolean') issue(`${path}.readOnly`, 'missing', 'tool.readOnly boolean is required');

  const parameters = tool['parameters'];
  if (parameters !== undefined && isJsonArray(parameters)) {
    parameters.forEach((parameter, index) => issues.push(...validateParamSpec(parameter, `${path}.parameters[${index}]`)));
  } else if (parameters !== undefined) {
    issue(`${path}.parameters`, 'bad_type', 'parameters must be an array of ParamSpec objects');
  }

  const category = tool['category'];
  if (category !== undefined && (!isString(category) || !TOOL_CATEGORIES.includes(category))) {
    issue(`${path}.category`, 'bad_category', `category must be one of: ${TOOL_CATEGORIES.join(', ')}`);
  }
  return issues;
}

function validateParamSpec(parameter: JsonValue, path: string): ManifestIssue[] {
  const issues: ManifestIssue[] = [];
  const issue = (p: string, code: string, message: string): void => { issues.push({ path: p, code, message }); };
  if (!isJsonObject(parameter)) {
    issue(path, 'bad_type', 'parameter spec must be an object');
    return issues;
  }
  const name = parameter['name'];
  if (!isString(name) || name.length === 0) issue(`${path}.name`, 'missing', 'parameter name is required');
  const type = parameter['type'];
  if (!isString(type) || !PARAM_TYPES.includes(type)) {
    issue(`${path}.type`, 'bad_type', `parameter type must be one of: ${PARAM_TYPES.join(', ')}`);
  }
  const description = parameter['description'];
  if (!isString(description) || description.length === 0) issue(`${path}.description`, 'missing', 'parameter description is required');
  if (typeof parameter['required'] !== 'boolean') issue(`${path}.required`, 'missing', 'parameter required flag is required');
  if (type === 'enum') {
    const values = parameter['enumValues'];
    if (!isStringArray(values) || values.length === 0) issue(`${path}.enumValues`, 'missing', 'enum parameters must list enumValues');
  }
  return issues;
}

function requireString(
  object: JsonObject, key: string, issues: ManifestIssue[], minLen: number, maxLen: number, pathPrefix = ''
): void {
  const path = pathPrefix.length > 0 ? `${pathPrefix}.${key}` : key;
  const value = object[key];
  if (!isString(value)) {
    issues.push({ path, code: 'missing', message: `${key} is required` });
    return;
  }
  const trimmed = value.trim();
  if (trimmed.length < minLen) issues.push({ path, code: 'too_short', message: `${key} must be at least ${minLen} chars` });
  else if (trimmed.length > maxLen) issues.push({ path, code: 'too_long', message: `${key} must be at most ${maxLen} chars` });
}

export function validateBundle(
  value: { readonly manifest: JsonValue; readonly graphs: JsonValue },
  options: ManifestValidationOptions = {}
): BundleValidation {
  const manifestResult = validateManifest(value.manifest, options);
  if (!manifestResult.ok) return manifestResult;
  const manifest = manifestResult.manifest;

  const issues: ManifestIssue[] = [];
  if (!isJsonArray(value.graphs)) {
    return { ok: false, issues: [{ path: 'graphs', code: 'bad_type', message: 'graphs must be an array' }] };
  }

  const graphs: PluginGraph[] = [];
  const graphNames = new Set<string>();
  value.graphs.forEach((raw, index) => {
    const path = `graphs[${index}]`;
    if (!isJsonObject(raw)) {
      issues.push({ path, code: 'bad_type', message: 'graph must be an object' });
      return;
    }
    const name = raw['name'];
    const nodes = raw['nodes'];
    const output = raw['output'];
    if (!isString(name) || !isValidName(name)) {
      issues.push({ path: `${path}.name`, code: 'bad_name', message: 'graph name must be a lowercase dotted/hyphen slug' });
      return;
    }
    if (graphNames.has(name)) {
      issues.push({ path: `${path}.name`, code: 'duplicate', message: `duplicate graph name '${name}'` });
      return;
    }
    graphNames.add(name);
    if (!isJsonArray(nodes)) {
      issues.push({ path: `${path}.nodes`, code: 'bad_type', message: 'graph.nodes must be an array' });
      return;
    }
    if (!isString(output)) {
      issues.push({ path: `${path}.output`, code: 'missing', message: 'graph.output must name the output node' });
      return;
    }
    graphs.push({
      name,
      description: isString(raw['description']) ? raw['description'] : '',
      nodes: nodes as unknown as readonly OpNode[],
      output
    });
  });

  if (!graphNames.has(manifest.entry.main)) {
    issues.push({ path: 'entry.main', code: 'entry_missing', message: `entry.main '${manifest.entry.main}' does not match any graph` });
  }
  for (const hook of ['onActivate', 'onDeactivate', 'onMessage'] as const) {
    const target = manifest.entry[hook];
    if (target !== undefined && !graphNames.has(target)) {
      issues.push({ path: `entry.${hook}`, code: 'entry_missing', message: `entry.${hook} '${target}' does not match any graph` });
    }
  }
  manifest.tools.forEach((tool, index) => {
    if (!graphNames.has(tool.graph)) {
      issues.push({ path: `tools[${index}].graph`, code: 'entry_missing', message: `tool '${tool.name}' references unknown graph '${tool.graph}'` });
    }
  });

  const requested = new Set<string>(manifest.capabilities.map((request) => request.capability));
  graphs.forEach((graph, graphIndex) => {
    graph.nodes.forEach((node, nodeIndex) => {
      if (!OP_KINDS.includes(node.kind)) return;
      const required = OP_KIND_CAPABILITY[node.kind];
      if (required !== null && !requested.has(required)) {
        issues.push({
          path: `graphs[${graphIndex}].nodes[${nodeIndex}]`,
          code: 'capability_missing',
          message: `node '${node.id}' uses kind '${node.kind}' which requires the '${required}' capability — add it to manifest.capabilities`
        });
      }
    });
  });

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, bundle: { manifest, graphs } };
}

export function canonicalManifestJson(manifest: PluginManifest): string {
  return canonicalJson(manifest as unknown as JsonValue);
}

export function canonicalBundleJson(bundle: PluginBundle): string {
  return canonicalJson(bundle as unknown as JsonValue);
}

export function canonicalCapabilityRequests(requests: readonly CapabilityRequest[]): string {
  return canonicalJson(requests as unknown as JsonValue);
}

export const MANIFEST_INVALID_CODE = PLUGIN_ERROR_CODES.manifestInvalid;
