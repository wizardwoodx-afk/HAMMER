/**
 * ----------------------------------------------------------------------------
 *
 * Six goal packs for organize-class runs: folder cleanups, notes
 * consolidation, bookmark audits, inbox triage, backup verification, and
 * naming sweeps. Nothing is deleted silently, and every move is logged.
 *
 */

import type { CriterionKindValue, DriveGoalPack } from '../types';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name of this family. */
export const organizePacksName: string = "Organize Goal Packs";

/** What this family exists to do, in one real sentence. */
export const organizePacksPurpose: string =
  "The organize packs give tidying goals a starting plan: the criteria that make a cleanup checkable, the steps that class of tidying usually takes, and the law that nothing is deleted without a log entry and, where it matters, a user yes.";

/** The deletion law for this family. */
export const organizeDeletionNote: string =
  "Organize sessions move, rename, tag, and list; they do not delete on their own judgment. Anything that would be deleted lands in a review bucket with a log line, and the user decides its fate. A cleanup that loses something is not a cleanup.";

/** The logging law for this family. */
export const organizeLoggingNote: string =
  "Every move, rename, merge, and retire gets one line in a log at the path the plan names: what moved, from where, to where, when. The log is the receipt's spine and the rollback map if the user wants any of it back.";

/** How packs relate to a session. */
export const organizePackDesignNote: string =
  "A pack is a template, not a plan. The planner fits the templates to the stated goal, fills the count targets from the first inventory step, and drops the rest; the user's words stay the goal.";

/** How to read the criteria templates. */
export const organizeCriteriaTemplateNote: string =
  "Criteria templates are kinds with params: command-succeeds takes a command, count-reaches takes a target, file-exists takes a path, and custom-check keeps the check verbatim. Placeholder params in braces get filled from the goal line or the inventory step.";

/** How to read the step templates. */
export const organizeStepTemplateNote: string =
  "Step templates run in the order that class of tidying usually works. Every pack inventories first and works in batches after, because a cleanup without an inventory cannot say when it is done.";

/** How to read the preferred tactics. */
export const organizeTacticNote: string =
  "Preferred tactic ids reference the tactics family registry: shrink-the-step, swap-the-angle, verify-a-slice, bisect-the-input, reverse-the-order, read-the-error-first, repro-before-fix, dry-run-first, batch-by-kind, timebox-and-switch, rest-and-reread, ask-one-question. A pack names preferences; the tactics family owns the definitions.";

/** Why six packs and not more. */
export const organizePackCountNote: string =
  "Six covers the tidying work that repeats: folders, notes, bookmarks, inboxes, backups, and names. A mess that mixes these starts from the nearest pack and says what was dropped.";

// ---------------------------------------------------------------------------
// Pack: folder cleanup.
// ---------------------------------------------------------------------------

/** The folder cleanup pack: inventory, buckets, batched moves, a log line per move. */
export const organizeFolderCleanupPack: DriveGoalPack = {
  id: "organize-folder-cleanup",
  name: "Folder Cleanup",
  goalClass: "folder-cleanup",
  purpose:
    "Clean a named folder to a stated end state: inventory first, buckets proposed and confirmed, moves batched with a log line each, and nothing deleted that the log and the user have not blessed.",
  criteriaTemplates: [
    {
      kind: "count-reaches",
      description: "The unfiled count falls to the target the plan set.",
      params: { target: "0" },
    },
    {
      kind: "file-exists",
      description: "The move log exists at the path the plan names, one line per move.",
      params: { path: "{log-path}" },
    },
    {
      kind: "custom-check",
      description: "Nothing is deleted: everything moves to a bucket, and the review bucket holds whatever the session was unsure about.",
      params: { check: "nothing deleted; unsure items in the review bucket" },
    },
    {
      kind: "command-succeeds",
      description: "The final listing command exits 0 and its output is kept as the after-receipt.",
      params: { command: "{list-command}", expectExit: "0" },
    },
  ],
  stepTemplates: [
    { title: "Inventory the folder", why: "Names, sizes, and ages in one listing; the inventory is the before-receipt and the count target." },
    { title: "Propose the buckets", why: "Keep, review, and archive by shape and age; the user confirms the buckets before the first move." },
    { title: "Move in batches", why: "One bucket at a time, smallest risk first; each batch gets a log line per item." },
    { title: "Log every move", why: "From, to, when, per item; the log is the rollback map and the receipt's spine." },
    { title: "Verify the counts", why: "Unfiled count against target, review bucket listed in full, after-receipt kept." },
  ],
  preferTactics: ["batch-by-kind", "dry-run-first", "ask-one-question"],
  notes: [
    "Buckets are confirmed before anything moves; a cleanup that invents its own buckets cleans toward its own taste.",
    "Dry-run the batch map before the moves: same input, same plan, zero changes, and the user sees the blast radius.",
    "The review bucket is where uncertainty lives; a full review bucket is a result, not a failure.",
    "The before and after listings stay in the receipt, so the cleanup is a diff the user can read.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: notes consolidation.
// ---------------------------------------------------------------------------

/** The notes consolidation pack: inventory, cluster, merge cluster by cluster, keep the sources. */
export const organizeNotesConsolidationPack: DriveGoalPack = {
  id: "organize-notes-consolidation",
  name: "Notes Consolidation",
  goalClass: "notes-consolidation",
  purpose:
    "Merge scattered notes into fewer documents: inventory the notes, cluster by topic, merge one cluster at a time with the source list kept, and retire originals only after the user confirms the merge reads right.",
  criteriaTemplates: [
    {
      kind: "file-exists",
      description: "The consolidated document exists at the path the plan names.",
      params: { path: "{merged-path}" },
    },
    {
      kind: "count-reaches",
      description: "Every cluster on the plan's list is merged into the consolidated doc.",
      params: { target: "{cluster-count}" },
    },
    {
      kind: "file-contains",
      description: "The consolidated doc carries the source list naming every note it came from.",
      params: { path: "{merged-path}", needle: "{sources-heading}" },
    },
    {
      kind: "custom-check",
      description: "Nothing is lost: every source note is either merged into the doc or listed as dropped with one line on why.",
      params: { check: "every source note merged or listed as dropped with a reason" },
    },
  ],
  stepTemplates: [
    { title: "Inventory the notes", why: "Every note file listed with its date; the inventory is the loss-proofing." },
    { title: "Cluster by topic", why: "Notes grouped by what they are about; overlapping clusters get one question, not a guess." },
    { title: "Merge cluster by cluster", why: "One cluster per move into the consolidated doc; conflicts between notes stay quoted, not averaged." },
    { title: "Keep the source list", why: "The doc lists every note it drew from, dated, so the trail survives the merge." },
    { title: "Retire after confirmation", why: "Originals move to the archive bucket only after the user reads the merge; nothing is deleted." },
  ],
  preferTactics: ["batch-by-kind", "shrink-the-step", "ask-one-question"],
  notes: [
    "Conflicting notes are quoted side by side in the merge; a consolidation that silently picks a winner edits history.",
    "The source list is what makes the merge reversible in effect: every line traces back to its original.",
    "Retiring originals is a move to the archive bucket, never a delete; the deletion law holds here hardest.",
    "A cluster of one is a valid finding: some notes do not merge, and the plan says so instead of forcing them.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: bookmark audit.
// ---------------------------------------------------------------------------

/** The bookmark audit pack: export, check each, bucket keep/fix/dead, fix folders, report. */
export const organizeBookmarkAuditPack: DriveGoalPack = {
  id: "organize-bookmark-audit",
  name: "Bookmark Audit",
  goalClass: "bookmark-audit",
  purpose:
    "Audit a bookmark collection: export the list, check each bookmark, bucket into keep, fix, and dead, repair the folders and tags of the keepers, and report the dead ones instead of dropping them quietly.",
  criteriaTemplates: [
    {
      kind: "count-reaches",
      description: "Every bookmark in the exported list is checked.",
      params: { target: "{bookmark-count}" },
    },
    {
      kind: "file-exists",
      description: "The audit report exists at the path the plan names.",
      params: { path: "{report-path}" },
    },
    {
      kind: "url-loads",
      description: "Each bookmark marked keep loads through the lens gate at verify time.",
      params: { url: "{keeper-url}" },
    },
    {
      kind: "custom-check",
      description: "Dead links are listed with their last-known state, not silently dropped from the collection.",
      params: { check: "dead links listed, not dropped" },
    },
  ],
  stepTemplates: [
    { title: "Export the list", why: "The full bookmark list in one place; the export is the count target and the before-receipt." },
    { title: "Check each bookmark", why: "One check per bookmark: does it load, and is it what the title claims." },
    { title: "Bucket keep, fix, dead", why: "Three buckets on evidence; moved or renamed pages go to fix, gone pages to dead." },
    { title: "Fix the keepers' homes", why: "Folders and tags repaired for the keepers so the collection works after the audit." },
    { title: "Write the report", why: "Counts per bucket, the dead list in full, and the fix list with what changed." },
  ],
  preferTactics: ["batch-by-kind", "verify-a-slice", "dry-run-first"],
  notes: [
    "Dead is a finding with evidence: the report records what the check saw, so the user can judge, not just count.",
    "Fix means the url moved; where the new home is findable, the fix follows the redirect and records the new url.",
    "The audit edits the collection's structure, not its contents; a keeper's title is changed only with a log line and a reason.",
    "Fetches go through the lens gates; nothing loads off the gates and nothing sends the collection off-device.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: inbox triage.
// ---------------------------------------------------------------------------

/** The inbox triage pack: sweep, batch replies, defer with dates, archive, report counts. */
export const organizeInboxTriagePack: DriveGoalPack = {
  id: "organize-inbox-triage",
  name: "Inbox Triage",
  goalClass: "inbox-triage",
  purpose:
    "Take an inbox to its target state: sweep the obvious, batch the replies, defer the deferred with dates, archive the rest, and report the counts — with nothing deleted silently anywhere in the run.",
  criteriaTemplates: [
    {
      kind: "count-reaches",
      description: "The inbox count falls to the target the plan set.",
      params: { target: "{inbox-target}" },
    },
    {
      kind: "file-exists",
      description: "The triage log exists at the path the plan names, one line per message disposition.",
      params: { path: "{log-path}" },
    },
    {
      kind: "custom-check",
      description: "Nothing is deleted silently: every message is answered, deferred with a date, archived, or listed for the user.",
      params: { check: "every message answered, deferred, archived, or listed" },
    },
    {
      kind: "count-reaches",
      description: "Every deferred message carries a date it comes back.",
      params: { target: "{defer-count}" },
    },
  ],
  stepTemplates: [
    { title: "Sweep the obvious", why: "Noise out in one pass, archived with log lines; the bulk falls here so the rest is readable." },
    { title: "Batch the replies", why: "Messages needing an answer grouped by kind; drafts prepared, sends gated on the user." },
    { title: "Defer with dates", why: "Every deferral carries the date it returns; a deferral without a date is a leak." },
    { title: "Archive the rest", why: "Read and done messages archived with log lines, searchable, not deleted." },
    { title: "Report the counts", why: "Answered, deferred, archived, and left, with the left list named message by message." },
  ],
  preferTactics: ["batch-by-kind", "shrink-the-step", "ask-one-question"],
  notes: [
    "Sends are the user's gate: the session drafts, the user presses send, and the receipt says which drafts wait.",
    "The defer-with-a-date rule is what makes triage hold; undated deferrals are how inboxes refill themselves.",
    "Triage never deletes; the worst it does is archive, and the log line makes every archive reversible.",
    "The left list is the honesty line: what the session could not disposition is named, not shuffled.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: backup verify.
// ---------------------------------------------------------------------------

/** The backup verify pack: manifest read, checksum pass, restore drill, gaps reported. */
export const organizeBackupVerifyPack: DriveGoalPack = {
  id: "organize-backup-verify",
  name: "Backup Verify",
  goalClass: "backup-verify",
  purpose:
    "Verify a backup actually restores: read the manifest, checksum every file against it, run a restore drill to a temp path, log the gaps with sizes and dates, and report what the backup can and cannot recover.",
  criteriaTemplates: [
    {
      kind: "command-succeeds",
      description: "The restore drill command exits 0 into the temp path.",
      params: { command: "{restore-command}", expectExit: "0" },
    },
    {
      kind: "count-reaches",
      description: "Every file in the manifest is checksummed against its stored copy.",
      params: { target: "{file-count}" },
    },
    {
      kind: "file-exists",
      description: "The manifest exists at the path the plan names.",
      params: { path: "{manifest-path}" },
    },
    {
      kind: "custom-check",
      description: "Gaps are listed with sizes and dates, not hidden in a summary count.",
      params: { check: "gaps listed with sizes and dates" },
    },
  ],
  stepTemplates: [
    { title: "Read the manifest", why: "Files, sizes, and dates as the backup claims them; the manifest is the claim the drill tests." },
    { title: "Checksum every file", why: "Stored bytes against manifest hashes; silence here is how dead backups look alive." },
    { title: "Run the restore drill", why: "A full restore to a temp path; a backup is only worth its last successful restore." },
    { title: "Log the gaps", why: "Missing, corrupted, and stale entries with sizes and dates; gaps are findings, not shame." },
    { title: "Report the verdict", why: "What restores, what does not, and the drill command the user can rerun." },
  ],
  preferTactics: ["dry-run-first", "verify-a-slice", "reverse-the-order"],
  notes: [
    "The drill restores to a temp path and nothing else; verification never writes over live data.",
    "A checksum pass without a restore drill proves storage, not recovery; the drill is the criterion that matters.",
    "Gaps get sizes and dates so the user can judge exposure, not just existence.",
    "The verdict names the rerun command; verification the user cannot repeat is trust, and this pack does not deal in trust.",
  ],
};

// ---------------------------------------------------------------------------
// Pack: naming sweep.
// ---------------------------------------------------------------------------

/** The naming sweep pack: pattern picked, dry-run map, batched renames, references fixed. */
export const organizeNamingSweepPack: DriveGoalPack = {
  id: "organize-naming-sweep",
  name: "Naming Sweep",
  goalClass: "naming-sweep",
  purpose:
    "Rename a set of files to a stated pattern: pattern picked and confirmed, dry-run map produced, renames batched with a map entry each, references updated, and no collision anywhere in the run.",
  criteriaTemplates: [
    {
      kind: "count-reaches",
      description: "Every file on the plan's list is renamed to the pattern.",
      params: { target: "{rename-count}" },
    },
    {
      kind: "file-exists",
      description: "The rename map exists at the path the plan names, old name to new, one line per file.",
      params: { path: "{map-path}" },
    },
    {
      kind: "text-matches",
      description: "Every new name matches the pattern the plan fixed.",
      params: { pattern: "{naming-pattern}" },
    },
    {
      kind: "custom-check",
      description: "No collisions: every rename target is free before the move, and the check proves it per file.",
      params: { check: "rename targets free before each move" },
    },
  ],
  stepTemplates: [
    { title: "Pick the pattern", why: "The pattern, with examples, confirmed by the user; a rename run without a fixed pattern is a taste argument with a filesystem." },
    { title: "Dry-run the map", why: "Old name to new for every file, written but not applied; the map is where collisions and surprises surface." },
    { title: "Rename in batches", why: "One batch per move, map entry per file, applied smallest risk first." },
    { title: "Fix the references", why: "Places that name the files — links, configs, scripts — updated with the map as the checklist." },
    { title: "Verify the pattern", why: "Every new name checked against the pattern, and the map kept as the rollback record." },
  ],
  preferTactics: ["dry-run-first", "batch-by-kind", "bisect-the-input"],
  notes: [
    "The dry-run map is the safety mechanism: collisions, overwrites, and odd cases all show on paper before any move.",
    "Renames never overwrite; a target that exists stops the batch and becomes a question, not a replace.",
    "References are the half of renaming people forget; the map doubles as the fix checklist so nothing points at a ghost.",
    "The pattern is confirmed before the map; re-picking the pattern mid-run is a new run, and the plan says so.",
  ],
};

// ---------------------------------------------------------------------------
// Family helpers (pure).
// ---------------------------------------------------------------------------

/** All organize packs, in table order. */
export const organizeGoalPacks: readonly DriveGoalPack[] = [
  organizeFolderCleanupPack,
  organizeNotesConsolidationPack,
  organizeBookmarkAuditPack,
  organizeInboxTriagePack,
  organizeBackupVerifyPack,
  organizeNamingSweepPack,
];

/** Fetch one organize pack by id. Pure. */
export function organizePackById(id: string): DriveGoalPack | undefined {
  return organizeGoalPacks.find((pack) => pack.id === id);
}

/** The criterion kinds one pack uses, in first-appearance order, deduplicated. Pure. */
export function organizeKindsInPack(pack: DriveGoalPack): readonly CriterionKindValue[] {
  const out: CriterionKindValue[] = [];
  for (const template of pack.criteriaTemplates) {
    if (!out.includes(template.kind)) {
      out.push(template.kind);
    }
  }
  return out;
}

/** Organize packs that carry at least one template of the given kind, in table order. Pure. */
export function organizePacksForKind(kind: CriterionKindValue): readonly DriveGoalPack[] {
  return organizeGoalPacks.filter((pack) => pack.criteriaTemplates.some((template) => template.kind === kind));
}

/** One-line summary of a pack: id, criterion count, kind count, step count. Pure. */
export function summarizeOrganizePack(pack: DriveGoalPack): string {
  const kinds = organizeKindsInPack(pack).length;
  return `${pack.id} — ${pack.criteriaTemplates.length} criteria across ${kinds} kinds, ${pack.stepTemplates.length} steps.`;
}

// ---------------------------------------------------------------------------
// Worked examples, annotated.
// ---------------------------------------------------------------------------

/** One worked pack fit: a goal line, the pack it lands on, and why. */
export interface OrganizePackFitExample {
  readonly goalLine: string;
  readonly packId: string;
  readonly fits: boolean;
  readonly why: string;
}

/** Worked pack-fit examples, fits and near-misses, each annotated. */
export const organizePackFitExamples: readonly OrganizePackFitExample[] = [
  {
    goalLine: "clean up the downloads folder until nothing is unfiled",
    packId: "organize-folder-cleanup",
    fits: true,
    why: "One folder, a countable end state; inventory, buckets, and batched moves fit directly.",
  },
  {
    goalLine: "consolidate my trip notes into one doc when every note is either merged or listed",
    packId: "organize-notes-consolidation",
    fits: true,
    why: "The goal line states the loss-proofing rule itself; the cluster order and source list are the shape.",
  },
  {
    goalLine: "audit my reading bookmarks until every keeper loads",
    packId: "organize-bookmark-audit",
    fits: true,
    why: "A collection, per-item checks, keepers verified by url; the bucket order fits as-is.",
  },
  {
    goalLine: "triage the inbox to zero by end of day",
    packId: "organize-inbox-triage",
    fits: true,
    why: "Countable target, dispositions logged, sends gated; the triage pack is the whole shape.",
  },
  {
    goalLine: "verify the photo backup restores",
    packId: "organize-backup-verify",
    fits: true,
    why: "A recovery question; manifest, checksums, and the restore drill are exactly the evidence needed.",
  },
  {
    goalLine: "rename every screenshot to its date and time",
    packId: "organize-naming-sweep",
    fits: true,
    why: "A pattern plus a set of files; dry-run map, batched renames, and reference fixes fit directly.",
  },
  {
    goalLine: "delete the duplicate photos",
    packId: "none",
    fits: false,
    why: "A deletion goal; the organize family moves and lists by law. The pack lands as duplicate-finding with a review bucket, and the user presses the delete themselves.",
  },
];

// ---------------------------------------------------------------------------
// Counts.
// ---------------------------------------------------------------------------

/** Count of organize packs, derived from the table. */
export const organizePackCount: number = organizeGoalPacks.length;

/** Count of criteria templates across all organize packs. Pure-derived. */
export const organizeCriteriaTemplateCount: number = organizeGoalPacks.reduce(
  (total, pack) => total + pack.criteriaTemplates.length,
  0,
);

/** Count of step templates across all organize packs. Pure-derived. */
export const organizeStepTemplateCount: number = organizeGoalPacks.reduce(
  (total, pack) => total + pack.stepTemplates.length,
  0,
);

/** Count of worked pack-fit examples, derived from the table. */
export const organizePackFitExampleCount: number = organizePackFitExamples.length;
