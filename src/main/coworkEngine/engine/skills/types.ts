/**
 * Skill library contracts (Spec §5.2 U2 + §3.2 progressive disclosure).
 *
 * Types shared across the skills module: the injected dependency ports, the
 * parsed SKILL.md file model, capture candidates, the change bus that keeps
 * the retrieval cache coherent across promote/reject, and the evaluator /
 * proposal-writer ports the capture pipeline plugs into. Everything the
 * module touches (fs, storage, models, time) arrives through these ports —
 * the module never imports implementations (CONVENTIONS §1, §2).
 */

import type { HostFs, HostTime } from "../host/types";
import type { IGateway } from "../shared/gateway";
import type { SkillRecordData, SkillStore } from "../storage/ports";

// ---------------------------------------------------------------------------
// Records / status
// ---------------------------------------------------------------------------

/** Lifecycle status of a skill record (mirrors `SkillRecordData["status"]`). */
export type SkillStatus = SkillRecordData["status"];

// ---------------------------------------------------------------------------
// Event callbacks — payload shapes match events/schema.ts EXACTLY
// ---------------------------------------------------------------------------

/**
 * Outbound skill events. Each callback mirrors the corresponding ledger
 * payload from `events/schema.ts` field-for-field; the runtime implements
 * them to append `skill.*` events to the run ledger. All callbacks are
 * optional and must never throw into the caller (the runtime bridges them
 * defensively, same contract as the ledger's best-effort listeners).
 */
export interface SkillEvents {
  /** `skill.matched` — one call per retrieval hit. */
  matched?(payload: { skill: string; score: number }): void;
  /** `skill.loaded` — one call per SKILL.md ingested from disk. */
  loaded?(payload: { skill: string; bytes: number }): void;
  /** `skill.proposed` — a capture candidate entered the approval queue. */
  proposed?(payload: { skill: string; provenance: Record<string, unknown> }): void;
  /** `skill.approved` — a proposed skill was promoted to the library. */
  approved?(payload: { skill: string; by: string }): void;
  /** `skill.rejected` — a skill was rejected with a human reason. */
  rejected?(payload: { skill: string; reason: string }): void;
}

// ---------------------------------------------------------------------------
// File + candidate models
// ---------------------------------------------------------------------------

/**
 * A parsed SKILL.md. `version` is optional frontmatter metadata; it lives in
 * the file text only — the store record persists the retrieval-relevant
 * fields (name, description, whenToUse, body, scripts) per the storage port.
 *
 * @property name - kebab-case slug, `[a-z0-9-]`, max 48 chars.
 * @property description - 1–240 chars, the ONLY text that enters planner
 *   prompts (Spec §3.2 progressive disclosure).
 * @property whenToUse - optional routing hint, max 400 chars.
 * @property scripts - bundled script names; executing them goes through the
 *   same permission gate as any tool call (Spec §3.2).
 * @property body - full instructions after the frontmatter, 1–16 KB.
 * @property sourcePath - absolute path of the SKILL.md this was parsed from,
 *   absent for synthesized (capture-proposed) files.
 */
export interface SkillFile {
  name: string;
  description: string;
  whenToUse: string;
  version?: string;
  scripts: string[];
  body: string;
  sourcePath?: string;
}

/**
 * A reusable procedure distilled from a successful run, awaiting evaluation
 * and (if it passes) the human approval queue (Spec §5.2).
 *
 * @property name - suggested name; slugified before storage.
 * @property steps - 2–8 imperative instructions; rendered into the body.
 * @property provenance - audit trail back to the originating run.
 */
export interface CaptureCandidate {
  name: string;
  description: string;
  whenToUse: string;
  steps: string[];
  provenance: { runId: string; eventIds?: string[] };
}

/** One retrieval hit: name + description + similarity score. */
export interface SkillMatch {
  name: string;
  description: string;
  score: number;
}

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

/**
 * Evaluates a capture candidate before it enters the approval queue.
 * The default implementation runs structural checks only (steps ≥ 2,
 * non-trivial description, blocked-phrase scan); the runtime may inject a
 * fixture evaluator that actually exercises the skill (Spec §5.2).
 */
export interface SkillEvaluator {
  eval(candidate: CaptureCandidate): Promise<{ passed: boolean; reason: string }>;
}

/** Receives validated candidates and stores them as `proposed` records. */
export interface SkillProposalWriter {
  writeProposed(candidate: CaptureCandidate): Promise<{ name: string; skillMd: string }>;
}

// ---------------------------------------------------------------------------
// Change bus — loader ↔ retriever cache coherence
// ---------------------------------------------------------------------------

/** A skill-library mutation the retriever may need to react to. */
export interface SkillChange {
  name: string;
  kind: "loaded" | "updated" | "proposed" | "approved" | "rejected";
}

/**
 * Minimal pub/sub used inside the module so the loader can invalidate the
 * retriever's hydration cache on promote/reject without the two classes
 * holding references to each other (wired by `createSkills`).
 */
export interface SkillChangeBus {
  notify(change: SkillChange): void;
  subscribe(listener: (change: SkillChange) => void): () => void;
}

/**
 * Create an in-process {@link SkillChangeBus}. Listener exceptions are
 * swallowed — a faulty cache listener must never break a library mutation.
 *
 * @returns the bus; `notify` fans out synchronously to current subscribers.
 */
export function createSkillChangeBus(): SkillChangeBus {
  const listeners = new Set<(change: SkillChange) => void>();
  return {
    notify(change: SkillChange): void {
      for (const listener of listeners) {
        try {
          listener(change);
        } catch {
          // WHY: best-effort cache invalidation; never break the mutation.
        }
      }
    },
    subscribe(listener: (change: SkillChange) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Dependency bundle + directory contract
// ---------------------------------------------------------------------------

/**
 * Directory contract (Spec §3.2 / §5.2):
 * - workspace skills live at `<workspaceRoot>/.co-work/skills/<name>/SKILL.md`
 *   (human-authored; new disk files load as `approved`);
 * - org skills live at `<orgSkillsDir>/<name>/SKILL.md` (admin-curated, also
 *   `approved`);
 * - capture-proposed skills exist ONLY as store records with status
 *   `proposed` until `promote()` writes the file into the workspace dir.
 */
export interface SkillsDirs {
  /** Absolute workspace root; skills resolve under `.co-work/skills/`. */
  workspaceRoot: string;
  /** Optional org-level library directory (`<orgDir>/skills/`). */
  orgSkillsDir?: string;
}

/**
 * Everything the skills module needs, injected (CONVENTIONS §1).
 *
 * @property fs - host filesystem port (reads/writes SKILL.md files).
 * @property store - skill record persistence.
 * @property gateway - model gateway; used by the capture pipeline (small
 *   model, `extract` task).
 * @property clock - injectable time for record timestamps.
 * @property events - optional outbound event callbacks (see {@link SkillEvents}).
 * @property dirs - directory contract (see {@link SkillsDirs}).
 * @property evaluator - optional capture evaluator override; defaults to the
 *   structural evaluator.
 * @property changeBus - optional shared bus; `createSkills` builds one when
 *   omitted so loader mutations invalidate the retriever cache.
 */
export interface SkillsDeps {
  fs: HostFs;
  store: SkillStore;
  gateway: IGateway;
  clock: HostTime;
  events?: SkillEvents;
  dirs: SkillsDirs;
  evaluator?: SkillEvaluator;
  changeBus?: SkillChangeBus;
}

// ---------------------------------------------------------------------------
// Module facade
// ---------------------------------------------------------------------------

/**
 * The public surface of the skills module, assembled by `createSkills`.
 * Thin delegation over loader + retriever + capture; the pieces are also
 * exposed directly for the runtime and tests.
 */
export interface Skills {
  /** Disk loader / proposal lifecycle (`loadFromDirs`, `promote`, `reject`). */
  readonly loader: import("./loader").SkillLoader;
  /** Retrieval with progressive disclosure (`match`, `hydrate`). */
  readonly retriever: import("./retrieval").SkillRetriever;
  /** Post-run capture pipeline (`maybeCapture`). */
  readonly capture: import("./capture").SkillCapture;
  /** Load from the configured workspace + org directories. */
  loadConfigured(): Promise<import("./loader").SkillLoadReport>;
  /** Retrieve top-k skills for a goal (name + description only). */
  match(goal: string, k?: number): Promise<SkillMatch[]>;
  /** Hydrate the full body of an approved skill (disclosure boundary). */
  hydrate(name: string, runId?: string): Promise<SkillFile>;
  /** Mine a completed run for reusable procedures. */
  maybeCapture(input: import("./capture").CaptureInput): Promise<CaptureCandidate[]>;
  /** Store a candidate as proposed (manual / API path). */
  propose(candidate: CaptureCandidate): Promise<{ name: string; skillMd: string }>;
  /** Promote a proposed skill: write the file, set status approved. */
  promote(name: string, by?: string): Promise<{ name: string; path: string; bytes: number }>;
  /** Reject a skill with a human-readable reason. */
  reject(name: string, reason: string): Promise<{ name: string; status: SkillStatus }>;
  /** Render the compact prompt block for planner prompts. */
  promptBlock(matches: readonly SkillMatch[]): string;
  /** List records by status (store passthrough for the UI). */
  list(status?: SkillStatus): Promise<SkillRecordData[]>;
}
