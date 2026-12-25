/**
 * ----------------------------------------------------------------------------
 *
 * Six goal packs for ops-class runs: environment setup, data migration-lite,
 * log audits, config alignment, backup rotation, and monitor watch. Ops work
 * is judged by what a command, count, or check can prove.
 *
 */

import type { CriterionKindValue, DriveGoalPack } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name of this family. */
export const opsPacksName: string = "Ops Goal Packs";

/** What this family exists to do, in one real sentence. */
export const opsPacksPurpose: string =
  "The ops packs give machine-tending goals a starting plan: the criteria that make a system state provable, the steps that class of work usually takes, and the gate rules for anything that touches live state.";

/** The live-state gate law for this family. */
export const opsGateNote: string =
  "Ops sessions propose and verify; they do not touch live state on their own nerve. Reloads, rotations, cutovers, and anything that changes a running system pass the approval gates first, with the blast radius named in one line.";

/** The secrets law for this family. */
export const opsSecretsNote: string =
  "Config and environment work reads secret names, never secret values. A pack criterion that needs a value is miswritten; the receipt quotes names and paths, and the values stay where they live.";

/** How packs relate to a session. */
export const opsPackDesignNote: string =
  "A pack is a template, not a plan. The planner fits the templates to the stated goal, fills the command and count params from the goal line or the first inventory step, and drops the rest.";

/** How to read the criteria templates. */
export const opsCriteriaTemplateNote: string =
  "Criteria templates are kinds with params: command-succeeds takes a command and expected exit, url-loads takes a url, count-reaches takes a target, file-exists and file-contains take paths, and custom-check keeps the check verbatim. Placeholder params in braces get filled from the goal line or the first inventory step.";

/** How to read the step templates. */
export const opsStepTemplateNote: string =
  "Step templates run in the order that class of ops work usually goes: read before write, verify before cutover, log before anything. The risky step in each pack is marked by a checkpoint policy in the plan.";

/** How to read the preferred tactics. */
export const opsTacticNote: string =
  "Preferred tactic ids reference the tactics family registry: shrink-the-step, swap-the-angle, verify-a-slice, bisect-the-input, reverse-the-order, read-the-error-first, repro-before-fix, dry-run-first, batch-by-kind, timebox-and-switch, rest-and-reread, ask-one-question. A pack names preferences; the tactics family owns the definitions.";

/** Why six packs and not more. */
export const opsPackCountNote: string =
  "Six covers the ops work that repeats: standing an environment up, moving data in slices, auditing logs, aligning configs, rotating backups, and watching a service. A shape that mixes these starts from the nearest pack and says what was dropped.";

// ---------------------------------------------------------------------------
// Pack: environment setup.
// ---------------------------------------------------------------------------

/** The environment setup pack: spec read, deps installed, configured, smoke tested, documented. */
export const opsEnvironmentSetupPack: DriveGoalPack = {
  id: "ops-env-setup",
  name: "Environment Setup",
  goalClass: "environment-setup",
  purpose:
    "Stand up a working environment to a stated spec: dependencies installed, configuration written, smoke tests run, and an environment doc that names ports, paths, and secret names without secret values.",
  criteriaTemplates: [
    {
      kind: "command-succeeds",
      description: "The version checks for every required tool exit 0.",
      params: { command: "{version-command}", expectExit: "0" },
    },
    {
      kind: "command-succeeds",
      description: "The service starts and its smoke command exits 0.",
      params: { command: "{smoke-command}", expectExit: "0" },
    },
    {
      kind: "file-exists",
      description: "The environment doc exists at the path the plan names.",
      params: { path: "{doc-path}" },
    },
    {
      kind: "custom-check",
      description: "Ports, paths, and secret names are documented; no secret values appear anywhere in the doc or the receipt.",
      params: { check: "ports, paths, secret names documented; no secret values" },
    },
  ],
  stepTemplates: [
    { title: "Read the target spec", why: "What the environment should look like when done, before anything is installed." },
    { title: "Install the dependencies", why: "Pinned versions where the spec pins, latest where it does not, and the choices logged." },
    { title: "Write the configuration", why: "Config files from the spec, secret names referenced, values left to the user's own setup." },
    { title: "Smoke test", why: "Start the service, run the smoke command, capture the output as evidence." },
    { title: "Write the env doc", why: "Ports, paths, commands, and secret names in one page at the named path." },
  ],
  preferTactics: ["dry-run-first", "verify-a-slice", "read-the-error-first"],
  notes: [
    "The smoke command is chosen before the install, so 'it works' has a definition on paper before the claim.",
    "Version pins are recorded in the doc even when the spec does not pin; an environment nobody can reproduce is a mood, not a setup.",
    "Secret values never appear in the doc, the log, or the receipt; names and paths only, per the secrets law.",
    "If a required tool is missing and needs a system-level install, the session stops at the gate and asks, blast radius in one line.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: data migration-lite.
// ---------------------------------------------------------------------------

/** The data migration-lite pack: snapshot, field map, batched migration, count and spot checks. */
export const opsDataMigrationLitePack: DriveGoalPack = {
  id: "ops-data-migration-lite",
  name: "Data Migration Lite",
  goalClass: "data-migration-lite",
  purpose:
    "Move a bounded set of data from one store to another in slices: snapshot the source first, map the fields on paper, migrate one batch at a time, verify counts per table, spot-check rows, and write the cutover note.",
  criteriaTemplates: [
    {
      kind: "count-reaches",
      description: "Every row on the migration list lands in the destination store.",
      params: { target: "{row-count}" },
    },
    {
      kind: "custom-check",
      description: "Source and destination counts match per table, checked after each batch.",
      params: { check: "source and destination counts match per table" },
    },
    {
      kind: "file-exists",
      description: "The field mapping log exists at the path the plan names.",
      params: { path: "{map-path}" },
    },
    {
      kind: "command-succeeds",
      description: "The destination's integrity check command exits 0.",
      params: { command: "{integrity-command}", expectExit: "0" },
    },
  ],
  stepTemplates: [
    { title: "Snapshot the source", why: "A read-only snapshot taken before the first write; the snapshot is the rollback and the count baseline." },
    { title: "Map the fields", why: "Every source field to its destination home, on paper; the unmapped fields surface here, not mid-batch." },
    { title: "Migrate one batch", why: "A slice, not the whole set; the first batch proves the map with the smallest blast radius." },
    { title: "Verify counts per table", why: "Source count against destination count after every batch; a mismatch stops the run." },
    { title: "Spot-check rows", why: "Rows read back and compared on the fields that matter, dates and encodings first." },
    { title: "Write the cutover note", why: "What moved, in which batches, with the verification counts; the note is the receipt's spine." },
  ],
  preferTactics: ["dry-run-first", "shrink-the-step", "verify-a-slice"],
  notes: [
    "The snapshot before the first write is non-negotiable; a migration without a snapshot is a bet with someone else's data.",
    "Batches are slices by key, not by time; key-sliced batches fail loudly and restartably.",
    "Count mismatches stop the run at the batch where they appear; the bisect tactic finds the bad slice instead of rerunning blind.",
    "The cutover itself is the user's gate; the session verifies and reports, the user flips the switch.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: log audit.
// ---------------------------------------------------------------------------

/** The log audit pack: window picked, errors scanned, causes clustered, findings cited. */
export const opsLogAuditPack: DriveGoalPack = {
  id: "ops-log-audit",
  name: "Log Audit",
  goalClass: "log-audit",
  purpose:
    "Audit a log window for what actually broke: scan for errors, cluster them by cause, rank by frequency, and write findings that cite the log lines they came from.",
  criteriaTemplates: [
    {
      kind: "count-reaches",
      description: "Every error cluster on the plan's list has a finding written.",
      params: { target: "{finding-count}" },
    },
    {
      kind: "file-exists",
      description: "The findings report exists at the path the plan names.",
      params: { path: "{report-path}" },
    },
    {
      kind: "text-matches",
      description: "Every finding carries a severity tag from the plan's scale.",
      params: { pattern: "{severity-pattern}" },
    },
    {
      kind: "custom-check",
      description: "Each finding cites the log line or lines it came from, with timestamps.",
      params: { check: "findings cite log lines with timestamps" },
    },
  ],
  stepTemplates: [
    { title: "Pick the window", why: "Start and end, fixed before scanning; a moving window finds what it expects to find." },
    { title: "Scan for errors", why: "Error lines collected whole, with timestamps; no filtering by expected cause yet." },
    { title: "Cluster by cause", why: "Errors grouped by what actually failed, not by which service shouted." },
    { title: "Rank by frequency and reach", why: "Clusters ordered by how often and how wide; the top of the list is where the reading starts." },
    { title: "Write the findings", why: "One finding per cluster: what broke, where, how often, and the lines that prove it." },
  ],
  preferTactics: ["batch-by-kind", "bisect-the-input", "read-the-error-first"],
  notes: [
    "Clusters are by cause, not by message string; three different stack traces can be one cause, and two identical messages can be two.",
    "The severity scale is fixed before scanning; a scale invented mid-audit drifts toward the loudest error.",
    "Findings cite lines; an uncited finding is a hunch and gets labeled one or dropped.",
    "The audit reports; it does not fix. Fixes are their own goals, and the report says which findings are fix-shaped.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: config alignment.
// ---------------------------------------------------------------------------

/** The config alignment pack: spec read, per-file diffs, fixes one file at a time, reload gated. */
export const opsConfigAlignmentPack: DriveGoalPack = {
  id: "ops-config-alignment",
  name: "Config Alignment",
  goalClass: "config-alignment",
  purpose:
    "Bring configs back in line with their spec: read the spec, diff each config, apply fixes one file at a time, reload through the gate, and write the diff report that says what drifted and what moved.",
  criteriaTemplates: [
    {
      kind: "file-contains",
      description: "Every aligned config carries the spec key the plan checks.",
      params: { path: "{config-path}", needle: "{spec-key}" },
    },
    {
      kind: "count-reaches",
      description: "The drift list falls to the target the plan set.",
      params: { target: "0" },
    },
    {
      kind: "file-exists",
      description: "The diff report exists at the path the plan names.",
      params: { path: "{report-path}" },
    },
    {
      kind: "command-succeeds",
      description: "The service reload command exits 0 after the fixes.",
      params: { command: "{reload-command}", expectExit: "0" },
    },
  ],
  stepTemplates: [
    { title: "Read the spec", why: "What each config should say; the spec is the ruler, and without it alignment is opinion." },
    { title: "Diff each config", why: "One diff per config file; drift listed per key, not summarized into mush." },
    { title: "Apply fixes one file at a time", why: "One file per move; a broken config in a batch of three is guesswork to unwind." },
    { title: "Reload through the gate", why: "The reload touches a running service; the blast radius is named and the gate approves first." },
    { title: "Write the diff report", why: "What drifted, what moved, and what the reload saw; secret names only, never values." },
  ],
  preferTactics: ["dry-run-first", "shrink-the-step", "verify-a-slice"],
  notes: [
    "Drift is listed per key; a report that says 'config changed' is not a report.",
    "Fixes apply one file at a time with a reload between risky files, so a bad fix blames itself.",
    "Secret values stay out of diffs and reports; names and paths only, per the secrets law.",
    "A spec the configs contradict is a finding worth stating plainly: either the spec is stale or the configs are, and the user decides which.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: backup rotation.
// ---------------------------------------------------------------------------

/** The backup rotation pack: newest verified, rotation run, manifest updated, prune last. */
export const opsBackupRotationPack: DriveGoalPack = {
  id: "ops-backup-rotation",
  name: "Backup Rotation",
  goalClass: "backup-rotation",
  purpose:
    "Run a backup rotation to the stated policy: verify the newest backup first, run the rotation, update the manifest, and prune the oldest only after the newest proves good — the order that keeps the escape hatch intact.",
  criteriaTemplates: [
    {
      kind: "count-reaches",
      description: "The backup set holds exactly the count the policy keeps.",
      params: { target: "{keep-count}" },
    },
    {
      kind: "command-succeeds",
      description: "The rotation command exits 0.",
      params: { command: "{rotation-command}", expectExit: "0" },
    },
    {
      kind: "file-exists",
      description: "The rotation log exists at the path the plan names.",
      params: { path: "{log-path}" },
    },
    {
      kind: "custom-check",
      description: "The oldest backup is pruned only after the newest verifies; the order is provable from the log timestamps.",
      params: { check: "prune happens after the newest verifies" },
    },
  ],
  stepTemplates: [
    { title: "Verify the newest", why: "Checksum or drill on the newest backup before anything prunes; a bad newest means no prune today." },
    { title: "Run the rotation", why: "The rotation command, run to the policy's keep count; the run is logged as it happens." },
    { title: "Update the manifest", why: "The manifest reflects what exists now; a manifest that lags the set is a future false alarm." },
    { title: "Prune the oldest", why: "Oldest out, only after the newest verified; the escape hatch stays intact until the last moment." },
    { title: "Log the rotation", why: "What ran, what stayed, what went, with timestamps in order; the log is the proof of order." },
  ],
  preferTactics: ["reverse-the-order", "dry-run-first", "verify-a-slice"],
  notes: [
    "Verify-then-prune is the whole discipline: the newest backup proving good is what makes the oldest disposable.",
    "The keep count comes from the user's policy, stated in the goal or asked once; the session never picks a retention number.",
    "A failed verify stops the rotation before any prune and reports it; keeping one extra backup for a day is cheap insurance.",
    "Prunes are logged per entry with timestamps, so the order claim in the criterion is checkable, not remembered.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: monitor watch.
// ---------------------------------------------------------------------------

/** The monitor watch pack: define up, baseline, alert rules, watch cycle, report template. */
export const opsMonitorWatchPack: DriveGoalPack = {
  id: "ops-monitor-watch",
  name: "Monitor Watch",
  goalClass: "monitor-watch",
  purpose:
    "Watch a service against a stated definition of up: define what up means, baseline the readings, write the alert rules, run the watch cycle, and leave a report template the user can rerun.",
  criteriaTemplates: [
    {
      kind: "url-loads",
      description: "The endpoint the plan names loads through the lens gate on every watch cycle.",
      params: { url: "{endpoint-url}" },
    },
    {
      kind: "count-reaches",
      description: "The watch cycle completes the number of checks the plan set.",
      params: { target: "{check-count}" },
    },
    {
      kind: "file-exists",
      description: "The alert rules file exists at the path the plan names.",
      params: { path: "{rules-path}" },
    },
    {
      kind: "custom-check",
      description: "What up means is written down before watching starts: status, latency bound, and the failure action per rule.",
      params: { check: "definition of up written before the watch starts" },
    },
  ],
  stepTemplates: [
    { title: "Define up", why: "Status codes, latency bounds, and what happens on failure; the definition is the criterion the watch answers to." },
    { title: "Baseline the readings", why: "Normal captured first, so an alert threshold is a fact, not a feeling." },
    { title: "Write the alert rules", why: "Per rule: what it watches, the threshold, and the action when it fires." },
    { title: "Run the watch cycle", why: "Checks on the cycle the plan sets, results logged per cycle, anomalies against the baseline." },
    { title: "Leave the report template", why: "The cycle, the readings, and the rerun command in one page, so tomorrow's watch starts from today's." },
  ],
  preferTactics: ["dry-run-first", "batch-by-kind", "timebox-and-switch"],
  notes: [
    "The definition of up comes before the first check; a watch without one is a screensaver with a graph.",
    "Baselines are captured, not remembered; the baseline file is what makes an anomaly a fact.",
    "Alert rules carry their failure action; a rule that only says 'alert' defers the real decision to the worst moment.",
    "The watch reports; it does not restart services. Recovery is a decision with a blast radius, and it stays with the user.",
  ],
};

// ---------------------------------------------------------------------------
// Family helpers (pure).
// ---------------------------------------------------------------------------

/** All ops packs, in table order. */
export const opsGoalPacks: readonly DriveGoalPack[] = [
  opsEnvironmentSetupPack,
  opsDataMigrationLitePack,
  opsLogAuditPack,
  opsConfigAlignmentPack,
  opsBackupRotationPack,
  opsMonitorWatchPack,
];

/** Fetch one ops pack by id. Pure. */
export function opsPackById(id: string): DriveGoalPack | undefined {
  return opsGoalPacks.find((pack) => pack.id === id);
}

/** The criterion kinds one pack uses, in first-appearance order, deduplicated. Pure. */
export function opsKindsInPack(pack: DriveGoalPack): readonly CriterionKindValue[] {
  const out: CriterionKindValue[] = [];
  for (const template of pack.criteriaTemplates) {
    if (!out.includes(template.kind)) {
      out.push(template.kind);
    }
  }
  return out;
}

/** Ops packs that carry at least one template of the given kind, in table order. Pure. */
export function opsPacksForKind(kind: CriterionKindValue): readonly DriveGoalPack[] {
  return opsGoalPacks.filter((pack) => pack.criteriaTemplates.some((template) => template.kind === kind));
}

/** One-line summary of a pack: id, criterion count, kind count, step count. Pure. */
export function summarizeOpsPack(pack: DriveGoalPack): string {
  const kinds = opsKindsInPack(pack).length;
  return `${pack.id} — ${pack.criteriaTemplates.length} criteria across ${kinds} kinds, ${pack.stepTemplates.length} steps.`;
}

// ---------------------------------------------------------------------------
// Worked examples, annotated.
// ---------------------------------------------------------------------------

/** One worked pack fit: a goal line, the pack it lands on, and why. */
export interface OpsPackFitExample {
  readonly goalLine: string;
  readonly packId: string;
  readonly fits: boolean;
  readonly why: string;
}

/** Worked pack-fit examples, fits and near-misses, each annotated. */
export const opsPackFitExamples: readonly OpsPackFitExample[] = [
  {
    goalLine: "set up the build environment for the new laptop until the smoke test passes",
    packId: "ops-env-setup",
    fits: true,
    why: "A spec, deps, config, and a smoke command; the setup pack is the whole shape.",
  },
  {
    goalLine: "move the contacts table to the new store until the counts match",
    packId: "ops-data-migration-lite",
    fits: true,
    why: "One bounded table, a count bar; snapshot, field map, and batched slices fit directly.",
  },
  {
    goalLine: "audit last week's error logs until every cluster has a finding",
    packId: "ops-log-audit",
    fits: true,
    why: "A window and a per-cluster bar; scan, cluster, rank, and cited findings are the shape.",
  },
  {
    goalLine: "align the service configs with the spec and reload",
    packId: "ops-config-alignment",
    fits: true,
    why: "Spec versus reality with a reload at the end; per-file diffs and the gate fit as-is.",
  },
  {
    goalLine: "rotate the backups down to the keep policy",
    packId: "ops-backup-rotation",
    fits: true,
    why: "A retention number and an ordered run; verify-then-prune is exactly the pack's spine.",
  },
  {
    goalLine: "watch the api until it has held up for a full day",
    packId: "ops-monitor-watch",
    fits: true,
    why: "A definition of up implied by the goal; define, baseline, rules, and the cycle fill it in.",
  },
  {
    goalLine: "restart the database server",
    packId: "none",
    fits: false,
    why: "A single gated action, not a run; no criteria or steps apply, and the honest path is the approval gate, not a pack pretending to plan.",
  },
];

// ---------------------------------------------------------------------------
// Counts.
// ---------------------------------------------------------------------------

/** Count of ops packs, derived from the table. */
export const opsPackCount: number = opsGoalPacks.length;

/** Count of criteria templates across all ops packs. Pure-derived. */
export const opsCriteriaTemplateCount: number = opsGoalPacks.reduce(
  (total, pack) => total + pack.criteriaTemplates.length,
  0,
);

/** Count of step templates across all ops packs. Pure-derived. */
export const opsStepTemplateCount: number = opsGoalPacks.reduce(
  (total, pack) => total + pack.stepTemplates.length,
  0,
);

/** Count of worked pack-fit examples, derived from the table. */
export const opsPackFitExampleCount: number = opsPackFitExamples.length;
