/**
 * @cowork/engine — skillforge: static analysis of drafts before publish.
 *
 * Each rule emits findings with a severity and an actionable hint. Rules
 * encode review policy that humans apply inconsistently: naming, description,
 * version bump, tests, body size, broken references, permission hygiene, test
 * coverage, tag hygiene and graph health. The linter is pure — the caller
 * supplies the published names/versions needed for cross-checks.
 */

import type {
  BodySection,
  JsonObject,
  LintFinding,
  LintReport,
  SkillDraftRecord,
} from "./types";
import { DEFAULT_SKILLFORGE_CONFIG, BODY_SOFT_WARN_CHARS, RESERVED_SKILL_NAMES, SKILL_NAME_PATTERN, type SkillForgeConfig } from "./config";
import { bodySize, missingReferences, scanReferences } from "./authoring";
import { boundedLevenshtein, trigramSimilarity } from "./text";
import { bumpVersion, compareVersionStrings, parseSemVer } from "./semver";

/** Cross-check data supplied by the caller. */
export interface LintContext {
  readonly publishedNames?: readonly string[];
  readonly latestPublishedVersion?: string | null;
  readonly knownToolNames?: readonly string[];
}

type LintRule = (
  draft: SkillDraftRecord,
  context: Required<LintContext>,
  config: SkillForgeConfig,
) => readonly LintFinding[];

function finding(
  rule: string,
  severity: LintFinding["severity"],
  message: string,
  location: string | null,
  hint: string | null,
): LintFinding {
  return { rule, severity, message: message.slice(0, 240), location, hint };
}

const namingRule: LintRule = (draft, context) => {
  const findings: LintFinding[] = [];
  const name = draft.manifest.name;
  if (!SKILL_NAME_PATTERN.test(name)) {
    findings.push(finding("naming", "error", `name '${name}' violates the slug grammar`, "manifest.name", "use lowercase kebab-case starting with a letter"));
  }
  if (RESERVED_SKILL_NAMES.includes(name)) {
    findings.push(finding("naming", "error", `name '${name}' is reserved`, "manifest.name", "pick a more specific name"));
  }
  for (const published of context.publishedNames) {
    if (published === name) continue;
    const distance = boundedLevenshtein(name.toLowerCase(), published.toLowerCase(), 3);
    const similarity = trigramSimilarity(name.toLowerCase(), published.toLowerCase());
    if (distance <= 2 || similarity > 0.92) {
      findings.push(finding("naming", "warning", `name '${name}' is close to published '${published}'`, "manifest.name", "rename to disambiguate"));
    }
  }
  return findings;
};

const descriptionRule: LintRule = (draft, _context, config) => {
  const findings: LintFinding[] = [];
  const description = draft.manifest.description;
  if (description.trim().length < 10) {
    findings.push(finding("description", "error", "description is too short for search indexing", "manifest.description", "write one full sentence about when to use this skill"));
  } else if (description.length > config.maxDescriptionChars) {
    findings.push(finding("description", "error", `description exceeds ${String(config.maxDescriptionChars)} chars`, "manifest.description", "move detail into the body"));
  }
  return findings;
};

const versionBumpRule: LintRule = (draft, context) => {
  const findings: LintFinding[] = [];
  const version = draft.manifest.version;
  if (parseSemVer(version) === null) {
    findings.push(finding("version-bump", "error", `version '${version}' is not strict semver`, "manifest.version", "use MAJOR.MINOR.PATCH"));
    return findings;
  }
  const latest = context.latestPublishedVersion;
  if (latest === null) return findings;
  if (compareVersionStrings(version, latest) <= 0) {
    findings.push(finding(
      "version-bump",
      "error",
      `version ${version} is not greater than the latest published ${latest}`,
      "manifest.version",
      `bump to ${bumpVersion(latest, "patch") ?? latest} or higher`,
    ));
  }
  if (version.includes("-")) {
    findings.push(finding("version-bump", "info", `version ${version} carries a prerelease suffix`, "manifest.version", "strip the suffix before a stable publish"));
  }
  return findings;
};

const missingTestsRule: LintRule = (draft, _context, config) => {
  const findings: LintFinding[] = [];
  if (draft.tests.length === 0) {
    findings.push(finding("missing-tests", "error", "no embedded test cases", "tests", "add at least one test with inputs and expectations"));
    return findings;
  }
  if (draft.tests.length > config.maxTests) {
    findings.push(finding("missing-tests", "error", `test count exceeds the cap of ${String(config.maxTests)}`, "tests", "drop redundant cases"));
  }
  for (const test of draft.tests) {
    if (test.expectations.length === 0) {
      findings.push(finding("missing-tests", "warning", `test '${test.name}' has no expectations`, `test:${test.id}`, "an expectation-free test only checks that execution does not throw"));
    }
  }
  return findings;
};

const oversizedBodyRule: LintRule = (draft, _context, config) => {
  const findings: LintFinding[] = [];
  const size = bodySize(draft.body);
  if (size > config.maxBodyChars) {
    findings.push(finding("oversized-body", "error", `body is ${String(size)} chars (cap ${String(config.maxBodyChars)})`, "body", "split the skill or tighten prose"));
  } else if (size > BODY_SOFT_WARN_CHARS) {
    findings.push(finding("oversized-body", "warning", `body is ${String(size)} chars — reviewers stop reading before this`, "body", "move reference material into an external doc"));
  }
  for (const section of draft.body) {
    if (section.markdown.length > config.maxSectionChars) {
      findings.push(finding("oversized-body", "error", `section '${section.heading}' exceeds the cap`, `section:${section.id}`, "split it into subsections"));
    }
  }
  return findings;
};

const referencesRule: LintRule = (draft, context) => {
  const findings: LintFinding[] = [];
  for (const reference of missingReferences(
    draft.body,
    draft.manifest.inputs.map((input) => input.name),
    draft.tests.map((test) => test.id),
  )) {
    findings.push(finding("broken-references", "error", `[[${reference.kind}:${reference.target}]] does not resolve`, `section:${reference.sectionId}`, "fix the target or remove the reference"));
  }
  for (const reference of scanReferences(draft.body).filter((entry) => entry.kind === "tool")) {
    if (context.knownToolNames.length > 0 && !context.knownToolNames.includes(reference.target)) {
      findings.push(finding("broken-references", "warning", `[[tool:${reference.target}]] is not a known tool`, `section:${reference.sectionId}`, "check the tool name against the registry"));
    }
  }
  return findings;
};

const permissionHygieneRule: LintRule = (draft) => {
  const findings: LintFinding[] = [];
  const seen = new Set<string>();
  for (const scope of draft.manifest.permissions) {
    if (seen.has(scope)) findings.push(finding("permission-hygiene", "error", `permission '${scope}' declared twice`, `permission:${scope}`, "remove the duplicate"));
    seen.add(scope);
  }
  const hasRationale = draft.body.some((section: BodySection) => {
    const heading = section.heading.toLowerCase();
    return heading.includes("permission") || heading.includes("safety") || heading.includes("security");
  });
  const elevated = draft.manifest.permissions.filter(
    (scope) => scope.startsWith("tool.invoke:") || ["fs.write", "shell.exec", "net.egress", "secrets.read", "comms.send", "system.process", "browser.drive", "mission.control"].includes(scope),
  );
  if (elevated.length > 0 && !hasRationale) {
    findings.push(finding("permission-hygiene", "warning", `elevated permissions [${elevated.join(", ")}] declared without a rationale section`, "manifest.permissions", "reviewers need a written rationale before approving elevated scopes"));
  }
  return findings;
};

const testCoverageRule: LintRule = (draft) => {
  const findings: LintFinding[] = [];
  if (draft.tests.length === 0) return findings;
  const supplied = new Set<string>();
  for (const test of draft.tests) for (const key of Object.keys(test.inputs)) supplied.add(key);
  for (const input of draft.manifest.inputs) {
    if (input.required && !supplied.has(input.name)) {
      findings.push(finding("test-coverage", "warning", `required input '${input.name}' is not supplied by any test`, `input:${input.name}`, "add a test that supplies it"));
    }
  }
  return findings;
};

const tagHygieneRule: LintRule = (draft) => {
  const findings: LintFinding[] = [];
  const generic = ["agent", "ai", "test", "tool", "helper", "util", "misc", "general", "skill"];
  for (const tag of draft.manifest.tags) {
    if (generic.includes(tag)) findings.push(finding("tag-hygiene", "info", `tag '${tag}' is over-generic`, `tag:${tag}`, "prefer a capability tag like `invoice` or `pdf`"));
  }
  const headings = new Map<string, number>();
  for (const section of draft.body) {
    const key = section.heading.trim().toLowerCase();
    if (key.length === 0) {
      findings.push(finding("tag-hygiene", "warning", `section '${section.id}' has an empty heading`, `section:${section.id}`, "headings route prompt assembly"));
      continue;
    }
    const count = headings.get(key) ?? 0;
    if (count === 1) findings.push(finding("tag-hygiene", "warning", `duplicate heading '${section.heading}'`, `section:${section.id}`, "merge the sections or rename one heading"));
    headings.set(key, count + 1);
  }
  return findings;
};

const graphHealthRule: LintRule = (draft) => {
  const findings: LintFinding[] = [];
  if (draft.manifest.kind === "macro" && draft.graph === null) {
    findings.push(finding("graph-health", "error", "macro skill has no composition graph", "graph", "set the graph before review"));
  }
  if (draft.graph !== null && draft.manifest.kind !== "macro") {
    findings.push(finding("graph-health", "warning", `graph present on a '${draft.manifest.kind}' skill`, "graph", "switch kind to macro or remove the graph"));
  }
  if (draft.graph !== null) {
    const nodes = draft.graph["nodes"];
    if (Array.isArray(nodes)) {
      nodes.forEach((node, index) => {
        if (typeof node === "object" && node !== null) {
          const skillName = (node as JsonObject)["skillName"];
          if (typeof skillName === "string" && skillName === draft.manifest.name) {
            findings.push(finding("graph-health", "error", `graph node ${String(index)} references the skill itself`, `graph.nodes[${String(index)}]`, "point the node at another skill"));
          }
        }
      });
    }
  }
  return findings;
};

const RULES: readonly { readonly name: string; readonly run: LintRule }[] = Object.freeze([
  { name: "naming", run: namingRule },
  { name: "description", run: descriptionRule },
  { name: "version-bump", run: versionBumpRule },
  { name: "missing-tests", run: missingTestsRule },
  { name: "oversized-body", run: oversizedBodyRule },
  { name: "broken-references", run: referencesRule },
  { name: "permission-hygiene", run: permissionHygieneRule },
  { name: "test-coverage", run: testCoverageRule },
  { name: "tag-hygiene", run: tagHygieneRule },
  { name: "graph-health", run: graphHealthRule },
]);

/** Names of every registered lint rule. */
export const LINT_RULE_NAMES: readonly string[] = RULES.map((rule) => rule.name);

function suggestBump(draft: SkillDraftRecord, latest: string | null): "major" | "minor" | "patch" | "none" {
  if (latest === null) return "none";
  const current = parseSemVer(draft.manifest.version);
  const previous = parseSemVer(latest);
  if (current === null || previous === null) return "none";
  if (current.major > previous.major) return "major";
  if (current.major === previous.major && current.minor > previous.minor) return "minor";
  if (current.major === previous.major && current.minor === previous.minor && current.patch > previous.patch) return "patch";
  return "none";
}

/** Lint a draft. `publishable` means zero error-severity findings. */
export function lintDraft(
  draft: SkillDraftRecord,
  context: LintContext = {},
  config: SkillForgeConfig = DEFAULT_SKILLFORGE_CONFIG,
): LintReport {
  const full: Required<LintContext> = {
    publishedNames: context.publishedNames ?? [],
    latestPublishedVersion: context.latestPublishedVersion ?? null,
    knownToolNames: context.knownToolNames ?? [],
  };
  const findings: LintFinding[] = [];
  for (const rule of RULES) {
    for (const result of rule.run(draft, full, config)) {
      findings.push({ ...result, message: result.message.slice(0, config.lintMaxMessageChars) });
    }
  }
  const errors = findings.filter((entry) => entry.severity === "error").length;
  const warnings = findings.filter((entry) => entry.severity === "warning").length;
  const infos = findings.filter((entry) => entry.severity === "info").length;
  return {
    draftId: draft.id,
    checkedAt: draft.updatedAt,
    errors,
    warnings,
    infos,
    findings,
    suggestedBump: suggestBump(draft, full.latestPublishedVersion),
    publishable: errors === 0,
  };
}
