/**
 * CLI error taxonomy + exit codes: 0 success, 1 runtime failure, 2 usage
 * error, 3 verification failure (audit/archive integrity). Never throws
 * strings (CONVENTIONS.md error rule).
 */
import { RsiralsError } from '../core/errors/index.js';

export const EXIT_OK = 0;
export const EXIT_RUNTIME = 1;
export const EXIT_USAGE = 2;
export const EXIT_VERIFY = 3;

/** Typed CLI failure. */
export class CliError extends RsiralsError {
  readonly exitCode: number;
  constructor(message: string, opts: { exitCode?: number; cause?: unknown } = {}) {
    super(message, 'CLI_ERROR', { cause: opts.cause instanceof Error ? opts.cause.message : undefined });
    this.name = 'CliError';
    this.exitCode = opts.exitCode ?? EXIT_RUNTIME;
  }
}

/** Usage error (bad flags, unknown command). */
export function usageError(message: string): CliError {
  return new CliError(message, { exitCode: EXIT_USAGE });
}

/** Verification failure (audit chain broken, archive tamper). */
export function verifyError(message: string): CliError {
  return new CliError(message, { exitCode: EXIT_VERIFY });
}

/** Normalize any thrown value into a CliError. */
export function toCliError(err: unknown): CliError {
  if (err instanceof CliError) return err;
  return new CliError(err instanceof Error ? err.message : String(err), { cause: err });
}
