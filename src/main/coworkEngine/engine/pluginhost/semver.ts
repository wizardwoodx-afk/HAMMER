// Small semver reader for engine compatibility ranges. Unparseable versions
// and ranges fail closed. Supported comparators: *, =, >, >=, <, <=, ^, ~ and
// whitespace-AND / double-pipe-OR groups.

export interface PluginSemVer {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?$/;

export function parseVersion(value: string): PluginSemVer | null {
  const match = VERSION_RE.exec(value.trim());
  if (match === null) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] !== undefined ? match[4].split('.') : []
  };
}

export function parseVersionLoose(value: string): PluginSemVer | null {
  const strict = parseVersion(value);
  if (strict !== null) return strict;
  const trimmed = value.trim();
  if (!/^\d+(\.\d+)*$/.test(trimmed)) return null;
  const parts = trimmed.split('.').map(Number);
  while (parts.length < 3) parts.push(0);
  return { major: parts[0], minor: parts[1], patch: parts[2], prerelease: [] };
}

export function compareVersions(a: PluginSemVer, b: PluginSemVer): number {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i++) {
    const left = a.prerelease[i];
    const right = b.prerelease[i];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (left === right) continue;
    const leftNum = /^\d+$/.test(left);
    const rightNum = /^\d+$/.test(right);
    if (leftNum && rightNum) return Number(left) < Number(right) ? -1 : 1;
    return leftNum ? -1 : 1;
  }
  return 0;
}

interface Comparator {
  readonly op: '>' | '>=' | '<' | '<=' | '=';
  readonly version: PluginSemVer;
}

interface RangeGroup { readonly comparators: readonly Comparator[] }

export function parseVersionRange(range: string): RangeGroup[] | null {
  const trimmed = range.trim();
  if (trimmed.length === 0 || trimmed === '*' || trimmed === 'x') return [];
  const groups: RangeGroup[] = [];
  for (const groupText of trimmed.split('||')) {
    const comparators: Comparator[] = [];
    for (const token of groupText.trim().split(/\s+/)) {
      if (token.length === 0) continue;
      const parsed = parseComparator(token);
      if (parsed === null) return null;
      if (parsed.length === 0) { comparators.length = 0; break; }
      comparators.push(...parsed);
    }
    if (comparators.length > 0) groups.push({ comparators });
  }
  return groups;
}

function parseComparator(token: string): Comparator[] | null {
  if (token === '*' || token === 'x' || token === 'X') return [];
  if (token.startsWith('^') || token.startsWith('~')) {
    const op = token[0];
    const base = parseVersionLoose(token.slice(1));
    if (base === null) return null;
    if (op === '^') {
      if (base.major === 0 && base.minor === 0) {
        return [
          { op: '>=', version: base },
          { op: '<', version: { ...base, patch: base.patch + 1, prerelease: [] } }
        ];
      }
      if (base.major === 0) {
        return [
          { op: '>=', version: base },
          { op: '<', version: { major: 0, minor: base.minor + 1, patch: 0, prerelease: [] } }
        ];
      }
      return [
        { op: '>=', version: base },
        { op: '<', version: { major: base.major + 1, minor: 0, patch: 0, prerelease: [] } }
      ];
    }
    const hadMinor = token.slice(1).includes('.');
    const upper = hadMinor
      ? { major: base.major, minor: base.minor + 1, patch: 0, prerelease: [] }
      : { major: base.major + 1, minor: 0, patch: 0, prerelease: [] };
    return [{ op: '>=', version: base }, { op: '<', version: upper }];
  }
  const opMatch = /^(>=|<=|>|<|=)\s*(.+)$/.exec(token);
  if (opMatch !== null) {
    const version = parseVersionLoose(opMatch[2]);
    if (version === null) return null;
    return [{ op: opMatch[1] as Comparator['op'], version }];
  }
  const exact = parseVersionLoose(token);
  if (exact === null) return null;
  return [{ op: '=', version: exact }];
}

function satisfiesComparator(version: PluginSemVer, comparator: Comparator): boolean {
  const cmp = compareVersions(version, comparator.version);
  switch (comparator.op) {
    case '>': return cmp > 0;
    case '>=': return cmp >= 0;
    case '<': return cmp < 0;
    case '<=': return cmp <= 0;
    case '=': return cmp === 0;
  }
}

export function versionSatisfies(version: string, range: string): boolean {
  const parsed = parseVersion(version);
  if (parsed === null) return false;
  const groups = parseVersionRange(range);
  if (groups === null) return false;
  if (groups.length === 0) return true;
  for (const group of groups) {
    if (group.comparators.every((comparator) => satisfiesComparator(parsed, comparator))) return true;
  }
  return false;
}

export function isParseableRange(range: string): boolean {
  return parseVersionRange(range) !== null;
}

/**
 * Engine version this plugin host implements. Mirrors `ENGINE_VERSION` in
 * `../index.ts`; that barrel cannot be imported here without an import cycle,
 * so embedders running under another engine line pass their version instead.
 */
export const PLUGIN_HOST_ENGINE_VERSION = '1.0.0';

/**
 * Whether a manifest's `compat.engine` range accepts the host engine version.
 * Unparseable versions and ranges fail closed (`versionSatisfies`).
 */
export function engineRangeSatisfies(
  range: string,
  engineVersion: string = PLUGIN_HOST_ENGINE_VERSION
): boolean {
  return versionSatisfies(engineVersion, range);
}
