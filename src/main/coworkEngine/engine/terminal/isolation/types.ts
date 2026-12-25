// terminal/isolation/types.ts — Windows isolation contracts.

/**
 * Pure contracts for the Windows confinement adapters. No module in this
 * directory touches the filesystem, spawns a process or reads the environment.
 * Paths, availability and time are injected so a host can execute the returned
 * descriptors while tests stay deterministic.
 */

/** Outbound network posture compiled into a guest profile. */
export type NetworkIsolation = 'none' | 'loopback' | 'full';

/** Declared confinement policy for one sandboxed execution. */
export interface IsolationPolicy {
  readonly network: NetworkIsolation;
  readonly writablePaths: readonly string[];
  readonly readonlyPaths: readonly string[];
  readonly allowDisplay: boolean;
}

/** Strict default: no network, no display, no extra paths. */
export const STRICT_ISOLATION_POLICY: IsolationPolicy = Object.freeze({
  network: 'none',
  writablePaths: [],
  readonlyPaths: [],
  allowDisplay: false,
});

/** Command to stage into a confinement context. */
export interface SandboxedCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly workdir: string;
  readonly timeoutMs: number;
  readonly stdin?: string;
}

/** Windows mechanisms this layer can choose between. */
export type WindowsKind = 'windows_sandbox' | 'windows_restricted_token';

/** How a decision is enforced. */
export type EnforcementKind = WindowsKind | 'none';

/** A profile the host must materialize before launching the isolator. */
export interface IsolationArtifact {
  readonly path: string;
  readonly description: string;
}

/** Probe result: what the host could confirm about each mechanism. */
export interface IsolationDecision {
  readonly kind: EnforcementKind;
  readonly kernelEnforced: boolean;
  readonly isolatorBinary: string | null;
  readonly argvPrefix: readonly string[];
  readonly artifacts: readonly IsolationArtifact[];
  readonly limitations: readonly string[];
  readonly compiledAt: number;
}

/** Injected path operations (Windows-style, pure string manipulation). */
export interface IsolationPaths {
  join(...segments: readonly string[]): string;
  basename(path: string): string;
  dirname(path: string): string;
}

/** Availability of each mechanism, supplied by the host probe. */
export interface IsolationAvailability {
  readonly runas: boolean;
  readonly windowsSandbox: boolean;
}

/** Everything environment-dependent the stagers need. */
export interface WindowsIsolationEnv {
  readonly paths: IsolationPaths;
  /** Monotonic milliseconds; never the wall clock. */
  readonly clock: () => number;
  /** Guest-side desktop root where Windows Sandbox mounts folders. */
  readonly desktop: string;
  readonly runasPath: string;
  readonly sandboxPaths: readonly string[];
  readonly taskkillPath: string;
  readonly availability: IsolationAvailability;
}

/** One file the host must write to assemble a staged run. */
export interface StagedFile {
  readonly path: string;
  readonly content: string;
  readonly encoding: 'utf8';
}

/** Host-side result-transport files. */
export interface WindowsTransport {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: string;
}

/** Pure descriptor describing everything a host needs to execute a run. */
export interface WindowsStagedRun {
  readonly kind: WindowsKind;
  /** Host argv: [isolator, ...args], no shell. */
  readonly argv: readonly string[];
  readonly transport: WindowsTransport;
  readonly stagingDir: string;
  /** Directories the host should create before writing files. */
  readonly directories: readonly string[];
  /** Files the host should write verbatim. */
  readonly files: readonly StagedFile[];
  /** Compiled .wsb profile path (sandbox only). */
  readonly profilePath?: string;
  /** Guest launcher / host wrapper path. */
  readonly launcherPath: string;
}

/** Inputs to the Windows mechanism probe. */
export interface WindowsDecisionInput {
  readonly workdir: string;
  readonly profilePathHint: string;
  readonly preferWindowsSandbox?: boolean;
}

/** Probe result for both Windows mechanisms. */
export interface WinProbeResult {
  readonly runas: { readonly available: boolean; readonly path: string };
  readonly windowsSandbox: { readonly available: boolean; readonly path: string };
}
