// Deterministic CSV/JSONL projection of recorded activity facts.
//
// Nothing is written to disk here: callers decide where the returned string
// lands. CSV follows RFC 4180 quoting and the column order is frozen so two
// exports over the same facts produce byte-identical output.

import type { ActivityFact, JsonObject } from './types';

export interface FactExportRecord {
  readonly id: string;
  readonly ts: number;
  readonly actorId: string | null;
  readonly objectiveId: string | null;
  readonly model: string | null;
  readonly provider: string | null;
  readonly kind: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly costUsd: number;
  readonly costUsdMicros: number;
  readonly tool: string | null;
  readonly ok: boolean | null;
  readonly durationMs: number | null;
  readonly purpose: string | null;
  readonly sourceEventId: string;
  readonly sourceSeq: number;
  readonly detail: JsonObject;
}

export const CSV_COLUMNS: readonly string[] = Object.freeze([
  'id',
  'ts',
  'actorId',
  'objectiveId',
  'model',
  'provider',
  'kind',
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'costUsd',
  'costUsdMicros',
  'tool',
  'ok',
  'durationMs',
  'purpose',
  'sourceEventId',
  'sourceSeq',
  'detailJson',
]);

export function toExportRecord(fact: ActivityFact): FactExportRecord {
  return {
    id: fact.id,
    ts: fact.ts,
    actorId: fact.actorId,
    objectiveId: fact.objectiveId,
    model: fact.model,
    provider: fact.provider,
    kind: fact.kind,
    inputTokens: fact.inputTokens,
    outputTokens: fact.outputTokens,
    cacheReadTokens: fact.cacheReadTokens,
    cacheWriteTokens: fact.cacheWriteTokens,
    costUsd: fact.costUsdMicros / 1_000_000,
    costUsdMicros: fact.costUsdMicros,
    tool: fact.tool,
    ok: fact.ok,
    durationMs: fact.durationMs,
    purpose: fact.purpose,
    sourceEventId: fact.sourceEventId,
    sourceSeq: fact.sourceSeq,
    detail: fact.detail,
  };
}

/** Escape one CSV field; null renders as an empty field. */
export function csvEscape(value: string | number | boolean | null): string {
  if (value === null) return '';
  const text =
    typeof value === 'boolean'
      ? value
        ? 'true'
        : 'false'
      : typeof value === 'number'
        ? Number.isFinite(value)
          ? String(value)
          : ''
        : value;
  if (text.includes('"') || text.includes(',') || text.includes('\r') || text.includes('\n')) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function csvCell(record: FactExportRecord, column: string): string | number | boolean | null {
  switch (column) {
    case 'detailJson':
      return JSON.stringify(record.detail);
    default:
      return (record as unknown as Record<string, string | number | boolean | null>)[column] ?? '';
  }
}

/** Render one record as a CSV line without a trailing newline. */
export function csvLine(record: FactExportRecord): string {
  return CSV_COLUMNS.map((column) => csvEscape(csvCell(record, column))).join(',');
}

/** Render a full CSV document with a header row. */
export function toCsv(facts: readonly ActivityFact[]): string {
  const header = CSV_COLUMNS.join(',');
  const rows = [...facts]
    .sort((a, b) => (a.ts === b.ts ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.ts - b.ts))
    .map((fact) => csvLine(toExportRecord(fact)));
  return [header, ...rows].join('\n') + '\n';
}

/** Render one JSON object per line, in range order. */
export function toJsonl(facts: readonly ActivityFact[]): string {
  return [...facts]
    .sort((a, b) => (a.ts === b.ts ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.ts - b.ts))
    .map((fact) => JSON.stringify(toExportRecord(fact)))
    .join('\n');
}

/** Parse a CSV document back into rows of cells (RFC 4180 quoting). */
export function csvParse(text: string): string[][] {
  const rows: string[][] = [];
  let cell = '';
  let row: string[] = [];
  let inQuotes = false;
  let i = 0;
  const pushCell = (): void => {
    row.push(cell);
    cell = '';
  };
  const pushRow = (): void => {
    pushCell();
    rows.push(row);
    row = [];
  };
  while (i < text.length) {
    const c = text[i] as string;
    if (inQuotes) {
      if (c === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      cell += c;
      i += 1;
      continue;
    }
    if (c === '"' && cell.length === 0) {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (c === ',') {
      pushCell();
      i += 1;
      continue;
    }
    if (c === '\r') {
      if (i + 1 < text.length && text[i + 1] === '\n') i += 1;
      pushRow();
      i += 1;
      continue;
    }
    if (c === '\n') {
      pushRow();
      i += 1;
      continue;
    }
    cell += c;
    i += 1;
  }
  if (cell.length > 0 || row.length > 0) pushRow();
  if (rows.length > 0) {
    const last = rows[rows.length - 1];
    if (last !== undefined && last.length === 1 && (last[0] ?? '') === '') rows.pop();
  }
  return rows;
}
