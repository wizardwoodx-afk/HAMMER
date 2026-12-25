// ============================================================================
// TERMINAL COMMAND ENGINE — shell parser
// ----------------------------------------------------------------------------
// Token stream -> command-line AST. Handles leading environment assignments
// (FOO=bar cmd), redirect attachment with targets, pipes into pipeline
// stages, and && / || / ; statement chaining with POSIX-style syntax errors
// (dangling pipes, empty commands, missing redirect targets, ';;' rejection).
// ============================================================================

import { domainError, type DomainError } from '../shared/wireErrors';
import { err, ok, type Result } from './types';

import type { RedirectOp, Token, WordToken } from './tokenizer';

// ---------------------------------------------------------------------------
// AST shapes (frozen interface for the executor)
// ---------------------------------------------------------------------------

export interface Redirection {
  readonly fd: 0 | 1 | 2;
  readonly op: RedirectOp;
  readonly target: string;
  /** Quote mask of the target word (redirects never glob; kept for parity). */
  readonly targetQuoted: readonly boolean[];
}

export interface SimpleCommand {
  /** Empty string for assignment-only / redirect-only stages. */
  readonly name: string;
  readonly args: readonly string[];
  /** argsQuoted[i] parallels args[i] — unquoted glob chars expand later. */
  readonly argsQuoted: readonly (readonly boolean[])[];
  readonly assignments: ReadonlyArray<{ key: string; value: string }>;
  readonly redirects: readonly Redirection[];
}

/** One pipeline: commands joined by '|'. */
export type PipelineStage = SimpleCommand[];

export interface Statement {
  readonly pipeline: PipelineStage;
  readonly separator: '&&' | '||' | ';' | null;
}

export type CommandLine = Statement[];

// ---------------------------------------------------------------------------
// Assignment detection (quote-aware)
// ---------------------------------------------------------------------------

const ASSIGNMENT_RE = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/;

function asAssignment(token: WordToken): { key: string; value: string } | null {
  const match = ASSIGNMENT_RE.exec(token.text);
  if (match === null) return null;
  const eqIndex = match[1].length;
  // A quoted '=' or quoted first character makes this a plain word.
  if (token.quoted[0] === true || token.quoted[eqIndex] === true) return null;
  return { key: match[1], value: match[2] };
}

function syntaxError(message: string): DomainError {
  return domainError('COMMAND_SYNTAX', message);
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

interface Builder {
  name: string | null;
  args: string[];
  argsQuoted: boolean[][];
  assignments: { key: string; value: string }[];
  redirects: Redirection[];
}

function newBuilder(): Builder {
  return { name: null, args: [], argsQuoted: [], assignments: [], redirects: [] };
}

function buildCommand(b: Builder): SimpleCommand {
  return {
    name: b.name ?? '',
    args: b.args,
    argsQuoted: b.argsQuoted,
    assignments: b.assignments,
    redirects: b.redirects,
  };
}

/**
 * Parses a token stream (see ./tokenizer) into a CommandLine. An empty token
 * stream yields an empty CommandLine (comment-only or blank line).
 */
export function parseCommandLine(tokens: readonly Token[]): Result<CommandLine, DomainError> {
  const statements: CommandLine = [];
  let pipeline: PipelineStage = [];
  let current: Builder | null = null;
  let pipeOpen = false;

  const finalizeStatement = (separator: '&&' | '||' | ';' | null): Result<null, DomainError> => {
    if (current !== null) {
      pipeline.push(buildCommand(current));
      current = null;
    } else if (pipeOpen) {
      return err(syntaxError('syntax error: unexpected end of line (dangling pipe)'));
    }
    if (pipeline.length === 0) {
      return err(syntaxError('syntax error: empty command'));
    }
    statements.push({ pipeline, separator });
    pipeline = [];
    pipeOpen = false;
    return ok(null);
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];

    if (token.type === 'word') {
      if (current === null) current = newBuilder();
      if (current.name === null && current.args.length === 0) {
        const assignment = asAssignment(token);
        if (assignment !== null) {
          current.assignments.push(assignment);
          continue;
        }
      }
      if (current.name === null) {
        current.name = token.text;
      } else {
        current.args.push(token.text);
        current.argsQuoted.push([...token.quoted]);
      }
      continue;
    }

    if (token.type === 'redirect') {
      if (current === null) current = newBuilder();
      if (token.op === '2>&1') {
        current.redirects.push({ fd: 2, op: '2>&1', target: '&1', targetQuoted: [] });
        continue;
      }
      const next = i + 1 < tokens.length ? tokens[i + 1] : undefined;
      if (next === undefined || next.type !== 'word') {
        const near = next === undefined ? 'end of line' : describeToken(next);
        return err(syntaxError(`syntax error near unexpected token ${near}: missing redirect target`));
      }
      current.redirects.push({
        fd: token.fd,
        op: token.op,
        target: next.text,
        targetQuoted: next.quoted,
      });
      i += 1; // consume the target word
      continue;
    }

    // token.type === 'operator'
    switch (token.op) {
      case '|': {
        if (current === null) {
          return err(
            pipeline.length === 0
              ? syntaxError("syntax error near unexpected token '|'")
              : syntaxError('syntax error: empty command in pipeline'),
          );
        }
        pipeline.push(buildCommand(current));
        current = null;
        pipeOpen = true;
        break;
      }
      case '&&':
      case '||':
      case ';': {
        if (current === null && pipeline.length === 0) {
          return err(syntaxError(`syntax error near unexpected token '${token.op}'`));
        }
        const done = finalizeStatement(token.op);
        if (!done.ok) return done;
        break;
      }
      case ';;': {
        return err(syntaxError("syntax error near unexpected token ';;' (case statements are not supported)"));
      }
    }
  }

  // Trailing statement (no separator) — includes validation of dangling pipes
  // and dangling && / || at end of input (bash rejects both).
  if (current !== null || pipeline.length > 0) {
    const done = finalizeStatement(null);
    if (!done.ok) return done;
  } else if (statements.length > 0) {
    const last = statements[statements.length - 1];
    if (last.separator === '&&' || last.separator === '||') {
      return err(syntaxError(`syntax error: unexpected end of line (dangling '${last.separator}')`));
    }
  }

  return ok(statements);
}

function describeToken(token: Token): string {
  if (token.type === 'word') return `'${token.text}'`;
  if (token.type === 'operator') return `'${token.op}'`;
  return `'${token.op}'`;
}

// ---------------------------------------------------------------------------
// AST validation helpers (used by the executor for snapshot decisions)
// ---------------------------------------------------------------------------

/** True when a redirect writes to a file (i.e. mutates the VFS). */
export function redirectIsWrite(op: RedirectOp): boolean {
  return op === '>' || op === '>>' || op === '2>' || op === '2>>';
}

/** True when any statement in the line contains a write redirection. */
export function lineHasWriteRedirect(line: CommandLine): boolean {
  return line.some((statement) =>
    statement.pipeline.some((command) => command.redirects.some((r) => redirectIsWrite(r.op))),
  );
}
