/**
 * The Host port — every environment capability the engine needs, injected
 * by the application shell. The engine core stays pure and testable
 * (CONVENTIONS §1, Spec §7.2: "the core never imports Electron APIs;
 * the shell talks to it over a typed bridge").
 *
 * The composition root (see `runtime/`) supplies a NodeHost; the desktop
 * shell supplies the real one. Replay and headless modes can supply
 * recording/fake hosts.
 */

// ---------------------------------------------------------------------------
// File system
// ---------------------------------------------------------------------------

export interface HostFileStat {
  path: string;
  kind: "file" | "dir" | "symlink" | "other";
  bytes: number;
  modifiedAt: string;
}

export interface HostListEntry {
  name: string;
  path: string;
  kind: HostFileStat["kind"];
}

/** Read outcomes as Results — missing/unreadable are operational states. */
export interface HostFs {
  readFile(path: string, options?: { maxBytes?: number }): Promise<{ ok: true; content: string; bytes: number } | { ok: false; code: string; message: string }>;
  writeFile(path: string, content: string, options?: { createDirs?: boolean }): Promise<{ ok: true; bytes: number } | { ok: false; code: string; message: string }>;
  /** Append-only writes (event mirror files, notes). */
  appendFile(path: string, content: string): Promise<{ ok: true } | { ok: false; code: string; message: string }>;
  stat(path: string): Promise<HostFileStat | null>;
  list(path: string): Promise<HostListEntry[]>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<{ ok: true } | { ok: false; code: string; message: string }>;
  rm(path: string, options?: { recursive?: boolean }): Promise<{ ok: true } | { ok: false; code: string; message: string }>;
  /** Atomic-ish rename within the same filesystem. */
  rename(from: string, to: string): Promise<{ ok: true } | { ok: false; code: string; message: string }>;
  exists(path: string): Promise<boolean>;
}

// ---------------------------------------------------------------------------
// Process
// ---------------------------------------------------------------------------

export interface SpawnRequest {
  /** Command as an argv array — never a shell string (CONVENTIONS §6). */
  command: string[];
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  /** Max captured stdout/stdout bytes per stream before truncation. */
  maxOutputBytes?: number;
  signal?: AbortSignal;
}

export interface SpawnResult {
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

/** Streaming variant for the terminal channel. */
export interface HostProcess {
  spawn(req: SpawnRequest): Promise<{ ok: true; result: SpawnResult } | { ok: false; code: string; message: string }>;
}

// ---------------------------------------------------------------------------
// Crypto
// ---------------------------------------------------------------------------

export interface HostCrypto {
  sha256Hex(input: string): string;
  sha256HexOfParts(parts: string[]): string;
  hmacSha256Hex(key: string, input: string): string;
  randomBytes(count: number): Uint8Array;
  randomUuid(): string;
  timingSafeEqual(a: string, b: string): boolean;
  base64Encode(input: string): string;
  base64Decode(input: string): string;
}

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

export interface HostTime {
  /** Wall clock, ISO-8601 UTC with milliseconds. */
  nowIso(): string;
  /** Monotonic milliseconds for durations — never for event timestamps. */
  monotonicMs(): number;
}

// ---------------------------------------------------------------------------
// Network (egress-guarded at the call site by governance)
// ---------------------------------------------------------------------------

export interface HostNet {
  /** Fetch with the standard subset the engine needs. Egress policy runs here. */
  fetch(input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; signal?: AbortSignal }): Promise<{ ok: true; status: number; headers: Record<string, string>; body: string } | { ok: false; code: string; message: string }>;
}

// ---------------------------------------------------------------------------
// The aggregate port
// ---------------------------------------------------------------------------

/** Environment capabilities injected into the engine at composition time. */
export interface Host {
  fs: HostFs;
  process: HostProcess;
  crypto: HostCrypto;
  time: HostTime;
  net: HostNet;
}

/** Host capabilities needed by a subsystem, expressed as a narrow slice. */
export type HostSlice = Pick<Host, "fs"> | Pick<Host, "process"> | Pick<Host, "crypto"> | Pick<Host, "time"> | Pick<Host, "net">;
