/**
 * SelfImpulse OS — tools/desk/sheets
 *
 * The spreadsheet cluster — `sheets` table. Numbers here are recomputed for
 * real: formula cells are re-evaluated from the grid (`=SUM(B2:B5)`,
 * `=B2*C2`), grand totals are re-derived from the line rows, and the sheet's
 * own checks are cross-examined against the computed truth. The classic demo —
 * "the totals don't match: sheet says 48,200, invoice says 45,200" — is caught
 * by this cluster, never by eyeballing. A sheet titled 'sample' is
 * created-on-demand so `spreadsheet_formula_check` always has something real
 * to verify.
 */

import { newId } from "@/main/os/kernel/ids";
import type { Spreadsheet, SpreadsheetCheck } from "@/main/os/schemas/desk";
import { z } from "zod";
import { zId } from "@/main/os/schemas/zod";
import type { ToolContext, ToolDef, ToolResult } from "../types";
import { deskNow, errDesk, evalFormula, fmtCell, grandTotal, guardedRun, okDesk, pickStr, sameCell } from "./support";

/** Resolve a spreadsheet by exact title (null when absent). */
async function sheetByTitle(tctx: ToolContext, title: string): Promise<Spreadsheet | null> {
  const sheets = tctx.store.table<Spreadsheet>("sheets");
  const rows = await sheets.find({ where: { title, space: "desk" } });
  const row = rows[0] ?? null;
  return row !== null && row.space === "desk" ? row : null;
}

/** Resolve a spreadsheet by title, else the most recently updated one. */
async function resolveSheet(tctx: ToolContext, title: string | null): Promise<Spreadsheet | null> {
  if (title !== null && title !== "") return sheetByTitle(tctx, title);
  const sheets = tctx.store.table<Spreadsheet>("sheets");
  const rows = await sheets.find({ where: { space: "desk" }, orderBy: { field: "updatedAt", order: "desc" }, limit: 1 });
  return rows[0] ?? null;
}

/**
 * Recompute every check of a spreadsheet from its raw rows:
 *  - each formula cell is re-evaluated against the grid;
 *  - each total-style check is re-derived from the genuine grand total.
 * Returns fresh checks (ok flags included) and the aggregate totalsOk.
 */
function recomputeChecks(spreadsheet: Spreadsheet): { checks: SpreadsheetCheck[]; totalsOk: boolean } {
  const checks: SpreadsheetCheck[] = [];

  for (const sheet of spreadsheet.sheets) {
    for (const formula of sheet.formulas) {
      const expected = evalFormula(formula.formula, sheet.rows);
      const ok = expected !== null && sameCell(fmtCell(expected), formula.value);
      checks.push({
        label: `formula ${formula.cell} (${formula.formula})`,
        expected: expected === null ? "unsupported formula shape" : fmtCell(expected),
        actual: formula.value,
        ok,
      });
    }
  }

  for (const check of spreadsheet.checks) {
    if (/total|sum/i.test(check.label)) {
      let computed: number | null = null;
      for (const sheet of spreadsheet.sheets) {
        computed = grandTotal(sheet.rows);
        if (computed !== null) break;
      }
      if (computed === null) {
        checks.push({ label: check.label, expected: "no verifiable numeric column", actual: check.actual, ok: false });
      } else {
        checks.push({ label: check.label, expected: fmtCell(computed), actual: check.actual, ok: sameCell(fmtCell(computed), check.actual) });
      }
    } else {
      checks.push({ label: check.label, expected: check.expected, actual: check.actual, ok: sameCell(check.expected, check.actual) });
    }
  }

  const totalsOk = checks.every((check) => check.ok);
  return { checks, totalsOk };
}

/** Persist recomputed checks back onto the row. */
async function persistChecks(tctx: ToolContext, spreadsheet: Spreadsheet): Promise<Spreadsheet> {
  const sheets = tctx.store.table<Spreadsheet>("sheets");
  const { checks, totalsOk } = recomputeChecks(spreadsheet);
  const updated: Spreadsheet = { ...spreadsheet, checks, totalsOk, updatedAt: deskNow() };
  await sheets.put(updated);
  return updated;
}

/** Build the demo 'sample' spreadsheet with genuinely computed cells. */
function buildSampleSheet(userId: string): Spreadsheet {
  const rows: string[][] = [
    ["Item", "Qty", "Unit price", "Line total"],
    ["Notebook", "3", "12", "36"],
    ["Marker set", "5", "7", "35"],
    ["Whiteboard", "1", "45", "45"],
  ];
  const formulas = [2, 3, 4].map((row) => {
    const qty = Number(rows[row - 1][1]);
    const price = Number(rows[row - 1][2]);
    const total = qty * price;
    return {
      cell: `D${row}`,
      formula: `=B${row}*C${row}`,
      value: fmtCell(total),
    };
  });
  const total = grandTotal(rows) ?? 0;
  const now = deskNow();
  const sheet: Spreadsheet = {
    id: newId.sheetId(),
    userId,
    space: "desk",
    title: "sample",
    sheets: [{ name: "Sample", rows, formulas }],
    checks: [{ label: "Grand total equals line sums", expected: fmtCell(total), actual: fmtCell(total), ok: true }],
    totalsOk: true,
    createdAt: now,
    updatedAt: now,
  };
  return sheet;
}

/* ---------------------------------------------------------------- */
/* spreadsheet_formula_check                                          */
/* ---------------------------------------------------------------- */

const SpreadsheetFormulaCheckInput = z
  .object({
    /** Planner spelling: the sheet title to verify. */
    sheet: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
    /** Optional ad-hoc formula string to verify against the resolved sheet. */
    formula: z.string().nullable().optional(),
    /** Optional cell range the caller cares about (informational). */
    range: z.string().nullable().optional(),
    sheetId: zId.optional(),
  })
  .passthrough();
type SpreadsheetFormulaCheckArgs = z.infer<typeof SpreadsheetFormulaCheckInput>;

/**
 * `spreadsheet_formula_check` — verify every formula of a spreadsheet by
 * recomputing it from the grid, cross-examine the sheet's checks, and persist
 * the verdict (`checks[]` + `totalsOk`). A sheet titled 'sample' is
 * created-if-absent so the check always has real numbers to chew on. Level
 * `free` (seed).
 */
const spreadsheetFormulaCheck: ToolDef<SpreadsheetFormulaCheckArgs> = {
  name: "spreadsheet_formula_check",
  title: "Spreadsheet formula check",
  description:
    "Recompute every formula of a sheet from its rows and cross-check stated values; " +
    "returns checks[] with ok flags and totalsOk. Creates a 'sample' sheet when absent.",
  space: "desk",
  level: "free",
  reversible: true,
  input: SpreadsheetFormulaCheckInput,
  preview: (args) => ({
    headline: `Verify formulas on '${args.title ?? args.sheet ?? "the active sheet"}'`,
    recipient: null,
    amountOrCount: "formula check",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("spreadsheet_formula_check", async () => {
      const sheets = tctx.store.table<Spreadsheet>("sheets");
      const title = pickStr(args, "title", "sheet");
      let spreadsheet =
        (await resolveSheet(tctx, title)) ??
        (args.sheetId !== undefined ? await sheets.get(args.sheetId) : null);
      if (spreadsheet !== null && spreadsheet.space !== "desk") spreadsheet = null;

      if (spreadsheet === null && title !== null && title.toLowerCase() === "sample") {
        spreadsheet = buildSampleSheet(tctx.ctx.userId);
        await sheets.put(spreadsheet);
      }
      if (spreadsheet === null) {
        return errDesk("not_found", "no spreadsheet to verify — pass a title or create one first", {
          tool: "spreadsheet_formula_check",
        });
      }

      const updated = await persistChecks(tctx, spreadsheet);
      const failing = updated.checks.filter((check) => !check.ok);
      const summary =
        failing.length === 0
          ? `formula check on '${updated.title}': all ${updated.checks.length} checks pass (totalsOk)`
          : `formula check on '${updated.title}': ${failing.length} of ${updated.checks.length} checks FAIL — ${failing[0].label}: computed ${failing[0].expected} vs stated ${failing[0].actual}`;
      return okDesk(summary, {
        sheetId: updated.id,
        title: updated.title,
        checks: updated.checks,
        totalsOk: updated.totalsOk,
      });
    }),
};

/* ---------------------------------------------------------------- */
/* spreadsheet_create                                                 */
/* ---------------------------------------------------------------- */

const SpreadsheetCreateInput = z
  .object({
    title: z.string().min(1),
    name: z.string().min(1).optional(),
    /** Optional grid: header row + data rows as cell strings. */
    rows: z.array(z.array(z.string())).optional(),
  })
  .passthrough();
type SpreadsheetCreateArgs = z.infer<typeof SpreadsheetCreateInput>;

/**
 * `spreadsheet_create` — register a spreadsheet in the workspace. When a grid
 * is supplied, a genuine grand-total check is computed from the rows so the
 * sheet is born verifiable. Level `notify`.
 */
const spreadsheetCreate: ToolDef<SpreadsheetCreateArgs> = {
  name: "spreadsheet_create",
  title: "Spreadsheet create",
  description: "Create a spreadsheet (optionally seeded with rows); computes an initial grand-total check from the grid.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: SpreadsheetCreateInput,
  preview: (args) => ({
    headline: `Create spreadsheet '${args.title}'`,
    recipient: null,
    amountOrCount: args.rows !== undefined ? `${args.rows.length} rows` : "1 sheet",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("spreadsheet_create", async () => {
      const sheets = tctx.store.table<Spreadsheet>("sheets");
      const existing = await sheetByTitle(tctx, args.title);
      if (existing !== null) {
        return errDesk("conflict", `a spreadsheet titled '${args.title}' already exists (${existing.id})`, {
          tool: "spreadsheet_create",
        });
      }
      const rows = args.rows ?? [["Item", "Qty", "Unit price", "Line total"]];
      const total = grandTotal(rows);
      const checks: SpreadsheetCheck[] =
        total === null
          ? []
          : [{ label: "Grand total equals line sums", expected: fmtCell(total), actual: fmtCell(total), ok: true }];
      const now = deskNow();
      const spreadsheet: Spreadsheet = {
        id: newId.sheetId(),
        userId: tctx.ctx.userId,
        space: "desk",
        title: args.title,
        sheets: [{ name: args.name ?? "Sheet1", rows, formulas: [] }],
        checks,
        totalsOk: true,
        createdAt: now,
        updatedAt: now,
      };
      await sheets.put(spreadsheet);
      return okDesk(`spreadsheet '${args.title}' created (${spreadsheet.id})`, {
        sheetId: spreadsheet.id,
        title: spreadsheet.title,
        rows: rows.length,
      });
    }),
};

/* ---------------------------------------------------------------- */
/* spreadsheet_totals_check                                           */
/* ---------------------------------------------------------------- */

const SpreadsheetTotalsCheckInput = z
  .object({
    title: z.string().min(1).optional(),
    sheet: z.string().min(1).optional(),
    sheetId: zId.optional(),
  })
  .passthrough();
type SpreadsheetTotalsCheckArgs = z.infer<typeof SpreadsheetTotalsCheckInput>;

/**
 * `spreadsheet_totals_check` — recompute the grand totals of every sheet in a
 * spreadsheet, cross-examine the stated checks and persist the verdict. This
 * is the tool that catches "sheet says 48,200, stated 45,200". Level `free`.
 */
const spreadsheetTotalsCheck: ToolDef<SpreadsheetTotalsCheckArgs> = {
  name: "spreadsheet_totals_check",
  title: "Spreadsheet totals check",
  description: "Recompute grand totals from the raw rows and cross-check the sheet's stated totals; flags any mismatch.",
  space: "desk",
  level: "free",
  reversible: true,
  input: SpreadsheetTotalsCheckInput,
  preview: (args) => ({
    headline: `Re-verify totals on '${args.title ?? args.sheet ?? "the active sheet"}'`,
    recipient: null,
    amountOrCount: "totals check",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("spreadsheet_totals_check", async () => {
      const sheets = tctx.store.table<Spreadsheet>("sheets");
      const title = pickStr(args, "title", "sheet");
      const spreadsheet =
        (await resolveSheet(tctx, title)) ??
        (args.sheetId !== undefined ? await sheets.get(args.sheetId) : null);
      if (spreadsheet === null || spreadsheet.space !== "desk") {
        return errDesk("not_found", "no spreadsheet to total-check — pass a title or create one first", {
          tool: "spreadsheet_totals_check",
        });
      }

      const totals = spreadsheet.sheets.map((sheet) => ({
        sheet: sheet.name,
        total: grandTotal(sheet.rows),
      }));
      const updated = await persistChecks(tctx, spreadsheet);
      const failing = updated.checks.filter((check) => !check.ok);
      const summary =
        failing.length === 0
          ? `totals check on '${updated.title}': computed ${totals.map((t) => t.total).join(" + ") || "0"} — all checks pass`
          : `totals check on '${updated.title}': MISMATCH — ${failing[0].label}: computed ${failing[0].expected} vs stated ${failing[0].actual}`;
      return okDesk(summary, {
        sheetId: updated.id,
        title: updated.title,
        totalsOk: updated.totalsOk,
        totals,
        checks: updated.checks,
      });
    }),
};

/** The spreadsheets cluster. */
export const SHEETS_TOOLS: readonly ToolDef[] = [
  spreadsheetFormulaCheck,
  spreadsheetCreate,
  spreadsheetTotalsCheck,
];
