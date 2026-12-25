import { describe, expect, it } from 'vitest';
import { createWindowsEnv, createWindowsPaths } from './paths';
import { createWindowsDecisionResolver } from './resolver';
import { compileWsbProfile, createWindowsStager, resolveWindowsDecision, quoteCommandLine } from './win32';
import type { SandboxedCommand, WindowsIsolationEnv } from './types';

let tick = 1_000;
const env = (overrides: Partial<WindowsIsolationEnv> = {}): WindowsIsolationEnv =>
  createWindowsEnv({ clock: () => (tick += 1), ...overrides });

function command(overrides: Partial<SandboxedCommand> = {}): SandboxedCommand {
  return {
    command: 'whoami.exe',
    args: ['/all'],
    workdir: 'C:\\workspace',
    timeoutMs: 30_000,
    ...overrides,
  };
}

const badTokens: readonly string[] = ['a&b', 'a|b', 'a<b', 'a>b', 'a^b', 'a%b', 'a!b', 'a"b', 'a\nb', 'a\rb'];

describe('batch-safe token rejection', () => {
  it('rejects every metacharacter before producing a descriptor', () => {
    for (const token of badTokens) {
      expect(() => quoteCommandLine(['ok.exe', token])).toThrow(/metacharacters/);
    }
    expect(quoteCommandLine(['git.exe', 'status', '--short'])).toBe('"git.exe" "status" "--short"');
  });

  it('sandbox staging rejects unsafe tokens without allocating a staging dir', () => {
    const stager = createWindowsStager(env());
    for (const token of badTokens) {
      expect(() => stager.stageSandboxRun(command({ args: [token] }), 'C:\\profiles\\run.wsb')).toThrow(/metacharacters/);
    }
    expect(() => stager.stageSandboxRun(command({ command: 'echo.exe&more' }), 'C:\\profiles\\run.wsb')).toThrow(/metacharacters/);
    expect(stager.stagedDirs()).toEqual([]);
  });

  it('restricted-token staging rejects unsafe tokens before writing a wrapper', () => {
    const stager = createWindowsStager(env());
    for (const token of badTokens) {
      expect(() => stager.stageRestrictedTokenRun(command({ args: [token] }), 'C:\\stage')).toThrow(/metacharacters/);
    }
    expect(stager.stagedDirs()).toEqual([]);
  });
});

describe('compileWsbProfile', () => {
  it('runs the guest launcher from LogonCommand, never an environment variable', () => {
    const profile = compileWsbProfile(
      { workdir: 'C:\\workspace', stagingDirName: '.sandbox-iso-abc123' },
      env()
    );
    expect(profile.xml).toContain(
      '<Command>cmd.exe /c &quot;C:\\Users\\WDAGUtilityAccount\\Desktop\\.sandbox-iso-abc123\\launch.cmd&quot;</Command>'
    );
    expect(profile.xml).not.toContain('SANDBOX_COMMAND');
    expect(profile.launcherGuestPath).toBe(
      'C:\\Users\\WDAGUtilityAccount\\Desktop\\.sandbox-iso-abc123\\launch.cmd'
    );
  });

  it('compiles strict posture and maps workdir/staging read-write, extras read-only', () => {
    const profile = compileWsbProfile(
      {
        workdir: 'C:\\workspace',
        stagingDirName: '.sandbox-iso-abc',
        network: 'full',
        allowDisplay: true,
        readonlyPaths: ['C:\\tools', 'C:\\tools'],
      },
      env()
    );
    expect(profile.xml).toContain('<Networking>Default</Networking>');
    expect(profile.xml).toContain('<ClipboardRedirection>Default</ClipboardRedirection>');
    expect(profile.xml).toContain('<ProtectedClient>Enable</ProtectedClient>');
    expect(profile.mappedFolders.filter((f) => f.hostPath === 'C:\\tools')).toHaveLength(1);
    expect(profile.mappedFolders.find((f) => f.hostPath === 'C:\\tools')?.readOnly).toBe(true);
    expect(profile.mappedFolders.find((f) => f.hostPath === 'C:\\workspace')?.readOnly).toBe(false);
    expect(profile.limitations.length).toBeGreaterThan(0);
  });
});

describe('stageSandboxRun', () => {
  it('returns a pure descriptor with profile, launcher and transport paths', () => {
    const stager = createWindowsStager(env());
    const staged = stager.stageSandboxRun(
      command({ command: 'ipconfig.exe', args: ['/allcompartments'] }),
      'C:\\profiles\\run.wsb'
    );
    expect(staged.kind).toBe('windows_sandbox');
    expect(staged.argv).toEqual([
      'C:\\Windows\\System32\\WindowsSandbox.exe',
      'C:\\profiles\\run.wsb',
    ]);
    expect(staged.profilePath).toBe('C:\\profiles\\run.wsb');
    expect(staged.launcherPath).toBe(`${staged.stagingDir}\\launch.cmd`);
    expect(staged.stagingDir.startsWith('C:\\workspace\\.sandbox-iso-')).toBe(true);
    expect(staged.transport.stdout).toBe(`${staged.stagingDir}\\stdout.txt`);
    expect(staged.transport.stderr).toBe(`${staged.stagingDir}\\stderr.txt`);
    expect(staged.transport.exitCode).toBe(`${staged.stagingDir}\\exit-code.txt`);

    const launcher = staged.files.find((file) => file.path === staged.launcherPath);
    expect(launcher?.content).toContain('cd /d "C:\\Users\\WDAGUtilityAccount\\Desktop\\workspace"');
    expect(launcher?.content).toContain('"ipconfig.exe" "/allcompartments" > ');
    expect(launcher?.content).toContain('echo %errorlevel%');
    expect(launcher?.content).toContain('taskkill.exe /f /im WindowsSandbox.exe');
    expect(launcher?.content).not.toContain('"&more"');

    const profile = staged.files.find((file) => file.path === staged.profilePath);
    expect(profile?.content).toContain('<HostFolder>C:\\workspace</HostFolder>');
    expect(profile?.content).toContain('launch.cmd');
    expect(staged.directories).toContain('C:\\profiles');
  });

  it('describes stdin as a redirect file when provided', () => {
    const stager = createWindowsStager(env());
    const staged = stager.stageSandboxRun(command({ stdin: 'hello\n' }), 'C:\\run.wsb');
    const stdin = staged.files.find((file) => file.path.endsWith('stdin.txt'));
    expect(stdin?.content).toBe('hello\n');
    const launcher = staged.files.find((file) => file.path === staged.launcherPath);
    expect(launcher?.content).toContain(`< "C:\\Users\\WDAGUtilityAccount\\Desktop\\${staged.stagingDir.split('\\').pop()}\\stdin.txt"`);
  });

  it('uses injected paths when a host supplies them', () => {
    const custom = createWindowsPaths();
    const stager = createWindowsStager(env({ desktop: 'Z:\\guest', paths: custom, sandboxPaths: ['D:\\sandbox.exe'] }));
    const staged = stager.stageSandboxRun(command(), 'D:\\profile.wsb');
    expect(staged.argv[0]).toBe('D:\\sandbox.exe');
    expect(staged.files.find((f) => f.path === staged.profilePath)?.content).toContain('Z:\\guest\\');
  });
});

describe('stageRestrictedTokenRun', () => {
  it('describes runas argv with doubled inner quotes around the wrapper', () => {
    const stager = createWindowsStager(env());
    const stagingDir = 'C:\\work dir\\.sandbox-iso-abc';
    const staged = stager.stageRestrictedTokenRun(command({ workdir: 'C:\\work dir' }), stagingDir);
    expect(staged.kind).toBe('windows_restricted_token');
    expect(staged.argv).toEqual([
      'C:\\Windows\\System32\\runas.exe',
      '/trustlevel:0x20000',
      'cmd.exe /c ""C:\\work dir\\.sandbox-iso-abc\\wrapper.cmd""',
    ]);
    expect(staged.profilePath).toBeUndefined();
    expect(staged.launcherPath).toBe(`${stagingDir}\\wrapper.cmd`);
    const wrapper = staged.files.find((file) => file.path === staged.launcherPath);
    expect(wrapper?.content).toContain('cd /d "C:\\work dir"');
    expect(wrapper?.content).toContain('"whoami.exe" "/all" > ');
    expect(wrapper?.content).not.toContain('taskkill');
  });
});

describe('resolveWindowsDecision', () => {
  it('is a probe only: no command, empty argvPrefix, clock-driven timestamp', () => {
    tick = 500;
    const decision = resolveWindowsDecision(
      { workdir: 'C:\\workspace', profilePathHint: 'C:\\profile.wsb', preferWindowsSandbox: true },
      env({ availability: { runas: false, windowsSandbox: true } })
    );
    expect(decision).not.toBeNull();
    expect(decision?.kind).toBe('windows_sandbox');
    expect(decision?.kernelEnforced).toBe(true);
    expect(decision?.argvPrefix).toEqual([]);
    expect(decision?.compiledAt).toBe(501);
    expect(decision?.artifacts[0]?.path).toBe('C:\\profile.wsb');
    expect(JSON.stringify(decision)).not.toContain('whoami');
  });

  it('prefers restricted tokens by default and returns null when neither exists', () => {
    const both = env({ availability: { runas: true, windowsSandbox: true } });
    expect(resolveWindowsDecision({ workdir: 'C:\\w', profilePathHint: 'C:\\p.wsb' }, both)?.kind)
      .toBe('windows_restricted_token');
    const none = env({ availability: { runas: false, windowsSandbox: false } });
    expect(resolveWindowsDecision({ workdir: 'C:\\w', profilePathHint: 'C:\\p.wsb' }, none)).toBeNull();
  });

  it('caches decisions within the TTL and refreshes on demand', () => {
    let now = 100;
    const resolver = createWindowsDecisionResolver(
      env({ clock: () => now, availability: { runas: true, windowsSandbox: false } }),
      1_000
    );
    const input = { workdir: 'C:\\w', profilePathHint: 'C:\\p.wsb' };
    const first = resolver.resolve(input);
    now = 500;
    expect(resolver.resolve(input)).toBe(first);
    expect(resolver.cached).toBe(1);
    expect(resolver.resolve(input, { forceRefresh: true })).not.toBe(first);
    now = 2_000;
    expect(resolver.resolve(input)).not.toBe(first);
    resolver.clear();
    expect(resolver.cached).toBe(0);
  });
});
