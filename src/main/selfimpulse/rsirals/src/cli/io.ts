/**
 * CLI output helpers: text/JSON dual mode, consistent failure printing.
 * --json switches every command to machine-readable JSON on stdout.
 */
import { EXIT_RUNTIME } from './errors.js';

export interface CliIo {
  readonly json: boolean;
  write(text: string): void;
  print(obj: unknown): void;
}

export const EXIT = { ok: 0, runtime: EXIT_RUNTIME } as const;

/** Build the io object from parsed flags. */
export function makeIo(json: boolean): CliIo {
  return {
    json,
    write(text: string): void {
      process.stdout.write(text.endsWith('\n') ? text : text + '\n');
    },
    print(obj: unknown): void {
      if (json) {
        process.stdout.write(JSON.stringify(obj, null, 2) + '\n');
      } else {
        process.stdout.write(pretty(obj) + '\n');
      }
    },
  };
}

function pretty(obj: unknown, indent = 0): string {
  const pad = '  '.repeat(indent);
  if (obj === null || obj === undefined) return String(obj);
  if (typeof obj !== 'object') return String(obj);
  if (Array.isArray(obj)) {
    if (obj.length === 0) return '[]';
    return obj.map((v) => `${pad}- ${pretty(v, indent + 1).trimStart()}`).join('\n');
  }
  const entries = Object.entries(obj as Record<string, unknown>).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return '{}';
  return entries
    .map(([k, v]) => {
      if (typeof v === 'object' && v !== null) {
        return `${pad}${k}:\n${pretty(v, indent + 1)}`;
      }
      return `${pad}${k}: ${String(v)}`;
    })
    .join('\n');
}

/** Print an error to stderr in the active mode; returns the exit code. */
export function printError(err: unknown, json: boolean): number {
  const message = err instanceof Error ? err.message : String(err);
  const code = (err as { exitCode?: number }).exitCode ?? EXIT_RUNTIME;
  if (json) {
    process.stderr.write(JSON.stringify({ ok: false, error: message, exitCode: code }) + '\n');
  } else {
    process.stderr.write(`error: ${message}\n`);
  }
  return code;
}
