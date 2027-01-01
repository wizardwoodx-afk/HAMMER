/**
 * ----------------------------------------------------------------------------
 *
 * Six goal packs for build-class runs: migrations, dependency upgrades,
 * feature builds, bug hunts, refactors, and release cuts. A pack carries
 * criteria templates, step templates, and the tactics this class of goal
 * favors — a starting shape, not a cage.
 *
 */

import type { CriterionKindValue, DriveGoalPack } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name of this family. */
export const buildPacksName: string = "Build Goal Packs";

/** What this family exists to do, in one real sentence. */
export const buildPacksPurpose: string =
  "The build packs give code-shaping goals a starting plan: the criteria that will count as done, the steps that class of work usually takes, and the tactics that unstall it fastest.";

/** How packs relate to a session. */
export const buildPackDesignNote: string =
  "A pack is a template, not a plan. The session planner reads the templates, fits them to the stated goal, and drops what does not apply; the user's wording stays the goal, and the pack supplies the shape.";

/** How to read the criteria templates. */
export const buildCriteriaTemplateNote: string =
  "Criteria templates are kinds with params, written in the same shape the criteria command parses: file-exists takes a path, command-succeeds takes a command and expected exit, count-reaches takes a target. Placeholder params in braces get filled from the goal line or the first inventory step.";

/** How to read the step templates. */
export const buildStepTemplateNote: string =
  "Step templates arrive in the order that class of work usually runs. The planner keeps the order, splits any step the goal makes too big, and marks the risky ones for a checkpoint before they start.";

/** How to read the preferred tactics. */
export const buildTacticNote: string =
  "Preferred tactic ids reference the tactics family registry: shrink-the-step, swap-the-angle, verify-a-slice, bisect-the-input, reverse-the-order, read-the-error-first, repro-before-fix, dry-run-first, batch-by-kind, timebox-and-switch, rest-and-reread, ask-one-question. A pack names preferences; the tactics family owns the definitions.";

/** What stays outside every pack's scope. */
export const buildScopeNote: string =
  "No pack reaches past the goal's blast radius. A migration moves what the goal names, an upgrade touches the dependencies the goal names, and anything outside waits for the user, per the goal-drive autonomy rule.";

/** How verification works in this family. */
export const buildVerifyNote: string =
  "Every build pack ends on criteria the loop can check: a command exit, a file, a count. Declaring victory without the check is the one thing a build session never does.";

/** Why six packs and not more. */
export const buildPackCountNote: string =
  "Six covers the build work that repeats: moving code, moving versions, building features, hunting bugs, reshaping code, and cutting releases. Rarer shapes start from the nearest pack and say what was dropped.";

// ---------------------------------------------------------------------------
// Pack: code migration.
// ---------------------------------------------------------------------------

/** The code migration pack: move code with behavior intact and the old path retired on purpose. */
export const buildCodeMigrationPack: DriveGoalPack = {
  id: "build-code-migration",
  name: "Code Migration",
  goalClass: "code-migration",
  purpose:
    "Move code from one platform, framework, or store to another with behavior intact, the old path retired deliberately, and a rollback note written before the switch.",
  criteriaTemplates: [
    {
      kind: "command-succeeds",
      description: "The full build command exits 0 on the migrated tree.",
      params: { command: "{build-command}", expectExit: "0" },
    },
    {
      kind: "command-succeeds",
      description: "The test suite exits 0 on the migrated tree.",
      params: { command: "{test-command}", expectExit: "0" },
    },
    {
      kind: "count-reaches",
      description: "Every module on the migration inventory is migrated.",
      params: { target: "{module-count}" },
    },
    {
      kind: "file-contains",
      description: "The migration note records what changed and how to roll back.",
      params: { path: "{note-path}", needle: "{rollback-heading}" },
    },
  ],
  stepTemplates: [
    { title: "Inventory the surface", why: "List every module, entry point, and integration the migration touches; the list becomes the count target." },
    { title: "Map old to new", why: "Write the translation table for APIs, config, and data shapes before touching code, so surprises surface on paper." },
    { title: "Migrate module by module", why: "One module per move, verified before the next; no big-bang switch." },
    { title: "Fix the build", why: "Get the build green on the migrated tree and record what the port actually changed." },
    { title: "Run the suite", why: "Full tests; old failures get noted separately from new ones so the diff stays honest." },
    { title: "Retire the old path", why: "Delete or seal the old code only after the receipt verifies; two live paths means the migration is half done." },
  ],
  preferTactics: ["shrink-the-step", "verify-a-slice", "bisect-the-input"],
  notes: [
    "The inventory step is load-bearing: without it, 'every module migrated' has no target and count-reaches has nothing to count.",
    "The map step is where the user gets one question, if the translation table has a hole only they can fill.",
    "Retiring the old path is a step with a checkpoint before it: irreversible deletes run after the receipt, not with it.",
    "A migration that finishes with the old path still live is a valid outcome only if the user said keep both; the plan asks.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: dependency upgrade.
// ---------------------------------------------------------------------------

/** The dependency upgrade pack: move versions one at a time with the changelog read first. */
export const buildDependencyUpgradePack: DriveGoalPack = {
  id: "build-dependency-upgrade",
  name: "Dependency Upgrade",
  goalClass: "dependency-upgrade",
  purpose:
    "Move dependencies to the versions the goal names, one bump at a time, with breaking changes fixed and the lockfile diff explained in the receipt.",
  criteriaTemplates: [
    {
      kind: "command-succeeds",
      description: "The install command exits 0 with the new versions locked.",
      params: { command: "{install-command}", expectExit: "0" },
    },
    {
      kind: "command-succeeds",
      description: "The test suite exits 0 after the bumps.",
      params: { command: "{test-command}", expectExit: "0" },
    },
    {
      kind: "count-reaches",
      description: "The dependency report shows zero packages left on the old version.",
      params: { target: "0" },
    },
    {
      kind: "custom-check",
      description: "Each major-version bump has its changelog read and its breaking changes noted in the receipt.",
      params: { check: "major bumps have changelog notes in the receipt" },
    },
  ],
  stepTemplates: [
    { title: "Read the changelogs", why: "Every major bump gets its changelog read before code moves; minors get a skim for deprecations." },
    { title: "Bump one at a time", why: "One dependency per move so a failure has exactly one suspect." },
    { title: "Fix the breaking calls", why: "Apply the changelog's breaking changes to call sites, smallest diff that works." },
    { title: "Run the suite", why: "Tests after each bump, not one heroic run at the end." },
    { title: "Record the lockfile diff", why: "The receipt lists version moves and transitive additions the user did not ask for but got." },
  ],
  preferTactics: ["shrink-the-step", "read-the-error-first", "verify-a-slice"],
  notes: [
    "One bump at a time is the whole discipline: batched bumps turn one red suite into a guessing game.",
    "Transitive additions land in the receipt even when they are boring; silent dependency growth is how surprises get in.",
    "If a major bump needs a rewrite bigger than the goal's scope, the session stops at BLOCKED and asks, with the rewrite size named.",
    "Security-only upgrades keep the same pack but drop the changelog-reading depth to the CVE lines.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: feature build.
// ---------------------------------------------------------------------------

/** The feature build pack: smallest working slice first, then growth, then docs. */
export const buildFeatureBuildPack: DriveGoalPack = {
  id: "build-feature",
  name: "Feature Build",
  goalClass: "feature-build",
  purpose:
    "Take a named feature from one-line outcome to working code: smallest slice first, tests as the feature grows, docs and the end-to-end smoke pass before the receipt.",
  criteriaTemplates: [
    {
      kind: "command-succeeds",
      description: "The test suite exits 0, including the feature's own tests.",
      params: { command: "{test-command}", expectExit: "0" },
    },
    {
      kind: "file-contains",
      description: "The docs mention the feature by the name the goal uses.",
      params: { path: "{doc-path}", needle: "{feature-name}" },
    },
    {
      kind: "custom-check",
      description: "A manual smoke pass of the feature end to end is recorded in the receipt with what was clicked or run.",
      params: { check: "end-to-end smoke pass recorded in the receipt" },
    },
    {
      kind: "count-reaches",
      description: "Every item on the acceptance list from the plan is checked.",
      params: { target: "{acceptance-count}" },
    },
  ],
  stepTemplates: [
    { title: "Restate the outcome in one line", why: "The feature in a sentence, verbatim from the goal, before any scaffold exists." },
    { title: "List the acceptance criteria", why: "Turn the outcome into checks; the criteria command's shapes fit here." },
    { title: "Scaffold the smallest slice", why: "The thinnest version that could work end to end, ugly allowed." },
    { title: "Implement to the slice", why: "Fill the slice in; tests ride along, not after." },
    { title: "Write the docs", why: "The feature named where a user would look, one paragraph or one screen." },
    { title: "Verify end to end", why: "Smoke pass run and recorded; the receipt cites the criteria by id." },
  ],
  preferTactics: ["shrink-the-step", "verify-a-slice", "timebox-and-switch"],
  notes: [
    "The smallest slice is chosen to touch every layer the feature needs, so wiring problems surface on day one.",
    "Criteria come from the user's words: 'fast enough' gets a number asked for, not a guessed one.",
    "Docs land before the receipt, not after; a feature nobody can find is not shipped.",
    "Scope creep gets one sentence in the narration and stays out of the session until the user adds it.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: bug hunt.
// ---------------------------------------------------------------------------

/** The bug hunt pack: repro before fix, cause before patch, regression test before done. */
export const buildBugHuntPack: DriveGoalPack = {
  id: "build-bug-hunt",
  name: "Bug Hunt",
  goalClass: "bug-hunt",
  purpose:
    "Take a reported bug to a verified fix: reproduce on demand, isolate the smallest failing case, name the root cause in one sentence, patch at the cause, and pin it with a regression test.",
  criteriaTemplates: [
    {
      kind: "command-succeeds",
      description: "The repro command fails before the fix and exits 0 after it.",
      params: { command: "{repro-command}", expectExit: "0" },
    },
    {
      kind: "command-succeeds",
      description: "The regression test for this bug exits 0 in the suite.",
      params: { command: "{test-command}", expectExit: "0" },
    },
    {
      kind: "custom-check",
      description: "The root cause is named in one sentence with the file and the line.",
      params: { check: "root cause named with file and line" },
    },
  ],
  stepTemplates: [
    { title: "Reproduce on demand", why: "A command or click list that fails every time; a bug that will not repro gets reported as one before guessing." },
    { title: "Isolate the smallest case", why: "Shrink the input until the failure is one line; the shrunken case becomes the regression test." },
    { title: "Name the root cause", why: "One sentence with file and line; a fix before a named cause is a coin flip." },
    { title: "Fix at the cause", why: "Patch where the cause lives, not where the symptom shouts." },
    { title: "Add the regression test", why: "The isolated case, in the suite, so the bug cannot come back quietly." },
    { title: "Check the neighbors", why: "Grep for the same pattern nearby; the same bug in three files is one finding, not three." },
  ],
  preferTactics: ["repro-before-fix", "bisect-the-input", "read-the-error-first"],
  notes: [
    "No repro means no hunt: the session asks for the missing detail with one question instead of patching blind.",
    "The fix lands at the cause even when the symptom is elsewhere; the receipt shows both ends.",
    "Neighbor checks run before done; the receipt lists files scanned so the sweep is visible.",
    "If the cause is a dependency, the session reports it and hands off to a dependency upgrade rather than patching vendor code.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: refactor.
// ---------------------------------------------------------------------------

/** The refactor pack: behavior pinned, moves small, the diff showing shape changes only. */
export const buildRefactorPack: DriveGoalPack = {
  id: "build-refactor",
  name: "Refactor",
  goalClass: "refactor",
  purpose:
    "Reshape code without changing what it does: behavior pinned by tests first, moves small enough to verify one at a time, and a diff that shows moves, renames, and extractions only.",
  criteriaTemplates: [
    {
      kind: "command-succeeds",
      description: "The test suite exits 0 before the first move and stays green after every move.",
      params: { command: "{test-command}", expectExit: "0" },
    },
    {
      kind: "count-reaches",
      description: "The duplication count falls to the target the plan set.",
      params: { target: "{max-duplicates}" },
    },
    {
      kind: "custom-check",
      description: "The diff contains only moves, renames, and extractions; no behavior change is visible anywhere.",
      params: { check: "diff shows shape changes only" },
    },
  ],
  stepTemplates: [
    { title: "Pin the behavior", why: "Tests for what the code does now, including the odd corners, before anything moves." },
    { title: "Split into small moves", why: "Each move must be one the suite can verify alone; a move that cannot is two moves." },
    { title: "Rename for truth", why: "Names that lie get fixed first; renames are the cheapest truth a refactor buys." },
    { title: "Extract the duplication", why: "One shared home per repeated shape, verified after each extraction." },
    { title: "Verify after every move", why: "Suite green is the gate between moves; a red tree never accumulates a second move." },
    { title: "Report the shape change", why: "The receipt shows before and after: sizes, counts, and what got simpler." },
  ],
  preferTactics: ["shrink-the-step", "verify-a-slice", "rest-and-reread"],
  notes: [
    "Behavior pinning is not optional; a refactor without tests is a rewrite with extra steps and worse odds.",
    "The user gets one question when a 'rename' turns out to change behavior: fix the behavior or keep it and rename only.",
    "Dead code found mid-refactor gets listed in the receipt, not deleted; deletion is its own goal with its own blast radius.",
    "If the suite cannot pin the behavior in a reasonable count of tests, the session reports that and stops at BLOCKED with the number named.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: release cut.
// ---------------------------------------------------------------------------

/** The release cut pack: changelog first, build verified, tag and artifact receipted. */
export const buildReleaseCutPack: DriveGoalPack = {
  id: "build-release-cut",
  name: "Release Cut",
  goalClass: "release-cut",
  purpose:
    "Cut a release with nothing invented: changelog entries that match the diff, a version bump, a verified build, a tag, and an artifact the receipt can point at.",
  criteriaTemplates: [
    {
      kind: "file-contains",
      description: "The changelog carries the entry for the version being cut.",
      params: { path: "{changelog-path}", needle: "{version-line}" },
    },
    {
      kind: "command-succeeds",
      description: "The release build command exits 0.",
      params: { command: "{release-build-command}", expectExit: "0" },
    },
    {
      kind: "file-exists",
      description: "The built artifact exists at the path the plan names.",
      params: { path: "{artifact-path}" },
    },
    {
      kind: "custom-check",
      description: "The release notes match what the diff actually contains, feature by feature and fix by fix.",
      params: { check: "release notes match the diff" },
    },
  ],
  stepTemplates: [
    { title: "Freeze the scope", why: "What is in this release, read off the merged work; late arrivals wait for the next cut." },
    { title: "Write the changelog", why: "Entries written from the diff, not from memory, in the house line style." },
    { title: "Bump the version", why: "One commit for the bump so the tag points at a tree that says its own version." },
    { title: "Build", why: "The release build command, run clean, output kept at the named path." },
    { title: "Tag", why: "Tag on the bump commit, message matching the changelog heading." },
    { title: "Check the artifact", why: "The artifact exists, is the right build, and the receipt names its path and hash." },
  ],
  preferTactics: ["dry-run-first", "verify-a-slice", "reverse-the-order"],
  notes: [
    "The freeze is the user's call; the session proposes the list from the merged work and waits on the answer.",
    "Publishing is outside this pack: the artifact and tag are the session's work, the push is the user's gate.",
    "A changelog entry with no diff behind it gets cut from the notes before the cut, not apologized for after.",
    "Dry-run the build before the bump; finding the broken build after tagging is the expensive order.",
  ],
};

// ---------------------------------------------------------------------------
// Family helpers (pure).
// ---------------------------------------------------------------------------

/** All build packs, in table order. */
export const buildGoalPacks: readonly DriveGoalPack[] = [
  buildCodeMigrationPack,
  buildDependencyUpgradePack,
  buildFeatureBuildPack,
  buildBugHuntPack,
  buildRefactorPack,
  buildReleaseCutPack,
];

/** Fetch one build pack by id. Pure. */
export function buildPackById(id: string): DriveGoalPack | undefined {
  return buildGoalPacks.find((pack) => pack.id === id);
}

/** The criterion kinds one pack uses, in first-appearance order, deduplicated. Pure. */
export function criterionKindsInPack(pack: DriveGoalPack): readonly CriterionKindValue[] {
  const out: CriterionKindValue[] = [];
  for (const template of pack.criteriaTemplates) {
    if (!out.includes(template.kind)) {
      out.push(template.kind);
    }
  }
  return out;
}

/** Build packs that carry at least one template of the given kind, in table order. Pure. */
export function buildPacksForKind(kind: CriterionKindValue): readonly DriveGoalPack[] {
  return buildGoalPacks.filter((pack) => pack.criteriaTemplates.some((template) => template.kind === kind));
}

/** One-line summary of a pack: id, criterion count, kind count, step count. Pure. */
export function summarizeBuildPack(pack: DriveGoalPack): string {
  const kinds = criterionKindsInPack(pack).length;
  return `${pack.id} — ${pack.criteriaTemplates.length} criteria across ${kinds} kinds, ${pack.stepTemplates.length} steps.`;
}

// ---------------------------------------------------------------------------
// Worked examples, annotated.
// ---------------------------------------------------------------------------

/** One worked pack fit: a goal line, the pack it lands on, and why. */
export interface BuildPackFitExample {
  readonly goalLine: string;
  readonly packId: string;
  readonly fits: boolean;
  readonly why: string;
}

/** Worked pack-fit examples, fits and near-misses, each annotated. */
export const buildPackFitExamples: readonly BuildPackFitExample[] = [
  {
    goalLine: "migrate the importer from csv parsing to a real lib by friday",
    packId: "build-code-migration",
    fits: true,
    why: "A named move from old to new; the migration pack's inventory and map steps fit directly.",
  },
  {
    goalLine: "upgrade react to the current major",
    packId: "build-dependency-upgrade",
    fits: true,
    why: "One dependency, majors involved; one-bump-at-a-time with changelog reading is the whole shape.",
  },
  {
    goalLine: "build the export-to-csv button until it works on the orders page",
    packId: "build-feature",
    fits: true,
    why: "A new capability with an end state; the slice-first order and the smoke-pass criterion land as-is.",
  },
  {
    goalLine: "fix the crash when a note title is empty",
    packId: "build-bug-hunt",
    fits: true,
    why: "A reported failure; repro-before-fix with an empty-title repro is the smallest possible isolate step.",
  },
  {
    goalLine: "refactor the config loading until no module reads env directly",
    packId: "build-refactor",
    fits: true,
    why: "Shape change with behavior pinned; the extraction steps and the diff-only-shape criterion fit.",
  },
  {
    goalLine: "cut the 1.4 release by thursday",
    packId: "build-release-cut",
    fits: true,
    why: "Version, changelog, build, tag; the freeze step asks the user to bless the scope list.",
  },
  {
    goalLine: "rewrite the onboarding guide",
    packId: "none",
    fits: false,
    why: "A writing goal, not a build goal; it belongs to the writing family, and pretending otherwise puts steps in the plan that nobody will run.",
  },
];

// ---------------------------------------------------------------------------
// Counts.
// ---------------------------------------------------------------------------

/** Count of build packs, derived from the table. */
export const buildPackCount: number = buildGoalPacks.length;

/** Count of criteria templates across all build packs. Pure-derived. */
export const buildCriteriaTemplateCount: number = buildGoalPacks.reduce(
  (total, pack) => total + pack.criteriaTemplates.length,
  0,
);

/** Count of step templates across all build packs. Pure-derived. */
export const buildStepTemplateCount: number = buildGoalPacks.reduce(
  (total, pack) => total + pack.stepTemplates.length,
  0,
);

/** Count of worked pack-fit examples, derived from the table. */
export const buildPackFitExampleCount: number = buildPackFitExamples.length;
