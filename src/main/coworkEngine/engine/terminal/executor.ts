// ============================================================================
// TERMINAL COMMAND ENGINE — executor
// ----------------------------------------------------------------------------
// Statement-by-statement evaluation of a parsed command line against the
// VFS: env assignment export, command resolution via the registry, glob
// expansion of arguments, stdin piping between pipeline stages (bounded
// 256 KiB buffers), redirection (> >> < 2> 2>> 2>&1 — writes carry origin
// terminal_write and the actor), && / || short-circuiting, a single
// pre_terminal snapshot for the whole line when ANY statement mutates, a
// 15s per-command timeout guard (exit 124), and per-statement timing.
//
// Note: the VFS implementation is supplied through the `VfsBinding`
// injection seam (the Work engine module imported `@/lib/engine/vfs` directly).
// All evaluation logic is unchanged; a caller/test owns persistence.
// ============================================================================

import { ensureEnv, makeSessionEnvApi, makeSessionExpander } from './environment';
import { expandGlobArg, hasGlobChars, splitGlobSegments } from './glob';
import { parseCommandLine, lineHasWriteRedirect, type CommandLine, type Redirection, type SimpleCommand, type Statement } from './parser';
import { resolvePath } from './paths';
import { getCommand, isMutatingCommand, REGISTRY_VIEW } from './registry';
import { decodeUtf8, joinLines } from './text';
import { tokenize } from './tokenizer';
import { createVfsOps } from './vfs-ops';
import type { CommandContext, VfsBinding, VfsOps } from './types';

// ---------------------------------------------------------------------------
// Public outcome shapes
// ---------------------------------------------------------------------------

export interface ExecLineRecord {
  readonly kind: 'output' | 'error' | 'system';
  readonly text: string;
  readonly exitCode: number;
  readonly durationMs: number;
}

export interface ExecutorOutcome {
  readonly exitCode: number;
  readonly cwd: string;
  readonly durationMs: number;
  readonly lines: readonly ExecLineRecord[];
  readonly mutatedPaths: readonly string[];
  readonly snapshotId: string | null;
}

export interface ExecutorInput {
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly command: string;
  readonly cwd: string;
  readonly lastExit: number;
  readonly actor: 'human' | 'agent';
}

const PIPE_BUFFER_CAP = 256 * 1024;
const COMMAND_TIMEOUT_MS = 15_000;
const SNAPSHOT_REASON_CAP = 120;

// ---------------------------------------------------------------------------
// Redirect planning
// ---------------------------------------------------------------------------

interface RedirectPlan {
  stdinPath: string | null;
  stdoutRedirect: Redirection | null;
  stderrRedirect: Redirection | null;
  mergeStderr: boolean;
}

function planRedirects(command: SimpleCommand): RedirectPlan {
  const plan: RedirectPlan = { stdinPath: null, stdoutRedirect: null, stderrRedirect: null, mergeStderr: false };
  for (const redirect of command.redirects) {
    switch (redirect.op) {
      case '<':
        plan.stdinPath = redirect.target;
        break;
      case '>':
      case '>>':
        plan.stdoutRedirect = redirect;
        break;
      case '2>':
      case '2>>':
        plan.stderrRedirect = redirect;
        break;
      case '2>&1':
        plan.mergeStderr = true;
        break;
      default: {
        const exhaustive: never = redirect.op;
        throw new Error(`unhandled redirect operator '${String(exhaustive)}'`);
      }
    }
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Argument glob expansion
// ---------------------------------------------------------------------------

async function expandArguments(
  cwd: string,
  args: readonly string[],
  argsQuoted: readonly (readonly boolean[])[],
  vfs: VfsOps,
): Promise<string[]> {
  const expanded: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const mask = argsQuoted[i];
    if (!hasGlobChars(arg, mask)) {
      expanded.push(arg);
      continue;
    }
    const split = splitGlobSegments(arg);
    if (split === null) {
      expanded.push(arg); // multi-segment globs pass through literally
      continue;
    }
    const dirAbs = resolvePath(cwd, split.dir.length > 0 ? split.dir : '.');
    const listing = await vfs.listDirectory(dirAbs);
    if (!listing.ok) {
      expanded.push(arg);
      continue;
    }
    const names = listing.value.nodes.map((node) => node.name);
    const baseMask = mask === undefined ? undefined : mask.slice(split.dir.length);
    for (const name of expandGlobArg(split.base, names, baseMask)) {
      expanded.push(`${split.dir}${name}`);
    }
  }
  return expanded;
}

// ---------------------------------------------------------------------------
// Timeout guard (15s per command; late output is dropped via the dead flag)
// ---------------------------------------------------------------------------

async function withTimeout(promise: Promise<number>, onTimeout: () => void): Promise<number | 'timeout'> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      onTimeout();
      resolve('timeout');
    }, COMMAND_TIMEOUT_MS);
    promise.then(
      (code) => {
        clearTimeout(timer);
        resolve(code);
      },
      () => {
        clearTimeout(timer);
        resolve(1);
      },
    );
  });
}

// ---------------------------------------------------------------------------
// Pipeline execution
// ---------------------------------------------------------------------------

interface RunContext {
  readonly input: ExecutorInput;
  readonly vfs: VfsOps;
  readonly cwdRef: { value: string };
  readonly mutatedPaths: string[];
  /** Per-statement clock start (drives each line's durationMs). */
  stmtStartedAt: number;
  emit(kind: 'output' | 'error' | 'system', text: string): void;
}

async function writeRedirectFile(
  run: RunContext,
  redirect: Redirection,
  lines: readonly string[],
): Promise<boolean> {
  const abs = resolvePath(run.cwdRef.value, redirect.target);
  const chunk = joinLines(lines);
  const append = redirect.op === '>>' || redirect.op === '2>>';
  if (append) {
    const existing = await run.vfs.readFile(abs);
    const previous = existing.ok && existing.value.text !== null ? existing.value.text : '';
    const res = await run.vfs.writeFile({
      path: abs,
      text: previous + chunk,
      origin: 'terminal_write',
      actor: `terminal:${run.input.actor}`,
    });
    if (!res.ok) {
      run.emit('error', `cowork-sh: cannot write '${redirect.target}': ${res.error.message}`);
      return false;
    }
    run.mutatedPaths.push(res.value.node.path);
    return true;
  }
  const res = await run.vfs.writeFile({
    path: abs,
    text: chunk,
    origin: 'terminal_write',
    actor: `terminal:${run.input.actor}`,
  });
  if (!res.ok) {
    run.emit('error', `cowork-sh: cannot write '${redirect.target}': ${res.error.message}`);
    return false;
  }
  run.mutatedPaths.push(res.value.node.path);
  return true;
}

async function runPipeline(run: RunContext, pipeline: readonly SimpleCommand[]): Promise<number> {
  let stdinText: string | null = null;
  let exitCode = 0;

  for (const [stageIndex, command] of pipeline.entries()) {
    const plan = planRedirects(command);

    // stdin redirect (< file) — failure skips the stage but keeps the pipeline.
    if (plan.stdinPath !== null) {
      const abs = resolvePath(run.cwdRef.value, plan.stdinPath);
      const read = await run.vfs.readNodeBytes(abs);
      if (!read.ok) {
        run.emit('error', `cowork-sh: ${plan.stdinPath}: No such file or directory`);
        stdinText = '';
        exitCode = 1;
        continue;
      }
      stdinText = decodeUtf8(read.value.bytes);
    }

    // Assignment-only / redirect-only stage (no command word).
    if (command.name.length === 0) {
      for (const assignment of command.assignments) {
        run.emit('system', `${assignment.key}=${assignment.value} persisted to session environment`);
      }
      const outOk = plan.stdoutRedirect === null || (await writeRedirectFile(run, plan.stdoutRedirect, []));
      const errOk =
        plan.stderrRedirect === null || plan.mergeStderr || (await writeRedirectFile(run, plan.stderrRedirect, []));
      stdinText = '';
      exitCode = outOk && errOk ? 0 : 1;
      continue;
    }

    const spec = getCommand(command.name);
    if (spec === null) {
      run.emit('error', `cowork-sh: ${command.name}: command not found`);
      stdinText = '';
      exitCode = 127;
      continue;
    }

    // Stage output routing (redirects, 2>&1 merge, pipe capture, dead flag).
    let dead = false;
    const outLines: string[] = [];
    const errLines: string[] = [];
    const outFileLines: string[] = [];
    const errFileLines: string[] = [];
    const emitStdout = (line: string): void => {
      if (dead) return;
      if (plan.stdoutRedirect !== null) outFileLines.push(line);
      else outLines.push(line);
    };
    const emitStderr = (line: string): void => {
      if (dead) return;
      if (plan.mergeStderr) {
        emitStdout(line);
        return;
      }
      if (plan.stderrRedirect !== null) errFileLines.push(line);
      else errLines.push(line);
    };

    const args = await expandArguments(run.cwdRef.value, command.args, command.argsQuoted, run.vfs);
    const ctx: CommandContext = {
      sessionId: run.input.sessionId,
      workspaceId: run.input.workspaceId,
      actor: run.input.actor,
      cwd: run.cwdRef,
      stdin: stdinText,
      stdout: emitStdout,
      stderr: emitStderr,
      system: (line: string) => {
        if (!dead) run.emit('system', line);
      },
      args,
      raw: run.input.command,
      assignments: command.assignments,
      env: makeSessionEnvApi(run.input.sessionId),
      vfs: run.vfs,
      registry: REGISTRY_VIEW,
      mutatedPaths: run.mutatedPaths,
      omitTrailingNewline: false,
    };
    // Leading FOO=bar assignments persist for the session (cowork-sh).
    for (const assignment of command.assignments) {
      ctx.env.set(assignment.key, assignment.value);
    }

    const result = await withTimeout(spec.execute(ctx), () => {
      dead = true;
    });
    dead = true;
    if (result === 'timeout') {
      run.emit('error', `cowork-sh: ${command.name}: command timed out after 15s`);
      exitCode = 124;
    } else {
      exitCode = result;
    }

    // Persist redirected output now that the stage finished writing.
    if (plan.stdoutRedirect !== null && !(await writeRedirectFile(run, plan.stdoutRedirect, outFileLines))) {
      exitCode = exitCode === 0 ? 1 : exitCode;
    }
    if (plan.stderrRedirect !== null && !plan.mergeStderr) {
      if (!(await writeRedirectFile(run, plan.stderrRedirect, errFileLines))) {
        exitCode = exitCode === 0 ? 1 : exitCode;
      }
    }

    // The FINAL stage of a pipeline writes to the terminal sink; intermediate
    // stages only feed the pipe (POSIX semantics).
    if (stageIndex === pipeline.length - 1) {
      for (const line of outLines) run.emit('output', line);
      for (const line of errLines) run.emit('error', line);
    }

    // Bounded stdout feeds the next stage (echo -n drops the final newline).
    let piped =
      outLines.length === 0
        ? ''
        : ctx.omitTrailingNewline
          ? outLines.join('\n')
          : joinLines(outLines);
    if (piped.length > PIPE_BUFFER_CAP) {
      run.emit('error', `cowork-sh: pipe: output truncated at ${PIPE_BUFFER_CAP} bytes`);
      piped = piped.slice(0, PIPE_BUFFER_CAP);
    }
    stdinText = piped;
  }
  return exitCode;
}

// ---------------------------------------------------------------------------
// Line-level execution
// ---------------------------------------------------------------------------

function statementMutates(statement: Statement): boolean {
  return (
    lineHasWriteRedirect([statement]) ||
    statement.pipeline.some((command) => command.name.length > 0 && isMutatingCommand(command.name))
  );
}

function dedupe(paths: readonly string[]): string[] {
  return [...new Set(paths)];
}

export async function executeCommandLine(input: ExecutorInput, binding: VfsBinding): Promise<ExecutorOutcome> {
  const started = Date.now();
  const records: ExecLineRecord[] = [];
  const mutatedPaths: string[] = [];
  const vfs = createVfsOps(input.workspaceId, binding);
  const cwdRef = { value: input.cwd };
  ensureEnv(input.sessionId, input.cwd);

  const run: RunContext = {
    input,
    vfs,
    cwdRef,
    mutatedPaths,
    stmtStartedAt: started,
    emit(kind, text) {
      records.push({
        kind,
        text,
        exitCode: 0,
        durationMs: Math.max(0, Date.now() - run.stmtStartedAt),
      });
    },
  };

  const finish = (exitCode: number, snapshotId: string | null = null): ExecutorOutcome => ({
    exitCode,
    cwd: cwdRef.value,
    durationMs: Date.now() - started,
    lines: records.map((record) => ({ ...record, exitCode })),
    mutatedPaths: dedupe(mutatedPaths),
    snapshotId,
  });

  // Tokenize with the session expander ($? resolves to the previous exit).
  const expander = (name: string): string =>
    name === '?' ? String(input.lastExit) : makeSessionExpander(input.sessionId)(name);
  const tokens = tokenize(input.command, expander);
  if (!tokens.ok) {
    run.emit('error', `cowork-sh: ${tokens.error.message}`);
    return finish(2);
  }
  const parsed = parseCommandLine(tokens.value);
  if (!parsed.ok) {
    run.emit('error', `cowork-sh: ${parsed.error.message}`);
    return finish(2);
  }
  const ast: CommandLine = parsed.value;
  if (ast.length === 0) {
    return finish(0); // blank or comment-only line
  }

  // One pre_terminal snapshot for the whole line when any statement mutates.
  let snapshotId: string | null = null;
  if (ast.some(statementMutates)) {
    const reason = `terminal: ${input.command.slice(0, SNAPSHOT_REASON_CAP)}`;
    const snapshot = await vfs.createSnapshot(reason);
    if (!snapshot.ok) {
      run.emit(
        'error',
        `cowork-sh: pre-mutation snapshot failed: ${snapshot.error.message}; command aborted`,
      );
      return finish(1);
    }
    snapshotId = snapshot.value.id;
    run.emit('system', `snapshot ${snapshot.value.id.slice(-8)} captured before mutation`);
  }

  // Statement loop with && / || / ; semantics.
  let lastExit = 0;
  let pendingSeparator: '&&' | '||' | ';' | null = null;
  for (const statement of ast) {
    const shouldRun =
      pendingSeparator === null ||
      pendingSeparator === ';' ||
      (pendingSeparator === '&&' && lastExit === 0) ||
      (pendingSeparator === '||' && lastExit !== 0);
    if (shouldRun) {
      run.stmtStartedAt = Date.now();
      lastExit = await runPipeline(run, statement.pipeline);
    }
    pendingSeparator = statement.separator;
  }

  return finish(lastExit, snapshotId);
}
