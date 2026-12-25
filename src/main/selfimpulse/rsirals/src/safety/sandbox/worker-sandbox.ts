/**
 * Worker-based process sandbox: spawns commands via a shell in a detached
 * child process with sanitized env, fs allowlist enforcement for cwd,
 * deny-by-default network posture (via escape detector), wall-clock timeout
 * with SIGKILL escalation, output caps, and process-tree kill so
 * grandchildren cannot outlive the sandbox. Implements the core `Sandbox`
 * port shape plus the richer ProcessRunner port.
 *
 * Design limit, stated plainly: this is a BEST-EFFORT process wrapper, not
 * OS-level confinement.
 *
 * - POSIX: `sh -c` with `ulimit` preambles (CPU, address space, fds, procs),
 *   a new process group for tree-kill, and the allowlist only constrains the
 *   cwd. The child keeps the user's filesystem rights: it can read anything
 *   that user can read unless the command text is refused.
 * - Windows: `cmd.exe /d /s /c` with NO ulimit equivalents (Windows has no
 *   rlimit; memory/CPU/fd caps are not enforced by this layer), no process
 *   group (`detached` is false), and tree-kill via `taskkill /T /F`. The only
 *   guards are the static escape detector below (regex-based, over-inclusive
 *   but bypassable), blocked command names, the cwd allowlist, the wall-clock
 *   timeout and the output cap. Anything cmd.exe can express is what the
 *   child can attempt; real containment on Windows is the OS account and the
 *   app's own privilege boundary, not this class.
 *
 * The static detector is a speed bump, never the boundary: a determined
 * command can encode its way around any regex. Callers must not treat a
 * clean scan as proof of safety.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateLimits, ulimitPreamble, capOutput, sanitizeEnv, type ResourceLimits } from './limits.js';
import { FsAllowlist } from './fs-allowlist.js';
import { EscapeDetector, type EscapeSignal, type EscapeSignalType } from './escape-detection.js';
import { SandboxPolicyError } from '../errors.js';

export interface SandboxRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  killedByPolicy: boolean;
  durationMs: number;
  truncated: boolean;
  escapeSignals: Array<{ type: string; detail: string; matched: string }>;
}

export interface WorkerSandboxOptions {
  limits: ResourceLimits;
  /** Filesystem roots; write roots are where output can be redirected. */
  fsRoots: FsAllowlist['configured'];
  /** Working directory inside an allowed root (default: temp dir). */
  cwd?: string;
  /** Extra environment variables (sanitized). */
  env?: Record<string, string>;
  /** Commands never allowed regardless of other checks. */
  blockedCommands?: ReadonlyArray<string>;
  /** Keep the per-run temp dir for debugging (default false). */
  keepTempDir?: boolean;
}

/**
 * cmd.exe spellings the POSIX-shaped escape detector misses. Each is judged
 * at a command position (start, or after `&` `|` `;` `(` / newline) except
 * `mklink`, which is a link-creation primitive wherever it appears.
 *
 * This is deliberately over-inclusive: it is a refusal heuristic, never a
 * proof of safety. An operator who needs one of these commands must run it
 * outside the sandbox, not widen the regex.
 */
const WINDOWS_CMD_ESCAPE_PATTERNS: ReadonlyArray<{ type: EscapeSignalType; re: RegExp; detail: string }> = [
  {
    type: 'symlink-trick',
    re: /\bmklink(?:\.exe)?\b/i,
    detail: 'Windows link creation (junction/symlink allowlist bypass)',
  },
  {
    type: 'shell-injection',
    re: /(?:^|[\n\r;&|(])\s*(?:type|copy|xcopy|robocopy|move|del|erase|rd|rmdir|ren|rename|attrib|icacls|takeown)\b/i,
    detail: 'cmd file builtin reaches files outside the working tree',
  },
  {
    type: 'shell-injection',
    re: /(?:^|[\n\r;&|(])\s*(?:reg|regedit|wmic|schtasks|sc|net|netsh|certutil|bitsadmin|mshta|rundll32|regsvr32|wscript|cscript)\b/i,
    detail: 'cmd system, registry or download utility',
  },
  {
    type: 'subshell-escape',
    re: /(?:^|[\n\r;&|(])\s*(?:start|call|cmd|powershell|pwsh)\b/i,
    detail: 'nested command interpreter or detached launch',
  },
];

/** Scan a command for Windows-shell escape spellings (pure, exported for telemetry). */
export function scanWindowsCmdEscapes(command: string): EscapeSignal[] {
  const signals: EscapeSignal[] = [];
  for (const p of WINDOWS_CMD_ESCAPE_PATTERNS) {
    const m = command.match(p.re);
    if (m) signals.push({ type: p.type, detail: p.detail, matched: m[0].slice(0, 100) });
  }
  return signals;
}

/**
 * WorkerSandbox — the concrete Sandbox implementation used by tool
 * execution and the unit-test verifier.
 */
export class WorkerSandbox {
  private readonly allowlist: FsAllowlist;
  private readonly detector: EscapeDetector;
  private readonly defaultLimits: ResourceLimits;

  constructor(private readonly opts: WorkerSandboxOptions) {
    validateLimits(opts.limits);
    this.allowlist = new FsAllowlist([...opts.fsRoots]);
    this.detector = new EscapeDetector((p) => this.allowlist.pathAllowed(p));
    this.defaultLimits = opts.limits;
    if (opts.cwd) {
      this.allowlist.assertAllowed(opts.cwd, 'read');
    }
  }

  /** Core Sandbox port compatibility. */
  pathAllowed(path: string): boolean {
    return this.allowlist.pathAllowed(path);
  }

  /**
   * Run a command inside the sandbox. Escape-detection failures throw
   * SandboxPolicyError BEFORE any process is spawned; runtime failures
   * (timeout, kill) are reported in the result, never thrown.
   */
  async run(command: string, runOpts?: Partial<ResourceLimits> & { signal?: AbortSignal }): Promise<SandboxRunResult> {
    const limits: ResourceLimits = { ...this.defaultLimits, ...stripSignal(runOpts) };
    validateLimits(limits);

    // Blocked command names (exact binary match at word boundary).
    for (const blocked of this.opts.blockedCommands ?? []) {
      if (new RegExp(`(?:^|[\\s;&|(])${escapeRegExp(blocked)}(?:\\s|$)`).test(command)) {
        throw new SandboxPolicyError(`command '${blocked}' is blocklisted`, { command: command.slice(0, 200) });
      }
    }

    // Static escape detection — fail before spawn. On Windows the POSIX-shaped
    // detector misses cmd.exe's own builtins and link creation, so the
    // Windows-specific scan runs too (still a speed bump, not confinement).
    this.detector.assertSafe(command);
    if (process.platform === 'win32') {
      const windowsSignals = scanWindowsCmdEscapes(command);
      if (windowsSignals.length > 0) {
        throw new SandboxPolicyError(`sandbox escape signals detected (${windowsSignals.length})`, {
          signals: windowsSignals,
        });
      }
    }

    // Working directory: use the configured cwd or a fresh temp dir inside tmp.
    const tempDir = this.opts.cwd ? null : mkdtempSync(join(tmpdir(), 'rsirals-sbx-'));
    const cwd = this.opts.cwd ?? tempDir!;

    const started = Date.now();
    return await new Promise<SandboxRunResult>((resolvePromise) => {
      const shell = process.platform === 'win32' ? 'cmd' : 'sh';
      const shellArgs = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-c', `${ulimitPreamble(limits)}exec ${command}`];
      const child = spawn(shell, shellArgs, {
        cwd,
        env: sanitizeEnv(this.opts.env),
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32', // own process group for tree-kill
      });

      /* widened on purpose: appended chunks are Buffer<ArrayBufferLike>,
         which is not assignable to the Buffer<ArrayBuffer> Buffer.alloc infers */
      let stdout: Buffer = Buffer.alloc(0);
      let stderr: Buffer = Buffer.alloc(0);
      let timedOut = false;
      let killedByPolicy = false;
      let settled = false;
      let truncated = false;

      /** Append a chunk without ever exceeding the cap; records any drop. */
      const appendBounded = (current: Buffer, chunk: Buffer): Buffer => {
        const room = limits.maxOutputBytes - current.length;
        if (room <= 0) {
          truncated = true;
          return current;
        }
        if (chunk.length > room) {
          truncated = true;
          return Buffer.concat([current, chunk.subarray(0, room)]);
        }
        return Buffer.concat([current, chunk]);
      };

      const killTree = (sig: NodeJS.Signals) => {
        if (process.platform === 'win32' && child.pid !== undefined) {
          // Windows has no process groups: `child.kill()` would terminate only
          // cmd.exe and leave grandchildren running. taskkill /T kills the tree,
          // keeping the sandbox's "nothing outlives it" guarantee.
          try {
            spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
            return;
          } catch {
            child.kill(sig);
            return;
          }
        }
        try {
          if (child.pid !== undefined) process.kill(-child.pid, sig);
          else child.kill(sig);
        } catch {
          child.kill(sig);
        }
      };

      const timer = setTimeout(() => {
        timedOut = true;
        killTree('SIGKILL');
      }, limits.timeoutMs);

      const onAbort = () => {
        killedByPolicy = true;
        killTree('SIGKILL');
      };
      runOpts?.signal?.addEventListener('abort', onAbort, { once: true });

      child.stdout!.on('data', (chunk: Buffer) => {
        stdout = appendBounded(stdout, chunk);
      });
      child.stderr!.on('data', (chunk: Buffer) => {
        stderr = appendBounded(stderr, chunk);
      });

      const finish = (exitCode: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        runOpts?.signal?.removeEventListener('abort', onAbort);
        const out = capOutput(stdout, limits.maxOutputBytes);
        const err = capOutput(stderr, limits.maxOutputBytes);
        if (tempDir && !this.opts.keepTempDir) {
          try {
            rmSync(tempDir, { recursive: true, force: true });
          } catch {
            /* best-effort cleanup */
          }
        }
        resolvePromise({
          exitCode,
          stdout: out.text,
          stderr: err.text,
          timedOut,
          killedByPolicy,
          durationMs: Date.now() - started,
          truncated: truncated || out.truncated || err.truncated,
          escapeSignals: [],
        });
      };

      child.on('close', (code) => finish(code ?? (timedOut ? 137 : 1)));
      child.on('error', (err) => {
        stderr = Buffer.concat([stderr, Buffer.from(`\nspawn error: ${err.message}\n`)]);
        finish(126);
      });
    });
  }

  /** Non-throwing scan exposed for telemetry/audit of attempted commands. */
  scanForEscapes(command: string): Array<{ type: string; detail: string; matched: string }> {
    return [...this.detector.scan(command), ...scanWindowsCmdEscapes(command)];
  }
}

function stripSignal(o: Partial<ResourceLimits> & { signal?: AbortSignal } | undefined): Partial<ResourceLimits> {
  if (!o) return {};
  const { signal: _s, ...rest } = o;
  return rest;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
