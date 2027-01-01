// Pinned items service.

/**
 * The operator's short-list of missions, items and artifacts. Pins are
 * display links keyed by `(kind, targetId)`: duplicates and per-kind caps are
 * rejected honestly. Targets are never checked against engine directories;
 * a pin may legitimately be created before its backend is wired.
 */

import type { AtlasConfig } from './config';
import type { AtlasState } from './state';
import type { Millis } from './types';
import {
  domainError,
  ok,
  PIN_TARGET_KINDS,
  type PinAddInput,
  type PinCounts,
  type PinPatch,
  type PinRecord,
  type PinTargetKind,
  type Result,
} from './types';

/** Type guard for wire-supplied pin kinds. */
export function isPinTargetKind(value: unknown): value is PinTargetKind {
  return typeof value === 'string' && (PIN_TARGET_KINDS as readonly string[]).includes(value);
}

/** Pure pin service over injected state, config, clock and id factory. */
export class PinService {
  private readonly state: AtlasState;
  private readonly config: AtlasConfig;
  private readonly now: () => Millis;
  private readonly newId: (prefix: string) => string;

  constructor(
    state: AtlasState,
    config: AtlasConfig,
    now: () => Millis,
    newId: (prefix: string) => string,
  ) {
    this.state = state;
    this.config = config;
    this.now = now;
    this.newId = newId;
  }

  /** All pins (optionally per kind), display order first. */
  list(kind?: PinTargetKind): readonly PinRecord[] {
    if (kind !== undefined && !isPinTargetKind(kind)) {
      throw new Error(`unknown pin kind: ${String(kind)}`);
    }
    return this.state.listPins(kind);
  }

  /** Per-kind pin counts for header badges. */
  counts(): PinCounts {
    return this.state.pinCounts();
  }

  /** One pin by target pair, or null. */
  byTarget(kind: PinTargetKind, targetId: string): PinRecord | null {
    return this.state.getPinByTarget(kind, targetId);
  }

  /** Add a pin with dedupe, cap and vocabulary checks. */
  add(input: PinAddInput): Result<PinRecord> {
    if (!isPinTargetKind(input.kind)) {
      return {
        ok: false,
        error: domainError('INVALID_INPUT', `pin kind must be one of: ${PIN_TARGET_KINDS.join(', ')}`),
      };
    }
    const targetId = input.targetId.trim();
    if (targetId.length === 0) {
      return { ok: false, error: domainError('INVALID_INPUT', 'pin targetId is required') };
    }
    if (this.state.getPinByTarget(input.kind, targetId) !== null) {
      return { ok: false, error: domainError('CONFLICT', `${input.kind} ${targetId} is already pinned`) };
    }
    if (this.state.countPins(input.kind) >= this.config.pinsMaxPerKind) {
      return {
        ok: false,
        error: domainError('CONFLICT', `pin limit reached for ${input.kind} (${this.config.pinsMaxPerKind})`),
      };
    }
    const pin: PinRecord = {
      id: this.newId('pin'),
      kind: input.kind,
      targetId,
      label: input.label?.trim() || null,
      note: input.note?.trim() || null,
      order: input.order ?? 0,
      createdAt: this.now(),
    };
    if (!this.state.insertPin(pin)) {
      return { ok: false, error: domainError('CONFLICT', 'pin already exists') };
    }
    return ok(pin);
  }

  /** Update label, note or order on one pin. Use null to clear a field. */
  update(id: string, patch: PinPatch): Result<{ readonly message: string }> {
    if (patch.label !== undefined && patch.label !== null && patch.label.trim().length === 0) {
      return { ok: false, error: domainError('INVALID_INPUT', 'pin label cannot be blank (use null to clear)') };
    }
    if (patch.note !== undefined && patch.note !== null && patch.note.trim().length === 0) {
      return { ok: false, error: domainError('INVALID_INPUT', 'pin note cannot be blank (use null to clear)') };
    }
    if (!this.state.updatePin(id, patch)) {
      return { ok: false, error: domainError('NOT_FOUND', `no pin "${id}"`) };
    }
    return ok({ message: 'pin updated' });
  }

  /** Remove one pin by id. */
  remove(id: string): Result<{ readonly message: string }> {
    if (!this.state.removePin(id)) {
      return { ok: false, error: domainError('NOT_FOUND', `no pin "${id}"`) };
    }
    return ok({ message: 'pin removed' });
  }

  /** Remove one pin by its target pair. */
  removeByTarget(kind: PinTargetKind, targetId: string): Result<{ readonly message: string }> {
    if (!isPinTargetKind(kind)) {
      return {
        ok: false,
        error: domainError('INVALID_INPUT', `pin kind must be one of: ${PIN_TARGET_KINDS.join(', ')}`),
      };
    }
    const pin = this.state.getPinByTarget(kind, targetId);
    if (pin === null) {
      return { ok: false, error: domainError('NOT_FOUND', `${kind} ${targetId} is not pinned`) };
    }
    return this.remove(pin.id);
  }
}
