/**
 * Classifier module — extension & filename lookup logic.
 *
 * Resolves a file name to a {@link CatalogMatch} through three stages, most
 * specific first:
 *
 * 1. **Special names** — exact names (`package.json`) then wildcard patterns
 *    (`dockerfile*`, `.env.*`, `tsconfig*.json`), literal-length ordered;
 * 2. **Compound suffixes** — multi-part endings that refine the plain
 *    extension (`.d.ts` → TypeScript declaration, `.spec.ts` → test,
 *    `.min.js` → generated, `.config.js` → config);
 * 3. **Plain extension** — the final dot segment of the name.
 *
 * All matching is case-insensitive and pure; the merged catalog is built
 * once at module load (deterministic key order, no mutation afterwards).
 */

import type { CatalogEntry, CatalogMatch, CatalogMatchKind, FileCategory, FileRole } from "./types";
import { TEXT_EXTENSIONS } from "./extensionsCatalog";
import { BINARY_EXTENSIONS } from "./extensionsCatalogBinary";
import { SPECIAL_NAME_RULES } from "./specialNames";
import type { SpecialNameRule } from "./specialNames";

// ---------------------------------------------------------------------------
// Merged catalog
// ---------------------------------------------------------------------------

/** Full extension catalog — both halves merged (text half wins on clash). */
export const EXTENSION_CATALOG: Readonly<Record<string, CatalogEntry>> = Object.freeze({
  ...BINARY_EXTENSIONS,
  ...TEXT_EXTENSIONS,
});

/** Total number of extension mappings (for catalog self-description). */
export const EXTENSION_CATALOG_SIZE: number = Object.keys(EXTENSION_CATALOG).length;

// ---------------------------------------------------------------------------
// Name primitives
// ---------------------------------------------------------------------------

/**
 * Normalize a candidate name: lowercase, trim, strip trailing slashes and
 * whitespace. Returns "" for empty input.
 */
export function normalizeName(name: string): string {
  return name.trim().replace(/[\\/]+$/, "").toLowerCase();
}

/** Final path segment of a raw name (`src/a/b.ts` → `b.ts`). */
export function baseName(name: string): string {
  const segs = name.split(/[\\/]+/).filter((s) => s.length > 0);
  return segs.length === 0 ? "" : (segs[segs.length - 1] ?? "");
}

/**
 * Plain extension of a normalized name (no leading dot). Dotfiles with a
 * single leading dot (`.gitignore` — no other dot) have no extension here;
 * they are the special-name stage's domain.
 */
export function extensionOf(normalized: string): string {
  const name = normalized.startsWith(".") && normalized.indexOf(".", 1) === -1
    ? ""
    : normalized;
  if (name === "") return "";
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1);
}

// ---------------------------------------------------------------------------
// Special names
// ---------------------------------------------------------------------------

/** Compile one pattern with `*` wildcards into a matcher regex. */
function patternRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
  return new RegExp(`^${escaped}$`);
}

/** Literal (non-wildcard) length of a pattern — specificity measure. */
function literalLength(pattern: string): number {
  return pattern.replace(/\*/g, "").length;
}

/** Exact special-name rules, keyed by pattern for O(1) lookup. */
const EXACT_SPECIALS: ReadonlyMap<string, CatalogEntry> = new Map(
  SPECIAL_NAME_RULES.filter((r) => !r.pattern.includes("*")).map((r) => [r.pattern, r.entry]),
);

/** Wildcard special-name rules, longest literal first (deterministic). */
const WILDCARD_SPECIALS: readonly SpecialNameRule[] = SPECIAL_NAME_RULES.filter((r) =>
  r.pattern.includes("*"),
).sort((a, b) => literalLength(b.pattern) - literalLength(a.pattern) || (a.pattern < b.pattern ? -1 : 1));

/**
 * Match a normalized basename against the special-name rules.
 *
 * @returns The matched rule, or null.
 */
export function matchSpecialName(normalized: string): { entry: CatalogEntry; pattern: string } | null {
  const exact = EXACT_SPECIALS.get(normalized);
  if (exact) return { entry: exact, pattern: normalized };
  for (const rule of WILDCARD_SPECIALS) {
    if (patternRegex(rule.pattern).test(normalized)) {
      return { entry: rule.entry, pattern: rule.pattern };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Compound suffixes
// ---------------------------------------------------------------------------

/** Overrides applied on top of the plain-extension entry. */
export interface CompoundOverride {
  category?: FileCategory;
  role?: FileRole;
  /** Signal note explaining the refinement (deterministic text). */
  note: string;
}

/** One compound-suffix rule (matched against the whole normalized name). */
export interface CompoundSuffixRule {
  /** Lowercase suffix including its leading dot(s), e.g. `".d.ts"`. */
  suffix: string;
  /** Overrides layered on the base (plain-extension) entry. */
  override: CompoundOverride;
}

/** Unordered rule list — ordered copy exported as {@link COMPOUND_SUFFIX_RULES}. */
const COMPOUND_SUFFIX_RULE_LIST: readonly CompoundSuffixRule[] = [
  { suffix: ".d.ts", override: { role: "module", note: "TypeScript declaration file" } },
  { suffix: ".d.mts", override: { role: "module", note: "TypeScript declaration file" } },
  { suffix: ".d.cts", override: { role: "module", note: "TypeScript declaration file" } },
  { suffix: ".spec.ts", override: { category: "test", role: "test", note: "test spec" } },
  { suffix: ".spec.tsx", override: { category: "test", role: "test", note: "test spec" } },
  { suffix: ".spec.mts", override: { category: "test", role: "test", note: "test spec" } },
  { suffix: ".spec.js", override: { category: "test", role: "test", note: "test spec" } },
  { suffix: ".spec.jsx", override: { category: "test", role: "test", note: "test spec" } },
  { suffix: ".spec.mjs", override: { category: "test", role: "test", note: "test spec" } },
  { suffix: ".spec.cjs", override: { category: "test", role: "test", note: "test spec" } },
  { suffix: ".test.ts", override: { category: "test", role: "test", note: "test file" } },
  { suffix: ".test.tsx", override: { category: "test", role: "test", note: "test file" } },
  { suffix: ".test.mts", override: { category: "test", role: "test", note: "test file" } },
  { suffix: ".test.js", override: { category: "test", role: "test", note: "test file" } },
  { suffix: ".test.jsx", override: { category: "test", role: "test", note: "test file" } },
  { suffix: ".test.mjs", override: { category: "test", role: "test", note: "test file" } },
  { suffix: ".test.cjs", override: { category: "test", role: "test", note: "test file" } },
  { suffix: ".spec.py", override: { category: "test", role: "test", note: "test spec" } },
  { suffix: ".test.py", override: { category: "test", role: "test", note: "test file" } },
  { suffix: ".spec.rb", override: { category: "test", role: "test", note: "test spec" } },
  { suffix: "_spec.rb", override: { category: "test", role: "test", note: "test spec" } },
  { suffix: ".spec.go", override: { category: "test", role: "test", note: "test spec" } },
  { suffix: "_test.go", override: { category: "test", role: "test", note: "test file" } },
  { suffix: ".spec.rs", override: { category: "test", role: "test", note: "test spec" } },
  { suffix: ".test.java", override: { category: "test", role: "test", note: "test file" } },
  { suffix: ".spec.jsx", override: { category: "test", role: "test", note: "test spec" } },
  { suffix: ".min.js", override: { role: "generated", note: "minified bundle" } },
  { suffix: ".min.mjs", override: { role: "generated", note: "minified bundle" } },
  { suffix: ".min.cjs", override: { role: "generated", note: "minified bundle" } },
  { suffix: ".min.css", override: { role: "generated", note: "minified stylesheet" } },
  { suffix: ".min.svg", override: { role: "generated", note: "minified vector" } },
  { suffix: ".config.js", override: { category: "config", role: "manifest", note: "tool config" } },
  { suffix: ".config.mjs", override: { category: "config", role: "manifest", note: "tool config" } },
  { suffix: ".config.cjs", override: { category: "config", role: "manifest", note: "tool config" } },
  { suffix: ".config.ts", override: { category: "config", role: "manifest", note: "tool config" } },
  { suffix: ".config.mts", override: { category: "config", role: "manifest", note: "tool config" } },
  { suffix: ".config.json", override: { category: "config", role: "manifest", note: "tool config" } },
  { suffix: ".config.yaml", override: { category: "config", role: "manifest", note: "tool config" } },
  { suffix: ".config.yml", override: { category: "config", role: "manifest", note: "tool config" } },
  { suffix: ".generated.ts", override: { role: "generated", note: "generated source" } },
  { suffix: ".generated.js", override: { role: "generated", note: "generated source" } },
  { suffix: ".generated.go", override: { role: "generated", note: "generated source" } },
  { suffix: ".generated.cs", override: { role: "generated", note: "generated source" } },
  { suffix: ".generated.java", override: { role: "generated", note: "generated source" } },
  { suffix: ".pb.go", override: { role: "generated", note: "protobuf stub" } },
  { suffix: ".pb.cc", override: { role: "generated", note: "protobuf stub" } },
  { suffix: ".pb.h", override: { role: "generated", note: "protobuf stub" } },
  { suffix: "_pb2.py", override: { role: "generated", note: "protobuf stub" } },
  { suffix: "_pb2_grpc.py", override: { role: "generated", note: "grpc stub" } },
  { suffix: ".g.dart", override: { role: "generated", note: "generated source" } },
  { suffix: ".g.cs", override: { role: "generated", note: "generated source" } },
  { suffix: ".stories.tsx", override: { role: "documentation", note: "story file" } },
  { suffix: ".stories.ts", override: { role: "documentation", note: "story file" } },
  { suffix: ".stories.jsx", override: { role: "documentation", note: "story file" } },
  { suffix: ".stories.js", override: { role: "documentation", note: "story file" } },
  { suffix: ".fixture.json", override: { role: "fixture", note: "test fixture" } },
  { suffix: ".snap", override: { category: "test", role: "fixture", note: "snapshot fixture" } },
];

/**
 * Compound suffix rules, longest suffix first so `.d.ts` beats `.ts` and
 * `.spec.tsx` beats `.tsx`. Generated-file stubs (`.pb.go`, `_pb2.py`) are
 * included — they are the classic "never edit this" family.
 */
export const COMPOUND_SUFFIX_RULES: readonly CompoundSuffixRule[] = [...COMPOUND_SUFFIX_RULE_LIST].sort(
  (a, b) => b.suffix.length - a.suffix.length || (a.suffix < b.suffix ? -1 : 1),
);

/**
 * Match a normalized basename against the compound-suffix rules.
 *
 * @returns The rule whose suffix the name ends with (longest first), or null.
 */
export function matchCompoundSuffix(normalized: string): CompoundSuffixRule | null {
  for (const rule of COMPOUND_SUFFIX_RULES) {
    if (normalized.endsWith(rule.suffix)) return rule;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

/**
 * Resolve a raw file name to its catalog entry (special name → compound
 * suffix → plain extension).
 *
 * @param name - File name or path (the basename is used).
 * @returns The match with its stage and marker, or null when nothing matches.
 *
 * @example
 * ```ts
 * lookupCatalog("server.spec.ts");  // { kind: "compound-suffix", matchedOn: ".spec.ts", … }
 * lookupCatalog("Dockerfile.prod"); // { kind: "special-name", matchedOn: "dockerfile.*", … }
 * lookupCatalog("photo.JPG");       // { kind: "extension", matchedOn: ".jpg", … }
 * ```
 */
export function lookupCatalog(name: string): CatalogMatch | null {
  const base = normalizeName(baseName(name));
  if (base === "") return null;

  // Stage 1 — special names.
  const special = matchSpecialName(base);
  if (special) {
    return { entry: special.entry, kind: "special-name" as CatalogMatchKind, matchedOn: special.pattern };
  }

  // Stage 2 — compound suffixes layered over the plain extension entry.
  const compound = matchCompoundSuffix(base);
  const ext = extensionOf(base);
  if (compound && ext !== "") {
    const baseEntry = EXTENSION_CATALOG[ext];
    if (baseEntry) {
      const entry: CatalogEntry = {
        ...baseEntry,
        ...(compound.override.category !== undefined ? { category: compound.override.category } : {}),
        roleHint: compound.override.role ?? baseEntry.roleHint,
      };
      return { entry, kind: "compound-suffix", matchedOn: compound.suffix };
    }
  }

  // Stage 3 — plain extension.
  if (ext !== "") {
    const entry = EXTENSION_CATALOG[ext];
    if (entry) return { entry, kind: "extension", matchedOn: `.${ext}` };
  }
  return null;
}

/**
 * Total number of catalog mappings (extensions + special names + compound
 * suffixes) — surfaced for smoke checks and catalog documentation.
 */
export function catalogSize(): { extensions: number; specialNames: number; compoundSuffixes: number; total: number } {
  return {
    extensions: EXTENSION_CATALOG_SIZE,
    specialNames: SPECIAL_NAME_RULES.length,
    compoundSuffixes: COMPOUND_SUFFIX_RULES.length,
    total: EXTENSION_CATALOG_SIZE + SPECIAL_NAME_RULES.length + COMPOUND_SUFFIX_RULES.length,
  };
}
