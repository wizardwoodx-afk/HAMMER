/**
 * Metadata miner — horizon 3 of the Verifier Loop (Spec §5.4, table row 3).
 *
 * "Failure mining over the event store: cluster failures, propose rule and
 * skill updates, feed the eval suite." Runs as a BATCH job across runs —
 * the compounding engine that turns recurring failures into checks, skills,
 * policies and eval cases, so the system stops repeating its mistakes
 * (the compounding flywheel applied to enterprise work, Spec §5.2).
 *
 * Pipeline (all local, all deterministic):
 * 1. Load recent failed/interrupted runs (plus completed runs for the
 *    skill-mining half) from the {@link RunStore}.
 * 2. Read each run's ledger through the injected {@link EventReader} and
 *    fold terminal failure records (exhausted tool failures, failed steps,
 *    failed checks, permission denials, run/engine/model failures, failed
 *    outer grades). Without an event reader the miner degrades to
 *    run-record failure fields — still useful, never a crash.
 * 3. Cluster records by signature `${tool}::${checkKind || errorCode}::
 *    ${firstErrorToken}`; keep clusters with ≥ 2 occurrences.
 * 4. Propose a systemic response per cluster: check / skill / policy / eval.
 *    Every proposal ALSO carries a machine-usable artifact — a strict check
 *    template, a policy-rule draft, an eval case, or a SKILL.md outline —
 *    so the runtime can act without parsing prose. Skill proposals
 *    additionally come from `mineActionSequences` — repeated 2..6-step tool
 *    chains across runs (successful ones included).
 * 5. Record one lesson per cluster into the {@link MemoryStore} (kind
 *    "lesson", scope "workspace", embedding via shared/embeddings — local
 *    and free) and emit one `verifier.meta.found` event per NEW or GROWN
 *    cluster. Lesson ids are signature-derived, so re-mining unchanged
 *    history is a no-op (idempotent batch semantics).
 *
 * WHY NO MODEL: the meta loop must be free and offline (Spec §5.3 — replays
 * and mining are "instant, offline, and free"). Every proposal here is
 * template-generated from deterministic facts; a model would add cost,
 * nondeterminism and a budget dependency to the very loop that guards the
 * budget.
 */

import { z } from "zod";
import { EngineError, toEngineError } from "../shared/errors";
import { fnv1a, slugify } from "../shared/ids";
import { embed } from "../shared/embeddings";
import type { RunRecord } from "../storage/ports";
import type {
  CheckTemplate,
  ClusterArtifact,
  EvalCase,
  EventReader,
  FailureCluster,
  LedgerEventInput,
  MineInput,
  MineResult,
  MineStats,
  ProposalKind,
  VerifierDeps,
} from "./types";
import { EMPTY_EVENT_READER, toLedgerEvents } from "./types";
import { mineActionSequences, sequenceToSkillOutline } from "./metaSequences";
import type { MinedSequence, SequenceRunInput } from "./metaSequences";
import { ChecksEvaluatedShape } from "./inner";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Default number of failed/interrupted runs folded per mining pass. */
export const DEFAULT_MINE_LIMIT = 50;
/** Number of completed runs additionally loaded for sequence (skill) mining. */
export const SEQUENCE_RUN_LIMIT = 50;
/** Hard safety cap on total runs folded in one pass. */
export const MINE_MAX_RUNS = 200;
/** Max sample run ids surfaced per cluster. */
export const MAX_SAMPLE_RUNS = 5;
/** Max skill proposals per pass (keeps the review queue human-sized). */
export const MAX_SKILL_PROPOSALS = 5;
/** Existing-lesson lookback when detecting unchanged clusters. */
export const LESSON_LOOKBACK = 500;
/** Words of the error message folded into the signature token. */
const SIGNATURE_TOKEN_WORDS = 6;

// ---------------------------------------------------------------------------
// Parse boundary — local mirrors of the folded event payloads
// ---------------------------------------------------------------------------
// SAFETY: mined ledgers are foreign input; each shape mirrors the catalog
// schema and malformed payloads are skipped (mining degrades gracefully —
// it must never throw on someone else's corrupt event).

const StepDispatchedShape = z.object({
  stepId: z.string().min(1),
  attempt: z.number().int(),
  tool: z.string().min(1),
  boundArgsDigest: z.string(),
});

const StepOutcomeShape = z.object({
  stepId: z.string().min(1),
  status: z.enum(["done", "failed", "skipped"]),
  attempts: z.number().int(),
  error: z.string().optional(),
  durationMs: z.number().optional(),
});

const ToolFailedShape = z.object({
  tool: z.string().min(1),
  stepId: z.string().optional(),
  code: z.string().min(1),
  message: z.string(),
  attempt: z.number().int(),
  willRetry: z.boolean().default(false),
});

const ToolDeniedShape = z.object({
  tool: z.string().min(1),
  stepId: z.string().optional(),
  reason: z.string(),
});

const RunFailedShape = z.object({
  code: z.string().min(1),
  message: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});

const ModelCallFailedShape = z.object({
  callId: z.string(),
  kind: z.string().min(1),
  message: z.string(),
  attempts: z.number().int(),
});

const ErrorRaisedShape = z.object({
  code: z.string().min(1),
  message: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
  surface: z.string().optional(),
});

const OuterGradeShape = z.object({
  passed: z.boolean(),
  score: z.number(),
  notes: z.string(),
  evidence: z.array(z.string()).default([]),
  repairAttempted: z.boolean().default(false),
});

// ---------------------------------------------------------------------------
// Failure records and signatures
// ---------------------------------------------------------------------------

/** One terminal failure as folded from one run's ledger. */
export interface FailureRecord {
  runId: string;
  stepId: string | null;
  /** Tool (or synthetic source like `run`, `engine`, `model.call`). */
  tool: string;
  /** Failed check kind when the failure IS a check failure. */
  checkKind: string | null;
  /** Error code when the failure is a tool/step/run error. */
  errorCode: string | null;
  message: string;
}

/**
 * The first {@link SIGNATURE_TOKEN_WORDS} words of an error message,
 * lowercased and punctuation-stripped — the error-class token that makes
 * signatures group causes rather than exact strings.
 *
 * @param message - Raw error message.
 * @returns The normalized token (possibly empty for blank messages).
 */
export function firstErrorToken(message: string): string {
  return message
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .slice(0, SIGNATURE_TOKEN_WORDS)
    .join(" ");
}

/**
 * Build the deterministic failure signature:
 * `${tool}::${checkKind || errorCode || "unknown"}::${firstErrorToken}`.
 * Check failures win over error codes (a failed check IS the class); the
 * token separates same-tool failures of different error shapes.
 *
 * @param record - The folded failure record.
 * @returns The signature string.
 */
export function buildFailureSignature(record: FailureRecord): string {
  const middle = record.checkKind ?? record.errorCode ?? "unknown";
  return `${record.tool}::${middle}::${firstErrorToken(record.message)}`;
}

/**
 * Fold one run's ledger into terminal failure records.
 *
 * Folded events (terminal failures only — retries that later succeeded are
 * noise for lesson mining, so `tool.failed` with `willRetry: true` is
 * skipped; the retry-exhausted failure carries the signal):
 * - `step.outcome` (status `failed`) — the step's tool comes from the
 *   run's `step.dispatched` map.
 * - `tool.failed` (retry-exhausted) — code + message.
 * - `tool.denied` — permission denial (policy-proposal signal), synthetic
 *   code `permission.denied`.
 * - `step.checks_evaluated` — every failed check result (strict or advisory).
 * - `run.failed`, `error.raised`, `model.call_failed` — run-level failures.
 * - `verifier.outer.grade` (passed=false) — recurring grading failures are
 *   the strongest meta signal; the notes' first words form the token.
 *
 * @param events - The run's ledger events (any order).
 * @param runId - The run the events belong to.
 * @returns Failure records in event order; empty for a clean run.
 */
export function foldFailureRecords(events: readonly LedgerEventInput[], runId: string): FailureRecord[] {
  const records: FailureRecord[] = [];
  const dispatchedTools = new Map<string, string>();

  const toolForStep = (stepId: string | null | undefined): string => {
    if (!stepId) return "plan";
    return dispatchedTools.get(stepId) ?? "unknown";
  };

  for (const ev of toOrdered(events)) {
    switch (ev.type) {
      case "step.dispatched": {
        const parsed = StepDispatchedShape.safeParse(ev.payload);
        if (parsed.success) dispatchedTools.set(parsed.data.stepId, parsed.data.tool);
        break;
      }
      case "step.outcome": {
        const parsed = StepOutcomeShape.safeParse(ev.payload);
        if (!parsed.success || parsed.data.status !== "failed") break;
        records.push({
          runId,
          stepId: parsed.data.stepId,
          tool: toolForStep(parsed.data.stepId),
          checkKind: null,
          errorCode: "step.failed",
          message: parsed.data.error?.trim() || `step ${parsed.data.stepId} failed`,
        });
        break;
      }
      case "tool.failed": {
        const parsed = ToolFailedShape.safeParse(ev.payload);
        if (!parsed.success || parsed.data.willRetry) break;
        records.push({
          runId,
          stepId: parsed.data.stepId ?? null,
          tool: parsed.data.tool,
          checkKind: null,
          errorCode: parsed.data.code,
          message: parsed.data.message,
        });
        break;
      }
      case "tool.denied": {
        const parsed = ToolDeniedShape.safeParse(ev.payload);
        if (!parsed.success) break;
        records.push({
          runId,
          stepId: parsed.data.stepId ?? null,
          tool: parsed.data.tool,
          checkKind: null,
          errorCode: "permission.denied",
          message: parsed.data.reason,
        });
        break;
      }
      case "step.checks_evaluated": {
        const parsed = ChecksEvaluatedShape.safeParse(ev.payload);
        if (!parsed.success) break;
        for (const result of parsed.data.results) {
          if (result.passed) continue;
          records.push({
            runId,
            stepId: parsed.data.stepId,
            tool: toolForStep(parsed.data.stepId),
            checkKind: result.kind,
            errorCode: null,
            message: result.detail?.trim() || `check ${result.checkId} (${result.kind}) failed`,
          });
        }
        break;
      }
      case "run.failed": {
        const parsed = RunFailedShape.safeParse(ev.payload);
        if (!parsed.success) break;
        records.push({ runId, stepId: null, tool: "run", checkKind: null, errorCode: parsed.data.code, message: parsed.data.message });
        break;
      }
      case "model.call_failed": {
        const parsed = ModelCallFailedShape.safeParse(ev.payload);
        if (!parsed.success) break;
        records.push({ runId, stepId: null, tool: "model.call", checkKind: null, errorCode: parsed.data.kind, message: parsed.data.message });
        break;
      }
      case "error.raised": {
        const parsed = ErrorRaisedShape.safeParse(ev.payload);
        if (!parsed.success) break;
        records.push({ runId, stepId: null, tool: "engine", checkKind: null, errorCode: parsed.data.code, message: parsed.data.message });
        break;
      }
      case "verifier.outer.grade": {
        const parsed = OuterGradeShape.safeParse(ev.payload);
        if (!parsed.success || parsed.data.passed) break;
        records.push({
          runId,
          stepId: null,
          tool: "verifier.outer",
          checkKind: null,
          errorCode: "grade.failed",
          message: parsed.data.notes,
        });
        break;
      }
      default:
        break; // not a failure event — not folded here
    }
  }
  return records;
}

/** Deterministic event ordering (seq-sorted when fully numbered). */
function toOrdered(events: readonly LedgerEventInput[]): readonly LedgerEventInput[] {
  const allNumbered = events.every((ev) => typeof ev.seq === "number" && Number.isFinite(ev.seq));
  if (!allNumbered) return events;
  return [...events].sort((a, b) => a.seq - b.seq);
}

// ---------------------------------------------------------------------------
// Clustering
// ---------------------------------------------------------------------------

/** Internal cluster representation (richer than the exported shape). */
export interface InternalCluster {
  signature: string;
  occurrences: number;
  runIds: string[];
  tool: string;
  checkKind: string | null;
  errorCode: string | null;
  firstMessage: string;
  records: FailureRecord[];
}

/**
 * Cluster failure records by signature, keeping clusters with at least
 * `minOccurrences` records (default 2 — single failures are noise, the meta
 * loop reacts to RECURRENCE). Deterministic: clusters are emitted in
 * first-seen record order.
 *
 * @param records - Failure records from any number of runs.
 * @param minOccurrences - Floor for cluster membership (default 2).
 * @returns Clusters with their records, first-seen order.
 */
export function clusterBySignature(records: readonly FailureRecord[], minOccurrences = 2): InternalCluster[] {
  const bySignature = new Map<string, InternalCluster>();
  for (const record of records) {
    const signature = buildFailureSignature(record);
    const existing = bySignature.get(signature);
    if (existing) {
      existing.occurrences += 1;
      if (!existing.runIds.includes(record.runId)) existing.runIds.push(record.runId);
      existing.records.push(record);
      continue;
    }
    bySignature.set(signature, {
      signature,
      occurrences: 1,
      runIds: [record.runId],
      tool: record.tool,
      checkKind: record.checkKind,
      errorCode: record.errorCode,
      firstMessage: record.message,
      records: [record],
    });
  }
  const clusters: InternalCluster[] = [];
  for (const cluster of bySignature.values()) {
    if (cluster.occurrences >= minOccurrences) clusters.push(cluster);
  }
  return clusters;
}

// ---------------------------------------------------------------------------
// Proposals and machine-usable artifacts
// ---------------------------------------------------------------------------

/** Check kinds that assert on produced files. */
const FILE_CHECK_KINDS = new Set(["file_exists", "file_contains", "file_absent", "schema_valid"]);

/** Whether the tool belongs to a family that produces workspace artifacts. */
function isArtifactToolFamily(tool: string): boolean {
  return tool.startsWith("fs.") || tool.startsWith("shell.") || tool.startsWith("git.");
}

/**
 * Route a failure cluster to its proposal kind (Spec §5.4 row 3):
 * - `policy` — every record is a permission denial (`tool.denied`): the
 *   failures are governance gaps, propose a policy diff.
 * - `check` — check failures, or artifact-family tool failures: propose a
 *   new (pre-flight) acceptance check — "recurring failure clusters -> new
 *   checks".
 * - `eval` — everything else (run/engine/model/grade failures): propose an
 *   eval case reproducing the class.
 * (`skill` never comes from failure clusters — it comes from mined action
 * sequences in successful runs; see {@link sequenceClusters}.)
 *
 * @param cluster - The failure cluster.
 * @returns The proposal kind.
 */
export function proposalKindFor(cluster: InternalCluster): ProposalKind {
  if (cluster.errorCode === "permission.denied") return "policy";
  if (cluster.checkKind !== null) return "check";
  if (isArtifactToolFamily(cluster.tool)) return "check";
  return "eval";
}

/**
 * Build the human-readable proposal description for a failure cluster.
 * Templates are deterministic; each names the exact tool, class and first
 * observed error so a reviewer can act without re-reading the runs.
 *
 * @param cluster - The failure cluster.
 * @param kind - Precomputed proposal kind (from {@link proposalKindFor}).
 * @returns The description (≤ 400 chars).
 */
export function buildProposalDescription(cluster: InternalCluster, kind: ProposalKind): string {
  const token = firstErrorToken(cluster.firstMessage);
  const sample = cluster.firstMessage.length > 120 ? `${cluster.firstMessage.slice(0, 119)}…` : cluster.firstMessage;
  switch (kind) {
    case "check": {
      if (cluster.checkKind !== null && FILE_CHECK_KINDS.has(cluster.checkKind)) {
        return `Add a ${cluster.checkKind} check after ${cluster.tool} steps producing file artifacts; recurring failure ("${token}"): "${sample}".`;
      }
      if (cluster.checkKind !== null) {
        return `Add a ${cluster.checkKind} check after ${cluster.tool} steps; recurring failure ("${token}"): "${sample}".`;
      }
      return `Add a pre-flight check before ${cluster.tool} steps (file_exists on targets, or a dry-run command_exit_zero); recurring failure ("${token}"): "${sample}".`;
    }
    case "policy":
      return `Policy gap: ${cluster.tool} denied ${cluster.occurrences} times ("${token}"). Propose a scoped allow rule, or pre-plan an approved alternative tool for this class of steps.`;
    case "eval":
      return `Add an eval case replaying this failure class (${cluster.signature}); assert that the fix (check/skill/policy) prevents recurrence. First error: "${sample}".`;
    case "skill":
      return `Capture the repeated procedure as a skill (see the skillOutline artifact); support ${cluster.occurrences} across ${cluster.runIds.length} runs.`;
    default: {
      const exhausted: never = kind;
      return `Unrouted proposal (${String(exhausted)}) for ${cluster.signature}`;
    }
  }
}

/**
 * Build the machine-usable check template for a `check` proposal — what the
 * planner attaches to future steps of the same tool. Spec fields carry
 * `"<placeholder>"` tokens the planner binds per step (the template is a
 * contract, not a filled spec). Placement is `before` (pre-flight) for
 * tool-failure clusters and `after` for failed-check clusters.
 *
 * @param cluster - The failure cluster.
 * @returns The strict check template.
 */
export function buildCheckTemplate(cluster: InternalCluster): CheckTemplate {
  const kind = cluster.checkKind ?? (cluster.tool.startsWith("fs.") ? "file_exists" : "command_exit_zero");
  const spec: Record<string, unknown> = {};
  if (FILE_CHECK_KINDS.has(kind)) {
    spec["path"] = "<target-file>";
    if (kind === "file_contains") spec["pattern"] = "<expected-substring>";
    if (kind === "schema_valid") spec["jsonShape"] = { "<field>": "<type>" };
  } else if (kind === "command_exit_zero" || kind === "test_pass") {
    spec["command"] = ["<verify-command>"];
    spec["timeoutMs"] = 30_000;
  }
  return {
    kind,
    spec,
    attachTo: cluster.tool,
    placement: cluster.checkKind !== null ? "after" : "before",
    strict: true,
    rationale: `Mined from ${cluster.occurrences} recurrences of ${cluster.signature}`,
  };
}

/**
 * Build the policy-rule draft for a `policy` proposal — a scoped, reviewable
 * text (the governance module owns the real DSL; this is the human-review
 * starting point that names the tool, the observed denials and the scope).
 *
 * @param cluster - The permission-denial cluster.
 * @returns The draft text for the policy review queue.
 */
export function buildPolicyDraft(cluster: InternalCluster): string {
  const token = firstErrorToken(cluster.firstMessage);
  return [
    `# Proposed policy rule (mined from ${cluster.occurrences} denials of ${cluster.tool})`,
    `permit (${cluster.tool})`,
    `  when scope == "workspace"`,
    `  and args match the recurring legitimate use ("${token}")`,
    `  and riskLevel in ["low", "medium"]`,
    `  requiring approval "once"`,
    ``,
    `# Observed denial reason (first): "${cluster.firstMessage}"`,
    `# Sample runs: ${cluster.runIds.slice(0, MAX_SAMPLE_RUNS).join(", ")}`,
    `# Review note: if the use is NOT legitimate, instead pre-plan an`,
    `# alternative tool in the planner prompt for this class of steps.`,
  ].join("\n");
}

/**
 * Build the eval-suite case for an `eval` proposal (Spec §4.3: "every
 * regression fixed in the harness becomes a new eval case"). The fixture is
 * the observed failure corpus itself — evals as forks of real runs (§5.3).
 *
 * @param cluster - The failure cluster.
 * @returns The eval case (name, goal, fixture runs, pass assertions).
 */
export function buildEvalCase(cluster: InternalCluster): EvalCase {
  return {
    name: slugify(cluster.signature, "mined-failure"),
    goal: `Reproduce the failure class ${cluster.signature} and verify the systemic fix prevents it`,
    fixtureRunIds: cluster.runIds.slice(0, MAX_SAMPLE_RUNS),
    expected: [
      `no run in the eval batch ends with a failure whose signature is ${cluster.signature}`,
      `the step using ${cluster.tool} either succeeds or fails with a DIFFERENT signature`,
      `the proposal artifact for this cluster is attached in the planner's check library (or policy/skill equivalent)`,
    ],
  };
}

/**
 * The machine-usable artifact for a cluster (one field per proposal kind).
 *
 * @param cluster - The failure cluster.
 * @param kind - Precomputed proposal kind.
 * @returns The artifact (all fields the kind can carry).
 */
export function artifactFor(cluster: InternalCluster, kind: ProposalKind): ClusterArtifact {
  switch (kind) {
    case "check":
      return { checkTemplate: buildCheckTemplate(cluster) };
    case "policy":
      return { policyDraft: buildPolicyDraft(cluster) };
    case "eval":
      return { evalCase: buildEvalCase(cluster) };
    case "skill":
      return {}; // skill outlines are built from sequences, not failure clusters
    default: {
      const exhausted: never = kind;
      return { evalCase: buildEvalCase({ ...cluster, signature: String(exhausted) }) };
    }
  }
}

/**
 * Build skill-proposal clusters from mined action sequences (the U2 capture
 * trigger): each repeated 2..6-step chain across ≥ 2 runs becomes a cluster
 * whose proposal is a skill capture and whose artifact is a full
 * {@link SkillOutline} for the capture pipeline.
 *
 * @param sequences - Mined sequences (ranked, deduped).
 * @returns FailureCluster-shaped skill proposals, capped at
 *          {@link MAX_SKILL_PROPOSALS}.
 */
export function sequenceClusters(sequences: readonly MinedSequence[]): FailureCluster[] {
  const out: FailureCluster[] = [];
  for (const sequence of sequences.slice(0, MAX_SKILL_PROPOSALS)) {
    const signature = `sequence::${sequence.chain.join(">")}`;
    const description = `Capture the repeated procedure as a skill: ${sequence.chain.join(" -> ")} (support ${sequence.support} across ${sequence.runIds.length} runs); route through SKILL.md capture with a fixture eval before promotion.`;
    out.push({
      clusterId: clusterIdFor(signature),
      signature,
      occurrences: sequence.support,
      sampleRunIds: sequence.runIds.slice(0, MAX_SAMPLE_RUNS),
      proposal: { kind: "skill", description },
      artifact: { skillOutline: sequenceToSkillOutline(sequence) },
    });
  }
  return out;
}

/** Deterministic cluster id from a signature — stable across mining passes. */
export function clusterIdFor(signature: string): string {
  return `meta_${fnv1a(signature).toString(16).padStart(8, "0")}`;
}

/** Deterministic lesson id — re-mining the same cluster upserts, not duplicates. */
export function lessonIdFor(signature: string): string {
  return `lesson_${fnv1a(`lesson::${signature}`).toString(16).padStart(8, "0")}`;
}

/**
 * Template the workspace-scoped lesson content recorded into memory for a
 * cluster. The content is what later runs retrieve (embedding-indexed), so
 * it leads with the searchable signature and ends with the actionable
 * proposal. The `Seen Nx` line is machine-parseable ({@link
 * lessonOccurrences}) for growth detection.
 *
 * @param cluster - The failure cluster.
 * @param kind - Proposal kind.
 * @param description - Proposal description.
 * @returns The lesson content (multi-line).
 */
export function lessonContent(cluster: InternalCluster, kind: ProposalKind, description: string): string {
  const signal =
    cluster.checkKind !== null
      ? `${cluster.tool} failing ${cluster.checkKind} checks`
      : `${cluster.tool} failing with ${cluster.errorCode ?? "unknown error"}`;
  return [
    `[lesson|meta] ${cluster.signature}`,
    `Seen ${cluster.occurrences}x across runs ${cluster.runIds.slice(0, MAX_SAMPLE_RUNS).join(", ")}.`,
    `Signal: ${signal}.`,
    `Proposal (${kind}): ${description}`,
    `First observed error: "${cluster.firstMessage}"`,
  ].join("\n");
}

/** Regex extracting the occurrence count from a lesson's `Seen Nx` line. */
const LESSON_SEEN_PATTERN = /^Seen (\d+)x /m;

/**
 * Parse the occurrence count out of a lesson written by {@link lessonContent}
 * — the growth detector: a cluster whose count grew since the last pass must
 * re-record and re-emit even though its lesson already exists.
 *
 * @param content - The stored lesson content.
 * @returns The parsed count, or null when the content has no `Seen Nx` line.
 */
export function lessonOccurrences(content: string): number | null {
  const match = LESSON_SEEN_PATTERN.exec(content);
  if (!match) return null;
  const parsed = Number.parseInt(match[1] ?? "", 10);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Template the lesson content for a skill (sequence) cluster. */
function sequenceLessonContent(cluster: FailureCluster): string {
  return [
    `[lesson|meta] ${cluster.signature}`,
    `Seen ${cluster.occurrences}x across runs ${cluster.sampleRunIds.join(", ")}.`,
    `Proposal (skill): ${cluster.proposal.description}`,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// MetaMiner
// ---------------------------------------------------------------------------

/**
 * The across-runs horizon. One instance per composition root; `mine` passes
 * are idempotent (signature-derived lesson ids + growth detection), so
 * running the batch twice over the same history changes nothing.
 */
export class MetaMiner {
  private readonly deps: VerifierDeps;
  private readonly reader: EventReader;

  /** @param deps - Verifier deps; `runs`, `memory`, `clock` and optionally `events` + `eventReader` are used. */
  constructor(deps: VerifierDeps) {
    this.deps = deps;
    this.reader = deps.eventReader ?? EMPTY_EVENT_READER;
  }

  /**
   * Mine failure clusters (and skill candidates) across runs — clusters only.
   * See {@link mineDetailed} for the stats-carrying variant.
   */
  async mine(input: MineInput = {}): Promise<FailureCluster[]> {
    return (await this.mineDetailed(input)).clusters;
  }

  /**
   * Mine with full pass statistics. Batch semantics:
   *
   * - Failed/interrupted runs are fetched most-recent-first (limit, default
   *   {@link DEFAULT_MINE_LIMIT}); `since` then filters that window by
   *   creation time (ISO lexicographic compare — both sides come from the
   *   engine clock).
   * - Completed runs (up to {@link SEQUENCE_RUN_LIMIT}) are additionally
   *   fetched for action-sequence mining — skills come from what works.
   * - Every cluster with ≥ 2 occurrences produces a workspace-scoped lesson
   *   in memory (embedding via shared/embeddings — local and free) plus one
   *   `verifier.meta.found` event — EXCEPT clusters whose lesson already
   *   exists with the SAME occurrence count (idempotent re-run: skipped,
   *   counted in `stats.lessonsUnchanged`). Grown clusters re-record and
   *   re-emit.
   *
   * No model calls, no writes outside memory/events — free and offline by
   * design (Spec §5.3/§5.4).
   *
   * @param input - Optional `since` (ISO timestamp) and `limit`.
   * @returns The clusters (failure + skill, occurrences desc then signature
   *          asc) plus the pass statistics.
   * @throws {EngineError} With code `verifier.meta_lesson_failed` when one or
   *         more lessons could not be recorded (already-recorded clusters
   *         are listed in `details.recorded`; the failure list in
   *         `details.errors`).
   */
  async mineDetailed(input: MineInput = {}): Promise<MineResult> {
    const startedAt = this.deps.clock.monotonicMs();
    const limit = Math.min(Math.max(1, Math.round(input.limit ?? DEFAULT_MINE_LIMIT)), MINE_MAX_RUNS);

    // 1. Load failed/interrupted runs (most recent first), then apply `since`.
    const failedRuns = await this.deps.runs.list({ statuses: ["failed", "interrupted"], limit });
    const since = input.since?.trim();
    const minedFailedRuns = since ? failedRuns.filter((run) => run.createdAt >= since) : failedRuns;

    // 2. Read ledgers and fold failure records.
    const failureRecords: FailureRecord[] = [];
    const sequenceRuns: SequenceRunInput[] = [];
    let runsReadFromLedger = 0;
    for (const run of minedFailedRuns.slice(0, limit)) {
      const events = await this.readEvents(run);
      if (events.length > 0) runsReadFromLedger += 1;
      failureRecords.push(...foldFailureRecords(events, run.runId));
      // Fallback signal when the ledger is unavailable: the run record's own
      // failure field still carries the class of the terminal failure.
      if (events.length === 0) {
        failureRecords.push(...runRecordFallback(run));
      }
      sequenceRuns.push({ runId: run.runId, events });
    }

    // 3. Completed runs contribute their (successful) action chains only.
    const completedRuns = await this.deps.runs.list({ statuses: ["completed"], limit: SEQUENCE_RUN_LIMIT });
    for (const run of completedRuns) {
      if (sequenceRuns.length >= MINE_MAX_RUNS) break;
      if (sequenceRuns.some((seq) => seq.runId === run.runId)) continue;
      const events = await this.readEvents(run);
      if (events.length > 0) runsReadFromLedger += 1;
      sequenceRuns.push({ runId: run.runId, events });
    }

    // 4. Cluster failures and mine repeated procedures.
    const clusters = clusterBySignature(failureRecords);
    const sequences = mineActionSequences(sequenceRuns);
    const skillClusters = sequenceClusters(sequences);

    // 5. Existing lessons (for idempotency + growth detection).
    const existingLessons = await this.deps.memory.listByScope("workspace", LESSON_LOOKBACK);
    const existingBySignature = new Map<string, number>();
    for (const lesson of existingLessons) {
      const occurrences = lessonOccurrences(lesson.content);
      if (occurrences !== null) existingBySignature.set(lesson.id, occurrences);
    }

    // 6. Record lessons + emit events for new/grown clusters.
    const out: FailureCluster[] = [];
    const lessonErrors: Array<{ clusterId: string; error: string }> = [];
    const recorded: string[] = [];
    const stats: MineStats = {
      failedRunsExamined: minedFailedRuns.length,
      completedRunsExamined: completedRuns.length,
      runsReadFromLedger,
      failureRecordsFolded: failureRecords.length,
      sequencesMined: sequences.length,
      clustersFound: clusters.length + skillClusters.length,
      clustersByKind: { check: 0, skill: 0, policy: 0, eval: 0 },
      lessonsRecorded: 0,
      lessonsUnchanged: 0,
      eventsEmitted: 0,
      durationMs: 0,
    };

    for (const cluster of clusters) {
      const kind = proposalKindFor(cluster);
      const description = buildProposalDescription(cluster, kind);
      stats.clustersByKind[kind] += 1;
      const lessonId = lessonIdFor(cluster.signature);
      const exported: FailureCluster = {
        clusterId: clusterIdFor(cluster.signature),
        signature: cluster.signature,
        occurrences: cluster.occurrences,
        sampleRunIds: cluster.runIds.slice(0, MAX_SAMPLE_RUNS),
        proposal: { kind, description },
        artifact: artifactFor(cluster, kind),
      };
      out.push(exported);

      const previousOccurrences = existingLessons.some((lesson) => lesson.id === lessonId)
        ? existingBySignature.get(lessonId) ?? null
        : null;
      if (previousOccurrences !== null && previousOccurrences === cluster.occurrences) {
        stats.lessonsUnchanged += 1;
        continue; // known cluster, unchanged — no re-record, no re-emit
      }

      try {
        const content = lessonContent(cluster, kind, description);
        await this.deps.memory.record({
          id: lessonId,
          kind: "lesson",
          content,
          scope: "workspace",
          embedding: embed(content),
          source: { runId: cluster.runIds[0] ?? "unknown" },
          createdAt: this.deps.clock.nowIso(),
        });
        stats.lessonsRecorded += 1;
        recorded.push(exported.clusterId);
      } catch (error) {
        lessonErrors.push({ clusterId: exported.clusterId, error: toEngineError(error).message });
        continue; // lesson failed — do not emit a "found" event for it
      }

      this.deps.events?.onMetaFound?.({
        clusterId: exported.clusterId,
        pattern: exported.signature,
        occurrences: exported.occurrences,
        proposal: description,
        proposalKind: kind,
      });
      stats.eventsEmitted += 1;
    }

    for (const exported of skillClusters) {
      stats.clustersByKind.skill += 1;
      out.push(exported);
      const lessonId = lessonIdFor(exported.signature);
      const previousOccurrences = existingLessons.some((lesson) => lesson.id === lessonId)
        ? existingBySignature.get(lessonId) ?? null
        : null;
      if (previousOccurrences !== null && previousOccurrences === exported.occurrences) {
        stats.lessonsUnchanged += 1;
        continue;
      }
      try {
        const content = sequenceLessonContent(exported);
        await this.deps.memory.record({
          id: lessonId,
          kind: "lesson",
          content,
          scope: "workspace",
          embedding: embed(content),
          source: { runId: exported.sampleRunIds[0] ?? "unknown" },
          createdAt: this.deps.clock.nowIso(),
        });
        stats.lessonsRecorded += 1;
        recorded.push(exported.clusterId);
      } catch (error) {
        lessonErrors.push({ clusterId: exported.clusterId, error: toEngineError(error).message });
        continue;
      }
      this.deps.events?.onMetaFound?.({
        clusterId: exported.clusterId,
        pattern: exported.signature,
        occurrences: exported.occurrences,
        proposal: exported.proposal.description,
        proposalKind: "skill",
      });
      stats.eventsEmitted += 1;
    }

    // 7. Deterministic output order + wall time.
    out.sort((a, b) => b.occurrences - a.occurrences || (a.signature < b.signature ? -1 : 1));
    stats.durationMs = Math.max(0, Math.round(this.deps.clock.monotonicMs() - startedAt));

    if (lessonErrors.length > 0) {
      throw new EngineError(
        "verifier.meta_lesson_failed",
        `${lessonErrors.length} lesson(s) could not be recorded during mining`,
        { errors: lessonErrors, recorded, stats },
      );
    }
    return { clusters: out, stats };
  }

  /** Read a run's whole ledger through the injected reader (ordered). */
  private async readEvents(run: RunRecord): Promise<LedgerEventInput[]> {
    const readerEvents = await this.reader.readRange(run.runId, 1, Number.MAX_SAFE_INTEGER);
    return toLedgerEvents(readerEvents);
  }
}

/**
 * Run-record-only failure signal, used when a run's ledger is unreadable or
 * the reader is the empty default — mining without events is weaker but
 * still catches "this run died with X" recurrences.
 *
 * @param run - The failed/interrupted run record.
 * @returns One synthetic failure record for the run.
 */
export function runRecordFallback(run: RunRecord): FailureRecord[] {
  if (run.status !== "failed" && run.status !== "interrupted") return [];
  const message = run.failure?.trim() || `run ${run.status}`;
  return [
    {
      runId: run.runId,
      stepId: null,
      tool: "run",
      checkKind: null,
      errorCode: run.status === "interrupted" ? "run.interrupted" : "run.failed",
      message,
    },
  ];
}
