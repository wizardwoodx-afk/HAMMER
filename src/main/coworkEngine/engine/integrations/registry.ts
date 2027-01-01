// In-memory connector registry with capability-checked dispatch.
//
// The registry owns no transport: operation handlers are supplied by the
// host and simply receive parameters and return a JSON-safe object. Every
// dispatch passes through the rate limiter, existence check and capability
// check before the handler runs.

import { TokenBucket } from './rateLimit';
import {
  domainError,
  type ConnectorDescriptor,
  type ConnectorOp,
  type JsonObject,
  type Millis,
  type Result,
} from './types';

interface Registered {
  readonly descriptor: ConnectorDescriptor;
  readonly ops: Map<string, ConnectorOp>;
  readonly bucket: TokenBucket;
}

export interface CallOutcome {
  readonly connector: string;
  readonly op: string;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly errorCode?: string;
}

export class ConnectorRegistry {
  private readonly connectors = new Map<string, Registered>();
  private readonly outcomes: CallOutcome[] = [];

  constructor(
    private readonly now: () => Millis = Date.now,
    private readonly maxOutcomes: number = 200,
  ) {}

  /** Register (or replace) a connector descriptor with its operations. */
  register(
    descriptor: ConnectorDescriptor,
    ops: readonly ConnectorOp[],
  ): Result<void> {
    if (descriptor.id.trim().length === 0) {
      return { ok: false, error: domainError('INVALID_INPUT', 'connector id must be non-empty') };
    }
    this.connectors.set(descriptor.id, {
      descriptor,
      ops: new Map(ops.map((op) => [op.name, op])),
      bucket: new TokenBucket(
        descriptor.rateLimit.capacity,
        descriptor.rateLimit.refillPerSec,
        this.now,
      ),
    });
    return { ok: true, value: undefined };
  }

  unregister(id: string): boolean {
    return this.connectors.delete(id);
  }

  ids(): readonly string[] {
    return Object.freeze([...this.connectors.keys()]);
  }

  /** Dispatch one operation by name. */
  async call(id: string, opName: string, params: JsonObject): Promise<Result<JsonObject>> {
    const started = this.now();
    const registered = this.connectors.get(id);
    if (registered === undefined) {
      const error = domainError('NOT_FOUND', `connector '${id}' is not registered`);
      this.record({ connector: id, op: opName, ok: false, durationMs: 0, errorCode: error.code });
      return { ok: false, error };
    }
    if (!registered.bucket.tryTake(1)) {
      const error = domainError(
        'RATE_LIMITED',
        `connector '${id}' is rate limited`,
        { details: { retryInMs: registered.bucket.msUntilNextToken() }, retryable: true },
      );
      this.record({ connector: id, op: opName, ok: false, durationMs: 0, errorCode: error.code });
      return { ok: false, error };
    }
    const op = registered.ops.get(opName);
    if (op === undefined) {
      const error = domainError('NOT_FOUND', `connector '${id}' has no op '${opName}'`);
      this.record({ connector: id, op: opName, ok: false, durationMs: 0, errorCode: error.code });
      return { ok: false, error };
    }
    if (!registered.descriptor.capabilities.includes(op.capability)) {
      const error = domainError(
        'UNAUTHORIZED',
        `op '${opName}' requires capability '${op.capability}' which '${id}' does not advertise`,
      );
      this.record({ connector: id, op: opName, ok: false, durationMs: 0, errorCode: error.code });
      return { ok: false, error };
    }
    try {
      const value = await op.handler(params);
      const durationMs = Math.max(0, this.now() - started);
      this.record({ connector: id, op: opName, ok: true, durationMs });
      return { ok: true, value };
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown);
      const error = domainError('INTERNAL', `op '${opName}' failed: ${message}`);
      this.record({ connector: id, op: opName, ok: false, durationMs: Math.max(0, this.now() - started), errorCode: error.code });
      return { ok: false, error };
    }
  }

  /** Redacted operation history, newest last. */
  outcomesSnapshot(): readonly CallOutcome[] {
    return Object.freeze([...this.outcomes]);
  }

  private record(outcome: CallOutcome): void {
    this.outcomes.push(outcome);
    if (this.outcomes.length > this.maxOutcomes) this.outcomes.shift();
  }
}

/** Build a descriptor with sensible defaults from a minimal input. */
export function descriptorOf(input: {
  readonly id: string;
  readonly label: string;
  readonly capabilities: readonly string[];
  readonly auth?: ConnectorDescriptor['auth'];
  readonly configKeys?: readonly string[];
  readonly secretKeys?: readonly string[];
  readonly capacity?: number;
  readonly refillPerSec?: number;
}): ConnectorDescriptor {
  return {
    id: input.id,
    label: input.label,
    auth: input.auth ?? 'none',
    capabilities: Object.freeze([...input.capabilities]),
    configKeys: Object.freeze([...(input.configKeys ?? [])]),
    secretKeys: Object.freeze([...(input.secretKeys ?? [])]),
    rateLimit: Object.freeze({
      capacity: input.capacity ?? 60,
      refillPerSec: input.refillPerSec ?? 1,
    }),
  };
}
