/**
 * SelfImpulse OS — kernel/bus
 *
 * In-space event bus. Events NEVER cross the wall: a bus is constructed per
 * space and used only by that space's runtime. Used for: task progress
 * streaming, approval lifecycle, memory-write notifications, schedule ticks.
 */

import { OsError } from "./errors";
import type { Space } from "./space";

export type OsEventName =
  | "message.appended"
  | "task.started"
  | "task.progress"
  | "task.awaiting_approval"
  | "task.completed"
  | "task.failed"
  | "task.stopped"
  | "approval.created"
  | "approval.decided"
  | "memory.proposed"
  | "memory.written"
  | "memory.deleted"
  | "tool.executed"
  | "tool.refused"
  | "connector.connected"
  | "connector.disconnected"
  | "schedule.fired"
  | "notification.raised"
  | "bridge.requested"
  | "bridge.completed"
  | "wrong_space.suspected";

export interface OsEvent<P = unknown> {
  readonly name: OsEventName;
  readonly space: Space;
  readonly at: string; // ISO
  readonly payload: P;
}

export type EventHandler<P> = (event: OsEvent<P>) => void | Promise<void>;

/** Wildcard handler sees every event on this space's bus only. */
export type AnyHandler = (event: OsEvent<unknown>) => void | Promise<void>;

const MAX_HANDLERS = 256;

export class SpaceEventBus {
  private readonly handlers = new Map<OsEventName, Set<EventHandler<never>>>();
  private readonly anyHandlers = new Set<AnyHandler>();
  private readonly emitted: OsEvent<unknown>[] = [];
  private readonly seenEventNames: Set<OsEventName> = new Set();

  constructor(readonly space: Space) {}

  on<P>(name: OsEventName, handler: EventHandler<P>): () => void {
    let set = this.handlers.get(name);
    if (!set) {
      set = new Set();
      this.handlers.set(name, set);
    }
    if (set.size + this.anyHandlers.size >= MAX_HANDLERS) {
      throw new OsError("internal", `event bus for ${this.space} at handler cap`);
    }
    set.add(handler as EventHandler<never>);
    return () => set!.delete(handler as EventHandler<never>);
  }

  onAny(handler: AnyHandler): () => void {
    this.anyHandlers.add(handler);
    return () => this.anyHandlers.delete(handler);
  }

  emit<P>(name: OsEventName, payload: P, at: string): void {
    const event: OsEvent<P> = { name, space: this.space, at, payload };
    if (!this.seenEventNames.has(name)) this.seenEventNames.add(name);
    this.emitted.push(event as OsEvent<unknown>);
    if (this.emitted.length > 512) this.emitted.splice(0, this.emitted.length - 512);
    for (const h of this.handlers.get(name) ?? []) {
      void (h as EventHandler<P>)(event);
    }
    for (const h of this.anyHandlers) void h(event as OsEvent<unknown>);
  }

  /** Test / diagnostics view of the last events on this bus. */
  recent(limit = 32): readonly OsEvent<unknown>[] {
    return this.emitted.slice(-limit);
  }

  eventNames(): readonly OsEventName[] {
    return [...this.seenEventNames];
  }
}

/** Per-space bus registry (created once per runtime boot). */
const buses = new Map<Space, SpaceEventBus>();

export function busFor(space: Space): SpaceEventBus {
  let bus = buses.get(space);
  if (!bus) {
    bus = new SpaceEventBus(space);
    buses.set(space, bus);
  }
  return bus;
}
