/**
 * SelfImpulse — the dependency contract of the coworker registry.
 *
 * The registry is written against ports, not implementations: the engine
 * supplies the event store and the atomic state file, nomos supplies the
 * approval queue, and sphragis supplies the key store. This module is the
 * one place those shapes are declared, so the registry imports its contract
 * from the tree it lives in and each host wires its own implementation.
 */

import type { AtomicJsonFile } from '../sovereign-support/atomic-json'
import type { Approval } from '@shared/contracts'

export type { AtomicJsonFile }

/** One journaled event as the registry replays it. */
export interface StoredEvent {
  kind: string
  body: Record<string, unknown>
}

/** Append-only event log the registry journals into and replays from. */
export interface EventStore {
  append(stream: string, kind: string, body: Record<string, unknown>): Promise<unknown>
  read(stream: string): Promise<StoredEvent[]>
}

/** The approval queue the hire flow creates, reads and replays through. */
export interface ApprovalQueue {
  create(input: {
    type: string
    payload: unknown
    requestedBy: string | null
    summary: string
  }): Promise<Approval>
  get(id: string): Promise<Approval | null>
  list(status: string | null): Promise<Approval[]>
  replayPayload<T>(id: string): Promise<T | null>
}

/** The rotating identity-key store a hire mints its seal from. */
export interface KeyStore {
  createNamedKey(label: string): Promise<{ keyId: string; [key: string]: unknown }>
}
