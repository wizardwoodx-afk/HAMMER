/**
 * Minimal, dependency-free semver utilities for the tool registry.
 *
 * Tool schemas evolve; plans pin tool versions (Spec §3.2 "Versioning").
 * The registry needs exactly three operations:
 *
 * 1. {@link parseSemver} — accept `major.minor.patch[-pre[.N]…]` (leading
 *    `v` tolerated) into a comparable structure.
 * 2. {@link compareSemver} — full ordering including pre-release rules
 *    (a pre-release sorts BEFORE its release; numeric identifiers compare
 *    numerically; more fields win when prefixes are equal).
 * 3. {@link satisfiesRange} / {@link compatibleVersion} — the lookup
 *    semantics used by `registry.getVersion(name, version)`.
 *
 * This is a real implementation of the relevant subset of semver 2.0.0 —
 * not `String.localeCompare`, which sorts `"0.10.0" < "0.9.0"` and would
 * silently corrupt version-pinned plan validation.
 */

import { ValidationError } from "../shared/errors";

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/** A parsed semantic version. `pre` entries are numeric OR string parts. */
export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  /** Dot-separated pre-release identifiers, e.g. `["rc", 1]`. */
  pre: (string | number)[];
  /** The original input text (normalized without leading `v`). */
  raw: string;
}

const SEMVER_RE =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Parse a semver string. Build metadata (after `+`) is ignored per spec —
 * two versions differing only in build metadata are equal.
 *
 * @returns The parsed version, or `null` when the input is malformed.
 *
 * @example
 * ```ts
 * parseSemver("1.2.3-rc.1") // { major: 1, minor: 2, patch: 3, pre: ["rc", 1], … }
 * parseSemver("v2.0.0+build.7") // { major: 2, …, pre: [] }
 * parseSemver("1.2") // null — patch is mandatory
 * ```
 */
export function parseSemver(input: string): SemVer | null {
  const m = SEMVER_RE.exec(input.trim());
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  // SAFETY: regex guarantees digit groups, so Number() is exact here.
  const pre: (string | number)[] = [];
  if (m[4] !== undefined && m[4] !== "") {
    for (const part of m[4].split(".")) {
      if (part === "") return null; // "1.0.0-." is malformed
      pre.push(/^\d+$/.test(part) ? Number(part) : part);
    }
  }
  return { major, minor, patch, pre, raw: input.trim().replace(/^v/, "") };
}

/** Parse or throw — for boundaries (registry.register) that treat bad semver as a programmer error. */
export function parseSemverOrThrow(input: string, context: string): SemVer {
  const parsed = parseSemver(input);
  if (!parsed) {
    throw new ValidationError(
      "semver.invalid",
      `Invalid semver "${input}" (${context}); expected major.minor.patch[-pre]`,
      { input, context },
    );
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

/** Compare two pre-release identifier lists per semver 2.0.0 §11.4. */
function comparePre(a: readonly (string | number)[], b: readonly (string | number)[]): number {
  if (a.length === 0 && b.length === 0) return 0;
  // A version WITHOUT pre-release has higher precedence.
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const av = a[i];
    const bv = b[i];
    if (av === undefined) return -1; // fewer fields = lower precedence
    if (bv === undefined) return 1;
    if (typeof av === "number" && typeof bv === "number") {
      if (av !== bv) return av < bv ? -1 : 1;
      continue;
    }
    if (typeof av === "number") return -1; // numeric < alphanumeric
    if (typeof bv === "number") return 1;
    if (av !== bv) return av < bv ? -1 : 1;
  }
  return 0;
}

/**
 * Total order over versions: `-1 | 0 | 1`.
 *
 * @example
 * ```ts
 * compareSemver("1.2.3", "1.10.0"); // -1 (numeric, not lexicographic)
 * compareSemver("1.0.0-rc.1", "1.0.0"); // -1 (pre-release sorts first)
 * compareSemver("1.0.0+a", "1.0.0+b"); // 0 (build metadata ignored)
 * ```
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    // Malformed input at this layer is a caller bug; fall back to a stable,
    // deterministic textual order so Maps never depend on insertion order.
    return a < b ? -1 : a > b ? 1 : 0;
  }
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
  return comparePre(pa.pre, pb.pre);
}

/** True when both versions are equal ignoring build metadata. */
export function semverEquals(a: string, b: string): boolean {
  return compareSemver(a, b) === 0;
}

// ---------------------------------------------------------------------------
// Ranges
// ---------------------------------------------------------------------------

/**
 * Satisfy a (small) semver range language. Supported comparators,
 * space-separated (AND semantics):
 *
 * - exact: `1.2.3`
 * - caret: `^1.2.3` — compatible upgrades inside the leftmost nonzero bound
 *   (`^1.2.3` → `>=1.2.3 <2.0.0`; `^0.2.3` → `>=0.2.3 <0.3.0`; `^0.0.3` → `=0.0.3`)
 * - tilde: `~1.2.3` → `>=1.2.3 <1.3.0` (`~1.2` → `>=1.2.0 <1.3.0`; `~1` → `>=1.0.0 <2.0.0`)
 * - inequalities: `>=1.2.3`, `>1.2.3`, `<=1.2.3`, `<1.2.3`, `=1.2.3`
 * - wildcard: `*` (and `x`/`X`) — anything
 *
 * OR (`||`) is deliberately NOT supported: the registry lookup never needs
 * it and a smaller grammar is a smaller attack surface for plan validation.
 *
 * @param version - Candidate version.
 * @param range   - Range expression.
 * @returns True when `version` satisfies `range`.
 */
export function satisfiesRange(version: string, range: string): boolean {
  const v = parseSemver(version);
  if (!v) return false;
  const comparators = range.trim().split(/\s+/).filter(Boolean);
  if (comparators.length === 0) return false;
  return comparators.every((c) => satisfiesComparator(v, c));
}

function satisfiesComparator(v: SemVer, comparator: string): boolean {
  const c = comparator.trim();
  if (c === "" || c === "*" || c === "x" || c === "X" || c === "latest") return true;

  if (c.startsWith("^")) {
    const base = parsePartial(c.slice(1));
    if (!base) return false;
    return inCaretRange(v, base);
  }
  if (c.startsWith("~")) {
    const base = parsePartial(c.slice(1));
    if (!base) return false;
    return inTildeRange(v, base);
  }

  // Longest operators first so ">=" is not misread as ">" + "=1.2.3".
  const ops = [">=", "<=", "==", "!=", "=", ">", "<"] as const;
  for (const op of ops) {
    if (c.startsWith(op)) {
      const rhs = parseSemver(normalizePartial(c.slice(op.length)));
      if (!rhs) return false;
      const cmp = compareSemver(`${v.major}.${v.minor}.${v.patch}`, `${rhs.major}.${rhs.minor}.${rhs.patch}`);
      // Pre-release of the same triple never satisfies >= / > of a release
      // (semver §11: 1.0.0-rc.1 does not satisfy >=1.0.0).
      switch (op) {
        case ">=":
          return cmp > 0 || (cmp === 0 && v.pre.length === 0);
        case ">":
          return cmp > 0;
        case "<=":
          return cmp < 0 || (cmp === 0 && v.pre.length === 0);
        case "<":
          return cmp < 0;
        case "=":
        case "==":
          return cmp === 0 && v.pre.length === rhs.pre.length && comparePre(v.pre, rhs.pre) === 0;
        case "!=":
          return !(cmp === 0 && v.pre.length === rhs.pre.length && comparePre(v.pre, rhs.pre) === 0);
        default:
          return false;
      }
    }
  }

  // Bare version (possibly partial: "1.2" means "1.2.x").
  const exact = parseSemver(normalizePartial(c));
  if (!exact) return false;
  const cmp = compareSemver(`${v.major}.${v.minor}.${v.patch}`, `${exact.major}.${exact.minor}.${exact.patch}`);
  return cmp === 0 && v.pre.length === 0;
}

/** A partially-specified version like `1`, `1.2`, `1.2.3` or `*`. */
interface PartialVer {
  major: number | null;
  minor: number | null;
  patch: number | null;
}

function parsePartial(input: string): PartialVer | null {
  const t = input.trim().replace(/^v/, "");
  if (t === "" || t === "*" || t === "x" || t === "X") {
    return { major: null, minor: null, patch: null };
  }
  const m = /^(\d+)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?$/.exec(t);
  if (!m) return null;
  const num = (s: string | undefined): number | null => {
    if (s === undefined || s === "x" || s === "X" || s === "*") return null;
    return Number(s);
  };
  return { major: Number(m[1]), minor: num(m[2]), patch: num(m[3]) };
}

/** `1.2.3` → `1.2.3`, `1.2` → `1.2.0`, `1` → `1.0.0` (for exact parses). */
function normalizePartial(input: string): string {
  const p = parsePartial(input);
  if (!p || p.major === null) return input.trim();
  return `${p.major}.${p.minor ?? 0}.${p.patch ?? 0}`;
}

function inCaretRange(v: SemVer, base: PartialVer): boolean {
  // `^*` — any version.
  if (base.major === null) return true;
  if (v.major !== base.major) return false;
  if (base.minor === null) return true; // `^1` → >=1.0.0 <2.0.0
  if (base.major === 0) {
    if (base.minor === 0) {
      // `^0.0.3` → exactly 0.0.3 (patch is pinned when both high parts are 0)
      if (base.patch === null) return v.minor === 0;
      return v.minor === 0 && v.patch === base.patch && v.pre.length === 0;
    }
    // `^0.2.3` → >=0.2.3 <0.3.0
    if (v.minor !== base.minor) return false;
    if (base.patch === null) return true;
    return v.patch > base.patch || (v.patch === base.patch && v.pre.length === 0);
  }
  // `^1.2.3` → >=1.2.3 <2.0.0
  if (v.minor !== base.minor) return v.minor > base.minor;
  if (base.patch === null) return true;
  return v.patch > base.patch || (v.patch === base.patch && v.pre.length === 0);
}

function inTildeRange(v: SemVer, base: PartialVer): boolean {
  if (base.major === null) return true;
  if (v.major !== base.major) return false;
  if (base.minor === null) return true; // `~1` → >=1.0.0 <2.0.0
  if (v.minor !== base.minor) return false;
  if (base.patch === null) return true; // `~1.2` → >=1.2.0 <1.3.0
  return v.patch > base.patch || (v.patch === base.patch && v.pre.length === 0);
}

// ---------------------------------------------------------------------------
// Registry compatibility semantics
// ---------------------------------------------------------------------------

/**
 * The version-lookup rule for `ToolRegistry.getVersion(name, version)`
 * (Spec §3.2: "the registry keeps a version map and rejects plans built
 * against incompatible versions"):
 *
 * - an EXACT pin (`"1.2.3"`) matches only that version;
 * - a RANGE pin (`"^1.2.0"`, `"~1.2"`, `">=1.0.0"`, `"*"`) matches via
 *   {@link satisfiesRange};
 * - a bare MINOR pin (`"1.2.0"` against an installed `"1.4.1"`) matches
 *   when the installed version is the same major AND not older — plans
 *   written against an older contract keep working after compatible
 *   upgrades, which is what "same-major" compatibibility means here.
 *
 * @param want - The version (or range) the plan pinned.
 * @param have - The version actually registered.
 */
export function compatibleVersion(want: string, have: string): boolean {
  const wantTrimmed = want.trim();
  if (wantTrimmed === "" || wantTrimmed === "*") return true;

  // Range-shaped pins go through the range evaluator.
  const isRange =
    /^[*xX]$/.test(wantTrimmed) ||
    /^[\^~><=]/.test(wantTrimmed) ||
    /\s/.test(wantTrimmed);
  if (isRange) return satisfiesRange(have, wantTrimmed);

  const exact = parseSemver(wantTrimmed);
  const installed = parseSemver(have);
  if (!exact || !installed) return wantTrimmed === have.trim();

  if (compareSemver(wantTrimmed, have) === 0) return true;

  // Same-major, not-older forward compatibility.
  if (exact.major !== installed.major) return false;
  if (exact.minor !== installed.minor) return installed.minor > exact.minor;
  return installed.patch > exact.patch;
}
