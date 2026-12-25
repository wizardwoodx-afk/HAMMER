// Scratch notes service.

/**
 * Small operator notes with tags and case-insensitive text search. Notes
 * sort pinned-first then by recency. Row count and body size come from
 * configuration and fail with an honest validation result instead of being
 * silently truncated: the operator decides what gets cut.
 */

import type { AtlasConfig } from './config';
import type { AtlasState } from './state';
import type { Millis } from './types';
import {
  domainError,
  ok,
  type NoteRecord,
  type NoteSearchOptions,
  type NoteUpsertInput,
  type Result,
} from './types';

const MAX_TITLE_LENGTH = 200;

/** UTF-8 byte length without external dependencies. */
function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Normalize a tag list: trim, drop empties, dedupe, cap at eight. */
function normalizeTags(tags: readonly string[] | undefined): readonly string[] {
  if (tags === undefined) return [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const tag = raw.trim();
    if (tag.length > 0 && tag.length <= 32) seen.add(tag);
    if (seen.size >= 8) break;
  }
  return [...seen];
}

/** Validate a note title; returns an error message or null. */
function titleIssue(title: string): string | null {
  if (title.length === 0) return 'note title is required';
  if (title.length > MAX_TITLE_LENGTH) return `note title exceeds ${MAX_TITLE_LENGTH} characters`;
  return null;
}

/** Pure notes service over injected state, config, clock and id factory. */
export class NotesService {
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

  /** Search notes by text or tag; pinned first, recency next. */
  search(options: NoteSearchOptions = {}): readonly NoteRecord[] {
    return this.state.searchNotes(options);
  }

  /** One note by id, or null. */
  get(id: string): NoteRecord | null {
    return this.state.getNote(id);
  }

  /** Total note count for the header badge. */
  count(): number {
    return this.state.countNotes();
  }

  /** Create a note. Caps fail honestly instead of truncating. */
  create(input: {
    readonly title: string;
    readonly body?: string;
    readonly tags?: readonly string[];
    readonly pinned?: boolean;
  }): Result<NoteRecord> {
    const title = input.title.trim();
    const issue = titleIssue(title);
    if (issue !== null) return { ok: false, error: domainError('INVALID_INPUT', issue) };
    const body = input.body ?? '';
    if (byteLength(body) > this.config.noteMaxBodyBytes) {
      return {
        ok: false,
        error: domainError('INVALID_INPUT', `note body exceeds ${this.config.noteMaxBodyBytes} bytes`),
      };
    }
    if (this.state.countNotes() >= this.config.notesMaxRows) {
      return { ok: false, error: domainError('CONFLICT', `note limit reached (${this.config.notesMaxRows})`) };
    }
    const at = this.now();
    const note: NoteRecord = {
      id: this.newId('note'),
      title,
      body,
      tags: normalizeTags(input.tags),
      pinned: input.pinned === true,
      createdAt: at,
      updatedAt: at,
    };
    this.state.insertNote(note);
    return ok(note);
  }

  /** Apply a partial note write. */
  update(id: string, input: NoteUpsertInput): Result<NoteRecord> {
    if (this.state.getNote(id) === null) {
      return { ok: false, error: domainError('NOT_FOUND', `no note "${id}"`) };
    }
    if (input.title !== undefined) {
      const issue = titleIssue(input.title.trim());
      if (issue !== null) return { ok: false, error: domainError('INVALID_INPUT', issue) };
    }
    if (input.body !== undefined && byteLength(input.body) > this.config.noteMaxBodyBytes) {
      return {
        ok: false,
        error: domainError('INVALID_INPUT', `note body exceeds ${this.config.noteMaxBodyBytes} bytes`),
      };
    }
    const at = this.now();
    if (!this.state.updateNote(id, input, at)) {
      return { ok: false, error: domainError('NOT_FOUND', `no note "${id}"`) };
    }
    const next = this.state.getNote(id);
    if (next === null) {
      return { ok: false, error: domainError('NOT_FOUND', `no note "${id}"`) };
    }
    return ok(next);
  }

  /** Toggle one note's pin flag. */
  setPinned(id: string, pinned: boolean): Result<NoteRecord> {
    return this.update(id, { pinned });
  }

  /** Remove one note. */
  remove(id: string): Result<{ readonly message: string }> {
    if (!this.state.removeNote(id)) {
      return { ok: false, error: domainError('NOT_FOUND', `no note "${id}"`) };
    }
    return ok({ message: 'note removed' });
  }

  /** Remove every note; returns the removed count in the message. */
  clear(): Result<{ readonly message: string }> {
    const removed = this.state.clearNotes();
    return ok({ message: `${removed} note(s) removed` });
  }
}
