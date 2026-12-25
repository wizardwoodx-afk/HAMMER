// In-memory state container shared by the atlas-owned services.

/**
 * Holds the tables atlas owns itself: timeline rows, checklist steps, custom
 * palette commands and their recency ledger, pins and notes. It is plain
 * deterministic state behind an injected clock and id factory; no storage
 * engine, timers or network access appear here.
 *
 * The container deliberately exposes narrow operations rather than raw maps
 * so the services keep validation and honest failure codes at their boundary.
 */

import type {
  Millis,
  NoteRecord,
  NoteSearchOptions,
  NoteUpsertInput,
  OnboardingStepId,
  OnboardingStepRow,
  PaletteCommand,
  PinCounts,
  PinPatch,
  PinRecord,
  PinTargetKind,
  TimelineEntry,
} from './types';

/** One recorded palette execution. */
interface PaletteUse {
  readonly commandId: string;
  readonly at: Millis;
}

/** Mutable, all-in-memory atlas state. */
export class AtlasState {
  private readonly meta = new Map<string, string>();
  private readonly timelineRows = new Map<string, TimelineEntry>();
  private readonly onboardingSteps = new Map<OnboardingStepId, OnboardingStepRow>();
  private readonly customCommands = new Map<string, PaletteCommand>();
  private readonly paletteUses: PaletteUse[] = [];
  private readonly pins: PinRecord[] = [];
  private readonly notes: NoteRecord[] = [];

  /* ---- meta ------------------------------------------------------- */

  /** Read a meta value, or null when unset. */
  getMeta(key: string): string | null {
    return this.meta.get(key) ?? null;
  }

  /** Write a meta value (empty string clears it for read purposes). */
  setMeta(key: string, value: string): void {
    this.meta.set(key, value);
  }

  /* ---- timeline --------------------------------------------------- */

  /**
   * Insert one timeline row, deduped by envelope id. Returns false on a
   * duplicate so ingest can count genuine additions only.
   */
  insertTimelineEntry(entry: TimelineEntry): boolean {
    if (this.timelineRows.has(entry.id)) return false;
    this.timelineRows.set(entry.id, entry);
    return true;
  }

  /** All timeline rows in ascending sequence order. */
  listTimeline(): readonly TimelineEntry[] {
    return [...this.timelineRows.values()].sort((a, b) => a.seq - b.seq || a.id.localeCompare(b.id));
  }

  /** Drop rows older than the cutoff; returns the removed count. */
  pruneTimelineOlderThan(cutoff: Millis): number {
    let removed = 0;
    for (const [id, entry] of this.timelineRows) {
      if (entry.ts < cutoff) {
        this.timelineRows.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  /** Trim to the newest `maxRows` rows by sequence; returns the removed count. */
  trimTimelineTo(maxRows: number): number {
    const entries = this.listTimeline();
    if (entries.length <= maxRows) return 0;
    for (const entry of entries.slice(0, entries.length - maxRows)) {
      this.timelineRows.delete(entry.id);
    }
    return entries.length - maxRows;
  }

  /* ---- onboarding ------------------------------------------------- */

  /** Read one persisted checklist row. */
  getOnboardingStep(id: OnboardingStepId): OnboardingStepRow | null {
    return this.onboardingSteps.get(id) ?? null;
  }

  /** Persist one checklist row. */
  setOnboardingStep(id: OnboardingStepId, row: OnboardingStepRow): void {
    this.onboardingSteps.set(id, row);
  }

  /* ---- palette ---------------------------------------------------- */

  /** All stored custom commands in insertion order. */
  listCustomCommands(): readonly PaletteCommand[] {
    return [...this.customCommands.values()];
  }

  /** One custom command by id, or null. */
  getCustomCommand(id: string): PaletteCommand | null {
    return this.customCommands.get(id) ?? null;
  }

  /** Insert or replace one custom command. */
  upsertCustomCommand(command: PaletteCommand): void {
    this.customCommands.set(command.id, command);
  }

  /** Remove one custom command; false when it was absent. */
  removeCustomCommand(id: string): boolean {
    return this.customCommands.delete(id);
  }

  /** Number of stored custom commands. */
  customCommandCount(): number {
    return this.customCommands.size;
  }

  /** Record a successful dispatch for recency ordering. */
  recordPaletteUse(commandId: string, at: Millis): void {
    this.paletteUses.push({ commandId, at });
  }

  /** Recent command ids, most recent first, deduped. */
  listRecentPaletteIds(limit: number): readonly string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (let i = this.paletteUses.length - 1; i >= 0 && out.length < limit; i -= 1) {
      const id = this.paletteUses[i]?.commandId;
      if (id !== undefined && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  }

  /* ---- pins ------------------------------------------------------- */

  /** All pins, optionally scoped to one target kind. */
  listPins(kind?: PinTargetKind): readonly PinRecord[] {
    const rows = kind === undefined ? [...this.pins] : this.pins.filter((pin) => pin.kind === kind);
    return [...rows].sort((a, b) => b.order - a.order || a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }

  /** One pin by target pair, or null. */
  getPinByTarget(kind: PinTargetKind, targetId: string): PinRecord | null {
    return this.pins.find((pin) => pin.kind === kind && pin.targetId === targetId) ?? null;
  }

  /** One pin by id, or null. */
  getPin(id: string): PinRecord | null {
    return this.pins.find((pin) => pin.id === id) ?? null;
  }

  /** Number of pins of one kind. */
  countPins(kind: PinTargetKind): number {
    return this.pins.filter((pin) => pin.kind === kind).length;
  }

  /** Per-kind pin counts. */
  pinCounts(): PinCounts {
    return {
      mission: this.countPins('mission'),
      agent: this.countPins('agent'),
      artifact: this.countPins('artifact'),
    };
  }

  /** Insert a pin; false when the id already exists. */
  insertPin(pin: PinRecord): boolean {
    if (this.pins.some((row) => row.id === pin.id)) return false;
    this.pins.push(pin);
    return true;
  }

  /** Apply a partial patch to one pin; false when absent. */
  updatePin(id: string, patch: PinPatch): boolean {
    const index = this.pins.findIndex((pin) => pin.id === id);
    if (index < 0) return false;
    const current = this.pins[index];
    if (current === undefined) return false;
    this.pins[index] = {
      ...current,
      ...(patch.label !== undefined ? { label: patch.label } : {}),
      ...(patch.note !== undefined ? { note: patch.note } : {}),
      ...(patch.order !== undefined ? { order: patch.order } : {}),
    };
    return true;
  }

  /** Remove one pin by id; false when absent. */
  removePin(id: string): boolean {
    const index = this.pins.findIndex((pin) => pin.id === id);
    if (index < 0) return false;
    this.pins.splice(index, 1);
    return true;
  }

  /* ---- notes ------------------------------------------------------ */

  /** One note by id, or null. */
  getNote(id: string): NoteRecord | null {
    return this.notes.find((note) => note.id === id) ?? null;
  }

  /** Total note count. */
  countNotes(): number {
    return this.notes.length;
  }

  /** Insert one note. */
  insertNote(note: NoteRecord): void {
    this.notes.push(note);
  }

  /** Apply a partial note write; false when absent. */
  updateNote(id: string, patch: NoteUpsertInput, at: Millis): boolean {
    const index = this.notes.findIndex((note) => note.id === id);
    if (index < 0) return false;
    const current = this.notes[index];
    if (current === undefined) return false;
    this.notes[index] = {
      ...current,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.body !== undefined ? { body: patch.body } : {}),
      ...(patch.tags !== undefined ? { tags: [...patch.tags] } : {}),
      ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
      updatedAt: at,
    };
    return true;
  }

  /** Remove one note; false when absent. */
  removeNote(id: string): boolean {
    const index = this.notes.findIndex((note) => note.id === id);
    if (index < 0) return false;
    this.notes.splice(index, 1);
    return true;
  }

  /** Remove every note; returns the removed count. */
  clearNotes(): number {
    const count = this.notes.length;
    this.notes.length = 0;
    return count;
  }

  /**
   * Search notes by free text and tag. Pinned notes sort first, then by
   * descending update time; the result is capped by the requested limit.
   */
  searchNotes(options: NoteSearchOptions = {}): readonly NoteRecord[] {
    const query = options.query?.trim().toLowerCase() ?? '';
    const tag = options.tag?.trim();
    const matched = this.notes.filter((note) => {
      if (tag !== undefined && tag.length > 0 && !note.tags.includes(tag)) return false;
      if (query.length === 0) return true;
      return note.title.toLowerCase().includes(query) || note.body.toLowerCase().includes(query);
    });
    matched.sort((a, b) =>
      Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
    );
    if (options.limit === undefined) return matched;
    const limit = Math.max(0, Math.min(Math.floor(options.limit), matched.length));
    return matched.slice(0, limit);
  }
}

/** Construct an empty atlas state container. */
export function createAtlasState(): AtlasState {
  return new AtlasState();
}
