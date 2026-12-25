/**
 * @cowork/engine — skillforge: canonical authoring vocabulary.
 *
 * Skill Forge is the authoring, versioning, linting, lineage and search layer
 * for reusable skills. A skill is a versioned, reviewable record centered on
 * a sectioned markdown body and an immutable manifest. This module is pure:
 * every capability (time, ids, persistence) arrives through injected ports or
 * explicit inputs, and it never reads a clock or a file directly.
 *
 * The existing `skills` module owns SKILL.md loading, retrieval and capture;
 * this module owns the authoring lifecycle. The two meet at the adapter
 * boundary in `adapters.ts` and do not duplicate each other.
 */

/** Epoch milliseconds, injected by the caller. */
export type Millis = number;

/** JSON value space used by manifests and bundles. */
export type JsonValue =
  | null
  | string
  | number
  | boolean
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** A JSON object. */
export type JsonObject = { readonly [key: string]: JsonValue };

/** Authoring stages. Drafts are the only mutable skill state. */
export type DraftStage = "draft" | "review";

/** Registry lifecycle stages for published versions. */
export type PublishStage = "published" | "deprecated" | "retired";

/** The three executable skill kinds. */
export type SkillKind = "prompt" | "tool-sequence" | "macro";

/** Frozen list of skill kinds. */
export const SKILL_KINDS: readonly SkillKind[] = Object.freeze([
  "prompt",
  "tool-sequence",
  "macro",
]);

/** Derivation relations tracked by lineage. */
export type LineageRelation = "fork" | "derivation" | "translation" | "upgrade" | "composition";

/** Frozen list of lineage relations. */
export const LINEAGE_RELATIONS: readonly LineageRelation[] = Object.freeze([
  "fork",
  "derivation",
  "translation",
  "upgrade",
  "composition",
]);

/** Value types a skill input/output may take. */
export type ParamType = "string" | "number" | "boolean" | "enum" | "object" | "array";

/** One typed input/output slot (a deliberately small JSON-schema subset). */
export interface ParamDescriptor {
  readonly name: string;
  readonly type: ParamType;
  readonly description: string;
  readonly required: boolean;
  readonly enumValues?: readonly string[];
  readonly items?: ParamDescriptor;
  readonly properties?: readonly ParamDescriptor[];
  readonly min?: number;
  readonly max?: number;
  readonly pattern?: string;
}

/** Capability scopes a skill may declare. */
export type PermissionScope =
  | "fs.read"
  | "fs.write"
  | "shell.exec"
  | "web.fetch"
  | "net.egress"
  | "secrets.read"
  | "comms.send"
  | "system.clipboard"
  | "system.process"
  | "browser.drive"
  | "data.sql"
  | "mission.control"
  | `tool.invoke:${string}`;

/** Base capability scopes. */
export const BASE_PERMISSION_SCOPES: readonly string[] = Object.freeze([
  "fs.read",
  "fs.write",
  "shell.exec",
  "web.fetch",
  "net.egress",
  "secrets.read",
  "comms.send",
  "system.clipboard",
  "system.process",
  "browser.drive",
  "data.sql",
  "mission.control",
]);

/** Scopes that mutate state or reach outside the engine. */
export const ELEVATED_PERMISSION_SCOPES: readonly string[] = Object.freeze([
  "fs.write",
  "shell.exec",
  "net.egress",
  "secrets.read",
  "comms.send",
  "system.process",
  "browser.drive",
  "mission.control",
]);

/** Structural check for a permission scope string. */
export function isPermissionScope(value: string): value is PermissionScope {
  if ((BASE_PERMISSION_SCOPES as readonly string[]).includes(value)) return true;
  if (value.startsWith("tool.invoke:")) {
    const tool = value.slice("tool.invoke:".length);
    return /^[a-z0-9][a-z0-9_-]*(\.[a-z0-9][a-z0-9_-]*)+$/i.test(tool);
  }
  return false;
}

/** True when a scope can mutate state or leave the engine. */
export function isElevatedScope(scope: PermissionScope): boolean {
  return scope.startsWith("tool.invoke:") || (ELEVATED_PERMISSION_SCOPES as readonly string[]).includes(scope);
}

/** Engine compatibility declaration. */
export interface CompatRange {
  readonly engine: string;
  readonly minAgentLevel?: "basic" | "standard" | "autonomous";
}

/** Author identity and provenance marker. */
export interface SkillAuthor {
  readonly id: string;
  readonly name: string;
  readonly origin: string;
}

/** One markdown section of a skill body. */
export interface BodySection {
  readonly id: string;
  readonly heading: string;
  readonly markdown: string;
  readonly order: number;
}

/** What an embedded test asserts. */
export type ExpectationKind =
  | "output_equals"
  | "output_contains"
  | "output_matches"
  | "output_schema"
  | "prompt_contains"
  | "plan_includes_tool";

/** One assertion inside an embedded test. */
export interface TestExpectation {
  readonly kind: ExpectationKind;
  readonly target?: string;
  readonly value: JsonValue;
}

/** A runnable embedded test case. */
export interface EmbeddedTest {
  readonly id: string;
  readonly name: string;
  readonly inputs: JsonObject;
  readonly expectations: readonly TestExpectation[];
  readonly tags: readonly string[];
}

/**
 * Immutable identity and interface of one published version. `hash` is a
 * content commitment over the canonical manifest, body and tests.
 */
export interface SkillManifest {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly version: string;
  readonly kind: SkillKind;
  readonly description: string;
  readonly inputs: readonly ParamDescriptor[];
  readonly outputs: readonly ParamDescriptor[];
  readonly permissions: readonly PermissionScope[];
  readonly compat: CompatRange;
  readonly tags: readonly string[];
  readonly author: SkillAuthor;
  readonly license: string;
  readonly hash: string;
}

/** A mutable authoring record (the only mutable skill state). */
export interface SkillDraftRecord {
  readonly id: string;
  readonly manifest: SkillManifest;
  readonly body: readonly BodySection[];
  readonly tests: readonly EmbeddedTest[];
  readonly graph: JsonObject | null;
  readonly stage: DraftStage;
  readonly derivedFrom: readonly { readonly skillId: string; readonly version: string }[];
  readonly notes: string;
  readonly createdAt: Millis;
  readonly updatedAt: Millis;
}

/** Deprecation metadata attached to a published version. */
export interface Deprecation {
  readonly reason: string;
  readonly at: Millis;
  readonly replacedBy?: string;
}

/** One immutable published version. */
export interface PublishedVersion {
  readonly id: string;
  readonly skillId: string;
  readonly manifest: SkillManifest;
  readonly body: readonly BodySection[];
  readonly tests: readonly EmbeddedTest[];
  readonly graph: JsonObject | null;
  readonly stage: PublishStage;
  readonly deprecation: Deprecation | null;
  readonly publishedBy: string;
  readonly publishedAt: Millis;
  readonly hash: string;
  readonly downloads: number;
  readonly uses: number;
}

/** Version selector accepted across the subsystem. */
export interface VersionSelector {
  readonly version?: string;
  readonly range?: string;
}

/** A resolved reference to one published version. */
export interface SkillRef {
  readonly skillId: string;
  readonly name: string;
  readonly version: string;
  readonly versionId: string;
}

/** Lint finding severity. */
export type LintSeverity = "error" | "warning" | "info";

/** One static-analysis finding. */
export interface LintFinding {
  readonly rule: string;
  readonly severity: LintSeverity;
  readonly message: string;
  readonly location: string | null;
  readonly hint: string | null;
}

/** A complete lint report for one draft. */
export interface LintReport {
  readonly draftId: string;
  readonly checkedAt: Millis;
  readonly errors: number;
  readonly warnings: number;
  readonly infos: number;
  readonly findings: readonly LintFinding[];
  readonly suggestedBump: "major" | "minor" | "patch" | "none";
  readonly publishable: boolean;
}

/** Facet filters applied before search scoring. */
export interface SearchFacets {
  readonly tags?: readonly string[];
  readonly kinds?: readonly SkillKind[];
  readonly stages?: readonly PublishStage[];
  readonly author?: string;
  readonly permission?: PermissionScope;
  readonly compatEngine?: string;
}

/** One term/field contribution to a search score. */
export interface ScoreComponent {
  readonly field: string;
  readonly term: string;
  readonly tf: number;
  readonly idf: number;
  readonly weight: number;
  readonly contribution: number;
}

/** One ranked search result. */
export interface SearchHit {
  readonly skillId: string;
  readonly name: string;
  readonly title: string;
  readonly version: string;
  readonly kind: SkillKind;
  readonly stage: PublishStage;
  readonly score: number;
  readonly components: readonly ScoreComponent[];
  readonly matchedTags: readonly string[];
  readonly snippet: string;
}

/** A search response with facet counts and timing. */
export interface SearchResponse {
  readonly query: string;
  readonly total: number;
  readonly hits: readonly SearchHit[];
  readonly facets: readonly { readonly facet: string; readonly values: readonly { readonly value: string; readonly count: number }[] }[];
  readonly tookMs: number;
}

/** One immutable lineage edge. */
export interface LineageEdgeRecord {
  readonly id: string;
  readonly childSkillId: string;
  readonly childVersion: string;
  readonly parentSkillId: string;
  readonly parentVersion: string;
  readonly relation: LineageRelation;
  readonly note: string;
  readonly createdAt: Millis;
}

/** A decorated node in a lineage tree. */
export interface LineageTreeNode {
  readonly skillId: string;
  readonly name: string;
  readonly version: string;
  readonly stage: PublishStage;
  readonly relation: LineageRelation | null;
  readonly direction: "root" | "ancestor" | "descendant";
  readonly depth: number;
}

/** Per-skill usage and latency statistics. */
export interface SkillStats {
  readonly skillId: string;
  readonly name: string;
  readonly version: string;
  readonly uses: number;
  readonly downloads: number;
  readonly successCount: number;
  readonly failureCount: number;
  readonly successRate: number;
  readonly latencyEwmaMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly lastUsedAt: Millis | null;
  readonly windowUses: number;
}

/** One leaderboard row with an explained score. */
export interface LeaderboardEntry {
  readonly rank: number;
  readonly skillId: string;
  readonly name: string;
  readonly title: string;
  readonly version: string;
  readonly score: number;
  readonly stats: SkillStats;
}

/** Bundle format marker. */
export const BUNDLE_FORMAT = "cowork.skillforge.bundle@1";

/** A portable, signed skill bundle. */
export interface SkillBundle {
  readonly format: typeof BUNDLE_FORMAT;
  readonly manifest: JsonObject;
  readonly body: readonly JsonObject[];
  readonly tests: readonly JsonObject[];
  readonly graph: JsonObject | null;
  readonly exportedAt: Millis;
  readonly exportedBy: string;
  readonly checksum: string;
  readonly signature: string;
}

/** Conflict resolution policy for imports. */
export type ImportConflictPolicy = "skip" | "overwrite" | "rename";

/** Result of verifying a bundle's integrity. */
export interface VerifyResult {
  readonly ok: boolean;
  readonly formatOk: boolean;
  readonly checksumOk: boolean;
  readonly signatureOk: boolean;
  readonly message: string;
}

/** A planned import action (no storage mutation performed here). */
export interface ImportPlan {
  readonly action: "rejected" | "skipped" | "draft_created" | "renamed";
  readonly name: string;
  readonly version: string;
  readonly bumpedVersion?: string;
  readonly renamedTo?: string;
  readonly message: string;
}
