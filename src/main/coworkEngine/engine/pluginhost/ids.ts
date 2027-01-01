// Identifier grammar and id prefixes. Anything that ends up in a storage key,
// a tool name, or an expression is restricted to these shapes so a manifest
// cannot inject structure into namespaces or registries.

export const PLUGINHOST_ID_PREFIXES = Object.freeze({
  grant: 'plgr',
  invocation: 'plin',
  message: 'plms',
  audit: 'plau',
  event: 'plev',
  bundle: 'plgb'
} as const);

export type PluginhostIdKind = keyof typeof PLUGINHOST_ID_PREFIXES;

export function pluginhostIdPrefix(kind: PluginhostIdKind): string {
  return PLUGINHOST_ID_PREFIXES[kind];
}

export function sequentialIdFactory(start = 1): (prefix: string) => string {
  let next = start;
  return (prefix: string): string => `${prefix}_${(next++).toString(36)}`;
}

const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9-]{1,63}$/;
const NAME_SEGMENT_PATTERN = /^[a-z][a-z0-9-]{0,47}$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

export function isValidPluginId(slug: string): boolean {
  if (!PLUGIN_ID_PATTERN.test(slug)) return false;
  if (slug.endsWith('-')) return false;
  return slug !== 'host';
}

export function isValidName(name: string): boolean {
  if (name.length === 0) return false;
  return name.split('.').every((segment) => NAME_SEGMENT_PATTERN.test(segment));
}

export function isValidVersion(version: string): boolean {
  return VERSION_PATTERN.test(version);
}

export function isValidTag(tag: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,31}$/.test(tag);
}

export function namespaceEscapeIssue(pluginId: string, namespace: string): string | null {
  if (namespace.length === 0) return 'namespace must not be empty';
  if (!namespace.endsWith('.')) return `namespace must end with '.' (got '${namespace}')`;
  if (namespace.slice(0, -1) !== pluginId) {
    return `namespace '${namespace}' escapes the plugin's own prefix ('${pluginId}.')`;
  }
  return null;
}

export function keyInNamespace(namespace: string, key: string): boolean {
  return key.startsWith(namespace) && key.length > namespace.length;
}

export function pluginToolFullName(pluginId: string, toolName: string): string {
  return `plugin.${pluginId}.${toolName}`;
}
