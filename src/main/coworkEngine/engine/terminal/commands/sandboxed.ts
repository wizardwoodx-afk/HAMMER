// ============================================================================
// TERMINAL COMMAND ENGINE — sandboxed command notices
// ----------------------------------------------------------------------------
// Host runtimes (node, python, pip, pnpm, npm, git, curl, wget, docker,
// make) do not exist in the VFS sandbox — the engine never spawns processes.
// Each name resolves to an informative notice pointing at the closest
// in-sandbox alternative and exits 1. curl additionally checks its URL host
// against the egress baseline allowlist (exit 0 when allowlisted) but never
// performs network I/O.
// ============================================================================

import { EGRESS_BASELINE_ALLOWLIST } from '../../shared/domainConstants';

import { parseArgs } from '../args';
import type { CommandSpec } from '../types';

/** Names whose specs only print sandbox guidance (used by which/help). */
export const SANDBOXED_NOTICE_NAMES: ReadonlySet<string> = new Set([
  'node',
  'python',
  'python3',
  'pip',
  'pip3',
  'pnpm',
  'npm',
  'git',
  'curl',
  'wget',
  'docker',
  'make',
]);

interface SandboxedSpec {
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly summary: string;
  readonly notice: (ctx: { stdout: (line: string) => void; stderr: (line: string) => void; args: readonly string[] }) => number;
}

function hostFromArg(args: readonly string[]): string | null {
  for (const arg of args) {
    if (arg.startsWith('-')) continue;
    try {
      const url = new URL(arg.includes('://') ? arg : `https://${arg}`);
      return url.hostname;
    } catch {
      return null;
    }
  }
  return null;
}

const curlNotice = (ctx: { stdout: (line: string) => void; stderr: (line: string) => void; args: readonly string[] }): number => {
  const host = hostFromArg(ctx.args);
  if (host !== null) {
    const allowlisted = EGRESS_BASELINE_ALLOWLIST.some(
      (rule) => rule.matchType === 'exact_host' && rule.pattern === host,
    );
    if (allowlisted) {
      ctx.stdout(`curl: host '${host}' is on the egress allowlist, but outbound network transport is`);
      ctx.stdout('curl: disabled in this sandbox; no request was sent.');
      ctx.stdout('curl: review allow rules in the Egress Firewall view (Security).');
      return 0;
    }
  }
  ctx.stderr('curl: outbound network is default-deny; use the Egress Firewall view to review rules.');
  ctx.stderr('curl: no request was sent (the sandbox has no network transport).');
  return 1;
};

const SPECS: readonly SandboxedSpec[] = [
  {
    name: 'node',
    summary: 'Sandboxed: JavaScript runtime execution is unavailable',
    notice: (ctx) => {
      ctx.stderr('cowork-sh: node is not available in the sandbox VFS — no host runtime is exposed.');
      ctx.stderr('node: use cat / head / grep for inspection and the classifier for static analysis.');
      return 1;
    },
  },
  {
    name: 'python',
    aliases: ['python3'],
    summary: 'Sandboxed: Python runtime execution is unavailable',
    notice: (ctx) => {
      ctx.stderr('cowork-sh: python is not available in the sandbox VFS — no host runtime is exposed.');
      ctx.stderr('python: use the classifier (file/stat) for static analysis of .py sources.');
      return 1;
    },
  },
  {
    name: 'pip',
    aliases: ['pip3'],
    summary: 'Sandboxed: package installation is unavailable',
    notice: (ctx) => {
      ctx.stderr('cowork-sh: pip is not available in the sandbox — package installs are disabled.');
      ctx.stderr('pip: the sandbox is offline by default (egress default-deny); inspect requirements.txt with cat/grep instead.');
      return 1;
    },
  },
  {
    name: 'pnpm',
    summary: 'Sandboxed: package management is unavailable',
    notice: (ctx) => {
      ctx.stderr('cowork-sh: pnpm is not available in the sandbox — package management is disabled.');
      ctx.stderr('pnpm: inspect package.json / pnpm-lock.yaml with cat, grep or the classifier.');
      return 1;
    },
  },
  {
    name: 'npm',
    summary: 'Sandboxed: package management is unavailable',
    notice: (ctx) => {
      ctx.stderr('cowork-sh: npm is not available in the sandbox — package management is disabled.');
      ctx.stderr('npm: inspect package.json / package-lock.json with cat, grep or the classifier.');
      return 1;
    },
  },
  {
    name: 'git',
    summary: 'Sandboxed: use the snapshot time machine for version control',
    notice: (ctx) => {
      ctx.stderr('cowork-sh: git is not available in the sandbox VFS; use the snapshot time machine for version control.');
      ctx.stderr('git: snapshots are auto-created before every mutating terminal command (trigger pre_terminal).');
      return 1;
    },
  },
  {
    name: 'curl',
    summary: 'Sandboxed: outbound network is default-deny (egress-guarded notice)',
    notice: curlNotice,
  },
  {
    name: 'wget',
    summary: 'Sandboxed: outbound network is default-deny',
    notice: (ctx) => {
      ctx.stderr('cowork-sh: wget is not available in the sandbox — outbound network is default-deny.');
      ctx.stderr('wget: use the Egress Firewall view (Security) to review allow rules.');
      return 1;
    },
  },
  {
    name: 'docker',
    summary: 'Sandboxed: container runtime is unavailable',
    notice: (ctx) => {
      ctx.stderr('cowork-sh: docker is not available in the sandbox — no container runtime is exposed.');
      ctx.stderr('docker: the sandbox already provides an isolated VFS; inspect Dockerfiles as text.');
      return 1;
    },
  },
  {
    name: 'make',
    summary: 'Sandboxed: no host toolchain in the sandbox',
    notice: (ctx) => {
      ctx.stderr('cowork-sh: make is not available in the sandbox — there is no host toolchain.');
      ctx.stderr('make: inspect Makefiles with cat / grep / stat; builds are out of scope for the VFS.');
      return 1;
    },
  },
];

/** Builds the CommandSpec wrappers for every sandboxed name. */
export function buildSandboxedSpecs(): CommandSpec[] {
  return SPECS.map((spec) => ({
    name: spec.name,
    aliases: spec.aliases,
    summary: spec.summary,
    usage: `${spec.name} [args]   (sandboxed: prints guidance, always exits 1 unless noted)`,
    async execute(ctx) {
      const parsed = parseArgs(ctx.args, { flags: [], options: [] });
      void parsed; // sandboxed commands never inspect operands beyond curl's URL
      return spec.notice({ stdout: ctx.stdout, stderr: ctx.stderr, args: ctx.args });
    },
  }));
}
