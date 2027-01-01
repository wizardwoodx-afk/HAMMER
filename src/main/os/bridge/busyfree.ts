/**
 * SelfImpulse OS — bridge/busyfree
 *
 * The bridge — PLAIN CODE, not an AI. It accepts fixed fields only
 * ({start, end, busy}) or one user-approved item; free text is refused for
 * calendar checks. Every use is logged on BOTH sides, content-blind.
 *
 * Layout of this module:
 *
 *   - Policy: one account-level BusyFreePolicy stored in a dedicated tiny
 *     vault at root `.data/os/bridge` (its own store, OUTSIDE both spaces'
 *     data roots — the bridge is the one sanctioned shared surface).
 *     Default: disabled, grain 'coarse', updatedAt stamped on write.
 *   - busyFree: reads the FROM space's own busy sources — Home derives
 *     from its 'calendar_events' + 'trips' tables, Desk from 'meetings' +
 *     'deadlines' — and answers COARSE windows (half-day blocks, no
 *     titles, no places, no people). The other side learns availability,
 *     never reasons.
 *   - Item transfers: requestTransfer previews the EXACT content verbatim
 *     (product law #2); decideTransfer('approve') writes the item into the
 *     TARGET space's store ONLY, sealed with the TARGET space keyring,
 *     with audit rows on BOTH sides carrying action strings and ids only.
 *
 * ── the bridge pool's space stamp ─────────────────────────────────────
 * `openStore` requires one of the two spaces, so the dedicated bridge
 * vault is opened on the home pool side — but it is NOT home's database:
 * it lives at `.data/os/bridge/home/db.vault` (outside home's data root)
 * and its rows are deliberately NOT space-stamped (the engine's stamp
 * check passes unstamped rows); every row carries `scope: 'bridge'` to
 * self-document that it belongs to the account-level bridge, not to a
 * space. Transfer CONTENT inside those rows is sealed (`contentPreviewEnc`).
 * ───────────────────────────────────────────────────────────────────────
 */

import { z } from "zod";
import { systemClock } from "@/main/os/kernel/clock";
import type { Clock } from "@/main/os/kernel/clock";
import { osConfig } from "@/main/os/kernel/config";
import { OsError } from "@/main/os/kernel/errors";
import { newId } from "@/main/os/kernel/ids";
import { isSpace, otherSpace } from "@/main/os/kernel/space";
import type { Space } from "@/main/os/kernel/space";
import { zIso } from "@/main/os/schemas/zod";
import type { AuditEntry } from "@/main/os/schemas/shared";
import type { TableName } from "@/main/os/schemas/shared";
import { keyringFor } from "@/main/os/wall/keys";
import type { SpaceKeyring } from "@/main/os/wall/keys";
import { openStore } from "@/main/os/storage";
import type { SpaceStore, SpaceTable } from "@/main/os/storage/types";
import type {
  Bridge,
  BridgeBusyFreeAnswer,
  BridgeBusyFreeRequest,
  BusyFreePolicy,
  BusyFreeWindow,
  ItemTransferRecord,
  ItemTransferRequest,
} from "./types";

/* ---------------------------------------------------------------- */
/* Locally-owned rows + the sanctioned table widening                 */
/* ---------------------------------------------------------------- */

/**
 * Table names beyond the shared TABLES union that the bridge owns or
 * reads ('bridge_policy', 'bridge_transfers', 'reminders', 'moments', …)
 * — the engine accepts any string name; this widening cast is the one
 * auditable place (mirroring the tools-side support helpers). Exported
 * for tests.
 */
export function bridgeTable<R extends { id: string }>(store: SpaceStore, name: string): SpaceTable<R> {
  return store.table<R>(name as TableName);
}

/** Policy row in the account-level bridge pool ('bridge_policy' table). */
interface BridgePolicyRow {
  id: "bridge_policy";
  /** Self-documenting marker: this row belongs to the bridge pool. */
  scope: "bridge";
  enabled: boolean;
  direction: BusyFreePolicy["direction"];
  grain: BusyFreePolicy["grain"];
  updatedAt: string;
}

/**
 * Transfer bookkeeping row in the bridge pool ('bridge_transfers' table).
 * The crossing CONTENT is sealed (contentPreviewEnc); status/audit trail
 * are metadata. Records served back to callers open the envelope.
 */
interface TransferRow {
  id: string;
  scope: "bridge";
  fromSpace: Space;
  contentType: ItemTransferRequest["contentType"];
  contentPreviewEnc: string;
  requestedAt: string;
  status: ItemTransferRecord["status"];
  decidedAt: string | null;
  audit: { at: string; step: string }[];
}

/** Local shapes of the busy sources the bridge reads (fields it uses only). */
interface IntervalSource {
  id: string;
  at: string;
  durationMin: number;
}
interface TripSource {
  id: string;
  windowStart: string | null;
  windowEnd: string | null;
}
interface DeadlineSource {
  id: string;
  dueAt: string;
}

/** A busy interval in epoch ms (internal working representation). */
interface Interval {
  startMs: number;
  endMs: number;
}

/** The account-level bridge pool root: outside both spaces' data roots. */
export function bridgePoolRoot(): string {
  const dataRoot = osConfig().dataRoot.replace(/\/$/, "");
  return `${dataRoot}/bridge`;
}

/* ---------------------------------------------------------------- */
/* Options                                                           */
/* ---------------------------------------------------------------- */

/** Options for constructing the bridge (all injectable for tests). */
export interface BridgeOpts {
  /**
   * The dedicated account-level policy/transfers vault. Default: opened
   * via openStore on the home pool side at `.data/os/bridge` (see the
   * file header for why the pool is not a space database).
   */
  policyStore?: SpaceStore;
  /** Per-space store accessor (default: memoised openStore(space)). */
  storeFor?: (space: Space) => Promise<SpaceStore>;
  clock?: Clock;
  /** The single account's user id stamped on audit rows. */
  userId?: string;
  /** Root secret for the bridge pool + both target keyrings. */
  rootSecret?: string;
}

/** Default user id for the single-account local OS (documented placeholder). */
export const BRIDGE_USER_ID = "usr_local";

const DEFAULT_POLICY: BusyFreePolicy = {
  enabled: false,
  direction: "both",
  grain: "coarse",
  updatedAt: "1970-01-01T00:00:00.000Z",
};

/* ---------------------------------------------------------------- */
/* Input schemas (zod — fixed fields only, free text refused)         */
/* ---------------------------------------------------------------- */

const busyFreeRequestSchema = z.object({
  from: z.enum(["home", "desk"]),
  windowStart: zIso,
  windowEnd: zIso,
});

const transferRequestSchema = z.object({
  from: z.enum(["home", "desk"]),
  contentPreview: z.string().min(1).max(4000),
  contentType: z.enum(["reminder", "date", "note", "deadline", "amount"]),
  requestedAt: zIso,
});

const decisionSchema = z.enum(["approve", "decline"]);

const policyPatchSchema = z.object({
  enabled: z.boolean().optional(),
  direction: z.enum(["home_to_desk", "desk_to_home", "both"]).optional(),
  grain: z.enum(["exact", "coarse"]).optional(),
  updatedAt: z.string().optional(),
});

/* ---------------------------------------------------------------- */
/* BridgeImpl                                                        */
/* ---------------------------------------------------------------- */

/**
 * The whole bridge surface (see bridge/types.ts — deliberately tiny).
 * Fixed-field busy/free with coarse grain; verbatim-preview item
 * transfers with target-side-only writes; content-blind audit rows on
 * BOTH spaces for every call. OFF by default.
 */
export class BridgeImpl implements Bridge {
  private readonly clock: Clock;
  private readonly userId: string;
  private readonly rootSecret: string;
  private readonly bridgeRing: SpaceKeyring;
  private policyCache: BusyFreePolicy = { ...DEFAULT_POLICY };
  /**
   * The account-level bridge pool: an already-open store when injected,
   * otherwise opened on the home pool side at `.data/os/bridge` (see the
   * file header). Held as a promise so the SYNC policy surface can queue
   * writes before the default pool finishes opening.
   */
  private readonly policyStoreReady: Promise<SpaceStore>;
  private readonly policyLoad: Promise<void>;
  private readonly stores = new Map<Space, SpaceStore>();
  private readonly injectedStoreFor?: (space: Space) => Promise<SpaceStore>;

  constructor(opts: BridgeOpts = {}) {
    this.clock = opts.clock ?? systemClock;
    this.userId = opts.userId ?? BRIDGE_USER_ID;
    this.rootSecret = opts.rootSecret ?? osConfig().keySecret;
    // The bridge pool is opened on the home pool side (see file header).
    this.bridgeRing = keyringFor("home", this.rootSecret);
    this.injectedStoreFor = opts.storeFor;
    this.policyStoreReady = opts.policyStore
      ? Promise.resolve(opts.policyStore)
      : openStore("home", { root: bridgePoolRoot() });
    this.policyLoad = this.reloadPolicy();
  }

  /** Enabled flag of the cached policy (default: false — OFF). */
  get enabled(): boolean {
    return this.policyCache.enabled;
  }

  /** The busy/free policy (default disabled, grain coarse; see types). */
  policy(): BusyFreePolicy {
    return { ...this.policyCache };
  }

  /**
   * Patch the policy (screens on both sides call this). Merged into the
   * cache synchronously and persisted into the bridge pool; `updatedAt`
   * is always re-stamped from the clock. Note: policy writes are recorded
   * by the row's own updatedAt — the sync surface cannot await audit
   * rows; every async bridge call writes them.
   */
  setPolicy(patch: Partial<BusyFreePolicy>): BusyFreePolicy {
    const parsed = policyPatchSchema.safeParse(patch);
    if (!parsed.success) {
      throw new OsError("bad_request", "busy/free policy patch is malformed");
    }
    const merged: BusyFreePolicy = {
      enabled: parsed.data.enabled ?? this.policyCache.enabled,
      direction: parsed.data.direction ?? this.policyCache.direction,
      grain: parsed.data.grain ?? this.policyCache.grain,
      updatedAt: this.clock.iso(),
    };
    this.policyCache = merged;
    const row: BridgePolicyRow = {
      id: "bridge_policy",
      scope: "bridge",
      enabled: merged.enabled,
      direction: merged.direction,
      grain: merged.grain,
      updatedAt: merged.updatedAt,
    };
    // The cache is updated synchronously; the pool write rides the
    // (already-resolved for injected stores) policyStoreReady promise —
    // the engine commits put synchronously once the handle exists. The
    // surface is sync by contract, so the write is queued, never dropped.
    void this.persistPolicyRow(row);
    return { ...merged };
  }

  /** Persist one policy row into the bridge pool (queued on pool opening). */
  private async persistPolicyRow(row: BridgePolicyRow): Promise<void> {
    const store = await this.policyStoreReady;
    await bridgeTable<BridgePolicyRow>(store, "bridge_policy").put(row);
  }

  /**
   * Busy/free query with FIXED fields only. Free text, non-ISO shapes and
   * inverted windows are refused with bad_request — the bridge accepts no
   * free text for calendar checks, ever. Reads the FROM space's own busy
   * sources (Home: calendar_events + trips; Desk: meetings + deadlines),
   * rounds to coarse half-day blocks (no titles, no places, no people),
   * and logs the call on BOTH sides (content-blind).
   */
  async busyFree(request: BridgeBusyFreeRequest): Promise<BridgeBusyFreeAnswer> {
    const parsed = busyFreeRequestSchema.safeParse(request);
    if (!parsed.success) {
      throw new OsError(
        "bad_request",
        "busy/free accepts fixed ISO fields only — free text is refused"
      );
    }
    const { from, windowStart, windowEnd } = parsed.data;
    const startMs = Date.parse(windowStart);
    const endMs = Date.parse(windowEnd);
    if (!(startMs < endMs)) {
      throw new OsError("bad_request", "busy/free window must have start before end");
    }
    if (!this.policyCache.enabled) {
      throw new OsError("bad_request", "bridge disabled");
    }
    if (!directionAllows(this.policyCache.direction, from)) {
      throw new OsError("bad_request", "busy/free sharing is disabled for that direction");
    }

    const store = await this.storeFor(from);
    const busy = from === "home" ? await homeBusyIntervals(store) : await deskBusyIntervals(store);
    const windows: BusyFreeWindow[] =
      this.policyCache.grain === "coarse"
        ? coarseWindows(busy, startMs, endMs)
        : exactWindows(busy, startMs, endMs);

    await this.auditBoth("bridge.busyfree", `${from}:${windowStart}/${windowEnd}`, "ok");
    return { windows, note: "busy/free metadata only" };
  }

  /**
   * Stage one item transfer: the record carries the EXACT content the
   * user will see (verbatim — product law #2: the user sees exact content
   * before approving) plus a pending_user status and the first audit
   * trail step. Content is sealed in the bridge pool; audit rows land on
   * both sides (action + transfer id only).
   */
  async requestTransfer(req: ItemTransferRequest): Promise<ItemTransferRecord> {
    const parsed = transferRequestSchema.safeParse(req);
    if (!parsed.success) {
      throw new OsError(
        "bad_request",
        "transfer requests take fixed fields only (content preview, type, instant)"
      );
    }
    const record: ItemTransferRecord = {
      id: newId.bridgeAuditId(),
      request: {
        from: parsed.data.from,
        contentPreview: parsed.data.contentPreview,
        contentType: parsed.data.contentType,
        requestedAt: parsed.data.requestedAt,
      },
      status: "pending_user",
      decidedAt: null,
      audit: [{ at: this.clock.iso(), step: "requested" }],
    };
    const row: TransferRow = {
      id: record.id,
      scope: "bridge",
      fromSpace: parsed.data.from,
      contentType: parsed.data.contentType,
      contentPreviewEnc: this.bridgeRing.seal(parsed.data.contentPreview),
      requestedAt: parsed.data.requestedAt,
      status: "pending_user",
      decidedAt: null,
      audit: record.audit,
    };
    await (await this.transferTable()).put(row);
    await this.auditBoth("bridge.requested", record.id, "ok");
    return record;
  }

  /**
   * The user's decision on one staged transfer. 'approve' writes the item
   * into the TARGET space's store ONLY (Reminder / Deadline / note
   * Moment, sealed with the TARGET space keyring) and completes the
   * record; 'decline' writes nothing anywhere and marks the record
   * declined. Both decisions stamp audit rows on BOTH sides — action
   * 'bridge.transfer', objectRef = transfer id, result ok/refused.
   */
  async decideTransfer(transferId: string, decision: "approve" | "decline"): Promise<ItemTransferRecord> {
    const parsedDecision = decisionSchema.safeParse(decision);
    if (!parsedDecision.success) {
      throw new OsError("bad_request", "decision must be 'approve' or 'decline'");
    }
    const table = await this.transferTable();
    const row = await table.get(transferId);
    if (row === null) {
      throw new OsError("not_found", `no such transfer '${transferId}'`);
    }
    if (row.status !== "pending_user") {
      throw new OsError("conflict", "transfer already decided");
    }
    const now = this.clock.iso();
    const audit = [...row.audit];

    if (decision === "approve") {
      const target = otherSpace(row.fromSpace);
      const targetStore = await this.storeFor(target);
      const targetRing = keyringFor(target, this.rootSecret);
      await writeTargetItem(
        targetStore,
        targetRing,
        {
          userId: this.userId,
          contentType: row.contentType,
          contentPreview: this.bridgeRing.open(row.contentPreviewEnc),
          requestedAt: row.requestedAt,
          createdAt: now,
        }
      );
      audit.push({ at: now, step: "approved" }, { at: now, step: "written" });
      const updated: TransferRow = { ...row, status: "completed", decidedAt: now, audit };
      await table.put(updated);
      await this.auditBoth("bridge.transfer", row.id, "ok");
      return this.toRecord(updated);
    }

    audit.push({ at: now, step: "declined" });
    const updated: TransferRow = { ...row, status: "declined", decidedAt: now, audit };
    await table.put(updated);
    await this.auditBoth("bridge.transfer", row.id, "refused");
    return this.toRecord(updated);
  }

  /**
   * Content-blind audit view of everything that ever crossed: records in
   * reverse requested order, limit applied. The transfer CONTENT was
   * sealed at rest in the pool (contentPreviewEnc); the served record
   * re-opens it because this view is for the USER's own eyes (they
   * already approved seeing exactly this content).
   */
  async auditLog(limit: number): Promise<ItemTransferRecord[]> {
    const table = await this.transferTable();
    const rows = await table.find({
      orderBy: { field: "requestedAt", order: "desc" },
      limit: Math.max(0, Math.floor(limit)),
    });
    return rows.map((row) => this.toRecord(row));
  }

  /** Resolves when the constructor's initial policy load finished. */
  async ready(): Promise<void> {
    await this.policyLoad;
  }

  /** Reload the policy from the bridge pool (default when absent). */
  private async reloadPolicy(): Promise<void> {
    try {
      const store = await this.policyStoreReady;
      const row = await bridgeTable<BridgePolicyRow>(store, "bridge_policy").get("bridge_policy");
      if (row !== null) {
        this.policyCache = {
          enabled: row.enabled,
          direction: row.direction,
          grain: row.grain,
          updatedAt: row.updatedAt,
        };
      }
    } catch {
      this.policyCache = { ...DEFAULT_POLICY };
    }
  }

  /** The memoised per-space store accessor (injected or openStore). */
  private async storeFor(space: Space): Promise<SpaceStore> {
    if (!isSpace(space)) {
      throw new OsError("bad_request", "bridge store access needs a valid space");
    }
    const existing = this.stores.get(space);
    if (existing !== undefined) return existing;
    if (this.injectedStoreFor) {
      const injected = await this.injectedStoreFor(space);
      this.stores.set(space, injected);
      return injected;
    }
    const opened = await openStore(space);
    this.stores.set(space, opened);
    return opened;
  }

  /** The bridge pool's transfers table. */
  private async transferTable() {
    const store = await this.policyStoreReady;
    return bridgeTable<TransferRow>(store, "bridge_transfers");
  }

  /** Write one content-blind audit row into BOTH spaces' 'audit' tables. */
  private async auditBoth(
    action: string,
    objectRef: string,
    result: "ok" | "refused" | "error"
  ): Promise<void> {
    for (const space of ["home", "desk"] as const) {
      const store = await this.storeFor(space);
      const entry: AuditEntry = {
        id: newId.auditId(),
        userId: this.userId,
        space,
        actor: "bridge",
        action,
        objectRef,
        result,
        createdAt: this.clock.iso(),
      };
      await store.table<AuditEntry>("audit").put(entry);
    }
  }

  /** Open the sealed preview back into a servable record. */
  private toRecord(row: TransferRow): ItemTransferRecord {
    return {
      id: row.id,
      request: {
        from: row.fromSpace,
        contentPreview: this.bridgeRing.open(row.contentPreviewEnc),
        contentType: row.contentType,
        requestedAt: row.requestedAt,
      },
      status: row.status,
      decidedAt: row.decidedAt,
      audit: row.audit,
    };
  }
}

/* ---------------------------------------------------------------- */
/* Busy sources (FROM space's own tables — fields used only)         */
/* ---------------------------------------------------------------- */

/** Home busy intervals: calendar_events (at + durationMin) + trip windows. */
async function homeBusyIntervals(store: SpaceStore): Promise<Interval[]> {
  const events = await bridgeTable<IntervalSource>(store, "calendar_events").all();
  const trips = await bridgeTable<TripSource>(store, "trips").all();
  const out: Interval[] = [];
  for (const event of events) {
    const at = Date.parse(event.at);
    if (Number.isFinite(at) && event.durationMin > 0) {
      out.push({ startMs: at, endMs: at + event.durationMin * 60_000 });
    }
  }
  for (const trip of trips) {
    if (trip.windowStart === null || trip.windowEnd === null) continue;
    const startMs = Date.parse(trip.windowStart);
    const endMs = Date.parse(trip.windowEnd);
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && startMs < endMs) {
      out.push({ startMs, endMs });
    }
  }
  return out;
}

/** Desk busy intervals: meetings (at + durationMin) + deadline due instants. */
async function deskBusyIntervals(store: SpaceStore): Promise<Interval[]> {
  const meetings = await bridgeTable<IntervalSource>(store, "meetings").all();
  const deadlines = await bridgeTable<DeadlineSource>(store, "deadlines").all();
  const out: Interval[] = [];
  for (const meeting of meetings) {
    const at = Date.parse(meeting.at);
    if (Number.isFinite(at) && meeting.durationMin > 0) {
      out.push({ startMs: at, endMs: at + meeting.durationMin * 60_000 });
    }
  }
  for (const deadline of deadlines) {
    const due = Date.parse(deadline.dueAt);
    if (Number.isFinite(due)) {
      out.push({ startMs: due, endMs: due + 30 * 60_000 });
    }
  }
  return out;
}

/* ---------------------------------------------------------------- */
/* Coarse half-day rounding                                          */
/* ---------------------------------------------------------------- */

const HALF_DAY_MS = 12 * 3_600_000;

/** Floor an instant to its half-day block start (UTC 00:00 or 12:00). */
function floorHalfDay(ms: number): number {
  const d = new Date(ms);
  d.setUTCHours(d.getUTCHours() < 12 ? 0 : 12, 0, 0, 0);
  return d.getTime();
}

/** Ceil an instant to its half-day block end (UTC 12:00 or next 00:00). */
function ceilHalfDay(ms: number): number {
  const d = new Date(ms);
  if (d.getUTCHours() < 12) {
    d.setUTCHours(12, 0, 0, 0);
    return d.getTime();
  }
  if (d.getUTCHours() === 12 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0) {
    return ms;
  }
  d.setUTCHours(24, 0, 0, 0);
  return d.getTime();
}

/** Merge overlapping (not adjacent) intervals; sorted output. */
function mergeIntervals(intervals: Interval[]): Interval[] {
  const sorted = [...intervals].sort((a, b) => a.startMs - b.startMs);
  const out: Interval[] = [];
  for (const current of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && current.startMs <= last.endMs) {
      last.endMs = Math.max(last.endMs, current.endMs);
    } else {
      out.push({ ...current });
    }
  }
  return out;
}

/**
 * Coarse windows: every busy interval is EXPANDED to the half-day blocks
 * it touches, clipped to the queried window, merged, and emitted as
 * {start, end, busy:true} — ISO instants and one boolean, nothing else.
 */
function coarseWindows(
  busy: Interval[],
  windowStartMs: number,
  windowEndMs: number
): BusyFreeWindow[] {
  const blocks: Interval[] = [];
  for (const interval of busy) {
    if (interval.endMs <= windowStartMs || interval.startMs >= windowEndMs) continue;
    const startMs = Math.max(floorHalfDay(interval.startMs), windowStartMs);
    const endMs = Math.min(ceilHalfDay(interval.endMs), windowEndMs);
    if (startMs < endMs) blocks.push({ startMs, endMs });
  }
  return mergeIntervals(blocks).map((block) => ({
    start: new Date(block.startMs).toISOString(),
    end: new Date(block.endMs).toISOString(),
    busy: true,
  }));
}

/** Exact grain: raw intervals clipped to the window (policy 'exact' only). */
function exactWindows(
  busy: Interval[],
  windowStartMs: number,
  windowEndMs: number
): BusyFreeWindow[] {
  const clipped: Interval[] = [];
  for (const interval of busy) {
    const startMs = Math.max(interval.startMs, windowStartMs);
    const endMs = Math.min(interval.endMs, windowEndMs);
    if (startMs < endMs) clipped.push({ startMs, endMs });
  }
  return mergeIntervals(clipped).map((block) => ({
    start: new Date(block.startMs).toISOString(),
    end: new Date(block.endMs).toISOString(),
    busy: true,
  }));
}

/** Does the policy's direction allow THIS from-space to export? */
function directionAllows(direction: BusyFreePolicy["direction"], from: Space): boolean {
  if (direction === "both") return true;
  if (direction === "home_to_desk") return from === "home";
  return from === "desk";
}

/* ---------------------------------------------------------------- */
/* Target-side item write (TARGET space only, TARGET keyring)        */
/* ---------------------------------------------------------------- */

/**
 * Reminder row shape the bridge writes into the TARGET space's reminders
 * table — the Home `Reminder` convention (labelEnc sealed, labelBlind
 * content-blind), space-stamped with the TARGET space per side.
 */
interface TargetReminderRow {
  id: string;
  userId: string;
  space: Space;
  labelBlind: string;
  labelEnc: string;
  dueAt: string;
  recurrence: string | null;
  quietHoursRespect: boolean;
  doneAt: string | null;
  createdAt: string;
}

/** Deadline row shape (Desk target, 'date'/'deadline' items). */
interface TargetDeadlineRow {
  id: string;
  userId: string;
  space: "desk";
  projectId: string | null;
  label: string;
  dueAt: string;
  severity: "info" | "warn" | "critical";
  dependsOn: string[];
  createdAt: string;
}

/** Moment row shape (sealed note captures, both sides). */
interface TargetMomentRow {
  id: string;
  userId: string;
  space: Space;
  at: string;
  kind: "vent" | "reflection" | "off_record" | "milestone";
  textEnc: string;
  offRecord: boolean;
  createdAt: string;
}

/** Inputs for one approved item crossing. */
interface TargetItemInput {
  userId: string;
  contentType: ItemTransferRequest["contentType"];
  contentPreview: string;
  requestedAt: string;
  createdAt: string;
}

/**
 * Write one approved item into the TARGET space's store — the only write
 * the bridge ever performs on a space's database. Mapping:
 *   'reminder'            → the target's reminders table (Reminder shape,
 *                           labelEnc sealed with the TARGET keyring,
 *                           labelBlind stays content-blind '1 private item')
 *   'date' | 'deadline'   → Desk target: deadlines table (Deadline shape,
 *                           severity 'info'); Home target: reminders row
 *   'note' | 'amount'     → the target's moments table (sealed note
 *                           capture; the bridge NEVER parses amounts out
 *                           of free text — structured bills/invoices are
 *                           the in-space tools' job)
 * Due dates: the bridge is plain code and parses NO text, so 'date' and
 * 'deadline' items land due at the crossing instant (requestedAt) and the
 * user reschedules in the target space if needed.
 */
async function writeTargetItem(
  store: SpaceStore,
  ring: SpaceKeyring,
  input: TargetItemInput
): Promise<void> {
  const target = store.space;

  const reminder = (): TargetReminderRow => ({
    id: newId.reminderId(),
    userId: input.userId,
    space: target,
    labelBlind: "1 private item",
    labelEnc: ring.seal(input.contentPreview),
    dueAt: input.requestedAt,
    recurrence: null,
    quietHoursRespect: true,
    doneAt: null,
    createdAt: input.createdAt,
  });

  if (input.contentType === "reminder") {
    await bridgeTable<TargetReminderRow>(store, "reminders").put(reminder());
    return;
  }

  if (input.contentType === "date" || input.contentType === "deadline") {
    if (target === "desk") {
      const deadline: TargetDeadlineRow = {
        id: newId.deadlineId(),
        userId: input.userId,
        space: "desk",
        projectId: null,
        label: input.contentPreview,
        dueAt: input.requestedAt,
        severity: "info",
        dependsOn: [],
        createdAt: input.createdAt,
      };
      await bridgeTable<TargetDeadlineRow>(store, "deadlines").put(deadline);
      return;
    }
    await bridgeTable<TargetReminderRow>(store, "reminders").put(reminder());
    return;
  }

  // 'note' and 'amount' cross as sealed note captures (moments table).
  const moment: TargetMomentRow = {
    id: newId.momentId(),
    userId: input.userId,
    space: target,
    at: input.requestedAt,
    kind: "reflection",
    textEnc: ring.seal(input.contentPreview),
    offRecord: false,
    createdAt: input.createdAt,
  };
  await bridgeTable<TargetMomentRow>(store, "moments").put(moment);
}
