/**
 * Shared building blocks for the personal connector suite: the event fanout
 * (local receive() subscribers + registry ctx.emit sink), the safety-bridge
 * factory (every connector constructs one from config-provided ports), and a
 * real-clock TransportClock adapter. Pure composition of core ports — no
 * platform logic lives here (connectors conventions: events flow through the
 * typed bus; outbound actions gate through the safety policy engine).
 */
import type { ConnectorContext, EventSubscription } from '../core/ports.js';
import type { ConnectorEvent } from '../core/schemas/events.js';
import { ConnectorSafetyBridge } from '../core/safety-bridge/bridge.js';
import type { TransportClock } from '../core/connection/transports.js';
import type { SafetyPorts } from './platform-client.js';
import { extractSafetyPorts } from './platform-client.js';
import type { EventBus } from '../../core/eventbus/bus.js';

type EventHandler = (event: ConnectorEvent) => void | Promise<void>;

/**
 * ConnectorEventFanout — one pipe for every connector event: local
 * `receive()` subscribers first, then the registry's event sink (ctx.emit).
 * Handler errors are swallowed (logged via ctx.emit is NOT an error channel —
 * an exception in one subscriber must not break the others).
 */
export class ConnectorEventFanout {
  private readonly handlers = new Map<string, EventHandler>();
  private seq = 0;

  constructor(private readonly ctx: ConnectorContext) {}

  /** Register a local subscriber. */
  subscribe(handler: EventHandler): EventSubscription {
    const id = `sub-${++this.seq}`;
    this.handlers.set(id, handler);
    return {
      id,
      unsubscribe: () => {
        this.handlers.delete(id);
      },
    };
  }

  /** Fan an event out to local subscribers and the registry sink. */
  emit(event: ConnectorEvent): void {
    this.ctx.emit(event);
    for (const handler of [...this.handlers.values()]) {
      const done = handler(event);
      if (done instanceof Promise) void done.catch(() => undefined);
    }
  }

  /** Count of live local subscribers (diagnostics + tests). */
  subscriberCount(): number {
    return this.handlers.size;
  }
}

/**
 * Build the safety bridge for a personal connector: mode is always
 * 'personal'; ports come from the raw config record under the 'safety' key
 * (runtime-checked by extractSafetyPorts — the registry config is untyped).
 */
export function buildSafetyBridge(platform: string, config: Record<string, unknown>): ConnectorSafetyBridge {
  const ports: SafetyPorts = extractSafetyPorts(config['safety']);
  const bus = ports.bus as EventBus | undefined;
  return new ConnectorSafetyBridge({
    platform,
    mode: 'personal',
    piiScan: ports.piiScan,
    policyGate: ports.policyGate,
    auditSink: ports.auditSink,
    bus,
    now: realClock.now,
  });
}

/** Real-clock TransportClock (tests inject deterministic fakes instead). */
export const realClock: TransportClock = {
  now: () => Date.now(),
  sleep: (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('aborted'));
        return;
      }
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new Error('aborted'));
        },
        { once: true },
      );
    }),
};

/**
 * A clock that can be advanced deterministically: `now()` is a fixed base +
 * manual `advance(ms)`, and `sleep()` resolves on the next macrotask so
 * promise interleaving in transports still observes ordering.
 */
export class ManualClock implements TransportClock {
  private t: number;
  constructor(base: number) {
    this.t = base;
  }
  now(): number {
    return this.t;
  }
  advance(ms: number): void {
    this.t += ms;
  }
  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    this.t += ms;
    if (signal?.aborted) return Promise.reject(new Error('aborted'));
    return new Promise((resolve) => setTimeout(resolve, 0));
  }
}
