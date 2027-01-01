/**
 * @cowork/engine — skillforge: semantic versioning (semver 2.0 subset).
 *
 * Parsing, precedence, bump computation, constraint resolution and range
 * satisfaction. Constraints fail closed: anything this resolver does not
 * understand is treated as non-satisfying so a corrupted compatibility range
 * can never open a skill to an incompatible engine.
 *
 * Supported ranges: `*`, exact, `=`, `>`, `>=`, `<`, `<=`, `^`, `~`, with
 * whitespace-separated AND groups and `||` OR.
 */

import { SEMVER_PATTERN } from "./config";

/** A parsed semver triple with optional prerelease/build identifiers. */
export interface SemVer {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
  readonly build: readonly string[];
}

/** Parse a strict semver string; null when malformed. */
export function parseSemVer(value: string): SemVer | null {
  const match = SEMVER_PATTERN.exec(value.trim());
  if (match === null) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] !== undefined ? match[4].split(".") : [],
    build: match[5] !== undefined ? match[5].split(".") : [],
  };
}

/** Loose parse: accepts `1.2` / `1` by zero-padding missing segments. */
export function parseSemVerLoose(value: string): SemVer | null {
  const strict = parseSemVer(value);
  if (strict !== null) return strict;
  const parts = value.trim().split(".");
  if (parts.length === 0 || parts.length > 3) return null;
  const numbers: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    numbers.push(Number(part));
  }
  while (numbers.length < 3) numbers.push(0);
  return {
    major: numbers[0] ?? 0,
    minor: numbers[1] ?? 0,
    patch: numbers[2] ?? 0,
    prerelease: [],
    build: [],
  };
}

/** Format a parsed version back to string, preserving suffixes. */
export function formatSemVer(version: SemVer): string {
  const base = `${version.major}.${version.minor}.${version.patch}`;
  const pre = version.prerelease.length > 0 ? `-${version.prerelease.join(".")}` : "";
  const build = version.build.length > 0 ? `+${version.build.join(".")}` : "";
  return `${base}${pre}${build}`;
}

/** Numeric precedence comparison (semver 2.0.0 §11); build metadata is ignored. */
export function compareSemVer(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < length; i++) {
    const ai = a.prerelease[i];
    const bi = b.prerelease[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const aNumeric = /^\d+$/.test(ai);
    const bNumeric = /^\d+$/.test(bi);
    if (aNumeric && bNumeric) return Number(ai) < Number(bi) ? -1 : 1;
    if (aNumeric) return -1;
    if (bNumeric) return 1;
    return ai < bi ? -1 : 1;
  }
  return 0;
}

/** Compare raw version strings; unparseable inputs sort lowest. */
export function compareVersionStrings(a: string, b: string): number {
  const left = parseSemVerLoose(a);
  const right = parseSemVerLoose(b);
  if (left === null && right === null) return a < b ? -1 : a > b ? 1 : 0;
  if (left === null) return -1;
  if (right === null) return 1;
  return compareSemVer(left, right);
}

/** Semver bump kinds. */
export type SemverBump = "major" | "minor" | "patch";

/** Apply a bump to a strict version; prerelease/build suffixes are dropped. */
export function bumpVersion(version: string, bump: SemverBump): string | null {
  const parsed = parseSemVer(version);
  if (parsed === null) return null;
  switch (bump) {
    case "major":
      return `${parsed.major + 1}.0.0`;
    case "minor":
      return `${parsed.major}.${parsed.minor + 1}.0`;
    case "patch":
      return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
  }
}

/** Compute the bump implied by moving from one version to another. */
export function bumpBetween(from: string, to: string): SemverBump | null {
  const a = parseSemVer(from);
  const b = parseSemVer(to);
  if (a === null || b === null) return null;
  if (b.major !== a.major) return "major";
  if (b.minor !== a.minor) return "minor";
  if (b.patch !== a.patch) return "patch";
  return null;
}

interface Comparator {
  readonly op: ">" | ">=" | "<" | "<=" | "=";
  readonly version: SemVer;
}

interface RangeGroup {
  readonly comparators: readonly Comparator[];
}

/**
 * Parse a range into OR groups of ANDed comparators. Returns null on any
 * syntax this resolver does not understand so callers fail closed.
 */
export function parseRange(range: string): readonly RangeGroup[] | null {
  const trimmed = range.trim();
  if (trimmed.length === 0 || trimmed === "*") return [];
  const groups: RangeGroup[] = [];
  for (const groupText of trimmed.split("||")) {
    const comparators: Comparator[] = [];
    for (const token of groupText.trim().split(/\s+/)) {
      if (token.length === 0) continue;
      const parsed = parseComparator(token);
      if (parsed === null) return null;
      if (parsed.length === 0) return [];
      comparators.push(...parsed);
    }
    if (comparators.length > 0) groups.push({ comparators });
  }
  return groups;
}

function parseComparator(token: string): readonly Comparator[] | null {
  if (token === "*" || token === "x" || token === "X") return [];
  if (token.startsWith("^") || token.startsWith("~")) {
    const op = token[0];
    const base = parseSemVerLoose(token.slice(1));
    if (base === null || op === undefined) return null;
    if (op === "^") {
      const upper: SemVer =
        base.major === 0 && base.minor === 0
          ? { ...base, patch: base.patch + 1, prerelease: [], build: [] }
          : base.major === 0
            ? { major: 0, minor: base.minor + 1, patch: 0, prerelease: [], build: [] }
            : { major: base.major + 1, minor: 0, patch: 0, prerelease: [], build: [] };
      return [
        { op: ">=", version: base },
        { op: "<", version: upper },
      ];
    }
    const upper: SemVer =
      token.slice(1).split(".").length >= 2
        ? { major: base.major, minor: base.minor + 1, patch: 0, prerelease: [], build: [] }
        : { major: base.major + 1, minor: 0, patch: 0, prerelease: [], build: [] };
    return [
      { op: ">=", version: base },
      { op: "<", version: upper },
    ];
  }
  const match = /^(>=|<=|>|<|=)\s*(.+)$/.exec(token);
  if (match !== null) {
    const version = parseSemVerLoose(match[2] ?? "");
    if (version === null) return null;
    const op = match[1];
    if (op === ">=" || op === "<=" || op === ">" || op === "<" || op === "=") {
      return [{ op, version }];
    }
    return null;
  }
  const version = parseSemVerLoose(token);
  return version === null ? null : [{ op: "=", version }];
}

function satisfiesComparator(version: SemVer, comparator: Comparator): boolean {
  const cmp = compareSemVer(version, comparator.version);
  switch (comparator.op) {
    case ">":
      return cmp > 0;
    case ">=":
      return cmp >= 0;
    case "<":
      return cmp < 0;
    case "<=":
      return cmp <= 0;
    case "=":
      return cmp === 0;
  }
}

/** Does a version satisfy a range? Unparseable inputs fail closed. */
export function satisfiesRange(version: string, range: string): boolean {
  const parsed = parseSemVer(version);
  if (parsed === null) return false;
  const groups = parseRange(range);
  if (groups === null) return false;
  if (groups.length === 0) return true;
  for (const group of groups) {
    if (group.comparators.every((comparator) => satisfiesComparator(parsed, comparator))) return true;
  }
  return false;
}

/**
 * Pick the best candidate for a selector: an exact version wins; otherwise
 * the highest version satisfying the range. Candidates need not be sorted.
 */
export function resolveFromCandidates(
  candidates: readonly string[],
  selector: VersionSelectorLike,
): string | null {
  const unique = [...new Set(candidates)].sort(compareVersionStrings);
  if (selector.version !== undefined) return unique.find((value) => value === selector.version) ?? null;
  if (selector.range !== undefined && selector.range.trim() !== "" && selector.range.trim() !== "*") {
    for (let i = unique.length - 1; i >= 0; i--) {
      const candidate = unique[i];
      if (candidate !== undefined && satisfiesRange(candidate, selector.range)) return candidate;
    }
    return null;
  }
  return unique.length > 0 ? (unique[unique.length - 1] ?? null) : null;
}

/** Selector shape accepted by {@link resolveFromCandidates}. */
export interface VersionSelectorLike {
  readonly version?: string;
  readonly range?: string;
}
