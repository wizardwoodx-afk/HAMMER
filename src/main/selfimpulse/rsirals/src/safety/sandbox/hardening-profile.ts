/**
 * OS-level hardening profile generator: turns sandbox limits + fs allowlist
 * + network policy into a concrete POSIX execution preamble (ulimit, prlimit,
 * no-new-privs, chroot hints, private-tmp) and a self-describing manifest so
 * the profile can be audited/versioned. Pure string generation — no execution.
 */
import { ulimitPreamble, type ResourceLimits } from './limits.js';
import type { FsRoot } from './fs-allowlist.js';
import type { EgressRule } from './network-guard.js';
import { sha256 } from '../../core/utils/index.js';

export interface HardeningProfile {
  /** Limits block (already validated upstream). */
  limits: ResourceLimits;
  /** Filesystem roots the process may see. */
  fsRoots: readonly FsRoot[];
  /** Egress allowlist (deny-by-default posture when present). */
  egress?: readonly EgressRule[];
  /** Run as an unprivileged dedicated user (name only — resolution is ops). */
  runAsUser?: string;
  /** Mount a private /tmp (tmpfs) for the process. */
  privateTmp: boolean;
  /** Disable further privilege acquisition (no_new_priv / setuid drop). */
  noNewPrivileges: boolean;
  /** Disable core dumps (never persist process memory). */
  disableCoreDumps: boolean;
  /** Working directory inside an allowed root. */
  cwd?: string;
}

export interface HardeningManifest extends HardeningProfile {
  /** sha256 over the canonical profile — recorded in audit events. */
  profileHash: string;
}

/** Normalize + hash a profile into a versioned manifest. */
export function manifestFor(profile: HardeningProfile): HardeningManifest {
  const canonical = {
    limits: profile.limits,
    fsRoots: profile.fsRoots.map((r) => ({ root: r.root, mode: r.mode, excludePrefixes: r.excludePrefixes ?? [] })),
    egress: profile.egress?.map((r) => ({ host: r.host, ports: r.ports ?? [] })) ?? null,
    runAsUser: profile.runAsUser ?? null,
    privateTmp: profile.privateTmp,
    noNewPrivileges: profile.noNewPrivileges,
    disableCoreDumps: profile.disableCoreDumps,
    cwd: profile.cwd ?? null,
  };
  return { ...profile, profileHash: sha256(JSON.stringify(canonical)) };
}

/**
 * POSIX shell preamble enforcing the profile: ulimit lines, umask 077,
 * core-dump suppression, and (best-effort, non-root fallback) private tmp.
 * The preamble composes with the WorkerSandbox's own enforcement — defense
 * in depth, never a single point of bypass.
 */
export function shellPreamble(profile: HardeningProfile): string {
  const parts: string[] = [];
  const limits = ulimitPreamble(profile.limits);
  if (limits) parts.push(limits.trim());
  if (profile.disableCoreDumps) parts.push('ulimit -c 0');
  parts.push('umask 077');
  if (profile.noNewPrivileges) {
    // setpriv drops privs when available; harmless no-op guarded by command -v
    parts.push('command -v setpriv >/dev/null 2>&1 && exec setpriv --no-new-privs -- exec sh -c "$RSIRALS_CMD" || true');
  }
  if (profile.privateTmp) {
    parts.push('command -v mktemp >/dev/null 2>&1 && RSIRALS_TMP="$(mktemp -d)" && export TMPDIR="$RSIRALS_TMP" || true');
  }
  if (profile.cwd) parts.push(`cd '${profile.cwd.replace(/'/g, `'\\''`)}'`);
  return parts.join('; ');
}

/**
 * systemd-run style invocation (Electron main-process hosts / servers):
 * scopes the process with cgroup limits matching the profile.
 */
export function systemdScopeArgs(profile: HardeningProfile): string[] {
  const args = ['systemd-run', '--user', '--scope'];
  if (profile.runAsUser) args.push(`--uid=${profile.runAsUser}`);
  if (profile.privateTmp) args.push('--private-tmp');
  if (profile.noNewPrivileges) args.push('--property=NoNewPrivileges=yes');
  const mem = profile.limits.memoryMb;
  if (mem !== undefined) args.push(`--property=MemoryMax=${mem}M`);
  if (profile.limits.cpuTimeMs !== undefined) args.push(`--property=CPUQuota=${Math.max(1, Math.round((profile.limits.cpuTimeMs / 1000)))}%`);
  args.push('--property=TasksMax=' + (profile.limits.maxProcesses ?? 64));
  args.push('-p', 'IgnoreSIGPIPE=false');
  return args;
}

/**
 * Validate a profile for dangerous combinations — e.g. rw root covering /
 * or /etc defeats the whole sandbox, and a profile without noNewPrivileges
 * must not run as root-named user. Throws SandboxPolicyError.
 */
export function assertProfileSafe(profile: HardeningProfile): void {
  for (const root of profile.fsRoots) {
    if (root.mode === 'rw' && (root.root === '/' || root.root === '/etc' || root.root === '/usr' || root.root === '/bin')) {
      throw new Error(`sandbox profile: rw root '${root.root}' would expose the host system`);
    }
  }
  if (profile.runAsUser === 'root') {
    throw new Error('sandbox profile: runAsUser=root is prohibited');
  }
}
