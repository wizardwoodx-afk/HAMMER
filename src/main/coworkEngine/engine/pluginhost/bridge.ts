// Bridge from plugin tool declarations to the engine tool registry. The
// bridge produces adapters: namespaced descriptors, validated arguments, and
// a result envelope. It never executes plugin code; an optional invoke port
// decides what a call means, and the default is a pure invocation descriptor.

import { PLUGIN_ERROR_CODES, ok, pluginError } from './errors';
import type { PluginFailure, Result } from './errors';
import { isFiniteNumber, isJsonObject } from './json';
import { pluginToolFullName } from './ids';
import { engineRangeSatisfies, PLUGIN_HOST_ENGINE_VERSION } from './semver';
import type { ParamSpec, PluginRecord, PluginToolDeclaration, PluginToolSurface, JsonObject, JsonValue } from './types';
import type { ToolDefinition } from '../shared/tool';

export function approvalForTrust(trust: PluginRecord['trust'], readOnly: boolean): 'never' | 'once' | 'always' {
  if (trust === 'bundled') return 'never';
  if (trust === 'verified' && readOnly) return 'never';
  return 'once';
}

export function riskForTrust(trust: PluginRecord['trust'], declaration: PluginToolDeclaration): ToolDefinition['riskLevel'] {
  if (declaration.readOnly) return 'low';
  if (trust === 'community') return 'high';
  return declaration.riskClass;
}

export function surfaceFor(record: PluginRecord, declaration: PluginToolDeclaration): PluginToolSurface {
  return {
    pluginId: record.id,
    declaration,
    fullName: pluginToolFullName(record.id, declaration.name),
    riskClass: riskForTrust(record.trust, declaration),
    requiresApproval: approvalForTrust(record.trust, declaration.readOnly)
  };
}

/** Does this recorded plugin's declared engine range exclude the host? */
export function engineIncompatible(
  record: PluginRecord,
  engineVersion: string = PLUGIN_HOST_ENGINE_VERSION
): boolean {
  return !engineRangeSatisfies(record.manifest.compat.engine, engineVersion);
}

/** Load path: the recorded plugins this host must refuse, each carrying the
 *  stable `plugin.engine_incompatible` code so a caller can log or surface it. */
export function incompatibleRecords(
  records: readonly PluginRecord[],
  engineVersion: string = PLUGIN_HOST_ENGINE_VERSION
): readonly PluginFailure[] {
  return records
    .filter((record) => engineIncompatible(record, engineVersion))
    .map((record) =>
      pluginError(
        PLUGIN_ERROR_CODES.engineIncompatible,
        `plugin '${record.id}'@${record.version} requires engine '${record.manifest.compat.engine}' but this host is ${engineVersion}`
      )
    );
}

/** Active plugins whose engine range accepts the host; incompatible ones are
 *  never surfaced (see {@link incompatibleRecords} for the refusal reasons). */
export function activeSurfaces(
  records: readonly PluginRecord[],
  engineVersion: string = PLUGIN_HOST_ENGINE_VERSION
): readonly PluginToolSurface[] {
  const surfaces: PluginToolSurface[] = [];
  for (const record of records) {
    if (record.state !== 'active') continue;
    if (engineIncompatible(record, engineVersion)) continue;
    for (const declaration of record.manifest.tools) surfaces.push(surfaceFor(record, declaration));
  }
  return surfaces;
}

export interface ArgIssue {
  readonly param: string;
  readonly issue: 'missing' | 'wrong_type' | 'bad_enum' | 'unknown_param';
  readonly detail: string;
}

export function validateArgs(declaration: PluginToolDeclaration, args: JsonObject): Result<JsonObject, PluginFailure> {
  const issues: ArgIssue[] = [];
  const known = new Set<string>(declaration.parameters.map((parameter) => parameter.name));
  for (const key of Object.keys(args)) {
    if (!known.has(key)) issues.push({ param: key, issue: 'unknown_param', detail: `'${key}' is not a declared parameter` });
  }
  for (const spec of declaration.parameters) {
    const value = args[spec.name];
    if (value === undefined) {
      if (spec.required) issues.push({ param: spec.name, issue: 'missing', detail: `${spec.name} is required` });
      continue;
    }
    if (!paramTypeOk(spec, value)) {
      issues.push({
        param: spec.name,
        issue: spec.type === 'enum' ? 'bad_enum' : 'wrong_type',
        detail: `${spec.name} must be ${paramTypeDoc(spec.type)}${spec.type === 'enum' ? ` (one of: ${(spec.enumValues ?? []).join(', ')})` : ''}`
      });
    }
  }
  if (issues.length > 0) {
    return {
      ok: false,
      error: pluginError(
        PLUGIN_ERROR_CODES.argsInvalid,
        `invalid arguments for '${declaration.name}': ${issues.map((item) => `${item.param}: ${item.detail}`).join('; ')}`
      )
    };
  }
  return ok(args);
}

function paramTypeOk(spec: ParamSpec, value: JsonValue | undefined): boolean {
  switch (spec.type) {
    case 'string': case 'path': case 'url': case 'secret_ref':
      return typeof value === 'string';
    case 'number': return isFiniteNumber(value);
    case 'boolean': return typeof value === 'boolean';
    case 'enum': return typeof value === 'string' && (spec.enumValues ?? []).includes(value);
    case 'json': return true;
  }
}

function paramTypeDoc(type: ParamSpec['type']): string {
  switch (type) {
    case 'string': case 'path': case 'url': case 'secret_ref': return 'a string';
    case 'number': return 'a finite number';
    case 'boolean': return 'a boolean';
    case 'enum': return 'an allowed enum value';
    case 'json': return 'any JSON value';
  }
}

export function argShapeFor(declaration: PluginToolDeclaration): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const spec of declaration.parameters) {
    const shape: Record<string, unknown> = { type: spec.type === 'json' ? 'object' : spec.type === 'number' ? 'number' : spec.type === 'boolean' ? 'boolean' : 'string' };
    if (spec.description.length > 0) shape['description'] = spec.description;
    if (spec.type === 'enum') shape['enum'] = [...(spec.enumValues ?? [])];
    properties[spec.name] = shape;
    if (spec.required) required.push(spec.name);
  }
  return { type: 'object', properties, required, additionalProperties: false };
}

export interface PluginToolAdapter {
  readonly pluginId: string;
  readonly name: string;
  readonly fullName: string;
  readonly graph: string;
  readonly declaration: PluginToolDeclaration;
  readonly version: string;
  readonly description: string;
  readonly resultDoc: string;
  readonly riskLevel: ToolDefinition['riskLevel'];
  readonly readOnly: boolean;
  readonly requiresApproval: 'never' | 'once' | 'always';
  readonly argShape: Record<string, unknown>;
  invoke(args: JsonObject): Result<JsonValue, PluginFailure>;
}

export type AdapterInvokePort = (pluginId: string, graph: string, args: JsonObject) => Result<JsonValue, PluginFailure>;

function descriptorInvoke(pluginId: string, graph: string): AdapterInvokePort {
  return () => ok({ pluginId, graph, dispatched: false, note: 'graph invocation is data-only; no code was executed' });
}

export function bridgeAdapters(
  records: readonly PluginRecord[],
  invokePort?: AdapterInvokePort,
  engineVersion: string = PLUGIN_HOST_ENGINE_VERSION
): readonly PluginToolAdapter[] {
  return activeSurfaces(records, engineVersion).map((surface) => {
    const declaration = surface.declaration;
    const invoke = invokePort ?? descriptorInvoke(surface.pluginId, declaration.graph);
    return {
      pluginId: surface.pluginId,
      name: declaration.name,
      fullName: surface.fullName,
      graph: declaration.graph,
      declaration,
      version: '1.0.0',
      description: `${declaration.description} (plugin '${surface.pluginId}')`,
      resultDoc: `JSON result produced by graph '${declaration.graph}'.`,
      riskLevel: surface.riskClass,
      readOnly: declaration.readOnly,
      requiresApproval: surface.requiresApproval,
      argShape: argShapeFor(declaration),
      invoke: (args: JsonObject) => invoke(surface.pluginId, declaration.graph, args)
    };
  });
}

export interface AdapterSink {
  register(adapter: PluginToolAdapter): unknown;
}

export function registerAdapters(sink: AdapterSink, adapters: readonly PluginToolAdapter[]): readonly unknown[] {
  return adapters.map((adapter) => sink.register(adapter));
}

/** Turn an adapter into a tool definition for the engine registry. The schema
 * is injected so this module stays free of schema-library imports. */
export function toToolDefinition(
  adapter: PluginToolAdapter, schema: ToolDefinition<unknown, unknown>['schema']
): ToolDefinition<unknown, unknown> {
  return {
    name: adapter.fullName,
    version: adapter.version,
    description: adapter.description,
    resultDoc: adapter.resultDoc,
    riskLevel: adapter.riskLevel,
    readOnly: adapter.readOnly,
    schema,
    execute: async (rawArgs: unknown) => {
      if (!isJsonObject(rawArgs)) {
        return { ok: false, error: { code: PLUGIN_ERROR_CODES.argsInvalid, message: 'tool arguments must be an object' } };
      }
      const validated = validateArgs(adapter.declaration, rawArgs as JsonObject);
      if (!validated.ok) {
        return { ok: false, error: { code: validated.error.code, message: validated.error.message } };
      }
      const result = adapter.invoke(validated.value);
      if (!result.ok) {
        return { ok: false, error: { code: result.error.code, message: result.error.message } };
      }
      return { ok: true, result: result.value, meta: { source: 'plugin', pluginId: adapter.pluginId } };
    }
  };
}

export function parseAdapterName(fullName: string): { readonly pluginId: string; readonly toolName: string } | null {
  const withoutNamespace = fullName.startsWith('plugin.') ? fullName.slice('plugin.'.length) : fullName;
  const dot = withoutNamespace.indexOf('.');
  if (dot <= 0 || dot === withoutNamespace.length - 1) return null;
  return { pluginId: withoutNamespace.slice(0, dot), toolName: withoutNamespace.slice(dot + 1) };
}
