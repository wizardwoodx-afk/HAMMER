/**
 * Skill loading and lifecycle: disk ingestion, proposal storage, promotion
 * and rejection (Spec §5.2 U2 + §3.2 directory contract).
 *
 * Lifecycle rules:
 * - `loadFromDirs` scans `<dir>/<name>/SKILL.md` one level deep and upserts
 *   records. Existing records KEEP their status (a rejected skill on disk
 *   stays rejected); brand-new disk files default to `approved` — files under
 *   `.co-work/skills/` are human-authored and org files are admin-curated,
 *   so disk presence implies curation.
 * - `writeProposed` stores a capture candidate as a `proposed` record and
 *   NEVER writes a file — the `proposed` status IS the human approval queue.
 * - `promote` is the only path that writes a skill file into the workspace
 *   skills dir; `reject` records the human reason. Both emit their
 *   `skill.approved` / `skill.rejected` events.
 */

import { SkillError, toEngineError } from "../shared/errors";
import { slugify } from "../shared/ids";
import type { SkillRecordData } from "../storage/ports";
import { MAX_DESCRIPTION_LENGTH, MAX_WHEN_TO_USE_LENGTH, joinPath, parseSkillMd, renderSkillMd, skillFilePath } from "./parser";
import { skillEmbedding } from "./retrieval";
import type { CaptureCandidate, SkillChangeBus, SkillFile, SkillStatus, SkillsDeps } from "./types";

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

/** Outcome of scanning one directory. */
export interface SkillLoadDirReport {
  dir: string;
  /** Whether the directory existed at scan time. */
  present: boolean;
  /** Skill sub-directories found (whether or not they contained SKILL.md). */
  skillDirs: number;
}

/** A file-level failure (read error, parse error, validation error). */
export interface SkillLoadFileFailure {
  path: string;
  code: string;
  message: string;
}

/** Aggregate result of one `loadFromDirs` run. */
export interface SkillLoadReport {
  dirs: SkillLoadDirReport[];
  /** SKILL.md files read and parsed. */
  filesScanned: number;
  /** Records created (first sighting of the name). */
  newSkills: number;
  /** Records updated in place (status preserved). */
  updatedSkills: number;
  /** Skill dirs without a SKILL.md — skipped silently by contract. */
  skipped: number;
  failed: SkillLoadFileFailure[];
}

// ---------------------------------------------------------------------------
// Candidate → SkillFile
// ---------------------------------------------------------------------------

/**
 * Convert a capture candidate into a storable {@link SkillFile}: the name is
 * slugified, text fields are clamped to format limits, and the steps render
 * as a numbered instruction list (the body template for captured skills).
 *
 * @param candidate - mined procedure from the capture pipeline.
 * @returns a valid skill file (throws if clamping cannot make it valid).
 */
export function candidateToSkillFile(candidate: CaptureCandidate): SkillFile {
  const name = slugify(candidate.name);
  const description = clampText(candidate.description, MAX_DESCRIPTION_LENGTH);
  const whenToUse = clampText(candidate.whenToUse, MAX_WHEN_TO_USE_LENGTH);
  const steps = candidate.steps.map((step) => step.trim()).filter((step) => step.length > 0);

  const bodyLines: string[] = ["## Instructions", ""];
  steps.forEach((step, i) => {
    bodyLines.push(`${i + 1}. ${step}`);
  });
  if (whenToUse.length > 0) {
    bodyLines.push("", "## When to use", "", whenToUse);
  }
  const body = bodyLines.join("\n");

  return { name, description, whenToUse, scripts: [], body };
}

/** Clip text to a maximum length with an explicit ellipsis marker. */
function clampText(text: string, max: number): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}

// ---------------------------------------------------------------------------
// Loader
// ---------------------------------------------------------------------------

/**
 * Loads SKILL.md files from disk into the store and manages the
 * proposed → approved / rejected lifecycle.
 *
 * All filesystem access goes through the injected `HostFs`; all timestamps
 * come from the injected clock (CONVENTIONS §1, §5).
 */
export class SkillLoader {
  private readonly deps: SkillsDeps;
  private readonly bus: SkillChangeBus;

  constructor(deps: SkillsDeps) {
    this.deps = deps;
    this.bus = deps.changeBus ?? { notify: () => undefined, subscribe: () => () => undefined };
  }

  /**
   * Directory contract for this loader: the workspace skills dir plus the
   * optional org skills dir, in that order (workspace wins name collisions).
   *
   * @returns the configured directory list, deduplicated.
   */
  configuredDirs(): string[] {
    const dirs = [joinPath(this.deps.dirs.workspaceRoot, ".co-work", "skills")];
    const org = this.deps.dirs.orgSkillsDir;
    if (org && org.length > 0 && !dirs.includes(org)) dirs.push(org);
    return dirs;
  }

  /**
   * Load every `<dir>/<name>/SKILL.md` one level deep into the store.
   *
   * Determinism: entries are processed in name order; a skill name seen in
   * two directories resolves to the LAST directory in `dirs` that contains
   * it (workspace first, then org overrides are NOT re-applied — callers
   * pass directories in precedence order and later wins).
   *
   * @param dirs - skill root directories to scan (missing dirs are skipped).
   * @returns the aggregate load report.
   */
  async loadFromDirs(dirs: readonly string[]): Promise<SkillLoadReport> {
    const report: SkillLoadReport = {
      dirs: [],
      filesScanned: 0,
      newSkills: 0,
      updatedSkills: 0,
      skipped: 0,
      failed: [],
    };

    for (const dir of dirs) {
      const present = await this.deps.fs.exists(dir);
      const dirReport: SkillLoadDirReport = { dir, present, skillDirs: 0 };
      report.dirs.push(dirReport);
      if (!present) continue;

      let entries;
      try {
        entries = await this.deps.fs.list(dir);
      } catch (e) {
        report.failed.push({
          path: dir,
          code: "skill.load.list_failed",
          message: toEngineError(e).message,
        });
        continue;
      }

      const skillDirs = entries
        .filter((entry) => entry.kind === "dir")
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      dirReport.skillDirs = skillDirs.length;

      for (const entry of skillDirs) {
        const filePath = skillFilePath(entry.path);
        if (!(await this.deps.fs.exists(filePath))) {
          report.skipped += 1;
          continue;
        }
        report.filesScanned += 1;

        const read = await this.deps.fs.readFile(filePath, { maxBytes: 65_536 });
        if (!read.ok) {
          report.failed.push({ path: filePath, code: read.code, message: read.message });
          continue;
        }

        try {
          const file = parseSkillMd(read.content, filePath);
          const outcome = await this.upsertFromDisk(file, entry.path);
          if (outcome === "new") report.newSkills += 1;
          else report.updatedSkills += 1;
          this.deps.events?.loaded?.({ skill: file.name, bytes: read.bytes });
        } catch (e) {
          const err = toEngineError(e);
          report.failed.push({ path: filePath, code: err.code, message: err.message });
        }
      }
    }

    return report;
  }

  /**
   * Load from the configured directories (see {@link configuredDirs}).
   *
   * @returns the aggregate load report.
   */
  async loadConfigured(): Promise<SkillLoadReport> {
    return this.loadFromDirs(this.configuredDirs());
  }

  /**
   * Store a capture candidate as a `proposed` record — no file is written
   * (the approval queue lives in the store; {@link promote} writes the file).
   * Emits `skill.proposed` with the candidate provenance.
   *
   * Name collisions: if the slugified name already exists with status
   * approved/proposed, a deterministic `-2`, `-3`, ... suffix is appended
   * (up to 20 attempts) so repeated captures never clobber existing skills.
   *
   * @param candidate - validated candidate from the capture pipeline or API.
   * @returns the stored name and the rendered SKILL.md text (for previews).
   * @throws {SkillError} code `skill.propose.unusable` when the candidate
   *   cannot be turned into a valid skill file.
   */
  async writeProposed(candidate: CaptureCandidate): Promise<{ name: string; skillMd: string }> {
    const base = candidateToSkillFile(candidate);
    const name = await this.availableName(base.name);
    const file: SkillFile = { ...base, name };

    let skillMd: string;
    try {
      skillMd = renderSkillMd(file);
    } catch (e) {
      throw new CandidateNotRenderableError(e);
    }

    const now = this.deps.clock.nowIso();
    const record: SkillRecordData = {
      name,
      dir: this.targetDir(name),
      description: file.description,
      whenToUse: file.whenToUse,
      status: "proposed",
      body: file.body,
      scripts: file.scripts,
      provenance: { runId: candidate.provenance.runId, eventIds: candidate.provenance.eventIds },
      embedding: skillEmbedding(file),
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.store.upsert(record);
    this.bus.notify({ name, kind: "proposed" });
    this.deps.events?.proposed?.({
      skill: name,
      provenance: {
        runId: candidate.provenance.runId,
        ...(candidate.provenance.eventIds ? { eventIds: candidate.provenance.eventIds } : {}),
      },
    });
    return { name, skillMd };
  }

  /**
   * Load a single SKILL.md by explicit path (bypasses directory scanning —
   * used by tests, by the promote-then-reload flow, and by admins importing
   * a file from anywhere on disk). Same status rules as directory loading:
   * existing records keep their status, new records default to `approved`.
   *
   * @param path - absolute path to a SKILL.md file.
   * @returns the stored name and whether the record was new or updated.
   * @throws {SkillError} when the file is unreadable or invalid.
   */
  async loadFromFile(path: string): Promise<{ name: string; outcome: "new" | "updated" }> {
    const read = await this.deps.fs.readFile(path, { maxBytes: 65_536 });
    if (!read.ok) {
      throw new SkillError("skill.load.read_failed", `Failed to read ${path}: ${read.message}`, {
        path,
        code: read.code,
      });
    }
    const file = parseSkillMd(read.content, path);
    const outcome = await this.upsertFromDisk(file, parentDir(path));
    this.deps.events?.loaded?.({ skill: file.name, bytes: read.bytes });
    return { name: file.name, outcome };
  }

  /**
   * Render a stored record back to canonical SKILL.md text — the preview the
   * approval UI shows for a proposed skill, and the exact bytes `promote`
   * writes. Records are the source of truth, so this never touches the fs.
   *
   * @param name - the skill's stored name.
   * @returns the SKILL.md text, or null when the record is missing.
   * @throws {SkillError} when the stored record cannot render (corrupt row).
   */
  async renderRecord(name: string): Promise<string | null> {
    const record = await this.deps.store.get(name);
    if (!record) return null;
    return renderSkillMd(this.recordToFile(record));
  }

  /**
   * Hygiene check: every approved record whose `dir` points at a file is
   * re-read and compared against the store. Detects out-of-band edits,
   * deleted files and parse regressions — the drift report the skills admin
   * view renders.
   *
   * @returns drift entries (empty when the library is coherent). Proposed
   *   records are skipped: they have no file by design.
   */
  async validateLibrary(): Promise<SkillDriftEntry[]> {
    const records = await this.deps.store.list();
    const drift: SkillDriftEntry[] = [];
    for (const record of records) {
      if (record.status === "proposed") continue;
      const path = skillFilePath(record.dir);
      if (!(await this.deps.fs.exists(path))) {
        drift.push({ name: record.name, issue: "file_missing", detail: path });
        continue;
      }
      const read = await this.deps.fs.readFile(path, { maxBytes: 65_536 });
      if (!read.ok) {
        drift.push({ name: record.name, issue: "read_failed", detail: read.message });
        continue;
      }
      let parsed: SkillFile;
      try {
        parsed = parseSkillMd(read.content, path);
      } catch (e) {
        drift.push({ name: record.name, issue: "parse_failed", detail: toEngineError(e).message });
        continue;
      }
      if (
        parsed.description !== record.description ||
        parsed.whenToUse !== record.whenToUse ||
        parsed.body !== record.body
      ) {
        drift.push({
          name: record.name,
          issue: "content_drift",
          detail: "store record and SKILL.md differ (reload to pick up the file)",
        });
      }
    }
    return drift;
  }

  /**
   * The human approval queue: proposed records ordered oldest-first (then by
   * name for determinism). The `proposed` status IS the queue (Spec §5.2) —
   * this is the view the skills admin UI renders, with provenance attached
   * so the reviewer can jump to the originating run.
   *
   * @returns proposed records awaiting `promote` or `reject`.
   */
  async approvalQueue(): Promise<SkillRecordData[]> {
    const proposed = await this.deps.store.list("proposed");
    return proposed.sort(
      (a, b) =>
        (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0) ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );
  }

  /**
   * Promote a proposed skill: render its record to SKILL.md, write the file
   * into the workspace skills dir, flip the status to `approved`, and emit
   * `skill.approved`. This is the ONLY code path that materializes a
   * captured skill on disk.
   *
   * @param name - the skill's stored name.
   * @param by - approving principal for the audit event (default `"user"`).
   * @returns the written path and byte count.
   * @throws {SkillError} code `skill.promote.*` when the record is missing,
   *   not in `proposed` status, or the write fails.
   */
  async promote(name: string, by = "user"): Promise<{ name: string; path: string; bytes: number }> {
    const record = await this.deps.store.get(name);
    if (!record) {
      throw new SkillError("skill.promote.not_found", `Skill "${name}" does not exist`, { name });
    }
    if (record.status !== "proposed") {
      throw new SkillError(
        "skill.promote.not_proposed",
        `Skill "${name}" has status "${record.status}"; only proposed skills can be promoted`,
        { name, status: record.status },
      );
    }

    const file: SkillFile = {
      name: record.name,
      description: record.description,
      whenToUse: record.whenToUse,
      scripts: record.scripts,
      body: record.body,
    };
    const skillMd = renderSkillMd(file);
    const dir = this.targetDir(name);
    const path = skillFilePath(dir);

    // Some hosts implement createDirs on writeFile; mkdir first anyway so
    // minimal hosts work. A failed mkdir is not fatal until writeFile fails.
    await this.deps.fs.mkdir(dir, { recursive: true });
    const write = await this.deps.fs.writeFile(path, skillMd, { createDirs: true });
    if (!write.ok) {
      throw new SkillError("skill.promote.write_failed", `Failed to write ${path}: ${write.message}`, {
        path,
        code: write.code,
      });
    }

    const now = this.deps.clock.nowIso();
    await this.deps.store.upsert({
      ...record,
      dir,
      status: "approved",
      updatedAt: now,
    });
    this.bus.notify({ name, kind: "approved" });
    this.deps.events?.approved?.({ skill: name, by });
    return { name, path, bytes: write.bytes };
  }

  /**
   * Reject a skill with a human-readable reason and emit `skill.rejected`.
   * Idempotent: rejecting an already-rejected skill is a no-op that emits
   * nothing (the first reason stands).
   *
   * @param name - the skill's stored name.
   * @param reason - human explanation, recorded on the event.
   * @returns the final status.
   * @throws {SkillError} when the record does not exist.
   */
  async reject(name: string, reason: string): Promise<{ name: string; status: SkillStatus }> {
    const record = await this.deps.store.get(name);
    if (!record) {
      throw new SkillError("skill.reject.not_found", `Skill "${name}" does not exist`, { name });
    }
    if (record.status === "rejected") {
      return { name, status: "rejected" };
    }
    await this.deps.store.setStatus(name, "rejected");
    this.bus.notify({ name, kind: "rejected" });
    this.deps.events?.rejected?.({ skill: name, reason });
    return { name, status: "rejected" };
  }

  // -- internals ------------------------------------------------------------

  /** Workspace skills directory a skill name will land in on promote. */
  private targetDir(name: string): string {
    return joinPath(this.deps.dirs.workspaceRoot, ".co-work", "skills", name);
  }

  /** Reconstruct a SkillFile from a store record (shared by hydrate paths). */
  private recordToFile(record: SkillRecordData): SkillFile {
    return {
      name: record.name,
      description: record.description,
      whenToUse: record.whenToUse,
      scripts: [...record.scripts],
      body: record.body,
      sourcePath: record.dir ? skillFilePath(record.dir) : undefined,
    };
  }

  /** Upsert a disk-parsed file, preserving existing status (loader contract). */
  private async upsertFromDisk(file: SkillFile, dir: string): Promise<"new" | "updated"> {
    const existing = await this.deps.store.get(file.name);
    const now = this.deps.clock.nowIso();
    const record: SkillRecordData = {
      name: file.name,
      dir,
      description: file.description,
      whenToUse: file.whenToUse,
      status: existing?.status ?? "approved",
      body: file.body,
      scripts: file.scripts,
      // Disk files have no run provenance; a prior proposal's provenance is
      // preserved (the file may literally be the promoted proposal).
      provenance: existing?.provenance ?? null,
      embedding: skillEmbedding(file),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await this.deps.store.upsert(record);
    this.bus.notify({ name: file.name, kind: existing ? "updated" : "loaded" });
    return existing ? "updated" : "new";
  }

  /** Find a free name: `<base>`, `<base>-2`, ... for approved/proposed collisions. */
  private async availableName(base: string): Promise<string> {
    for (let attempt = 1; attempt <= 20; attempt++) {
      const candidate = attempt === 1 ? base : `${base}-${attempt}`;
      const existing = await this.deps.store.get(candidate);
      if (!existing || existing.status === "rejected" || existing.status === "disabled") {
        return candidate;
      }
    }
    throw new SkillError(
      "skill.propose.no_free_name",
      `No free skill name for "${base}" after 20 attempts`,
      { base },
    );
  }
}

/** A candidate could not be rendered into a valid SKILL.md (clamping could not save it). */
class CandidateNotRenderableError extends SkillError {
  constructor(cause: unknown) {
    const err = toEngineError(cause);
    super("skill.propose.unusable", `Candidate cannot be rendered: ${err.message}`, {
      cause: err.code,
      message: err.message,
    });
  }
}

/** One incoherence between the store and the on-disk library. */
export interface SkillDriftEntry {
  name: string;
  issue: "file_missing" | "read_failed" | "parse_failed" | "content_drift";
  detail: string;
}

/** Parent directory of a path (`/a/b/SKILL.md` → `/a/b`). */
function parentDir(path: string): string {
  const idx = path.lastIndexOf("/");
  if (idx <= 0) return "/";
  return path.slice(0, idx);
}

