// terminal/isolation/win32.ts — pure Windows staging and mechanism decisions.

/**
 * Staging descriptors for the two Windows confinement mechanisms. Everything
 * here is computation: token validation, launcher/wrapper text, .wsb XML and
 * argv construction. Nothing is written, spawned or read from the OS.
 *
 * cmd metacharacters, quotes and newlines are rejected before a descriptor is
 * built, so a caller never receives a plan it could act on unsafely. Both
 * mechanisms carry the user command inside a generated .cmd script, so the
 * decision-time `argvPrefix` stays empty and no command can go stale between
 * decision and run.
 */

import { mergeIsolationPolicy, escapeXml } from './policy';
import { STRICT_ISOLATION_POLICY } from './types';
import type {
  IsolationDecision,
  IsolationPolicy,
  SandboxedCommand,
  StagedFile,
  WindowsDecisionInput,
  WindowsIsolationEnv,
  WinProbeResult,
  WindowsStagedRun,
  WindowsTransport,
} from './types';

const STAGING_DIR_PREFIX = '.sandbox-iso-';
const LAUNCHER_FILE = 'launch.cmd';
const WRAPPER_FILE = 'wrapper.cmd';
export const TRANSPORT_STDOUT = 'stdout.txt';
export const TRANSPORT_STDERR = 'stderr.txt';
export const TRANSPORT_EXIT_CODE = 'exit-code.txt';
export const TRANSPORT_STDIN = 'stdin.txt';

/** Characters that re-parse or expand inside a batch file; all are rejected. */
const CMD_METACHARACTERS = /[&|<>^%!"\r\n]/;

/** Reject unsafe tokens before any staging descriptor is produced. */
export function assertBatchSafeTokens(tokens: readonly string[]): void {
  for (const token of tokens) {
    if (CMD_METACHARACTERS.test(token)) {
      throw new Error(
        'windows batch launcher rejects cmd metacharacters, quotes and newlines in tokens ' +
        `(command layer validates arguments first); got: ${JSON.stringify(token)}`
      );
    }
  }
}

/** Double-quote every token after validating it. */
export function quoteCommandLine(tokens: readonly string[]): string {
  assertBatchSafeTokens(tokens);
  return tokens.map((token) => `"${token}"`).join(' ');
}

/** Report which mechanisms the host said are available. */
export function probeWindowsIsolators(env: WindowsIsolationEnv): WinProbeResult {
  const sandboxPath = env.sandboxPaths.find(() => env.availability.windowsSandbox) ?? env.sandboxPaths[0] ?? '';
  return {
    runas: { available: env.availability.runas, path: env.runasPath },
    windowsSandbox: { available: env.availability.windowsSandbox, path: sandboxPath },
  };
}

/** One mapped folder in a compiled .wsb profile. */
export interface WsbMappedFolder {
  readonly hostPath: string;
  readonly readOnly: boolean;
}

/** Result of compiling a Windows Sandbox profile. */
export interface CompiledWsbProfile {
  readonly xml: string;
  readonly mappedFolders: readonly WsbMappedFolder[];
  readonly limitations: readonly string[];
  readonly launcherGuestPath: string;
}

/** Compile the policy into a .wsb profile whose LogonCommand runs the launcher. */
export function compileWsbProfile(
  input: Partial<IsolationPolicy> & { readonly workdir: string; readonly stagingDirName: string },
  env: WindowsIsolationEnv
): CompiledWsbProfile {
  const policy = mergeIsolationPolicy(STRICT_ISOLATION_POLICY, input);
  const { join } = env.paths;

  const mappedFolders: WsbMappedFolder[] = [];
  const seen = new Set<string>();
  const pushFolder = (hostPath: string, readOnly: boolean): void => {
    if (seen.has(hostPath)) return;
    seen.add(hostPath);
    mappedFolders.push({ hostPath, readOnly });
  };
  for (const path of policy.writablePaths) pushFolder(path, false);
  for (const path of policy.readonlyPaths) pushFolder(path, true);
  pushFolder(input.workdir, false);
  pushFolder(join(input.workdir, input.stagingDirName), false);

  const folderXml = mappedFolders
    .map(
      (folder) =>
        `    <MappedFolder>\n      <HostFolder>${escapeXml(folder.hostPath)}</HostFolder>\n` +
        `      <ReadOnly>${folder.readOnly ? 'true' : 'false'}</ReadOnly>\n    </MappedFolder>`
    )
    .join('\n');

  // Guest paths are concatenated with backslashes: the injected path join may
  // use a different separator and must not rewrite the WDAG guest path.
  const launcherGuestPath = `${env.desktop}\\${input.stagingDirName}\\${LAUNCHER_FILE}`;
  const logonCommand = `cmd.exe /c "${launcherGuestPath}"`;

  const xml = `<?xml version="1.0" encoding="utf-8"?>
<Configuration>
  <Networking>${policy.network === 'none' ? 'Disable' : 'Default'}</Networking>
  <vGPU>Disable</vGPU>
  <AudioInput>Disable</AudioInput>
  <VideoInput>Disable</VideoInput>
  <ClipboardRedirection>${policy.allowDisplay ? 'Default' : 'Disable'}</ClipboardRedirection>
  <PrinterRedirection>Disable</PrinterRedirection>
  <ProtectedClient>Enable</ProtectedClient>
  <LogonCommand>
    <Command>${escapeXml(logonCommand)}</Command>
  </LogonCommand>
  <MappedFolders>
${folderXml}
  </MappedFolders>
</Configuration>
`;

  const limitations: readonly string[] = [
    'Windows Sandbox runs the command inside a disposable Hyper-V VM: strongest Windows isolation',
    policy.network === 'none' ? 'networking disabled inside the VM' : 'VM networking follows host NAT',
    'mapped writable folders persist changes to the host paths inside them; nothing else escapes',
  ];
  return { xml, mappedFolders, limitations, launcherGuestPath };
}

/** Deterministic 16-hex-character staging token (two independent FNV streams). */
function stagingToken(seed: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < seed.length; i += 1) {
    const code = seed.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = (Math.imul(b + code, 0x85ebca6b) ^ (a >>> 13)) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

/** Options for sandbox staging. */
export interface StageSandboxOptions {
  readonly network?: IsolationPolicy['network'];
  readonly readonlyPaths?: readonly string[];
}

/** Stager facade: all descriptors are built from one injected environment. */
export interface WindowsStager {
  /** Describe (but do not create) a unique staging directory inside `workdir`. */
  stagingDirFor(workdir: string): string;
  /** Staging directories produced so far, in order. */
  stagedDirs(): readonly string[];
  /** Build a Windows Sandbox run descriptor. */
  stageSandboxRun(
    command: SandboxedCommand,
    wsbPath: string,
    options?: StageSandboxOptions
  ): WindowsStagedRun;
  /** Build a restricted-token run descriptor at an existing staging dir. */
  stageRestrictedTokenRun(command: SandboxedCommand, stagingDir: string): WindowsStagedRun;
}

/** Build a stager bound to the injected environment. */
export function createWindowsStager(env: WindowsIsolationEnv): WindowsStager {
  const { join, basename, dirname } = env.paths;
  const allocated: string[] = [];
  let sequence = 0;

  const stagingDirFor = (workdir: string): string => {
    sequence += 1;
    const token = stagingToken(`${workdir}|${env.clock()}|${sequence}`);
    const dir = join(workdir, `${STAGING_DIR_PREFIX}${token}`);
    allocated.push(dir);
    return dir;
  };

  const transportFor = (stagingDir: string): WindowsTransport => ({
    stdout: join(stagingDir, TRANSPORT_STDOUT),
    stderr: join(stagingDir, TRANSPORT_STDERR),
    exitCode: join(stagingDir, TRANSPORT_EXIT_CODE),
  });

  const stdinFile = (command: SandboxedCommand, stagingDir: string): StagedFile | null =>
    command.stdin === undefined || command.stdin.length === 0
      ? null
      : { path: join(stagingDir, TRANSPORT_STDIN), content: command.stdin, encoding: 'utf8' };

  return {
    stagingDirFor,
    stagedDirs: () => allocated.slice(),

    stageSandboxRun(command, wsbPath, options): WindowsStagedRun {
      /* Validation first: no token is staged for an unsafe command. */
      const commandLine = quoteCommandLine([command.command, ...command.args]);
      const stagingDir = stagingDirFor(command.workdir);
      const stagingDirName = basename(stagingDir);
      const guestStaging = `${env.desktop}\\${stagingDirName}`;
      const guestWorkdir = `${env.desktop}\\${basename(command.workdir)}`;

      const stdinRedirect =
        command.stdin !== undefined && command.stdin.length > 0
          ? ` < "${guestStaging}\\${TRANSPORT_STDIN}"`
          : '';
      const launcher = [
        '@echo off',
        `cd /d "${guestWorkdir}"`,
        `${commandLine}${stdinRedirect} > "${guestStaging}\\${TRANSPORT_STDOUT}" 2> "${guestStaging}\\${TRANSPORT_STDERR}"`,
        `>"${guestStaging}\\${TRANSPORT_EXIT_CODE}" echo %errorlevel%`,
        `${env.taskkillPath} /f /im WindowsSandbox.exe >nul 2>&1`,
        '',
      ].join('\r\n');

      const profile = compileWsbProfile(
        {
          writablePaths: [command.workdir],
          network: options?.network,
          readonlyPaths: options?.readonlyPaths,
          workdir: command.workdir,
          stagingDirName,
        },
        env
      );

      const files: StagedFile[] = [
        { path: join(stagingDir, LAUNCHER_FILE), content: launcher, encoding: 'utf8' },
        { path: wsbPath, content: profile.xml, encoding: 'utf8' },
      ];
      const stdin = stdinFile(command, stagingDir);
      if (stdin !== null) files.push(stdin);

      return {
        kind: 'windows_sandbox',
        argv: [probeWindowsIsolators(env).windowsSandbox.path, wsbPath],
        transport: transportFor(stagingDir),
        stagingDir,
        directories: [stagingDir, dirname(wsbPath)],
        files,
        profilePath: wsbPath,
        launcherPath: join(stagingDir, LAUNCHER_FILE),
      };
    },

    stageRestrictedTokenRun(command, stagingDir): WindowsStagedRun {
      const commandLine = quoteCommandLine([command.command, ...command.args]);
      const stdinRedirect =
        command.stdin !== undefined && command.stdin.length > 0
          ? ` < "${join(stagingDir, TRANSPORT_STDIN)}"`
          : '';
      const wrapper = [
        '@echo off',
        `cd /d "${command.workdir}"`,
        `${commandLine}${stdinRedirect} > "${join(stagingDir, TRANSPORT_STDOUT)}" 2> "${join(stagingDir, TRANSPORT_STDERR)}"`,
        `>"${join(stagingDir, TRANSPORT_EXIT_CODE)}" echo %errorlevel%`,
        '',
      ].join('\r\n');
      const wrapperPath = join(stagingDir, WRAPPER_FILE);

      const files: StagedFile[] = [
        { path: wrapperPath, content: wrapper, encoding: 'utf8' },
      ];
      const stdin = stdinFile(command, stagingDir);
      if (stdin !== null) files.push(stdin);

      return {
        kind: 'windows_restricted_token',
        argv: [env.runasPath, '/trustlevel:0x20000', `cmd.exe /c ""${wrapperPath}""`],
        transport: transportFor(stagingDir),
        stagingDir,
        directories: [stagingDir],
        files,
        launcherPath: wrapperPath,
      };
    },
  };
}

/** Probe-only decision: the user command is never present. */
export function resolveWindowsDecision(
  input: WindowsDecisionInput,
  env: WindowsIsolationEnv
): IsolationDecision | null {
  const probe = probeWindowsIsolators(env);

  const sandboxDecision = (): IsolationDecision => ({
    kind: 'windows_sandbox',
    kernelEnforced: true,
    isolatorBinary: probe.windowsSandbox.path,
    argvPrefix: [],
    artifacts: [
      { path: input.profilePathHint, description: 'Windows Sandbox .wsb profile (disposable VM)' },
    ],
    limitations: [
      'Windows Sandbox runs the command inside a disposable Hyper-V VM: strongest Windows isolation',
      'results arrive through transport files in the mapped staging directory',
      'networking and folder mappings follow the compiled .wsb profile',
    ],
    compiledAt: env.clock(),
  });

  const restrictedDecision = (): IsolationDecision => ({
    kind: 'windows_restricted_token',
    kernelEnforced: true,
    isolatorBinary: probe.runas.path,
    argvPrefix: [],
    artifacts: [],
    limitations: [
      'restricted token (Basic User trust level): kernel-enforced token scrub, no UAC privileges',
      'runas detaches the child through seclogon; results arrive through transport files',
    ],
    compiledAt: env.clock(),
  });

  if (input.preferWindowsSandbox === true && probe.windowsSandbox.available) return sandboxDecision();
  if (probe.runas.available) return restrictedDecision();
  if (probe.windowsSandbox.available) return sandboxDecision();
  return null;
}
