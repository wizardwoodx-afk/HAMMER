/**
 * @cowork/engine — skillforge: canonical skill record authoring.
 *
 * Drafts are the only mutable skill state. This module validates author input
 * against bounded limits, parses/render sectioned markdown, computes a
 * canonical content hash and assembles immutable manifests and drafts. It
 * also adapts to the engine's existing `SkillFile` vocabulary so the two skill
 * subsystems share a representation at the boundary instead of duplicating a
 * loader.
 */

import type { SkillFile } from "../skills/index";
import { sha256Hex } from "./hash";
import { stableStringify } from "../shared/json";
import type {
  BodySection,
  DraftStage,
  EmbeddedTest,
  JsonObject,
  ParamDescriptor,
  PermissionScope,
  SkillAuthor,
  SkillDraftRecord,
  SkillKind,
  SkillManifest,
} from "./types";
import { SKILL_KINDS, isPermissionScope } from "./types";
import { DEFAULT_SKILLFORGE_CONFIG, RESERVED_SKILL_NAMES, SKILL_NAME_PATTERN, type SkillForgeConfig } from "./config";
import { parseSemVer } from "./semver";
import { skillforgeError, SKILLFORGE_ERROR_CODES } from "./errors";

/** Author-supplied draft data. */
export interface SkillDraftInput {
  readonly name: string;
  readonly title: string;
  readonly version: string;
  readonly kind: SkillKind;
  readonly description: string;
  readonly inputs: readonly ParamDescriptor[];
  readonly outputs: readonly ParamDescriptor[];
  readonly permissions: readonly PermissionScope[];
  readonly compatEngine: string;
  readonly tags: readonly string[];
  readonly author: SkillAuthor;
  readonly license: string;
  readonly bodyMarkdown: string;
  readonly tests: readonly EmbeddedTest[];
  readonly graph: JsonObject | null;
  readonly notes?: string;
  readonly stage?: DraftStage;
  readonly derivedFrom?: readonly { readonly skillId: string; readonly version: string }[];
}

/** Dependencies required to author a draft. */
export interface AuthoringDeps {
  readonly now: () => number;
  readonly newId: (prefix: string) => string;
  readonly config?: SkillForgeConfig;
}

/**
 * Parse `## Heading` markdown into ordered body sections. Section ids are
 * deterministic (`sec-1`, `sec-2`, …) so identical markdown hashes identically.
 */
export function parseBodySections(markdown: string): readonly BodySection[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const sections: BodySection[] = [];
  let current: { heading: string; lines: string[] } | null = null;
  for (const line of lines) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading !== null) {
      if (current !== null) {
        sections.push({
          id: `sec-${String(sections.length + 1)}`,
          heading: current.heading,
          markdown: current.lines.join("\n").trim(),
          order: sections.length,
        });
      }
      current = { heading: heading[1] ?? "", lines: [] };
      continue;
    }
    if (current !== null) current.lines.push(line);
  }
  if (current !== null) {
    sections.push({
      id: `sec-${String(sections.length + 1)}`,
      heading: current.heading,
      markdown: current.lines.join("\n").trim(),
      order: sections.length,
    });
  }
  return sections;
}

/** Render body sections back to markdown. */
export function renderSections(body: readonly BodySection[]): string {
  return [...body]
    .sort((a, b) => a.order - b.order)
    .map((section) => `## ${section.heading}\n\n${section.markdown}`)
    .join("\n\n");
}

/** Total markdown size of a body. */
export function bodySize(body: readonly BodySection[]): number {
  return body.reduce((total, section) => total + section.heading.length + section.markdown.length, 0);
}

/** Referenced `[[kind:target]]` markers in a body. */
export interface Reference {
  readonly kind: string;
  readonly target: string;
  readonly sectionId: string;
}

/** Scan a body for `[[kind:target]]` references. */
export function scanReferences(body: readonly BodySection[]): readonly Reference[] {
  const found: Reference[] = [];
  for (const section of body) {
    for (const match of section.markdown.matchAll(/\[\[([a-z]+):([^\]]+)\]\]/g)) {
      found.push({ kind: match[1] ?? "", target: (match[2] ?? "").trim(), sectionId: section.id });
    }
  }
  return found;
}

/** References whose targets do not resolve against inputs, tests or sections. */
export function missingReferences(
  body: readonly BodySection[],
  inputNames: readonly string[],
  testIds: readonly string[],
): readonly Reference[] {
  const sectionIds = new Set(body.map((section) => section.id));
  const inputs = new Set(inputNames);
  const tests = new Set(testIds);
  return scanReferences(body).filter((reference) => {
    if (reference.kind === "input") return !inputs.has(reference.target);
    if (reference.kind === "test") return !tests.has(reference.target);
    if (reference.kind === "section") return !sectionIds.has(reference.target);
    return false;
  });
}

/**
 * Validate author input against the bounded configuration. Returns every
 * violation as a human-readable string; empty means valid.
 */
export function validateDraftInput(
  input: SkillDraftInput,
  config: SkillForgeConfig = DEFAULT_SKILLFORGE_CONFIG,
): readonly string[] {
  const errors: string[] = [];
  if (!SKILL_NAME_PATTERN.test(input.name)) errors.push("name must be lowercase kebab-case starting with a letter");
  if (RESERVED_SKILL_NAMES.includes(input.name)) errors.push("name is reserved");
  if (parseSemVer(input.version) === null) errors.push("version must be strict semver MAJOR.MINOR.PATCH");
  if (!SKILL_KINDS.includes(input.kind)) errors.push("unknown skill kind");
  if (input.description.trim().length < 10) errors.push("description is too short for search indexing");
  if (input.description.length > config.maxDescriptionChars) errors.push("description exceeds the configured cap");
  if (input.inputs.length + input.outputs.length > config.maxParams) errors.push("too many declared parameters");
  if (input.tags.length > config.maxTags) errors.push("too many tags");
  if (input.tests.length > config.maxTests) errors.push("too many embedded tests");
  const body = parseBodySections(input.bodyMarkdown);
  if (body.length > config.maxSections) errors.push("too many body sections");
  if (body.some((section) => section.markdown.length > config.maxSectionChars)) {
    errors.push("a body section exceeds the configured cap");
  }
  if (input.bodyMarkdown.length > config.maxBodyChars) errors.push("body exceeds the configured cap");
  for (const scope of input.permissions) {
    if (!isPermissionScope(scope)) errors.push(`unknown permission scope '${scope}'`);
  }
  const seenScopes = new Set<string>();
  for (const scope of input.permissions) {
    if (seenScopes.has(scope)) errors.push(`duplicate permission scope '${scope}'`);
    seenScopes.add(scope);
  }
  const seenTestIds = new Set<string>();
  for (const test of input.tests) {
    if (seenTestIds.has(test.id)) errors.push(`duplicate test id '${test.id}'`);
    seenTestIds.add(test.id);
  }
  return errors;
}

/**
 * Canonical content hash over a manifest body and tests. The manifest's own
 * `hash` field is excluded so the hash is a fixed point.
 */
export function contentHash(
  manifest: Omit<SkillManifest, "hash">,
  body: readonly BodySection[],
  tests: readonly EmbeddedTest[],
): string {
  return sha256Hex(stableStringify({ manifest, body, tests }));
}

/** Assemble an immutable manifest. `hash` is computed by {@link createDraft}. */
export function createManifest(
  input: SkillDraftInput,
  id: string,
  hash: string,
): SkillManifest {
  return {
    id,
    name: input.name,
    title: input.title,
    version: input.version,
    kind: input.kind,
    description: input.description,
    inputs: input.inputs.map((param) => ({ ...param })),
    outputs: input.outputs.map((param) => ({ ...param })),
    permissions: [...input.permissions],
    compat: { engine: input.compatEngine },
    tags: [...input.tags],
    author: { ...input.author },
    license: input.license,
    hash,
  };
}

/**
 * Validate and assemble a draft. Throws a `skillforge.validation` error when
 * any bound is violated. Ids and the clock are injected.
 */
export function createDraft(input: SkillDraftInput, deps: AuthoringDeps): SkillDraftRecord {
  const config = deps.config ?? DEFAULT_SKILLFORGE_CONFIG;
  const errors = validateDraftInput(input, config);
  if (errors.length > 0) {
    throw skillforgeError(SKILLFORGE_ERROR_CODES.validation, "draft validation failed", {
      errors: [...errors],
      name: input.name,
    });
  }
  const id = deps.newId("sfk");
  const body = parseBodySections(input.bodyMarkdown);
  const tests = input.tests.map((test) => ({
    ...test,
    inputs: { ...test.inputs },
    expectations: test.expectations.map((expectation) => ({ ...expectation })),
  }));
  const withoutHash = createManifest(input, id, "");
  const hash = contentHash(withoutHash, body, tests);
  const manifest = createManifest(input, id, hash);
  const now = deps.now();
  return {
    id,
    manifest,
    body,
    tests,
    graph: input.graph === null ? null : { ...input.graph },
    stage: input.stage ?? "draft",
    derivedFrom: input.derivedFrom === undefined ? [] : input.derivedFrom.map((entry) => ({ ...entry })),
    notes: input.notes ?? "",
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Adapt a draft to the engine's existing `SkillFile` shape. The body is the
 * rendered markdown; version and description come from the manifest.
 */
export function toSkillFile(draft: SkillDraftRecord): SkillFile {
  return {
    name: draft.manifest.name,
    description: draft.manifest.description,
    whenToUse: draft.notes,
    version: draft.manifest.version,
    scripts: [],
    body: renderSections(draft.body),
  };
}

/**
 * Build minimal author input from an existing `SkillFile`, so a skill loaded
 * by the existing skills module can be re-authored through Skill Forge.
 */
export function fromSkillFile(
  file: SkillFile,
  deps: Pick<AuthoringDeps, "newId" | "now">,
): SkillDraftRecord {
  return createDraft(
    {
      name: file.name,
      title: file.name,
      version: file.version ?? "0.1.0",
      kind: "prompt",
      description: file.description,
      inputs: [],
      outputs: [],
      permissions: [],
      compatEngine: "*",
      tags: [],
      author: { id: "local", name: "local", origin: "import" },
      license: "unlicensed",
      bodyMarkdown: file.body,
      tests: [],
      graph: null,
      notes: file.whenToUse,
    },
    deps,
  );
}
