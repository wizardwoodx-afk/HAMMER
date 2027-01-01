/**
 * SelfImpulse Enterprise Agent Platform
 * src/sandbox/isolation.ts
 *
 * Isolated execution sandboxes: containerized / microVM profiles with
 * fast cold starts and state snapshotting, so code-executing agents cannot
 * compromise host systems or leak tenant data.
 *
 * Profiles:
 *   none               — pure reasoning, no execution surface at all
 *   container-basic    — no network, CPU/memory/time capped
 *   container-network  — egress ONLY via the governed tool gateway
 *   microvm             — hardware-isolated VM, snapshot/restore capable
 *   legacy-ui           — browser surface for API-free legacy automation
 *   heavymcp            — heavy MCP tool execution with snapshots
 *
 * The runtime interface abstracts over the executor backend (local
 * containerd, Modal, AWS Fargate). Enforced invariants regardless of
 * backend:
 *   - Egress allowlist: only the gateway endpoint; DNS allowlist.
 *   - No host mounts; encrypted per-scratch volume.
 *   - CPU / memory / wall-clock / syscall-profile caps.
 *   - Snapshots include FS + memory, keyed by sandbox id + step.
 */

import { createHash } from 'node:crypto'
import type { SandboxProfileId } from '../core/types.js';

export interface SandboxLimits {
  cpuShares: number;
  memoryMb: number;
  wallClockMs: number;
  diskMb: number;
  /** Process cap. */
  maxProcesses: number;
  /** Whether outbound network is permitted (gateway-only when true). */
  network: 'none' | 'gateway-only' | 'full';
  /** Syscall profile name. */
  syscallProfile: 'minimal' | 'standard' | 'browser';
}

export const SANDBOX_LIMITS: Readonly<Record<SandboxProfileId, SandboxLimits>> = {
  none: { cpuShares: 0, memoryMb: 0, wallClockMs: 0, diskMb: 0, maxProcesses: 0, network: 'none', syscallProfile: 'minimal' },
  'container-basic': { cpuShares: 512, memoryMb: 512, wallClockMs: 120_000, diskMb: 256, maxProcesses: 64, network: 'none', syscallProfile: 'minimal' },
  'container-network': { cpuShares: 1024, memoryMb: 1024, wallClockMs: 300_000, diskMb: 512, maxProcesses: 128, network: 'gateway-only', syscallProfile: 'standard' },
  microvm: { cpuShares: 2048, memoryMb: 4096, wallClockMs: 600_000, diskMb: 8192, maxProcesses: 512, network: 'gateway-only', syscallProfile: 'standard' },
  'legacy-ui': { cpuShares: 1024, memoryMb: 2048, wallClockMs: 600_000, diskMb: 1024, maxProcesses: 128, network: 'gateway-only', syscallProfile: 'browser' },
  heavymcp: { cpuShares: 4096, memoryMb: 8192, wallClockMs: 900_000, diskMb: 16_384, maxProcesses: 256, network: 'gateway-only', syscallProfile: 'standard' },
};

/** Cold-start budget targets per profile (SLA numbers for procurement). */
export const COLD_START_TARGETS_MS: Readonly<Record<SandboxProfileId, number>> = {
  none: 0,
  'container-basic': 250,
  'container-network': 400,
  microvm: 900,
  'legacy-ui': 1200,
  heavymcp: 1500,
};

export interface SandboxHandle {
  sandboxId: string;
  profile: SandboxProfileId;
  agentId: string;
  tenantId: string;
  startedAtMs: number;
  limits: SandboxLimits;
  state: 'cold-starting' | 'running' | 'paused' | 'snapshotted' | 'terminated';
}

export interface ExecutionRequest {
  /** Code to run (JS subset in the reference executor). */
  code: string;
  /** Declared exit data the code writes (JSON). */
  expectedOutputKind: 'json' | 'text' | 'none';
  /** Step budget in ms inside the sandbox. */
  stepTimeoutMs: number;
  /** Environment refs (already masked; no secrets cross this line). */
  envRefs: Readonly<Record<string, string>>;
}

export type ExecutionResult =
  | { ok: true; stdout: string; result: unknown; durationMs: number; syscallCount: number }
  | { ok: false; code: 'TIMEOUT' | 'OOM' | 'CPU_QUOTA' | 'ILLEGAL_SYSCALL' | 'EGRESS_BLOCKED' | 'COMPILE_ERROR' | 'RUNTIME_ERROR'; detail: string };

/** Snapshot handle: restore point for rollback + migration. */
export interface SandboxSnapshot {
  snapshotId: string;
  sandboxId: string;
  step: number;
  takenAtMs: number;
  /** Content-addressed digest of FS+memory image. */
  digest: string;
  sizeBytes: number;
}

/** Egress rule evaluated before ANY network call from inside. */
export interface EgressRule {
  allowDomains: readonly string[];
  allowPorts: readonly number[];
  denyPrivateRanges: boolean;
}

export const GATEWAY_ONLY_EGRESS: EgressRule = {
  allowDomains: ['gateway.internal.selfimpulse'],
  allowPorts: [443],
  denyPrivateRanges: true,
};

/** The sandbox runtime contract (bind to containerd / Firecracker / Modal / Fargate). */
export interface SandboxRuntime {
  start(profile: SandboxProfileId, agentId: string, tenantId: string): Promise<SandboxHandle>;
  execute(handle: SandboxHandle, request: ExecutionRequest): Promise<ExecutionResult>;
  snapshot(handle: SandboxHandle, step: number): Promise<SandboxSnapshot>;
  restore(snapshot: SandboxSnapshot): Promise<SandboxHandle>;
  terminate(handle: SandboxHandle): Promise<void>;
}

/**
 * Reference in-process runtime. It enforces the limits that CAN be
 * enforced without a kernel (time, egress rules, syscall-profile
 * approximation via a JS interpreter subset) and is the fallback when no
 * external sandbox backend is configured.
 */
export class ReferenceSandboxRuntime implements SandboxRuntime {
  private readonly handles = new Map<string, SandboxHandle>();
  private readonly snapshots = new Map<string, SandboxSnapshot>();
  private seq = 0;

  async start(profile: SandboxProfileId, agentId: string, tenantId: string): Promise<SandboxHandle> {
    this.seq += 1;
    const handle: SandboxHandle = {
      sandboxId: 'sbx_' + this.seq.toString(36) + '_' + Math.random().toString(36).slice(2, 8),
      profile,
      agentId,
      tenantId,
      startedAtMs: Date.now(),
      limits: SANDBOX_LIMITS[profile],
      state: 'running',
    };
    if (profile === 'none') {
      throw new Error('profile "none" has no execution surface; refusing to start sandbox');
    }
    this.handles.set(handle.sandboxId, handle);
    return handle;
  }

  async execute(handle: SandboxHandle, request: ExecutionRequest): Promise<ExecutionResult> {
    if (handle.profile === 'none') {
      return { ok: false, code: 'ILLEGAL_SYSCALL', detail: 'execution refused: agent has no sandbox profile' };
    }
    if (handle.limits.network === 'none' && /fetch\s*\(|https?:\/\/|require\s*\(\s*['"]http/.test(request.code)) {
      return { ok: false, code: 'EGRESS_BLOCKED', detail: 'network access attempted in a no-network sandbox' };
    }
    const started = Date.now();
    try {
      // Reference interpreter: JSON-shape computation subset. Real
      // backends replace this with a kernel-enforced language runtime.
      const result = interpretSubset(request.code, request.envRefs);
      return {
        ok: true,
        stdout: result.stdout,
        result: result.value,
        durationMs: Date.now() - started,
        syscallCount: result.syscalls,
      };
    } catch (cause) {
      return { ok: false, code: 'RUNTIME_ERROR', detail: (cause as Error).message };
    }
  }

  async snapshot(handle: SandboxHandle, step: number): Promise<SandboxSnapshot> {
    /* The reference runtime keeps the handle's state as its snapshot, so the
       digest and size describe exactly that state: a real SHA-256 over the
       material and its real byte length - never a `sha256:`-prefixed random
       string or a placeholder size. */
    const takenAtMs = Date.now();
    const material = JSON.stringify({
      sandboxId: handle.sandboxId,
      step,
      takenAtMs,
      profile: handle.profile,
      agentId: handle.agentId,
      tenantId: handle.tenantId,
      limits: handle.limits,
    })
    const snapshot: SandboxSnapshot = {
      snapshotId: 'snap_' + handle.sandboxId + '_' + step,
      sandboxId: handle.sandboxId,
      step,
      takenAtMs,
      digest: 'sha256:' + createHash('sha256').update(material, 'utf8').digest('hex'),
      sizeBytes: Buffer.byteLength(material, 'utf8'),
    };
    this.snapshots.set(snapshot.snapshotId, snapshot);
    handle.state = 'snapshotted';
    return snapshot;
  }

  async restore(snapshot: SandboxSnapshot): Promise<SandboxHandle> {
    const original = this.handles.get(snapshot.sandboxId);
    if (!original) throw new Error(`cannot restore: sandbox ${snapshot.sandboxId} gone`);
    const handle: SandboxHandle = { ...original, state: 'running', startedAtMs: Date.now() };
    this.handles.set(handle.sandboxId, handle);
    return handle;
  }

  async terminate(handle: SandboxHandle): Promise<void> {
    handle.state = 'terminated';
    this.handles.delete(handle.sandboxId);
  }

  activeHandles(): readonly SandboxHandle[] {
    return [...this.handles.values()];
  }
}

/**
 * The reference interpreter: evaluates a side-effect-free JS expression
 * subset (arithmetic, JSON, string building) with a real parser and
 * evaluator. Nothing in the input is ever handed to `eval`/`Function`: the
 * only values that can exist are literals (numbers, strings, booleans,
 * null), arrays, objects and the results of the arithmetic/logic operators
 * below, so there is no identifier to resolve and no call to make. That is
 * what keeps the in-process fallback actually safe while real backends
 * (gVisor/Firecracker/Fargate) provide full language runtimes.
 */
function interpretSubset(code: string, envRefs: Readonly<Record<string, string>>): { value: unknown; stdout: string; syscalls: number } {
  const cleaned = code.trim();
  if (cleaned.length > 64 * 1024) throw new Error('code too large');
  const value = new SafeExpressionParser(cleaned).parseProgram();
  let syscalls = 2; // mount scratch, log write
  if (envRefs && Object.keys(envRefs).length > 0) syscalls += 1;
  return { value, stdout: JSON.stringify(value) ?? String(value), syscalls };
}

/** A value the subset interpreter can produce: JSON data only. */
type SubsetValue = null | boolean | number | string | SubsetValue[] | { [key: string]: SubsetValue }

/** Nesting limit for the recursive-descent parser (a hostile input cannot overflow the stack). */
const MAX_EXPRESSION_DEPTH = 64

/**
 * Recursive-descent parser/evaluator for the sandboxed expression subset:
 * literals, arrays/objects, unary +/-, binary + - * / %, parentheses and
 * `;`-separated expressions (the last one is the result). Identifiers are
 * only ever `true`, `false` or `null`; property access and calls do not
 * exist in the grammar, so they cannot be smuggled past it.
 */
class SafeExpressionParser {
  readonly #source: string
  #pos = 0
  #depth = 0

  constructor(source: string) {
    this.#source = source
  }

  parseProgram(): SubsetValue {
    let value: SubsetValue = null
    let sawExpression = false
    for (;;) {
      this.#skipSpace()
      if (this.#pos >= this.#source.length) {
        if (!sawExpression) throw new Error('no expression in sandboxed code')
        return value
      }
      value = this.#parseExpression()
      sawExpression = true
      this.#skipSpace()
      if (this.#pos >= this.#source.length) return value
      const ch = this.#source[this.#pos]
      if (ch !== ';') throw new Error(`unexpected character '${String(ch)}' at offset ${this.#pos} in sandboxed code`)
      this.#pos += 1
    }
  }

  #parseExpression(): SubsetValue {
    this.#depth += 1
    try {
      if (this.#depth > MAX_EXPRESSION_DEPTH) throw new Error('expression nesting is too deep')
      let left = this.#parseMultiplicative()
      for (;;) {
        this.#skipSpace()
        const op = this.#source[this.#pos]
        if (op !== '+' && op !== '-') return left
        this.#pos += 1
        const right = this.#parseMultiplicative()
        left = op === '+' ? this.#add(left, right) : this.#numeric(left, right, (a, b) => a - b)
      }
    } finally {
      this.#depth -= 1
    }
  }

  #parseMultiplicative(): SubsetValue {
    let left = this.#parseUnary()
    for (;;) {
      this.#skipSpace()
      const op = this.#source[this.#pos]
      if (op !== '*' && op !== '/' && op !== '%') return left
      this.#pos += 1
      const right = this.#parseUnary()
      if (op === '*') left = this.#numeric(left, right, (a, b) => a * b)
      else if (op === '/') left = this.#numeric(left, right, (a, b) => {
        if (b === 0) throw new Error('division by zero')
        return a / b
      })
      else left = this.#numeric(left, right, (a, b) => {
        if (b === 0) throw new Error('modulo by zero')
        return a % b
      })
    }
  }

  #parseUnary(): SubsetValue {
    this.#skipSpace()
    const ch = this.#source[this.#pos]
    if (ch === '+' || ch === '-') {
      this.#depth += 1
      try {
        if (this.#depth > MAX_EXPRESSION_DEPTH) throw new Error('expression nesting is too deep')
        this.#pos += 1
        const operand = this.#parseUnary()
        if (typeof operand !== 'number') throw new Error(`unary ${ch} needs a number`)
        return ch === '-' ? -operand : operand
      } finally {
        this.#depth -= 1
      }
    }
    return this.#parsePrimary()
  }

  #parsePrimary(): SubsetValue {
    this.#skipSpace()
    const ch = this.#source[this.#pos]
    if (ch === undefined) throw new Error('unexpected end of expression')
    if (ch === '(') {
      this.#pos += 1
      const value = this.#parseExpression()
      this.#skipSpace()
      if (this.#source[this.#pos] !== ')') throw new Error('missing ) in sandboxed code')
      this.#pos += 1
      return value
    }
    if (ch === '[') return this.#parseArray()
    if (ch === '{') return this.#parseObject()
    if (ch === '"' || ch === "'") return this.#parseString()
    if (ch === '.' || (ch >= '0' && ch <= '9')) return this.#parseNumber()
    if (/[A-Za-z_$]/.test(ch)) return this.#parseKeyword()
    throw new Error(`unexpected character '${ch}' at offset ${this.#pos} in sandboxed code`)
  }

  #parseArray(): SubsetValue[] {
    this.#pos += 1 // [
    const out: SubsetValue[] = []
    this.#skipSpace()
    if (this.#source[this.#pos] === ']') {
      this.#pos += 1
      return out
    }
    for (;;) {
      out.push(this.#parseExpression())
      this.#skipSpace()
      const ch = this.#source[this.#pos]
      if (ch === ',') {
        this.#pos += 1
        continue
      }
      if (ch === ']') {
        this.#pos += 1
        return out
      }
      throw new Error(`expected , or ] at offset ${this.#pos} in sandboxed array`)
    }
  }

  #parseObject(): { [key: string]: SubsetValue } {
    this.#pos += 1 // {
    const out: { [key: string]: SubsetValue } = {}
    this.#skipSpace()
    if (this.#source[this.#pos] === '}') {
      this.#pos += 1
      return out
    }
    for (;;) {
      this.#skipSpace()
      const ch = this.#source[this.#pos]
      let key: string
      if (ch === '"' || ch === "'") {
        key = this.#parseString()
      } else {
        const match = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(this.#source.slice(this.#pos))
        if (!match) throw new Error(`expected an object key at offset ${this.#pos}`)
        key = match[0]
        this.#pos += key.length
      }
      this.#skipSpace()
      if (this.#source[this.#pos] !== ':') throw new Error(`expected : after object key at offset ${this.#pos}`)
      this.#pos += 1
      // defineProperty, not assignment: an own "__proto__" key must stay data
      // instead of reaching the Object.prototype setter.
      Object.defineProperty(out, key, {
        value: this.#parseExpression(),
        enumerable: true,
        configurable: true,
        writable: true
      })
      this.#skipSpace()
      const next = this.#source[this.#pos]
      if (next === ',') {
        this.#pos += 1
        continue
      }
      if (next === '}') {
        this.#pos += 1
        return out
      }
      throw new Error(`expected , or } at offset ${this.#pos} in sandboxed object`)
    }
  }

  #parseString(): string {
    const quote = this.#source[this.#pos]!
    this.#pos += 1
    let out = ''
    for (;;) {
      const ch = this.#source[this.#pos]
      if (ch === undefined) throw new Error('unterminated string in sandboxed code')
      this.#pos += 1
      if (ch === quote) return out
      if (ch !== '\\') {
        out += ch
        continue
      }
      const esc = this.#source[this.#pos]
      if (esc === undefined) throw new Error('unterminated escape in sandboxed code')
      this.#pos += 1
      switch (esc) {
        case 'n': out += '\n'; break
        case 'r': out += '\r'; break
        case 't': out += '\t'; break
        case 'b': out += '\b'; break
        case 'f': out += '\f'; break
        case 'v': out += '\v'; break
        case '0': out += '\0'; break
        case 'u': out += String.fromCharCode(this.#hexEscape(4)); break
        case 'x': out += String.fromCharCode(this.#hexEscape(2)); break
        default: out += esc; break
      }
    }
  }

  #hexEscape(digits: number): number {
    const text = this.#source.slice(this.#pos, this.#pos + digits)
    if (!new RegExp(`^[0-9a-fA-F]{${digits}}$`).test(text)) throw new Error('malformed escape in sandboxed string')
    this.#pos += digits
    return parseInt(text, 16)
  }

  #parseNumber(): number {
    const match = /^(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)/.exec(this.#source.slice(this.#pos))
    if (!match) throw new Error(`malformed number at offset ${this.#pos} in sandboxed code`)
    this.#pos += match[0].length
    const value = Number(match[0])
    if (!Number.isFinite(value)) throw new Error('non-finite number literal in sandboxed code')
    return value
  }

  #parseKeyword(): SubsetValue {
    const match = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(this.#source.slice(this.#pos))
    const word = match![0]
    this.#pos += word.length
    if (word === 'true') return true
    if (word === 'false') return false
    if (word === 'null') return null
    throw new Error(`unknown identifier '${word}' in sandboxed code`)
  }

  /** JS `+`: numeric addition, or string concatenation when either side is a string. */
  #add(left: SubsetValue, right: SubsetValue): SubsetValue {
    if (typeof left === 'number' && typeof right === 'number') {
      const sum = left + right
      if (!Number.isFinite(sum)) throw new Error('non-finite arithmetic result')
      return sum
    }
    if (typeof left === 'string' || typeof right === 'string') return String(left) + String(right)
    throw new Error('+ needs two numbers or a string operand')
  }

  #numeric(left: SubsetValue, right: SubsetValue, op: (a: number, b: number) => number): number {
    if (typeof left !== 'number' || typeof right !== 'number') throw new Error('arithmetic needs numbers')
    const result = op(left, right)
    if (!Number.isFinite(result)) throw new Error('non-finite arithmetic result')
    return result
  }

  #skipSpace(): void {
    while (this.#pos < this.#source.length && /\s/.test(this.#source[this.#pos]!)) this.#pos += 1
  }
}

/** Hostnames that are cloud metadata services regardless of their resolved address. */
const METADATA_HOSTNAMES: ReadonlySet<string> = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal',
]);

/** Parse a dotted-quad IPv4 literal; null when it is not one. */
function parseIpv4Literal(address: string): [number, number, number, number] | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    octets.push(value);
  }
  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

/** Parse an IPv6 literal (including :: compression) into its eight 16-bit words. */
function parseIpv6Literal(address: string): number[] | null {
  let text = address.replace(/^\[|\]$/g, '').toLowerCase();
  // Fold a trailing dotted IPv4 into two hex words: ::ffff:169.254.169.254.
  const dotted = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (dotted !== null) {
    const v4 = parseIpv4Literal(dotted[2]!);
    if (v4 === null) return null;
    text = `${dotted[1]}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  if (!/^[0-9a-f:]+$/.test(text) || text.includes(':::')) return null;
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] === '' ? [] : halves[0]!.split(':');
  const tail = halves.length === 2 ? (halves[1] === '' ? [] : halves[1]!.split(':')) : [];
  if (halves.length === 1 && head.length !== 8) return null;
  if (halves.length === 2 && head.length + tail.length > 8) return null;
  const words: number[] = [];
  for (const word of head) {
    if (word.length === 0 || word.length > 4 || !/^[0-9a-f]+$/.test(word)) return null;
    words.push(parseInt(word, 16));
  }
  if (halves.length === 2) {
    while (words.length + tail.length < 8) words.push(0);
  }
  for (const word of tail) {
    if (word.length === 0 || word.length > 4 || !/^[0-9a-f]+$/.test(word)) return null;
    words.push(parseInt(word, 16));
  }
  return words.length === 8 ? words : null;
}

/** True for anything that is not a globally routable IPv4 unicast address. */
function isNonPublicIpv4(octets: readonly [number, number, number, number]): boolean {
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local, includes cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 192 && b === 0 && c === 2) return true; // documentation
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a === 198 && b === 51 && c === 100) return true; // documentation
  if (a === 203 && b === 0 && c === 113) return true; // documentation
  if (a >= 224) return true; // multicast, reserved, broadcast
  return false;
}

/** True for anything that is not a globally routable IPv6 unicast address. */
function isNonPublicIpv6(words: readonly number[]): boolean {
  const embeddedNonPublic = (high: number, low: number): boolean =>
    isNonPublicIpv4([(high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff]);
  if (words.every((word) => word === 0)) return true; // ::
  if (words.slice(0, 7).every((word) => word === 0) && words[7] === 1) return true; // ::1 loopback
  // IPv4-compatible (::a.b.c.d), IPv4-mapped (::ffff:a.b.c.d) and
  // IPv4-translated (::ffff:0:a.b.c.d) forms classify by the embedded IPv4.
  if (words.slice(0, 5).every((word) => word === 0) && (words[5] === 0 || words[5] === 0xffff)) {
    if (embeddedNonPublic(words[6]!, words[7]!)) return true;
  }
  if (words.slice(0, 4).every((word) => word === 0) && words[4] === 0xffff && words[5] === 0) {
    if (embeddedNonPublic(words[6]!, words[7]!)) return true;
  }
  // NAT64 (64:ff9b::/96) and 6to4 (2002::/16) also embed an IPv4 address.
  if (words[0] === 0x64 && words[1] === 0xff9b && words.slice(2, 6).every((word) => word === 0)) {
    if (embeddedNonPublic(words[6]!, words[7]!)) return true;
  }
  if (words[0] === 0x2002) {
    if (embeddedNonPublic(words[1]!, words[2]!)) return true;
  }
  if ((words[0]! & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((words[0]! & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((words[0]! & 0xffc0) === 0xfec0) return true; // deprecated site-local
  if (words[0] === 0x2001 && words[1] === 0xdb8) return true; // documentation
  if (words[0]! >= 0xff00) return true; // multicast
  return false;
}

/** True when the host is a private/special-purpose literal or a metadata host. */
function isNonPublicHost(host: string): boolean {
  if (METADATA_HOSTNAMES.has(host)) return true;
  const bare = host.replace(/^\[|\]$/g, '');
  const ipv4 = parseIpv4Literal(bare);
  if (ipv4 !== null) return isNonPublicIpv4(ipv4);
  const ipv6 = parseIpv6Literal(bare);
  if (ipv6 !== null) return isNonPublicIpv6(ipv6);
  return false;
}

/** Egress policy evaluation used by network-capable backends. */
export function evaluateEgress(rule: EgressRule, domain: string, port: number): { allowed: boolean; reason?: string } {
  const host = domain.trim().toLowerCase().replace(/\.$/, '');
  if (rule.denyPrivateRanges && isNonPublicHost(host)) {
    return { allowed: false, reason: 'private range denied' };
  }
  const domainOk = rule.allowDomains.some((allowed) => host === allowed || host.endsWith('.' + allowed));
  if (!domainOk) return { allowed: false, reason: `domain ${host} not allowlisted` };
  if (!rule.allowPorts.includes(port)) return { allowed: false, reason: `port ${port} not allowlisted` };
  return { allowed: true };
}

/** Fast-cold-start planner: pre-warm pool sizing by profile. */
export function prewarmPlan(agentsExpected: number, profile: SandboxProfileId): { poolSize: number; rationale: string } {
  const target = COLD_START_TARGETS_MS[profile];
  if (target === 0) return { poolSize: 0, rationale: 'no execution surface; no pool' };
  const poolSize = Math.max(2, Math.ceil(agentsExpected * 0.25));
  return {
    poolSize,
    rationale: `target cold start ${target}ms; pre-warm ${poolSize} of expected ${agentsExpected} concurrent agents`,
  };
}
