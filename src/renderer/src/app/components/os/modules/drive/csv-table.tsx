"use client";

import { useMemo } from "react";
import { cn } from "@/lib/utils";

/* ============================================================================
   SELFIMPULSE DRIVE — CSV view
   ----------------------------------------------------------------------------
   The drive's tabular files render as real tables: a stateful CSV parser
   (quoted fields, escaped quotes, embedded newlines), a tinted header row,
   and mono tabular numbers in numeric cells. Nothing is generated: an empty
   file renders nothing, and a long file renders the first rows only, with
   the cut stated below the table.
   ========================================================================= */

/** Parse delimited text into rows of cells. Handles quoted fields, "" escapes,
 *  and newlines inside quotes. `delimiter` is "," for CSV and "\t" for TSV. */
export function parseCsv(text: string, delimiter = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  // drop fully-empty rows (trailing newlines)
  return rows.filter((r) => r.length > 1 || (r[0] ?? "").trim() !== "");
}

function isNumeric(cell: string): boolean {
  const t = cell.trim();
  if (t === "") return false;
  return /^-?[\d,]+(\.\d+)?%?$/.test(t) && /[\d]/.test(t);
}

/** Rows rendered at once. A 100k-row export stays a readable table instead of
 *  a frozen window; the caption says exactly how many rows were cut. */
const MAX_ROWS = 500;

export function CsvTable({
  source,
  delimiter = ",",
}: {
  source: string;
  /** "," for CSV, "\t" for TSV */
  delimiter?: string;
}) {
  const rows = useMemo(() => parseCsv(source, delimiter), [source, delimiter]);
  if (rows.length === 0) return null;
  const [head, ...body] = rows;
  const shown = body.slice(0, MAX_ROWS);
  const cols = Math.max(head?.length ?? 0, ...shown.map((r) => r.length));
  const cut = body.length - shown.length;

  return (
    <div className="my-3 overflow-x-auto rounded-xl border border-border bg-card">
      <table className="w-full border-collapse text-[length:var(--t-12)]">
        <caption className="sr-only">
          Table with {rows.length - 1} data rows and {head?.length ?? 0} columns;
          header is the first row.
        </caption>
        <thead>
          <tr className="bg-secondary/60">
            {(head ?? []).map((cell, i) => (
              <th
                key={i}
                scope="col"
                className="whitespace-nowrap border-b border-border px-3 py-2 text-left text-[length:var(--t-11)] font-semibold text-muted-foreground"
              >
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((row, r) => (
            <tr key={r} className="transition-colors hover:bg-accent/40">
              {Array.from({ length: cols }, (_, c) => {
                const cell = row[c] ?? "";
                const numeric = isNumeric(cell);
                return (
                  <td
                    key={c}
                    className={cn(
                      "whitespace-nowrap border-b border-border/60 px-3 py-1.5 text-foreground/90",
                      numeric && "text-right font-mono text-[length:var(--t-12)] tabular-nums",
                    )}
                  >
                    {cell || <span className="text-muted-foreground">—</span>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {cut > 0 && (
        <p className="border-t border-border px-3 py-1.5 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          First {shown.length} of {body.length} rows shown.
        </p>
      )}
    </div>
  );
}
