/**
 * SelfImpulse OS — bridge/types
 *
 * The bridge is PLAIN CODE, not an AI. It accepts fixed fields only
 * ({start, end, busy}) or one user-approved item. It accepts no free text
 * for calendar checks. Every use is logged on both sides (content-blind).
 * It is OFF by default; the user enables busy/free sharing per direction.
 */

import type { Space } from "../kernel/space";

export type BridgeDirection = "home_to_desk" | "desk_to_home";

export interface BusyFreeWindow {
  /** ISO instant or ISO date. No titles. No places. No people. */
  start: string;
  end: string;
  busy: boolean;
}

export interface BusyFreePolicy {
  enabled: boolean;
  direction: BridgeDirection | "both";
  /** Grain of what the other side learns: coarse (am/pm) by default. */
  grain: "exact" | "coarse";
  updatedAt: string;
}

export interface BridgeBusyFreeRequest {
  from: Space;
  windowStart: string;
  windowEnd: string;
}

export interface BridgeBusyFreeAnswer {
  windows: readonly BusyFreeWindow[];
  /** Never a reason, never a title, never a person. */
  note: "busy/free metadata only";
}

export interface ItemTransferRequest {
  from: Space;
  /** Exact content the user approved to copy across. Previewed verbatim. */
  contentPreview: string;
  contentType: "reminder" | "date" | "note" | "deadline" | "amount";
  requestedAt: string;
}

export interface ItemTransferRecord {
  id: string;
  request: ItemTransferRequest;
  status: "pending_user" | "completed" | "declined";
  decidedAt: string | null;
  audit: { at: string; step: string }[];
}

/** The whole bridge surface — deliberately tiny. */
export interface Bridge {
  readonly enabled: boolean;

  /** Busy/free policy management (both sides' screens). */
  policy(): BusyFreePolicy;
  setPolicy(patch: Partial<BusyFreePolicy>): BusyFreePolicy;

  /** Busy/free query with fixed fields only. Free-text input is refused. */
  busyFree(request: BridgeBusyFreeRequest): Promise<BridgeBusyFreeAnswer>;

  /** One-off item transfer: preview -> user approval -> copy. */
  requestTransfer(req: ItemTransferRequest): Promise<ItemTransferRecord>;
  decideTransfer(transferId: string, decision: "approve" | "decline"): Promise<ItemTransferRecord>;

  /** Content-blind audit view of everything that ever crossed. */
  auditLog(limit: number): Promise<ItemTransferRecord[]>;
}

/** Shared conflict rendering — the canonical example:
 *  "You're unavailable Friday 2–5 pm." The Desk side never learns why. */
export function renderConflictAnswer(answer: BridgeBusyFreeAnswer): string {
  const busy = answer.windows.filter((w) => w.busy);
  if (busy.length === 0) return "No busy blocks in that window.";
  return busy.map((w) => `Busy ${w.start} → ${w.end}`).join("; ") + " (busy/free metadata only)";
}
