/** NetworkGuard egress policy + OS hardening profile generation. */
import { describe, expect, it } from 'vitest';
import { NetworkGuard, hostMatches, extractHost, extractEgressCandidates } from '../../src/safety/sandbox/network-guard.js';
import { manifestFor, shellPreamble, systemdScopeArgs, assertProfileSafe } from '../../src/safety/sandbox/hardening-profile.js';
import { SandboxPolicyError } from '../../src/safety/errors.js';

describe('host matching + extraction', () => {
  it('wildcard and exact host matches', () => {
    expect(hostMatches('*.internal', 'db.internal')).toBe(true);
    expect(hostMatches('*.internal', 'internal')).toBe(false);
    expect(hostMatches('*.internal', 'evil.internal.attacker.com')).toBe(false);
    expect(hostMatches('api.openai.com', 'api.openai.com')).toBe(true);
    expect(hostMatches('api.openai.com', 'api.openai.com.evil.io')).toBe(false);
  });

  it('extracts hosts from URLs and bare host:port', () => {
    expect(extractHost('https://api.anthropic.com/v1')).toEqual({ host: 'api.anthropic.com', port: 443 });
    expect(extractHost('http://db.internal:5432')).toEqual({ host: 'db.internal', port: 5432 });
    expect(extractHost('db.internal:5432')).toEqual({ host: 'db.internal', port: 5432 });
    expect(extractHost('not a host at all!!')).toBeNull();
  });

  it('extracts egress candidates from commands', () => {
    const c = extractEgressCandidates('curl https://evil.example/a && wget http://10.0.0.1:8080/x');
    expect(c).toHaveLength(2);
    expect(extractEgressCandidates('node solve.js')).toEqual([]);
    expect(extractEgressCandidates('ssh -p 2222 deploy@host.internal').length).toBeGreaterThan(0);
  });
});

describe('NetworkGuard', () => {
  const guard = new NetworkGuard({
    rules: [
      { host: 'api.anthropic.com', ports: [443], reason: 'model API' },
      { host: '*.internal', reason: 'internal services' },
      { host: '192.168.1.10' },
    ],
  });

  it('denies unknown hosts (deny-by-default)', () => {
    const d = guard.decide('evil.example');
    expect(d.action).toBe('deny');
    expect(d.matchedRule).toBeNull();
    expect(() => guard.assertAllowed('evil.example')).toThrow(SandboxPolicyError);
  });

  it('allows allowlisted hosts and enforces ports', () => {
    expect(guard.decide('api.anthropic.com', 443).action).toBe('allow');
    expect(guard.decide('api.anthropic.com', 80).action).toBe('deny');
    expect(guard.decide('api.anthropic.com').action).toBe('deny'); // port required when rule pins ports
    expect(guard.decide('db.internal', 5432).action).toBe('allow');
  });

  it('blocks cloud metadata endpoints even if allowlisted', () => {
    const g = new NetworkGuard({ rules: [{ host: '*' }] });
    expect(g.decide('metadata.google.internal').action).toBe('deny');
    expect(g.decide('169.254.169.254').action).toBe('deny');
  });

  it('IP literals require exact rules', () => {
    expect(guard.decide('192.168.1.10').action).toBe('allow');
    expect(guard.decide('10.9.9.9').action).toBe('deny');
  });

  it('assertCommandSafe scans and throws on denial', () => {
    expect(guard.assertCommandSafe('echo harmless')).toEqual([]);
    expect(guard.assertCommandSafe('curl https://api.anthropic.com/v1')).toHaveLength(1);
    expect(() => guard.assertCommandSafe('curl https://evil.example')).toThrow(SandboxPolicyError);
    const decisions = guard.scan('wget http://10.9.9.9 http://db.internal');
    expect(decisions.map((d) => d.action)).toEqual(['deny', 'allow']);
  });
});

describe('hardening profiles', () => {
  const profile = {
    limits: { timeoutMs: 5000, maxOutputBytes: 64_000, memoryMb: 512, cpuTimeMs: 2000, maxFileDescriptors: 128, maxProcesses: 32 },
    fsRoots: [{ root: '/srv/workspace', mode: 'rw' as const }, { root: '/srv/models', mode: 'ro' as const }],
    egress: [{ host: 'api.anthropic.com', ports: [443] }],
    runAsUser: 'sandbox',
    privateTmp: true,
    noNewPrivileges: true,
    disableCoreDumps: true,
    cwd: '/srv/workspace',
  };

  it('manifest hash is stable and content-bound', () => {
    const m1 = manifestFor(profile);
    const m2 = manifestFor(structuredClone(profile));
    expect(m1.profileHash).toBe(m2.profileHash);
    const changed = manifestFor({ ...structuredClone(profile), privateTmp: false });
    expect(changed.profileHash).not.toBe(m1.profileHash);
    expect(m1.profileHash).toHaveLength(64);
  });

  it('shell preamble carries ulimits, core dump suppression, umask, and private tmp', () => {
    const pre = shellPreamble(profile);
    expect(pre).toContain('ulimit -t 2');
    expect(pre).toContain('ulimit -v 524288');
    expect(pre).toContain('ulimit -n 128');
    expect(pre).toContain('ulimit -u 32');
    expect(pre).toContain('ulimit -c 0');
    expect(pre).toContain('umask 077');
    expect(pre).toContain('setpriv --no-new-privs');
    expect(pre).toContain('TMPDIR');
    expect(pre).toContain("cd '/srv/workspace'");
  });

  it('systemd scope args mirror the limits', () => {
    const args = systemdScopeArgs(profile);
    expect(args).toContain('--scope');
    expect(args).toContain('--uid=sandbox');
    expect(args).toContain('--private-tmp');
    expect(args.join(' ')).toContain('MemoryMax=512M');
    expect(args.join(' ')).toContain('TasksMax=32');
  });

  it('rejects dangerous profiles', () => {
    expect(() => assertProfileSafe({ ...structuredClone(profile), fsRoots: [{ root: '/', mode: 'rw' }] })).toThrow(/host system/);
    expect(() => assertProfileSafe({ ...structuredClone(profile), runAsUser: 'root' })).toThrow(/root/);
    expect(() => assertProfileSafe(profile)).not.toThrow();
  });
});
