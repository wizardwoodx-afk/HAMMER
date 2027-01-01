/**
 * SelfImpulse OS — core/verify
 *
 * DeskVerifier — the post-run check for the Desk engine. Findings are the
 * honest gaps, not verdicts on the user's business: totals the tools
 * reported as mismatched, sheets whose recomputed checks disagree, research
 * with no sources, file references that do not exist in this space's store,
 * and tool steps that ended refused/failed. The loop appends findings to the
 * final text as "Not verified: …" lines so the deliverable always carries
 * its own caveats — Desk never quietly pretends it checked.
 */

import { WallViolationError } from "@/main/os/kernel/errors";
import type { SpaceContext } from "@/main/os/kernel/space";
import type { SpaceStore, SpaceTable } from "@/main/os/storage/types";
import type { Spreadsheet } from "@/main/os/schemas/desk";
import type { RunResult, Verifier } from "./types";

/** Construction dependencies. */
export interface DeskVerifierDeps {
  /** The Desk store — sheet totals and file existence live here. */
  store: SpaceStore;
}

/** Words in a tool summary that flag a numbers problem worth reporting. */
const MISMATCH_PATTERN = /\bmismatch|don'?t match|doesn'?t match|\bFAIL\b|computed\s+\d[\d.,]*\s+vs\s+stated\b/i;

/** A positive source-count phrasing ("3 sources", "5 candidate sources"). */
const SOURCE_COUNT_PATTERN = /(\d+)\s+sources?/i;

/** FileRecord ids the OS mints: fil_ followed by hex. */
const FILE_REF_PATTERN = /\bfil_[0-9a-f]{6,16}\b/gi;

/** Tools whose results carry numbers the verifier cross-examines. */
const SPREADSHEET_TOOLS = /^spreadsheet_/i;

/** The one sanctioned widening from the typed TableName to the Desk sheet table. */
function sheetsTable(store: SpaceStore): SpaceTable<Spreadsheet> {
  return store.table<Spreadsheet>("sheets" as Parameters<SpaceStore["table"]>[0]);
}

/** True when the text mentions a numbers mismatch worth reporting. */
function mentionsMismatch(text: string): boolean {
  return MISMATCH_PATTERN.test(text);
}

/**
 * DeskVerifier — one instance per Desk runtime, reading that runtime's store.
 * verify() never mutates anything; findings are strings the loop appends.
 */
export class DeskVerifier implements Verifier {
  readonly space: "desk" = "desk";

  private readonly store: SpaceStore;

  constructor(deps: DeskVerifierDeps) {
    if (deps.store.space !== "desk") {
      throw new WallViolationError("desk", deps.store.space, "DeskVerifier built over a foreign store");
    }
    this.store = deps.store;
  }

  /**
   * Run the post-turn checks and collect findings (empty ⇒ ok). Checks:
   *   1. tool summaries reporting mismatched totals (invoice/sheet checks);
   *   2. spreadsheet rows in the store whose checks recomputed false —
   *      cross-examined whenever the run touched a spreadsheet tool;
   *   3. research_run results without a single source;
   *   4. file ids referenced in the text/summaries that do not exist here;
   *   5. tool steps that ended refused or failed (status consistency).
   */
  async verify(result: RunResult, ctx: SpaceContext): Promise<{ ok: boolean; findings: string[] }> {
    if (ctx.space !== this.space) {
      throw new WallViolationError(this.space, ctx.space, "verifier queried from the other space");
    }
    const findings: string[] = [];

    // (1) Totals mismatches the tools themselves reported.
    for (const record of result.toolRecords) {
      if (mentionsMismatch(record.resultSummary)) {
        findings.push(`totals mismatch reported by '${record.tool}'`);
      }
    }

    // (2) Sheet checks in the store, when the run touched a spreadsheet tool.
    const touchedSheets = result.toolRecords.some((record) => SPREADSHEET_TOOLS.test(record.tool));
    if (touchedSheets) {
      const sheets = await sheetsTable(this.store).all();
      for (const sheet of sheets) {
        if (sheet.totalsOk === false) {
          findings.push(`sheet row ${sheet.id} recomputed totals disagree with its stated checks`);
        }
      }
    }

    // (3) Research needs at least one source.
    for (const record of result.toolRecords) {
      if (record.tool === "research_run" && !SOURCE_COUNT_PATTERN.test(record.resultSummary)) {
        findings.push(`research_run returned no sources — unverified`);
      }
    }

    // (4) Referenced files must exist in this space's store.
    const referenced = new Set<string>();
    const haystack = [result.finalText, ...result.toolRecords.map((record) => record.resultSummary)].join("\n");
    for (const match of haystack.matchAll(FILE_REF_PATTERN)) {
      const id = match[0];
      if (!referenced.has(id)) referenced.add(id);
    }
    if (referenced.size > 0) {
      const files = this.store.table<{ id: string }>("files");
      for (const id of referenced) {
        const row = await files.get(id);
        if (row === null) findings.push(`file ${id} referenced but not in this space`);
      }
    }

    // (5) Status consistency: refused/failed steps leave the run incomplete.
    for (const record of result.toolRecords) {
      if (record.status === "refused" || record.status === "failed") {
        findings.push(`tool '${record.tool}' did not complete (${record.status})`);
      }
    }

    return { ok: findings.length === 0, findings };
  }
}
