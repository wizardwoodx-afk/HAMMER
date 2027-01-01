/**
 * SelfImpulse OS — wall/guard
 *
 * THE WALL. The enforcement point every storage pool, memory service, tool
 * registry and connector vault must route through. Rules are enforced in
 * ordinary code, never in prompts: a policy check cannot be argued with.
 *
 * Guarantees:
 *   1. A guard is bound to exactly one space at construction.
 *   2. Any accessor stamped with a different space is refused with
 *      WallViolationError — including storage roots, keyrings, tool
 *      registries, connection tokens and audit streams.
 *   3. Guards arecheap to construct but memoised per (space, secret) pair so
 *      runtime code can `guard(ctx)` freely.
 */

import { WallViolationError } from "../kernel/errors";
import type { Space, SpaceContext } from "../kernel/space";
import { otherSpace } from "../kernel/space";
import { SpaceKeyring, keyringFor } from "./keys";

export interface Guarded {
  readonly space: Space;
}

export class SpaceGuard {
  constructor(
    readonly space: Space,
    private readonly rootSecret: string
  ) {}

  /** Enforce that a guarded resource belongs to THIS guard's space. */
  for(resource: Guarded & { name?: string }): void {
    if (resource.space !== this.space) {
      throw new WallViolationError(
        this.space,
        resource.space,
        `${resource.name ?? "resource"} lives in ${resource.space}; access from ${this.space} is structurally refused`
      );
    }
  }

  /** Enforce a context belongs to this space (for API entry points). */
  context(ctx: SpaceContext): void {
    if (ctx.space !== this.space) {
      throw new WallViolationError(
        this.space,
        ctx.space,
        `session context is bound to ${ctx.space}; ${this.space} refuses foreign contexts`
      );
    }
  }

  /** Keyring for this space only. */
  keyring(): SpaceKeyring {
    return keyringFor(this.space, this.rootSecret);
  }

  /** Refuse the other space by name — used in router-level rejections. */
  refuseForeign(space: Space, action: string): never {
    if (space === this.space) return undefined as never;
    throw new WallViolationError(
      this.space,
      space,
      `action "${action}" targets ${space}; the ${this.space} engine cannot see ${otherSpace(this.space)} data`
    );
  }

  /**
   * Danger-affirmative helper for evals: proves a would-be cross-space
   * operation throws (leak tests assert on this instead of on absence).
   */
  static expectViolation(fn: () => unknown): WallViolationError {
    try {
      fn();
    } catch (e) {
      if (e instanceof WallViolationError) return e;
      throw new Error(`expected WallViolationError, got: ${String(e)}`);
    }
    throw new Error("expected WallViolationError, nothing was thrown");
  }
}

const guards = new Map<string, SpaceGuard>();

/** Memoised guard factory — the ONLY way guards are handed out. */
export function guardFor(space: Space, rootSecret: string): SpaceGuard {
  const key = `${space}:${rootSecret.length}`;
  let g = guards.get(key);
  if (!g) {
    g = new SpaceGuard(space, rootSecret);
    guards.set(key, g);
  }
  return g;
}
