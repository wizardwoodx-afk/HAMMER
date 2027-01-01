// Command palette registry and fuzzy ranking.

/**
 * The read model behind the command surface: built-ins merged with stored
 * custom templates, fuzzy subsequence ranking, group/risk filters and a
 * recency strip for empty queries. Custom commands are inert templates until
 * their `kind` names a supported namespace action; the vocabulary stays
 * closed and execution stays auditable.
 */

import type { AtlasConfig } from './config';
import type { AtlasState } from './state';
import type { Millis } from './types';
import {
  domainError,
  ok,
  type JsonObject,
  type PaletteCommand,
  type PaletteCommandKind,
  type PaletteExecutionResult,
  type PaletteRisk,
  type PaletteSearchOptions,
  type PaletteSearchResult,
  type Result,
} from './types';
import { BUILT_IN_COMMANDS, KNOWN_COMMAND_KINDS, WRITE_COMMAND_KINDS } from './actions';

/** A fuzzy match: score plus the matched glyph indices for highlighting. */
export interface FuzzyMatch {
  readonly score: number;
  readonly indices: readonly number[];
}

/**
 * Subsequence match with adjacency, word-start and compactness scoring.
 * Consecutive matches beat scattered ones, word starts beat mid-word, and
 * early matches beat late ones. Returns null when the query is not a
 * subsequence of the text.
 */
export function fuzzyScore(query: string, text: string): FuzzyMatch | null {
  if (query.length === 0) return { score: 0, indices: [] };
  if (query.length > text.length) return null;
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  const indices: number[] = [];
  let score = 0;
  let cursor = 0;
  let previous = -2;
  for (let qi = 0; qi < q.length; qi += 1) {
    const ch = q[qi];
    let found = -1;
    for (let ti = cursor; ti < t.length; ti += 1) {
      if (t[ti] === ch) {
        found = ti;
        break;
      }
    }
    if (found < 0) return null;
    indices.push(found);
    score += found === previous + 1 ? 6 : 1;
    if (found === 0 || t[found - 1] === ' ') score += 3;
    previous = found;
    cursor = found + 1;
  }
  score -= Math.floor((indices[0] ?? 0) / 6);
  return { score, indices };
}

/** Search haystack for one command: label, group and keywords joined. */
function commandHaystack(command: PaletteCommand): string {
  return [command.label, command.group, ...command.keywords].join(' ');
}

/** Input accepted when defining or retitling a custom command. */
export interface CustomCommandInput {
  readonly id?: string;
  readonly label: string;
  readonly group?: string;
  readonly kind: string;
  readonly args?: JsonObject;
  readonly keywords?: readonly string[];
  readonly shortcut?: string | null;
  readonly risk?: PaletteRisk;
}

/**
 * Registry and search engine for the command surface. All reads are pure
 * projections of the in-memory state; writes return honest Result failures.
 */
export class PaletteRegistry {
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

  /** All commands: stored customs shadow built-ins that share an id. */
  commands(): readonly PaletteCommand[] {
    const byId = new Map<string, PaletteCommand>();
    for (const built of BUILT_IN_COMMANDS) {
      byId.set(built.id, {
        id: built.id,
        label: built.label,
        group: built.group,
        kind: built.kind as PaletteCommandKind,
        args: built.args,
        keywords: built.keywords,
        shortcut: built.shortcut,
        risk: built.risk,
        custom: false,
        createdAt: 0,
      });
    }
    for (const custom of this.state.listCustomCommands()) byId.set(custom.id, custom);
    return [...byId.values()];
  }

  /** One command by id, or null. */
  command(id: string): PaletteCommand | null {
    const stored = this.state.getCustomCommand(id);
    if (stored !== null) return stored;
    const built = BUILT_IN_COMMANDS.find((candidate) => candidate.id === id);
    if (built === undefined) return null;
    return {
      id: built.id,
      label: built.label,
      group: built.group,
      kind: built.kind as PaletteCommandKind,
      args: built.args,
      keywords: built.keywords,
      shortcut: built.shortcut,
      risk: built.risk,
      custom: false,
      createdAt: 0,
    };
  }

  /** Distinct group names in registry order. */
  groups(): readonly string[] {
    const seen = new Set<string>();
    for (const command of this.commands()) seen.add(command.group);
    return [...seen];
  }

  /**
   * Fuzzy search. Empty queries return the recent-first strip filled out in
   * registry order; non-empty queries score label and haystack (keywords and
   * group at half weight) and sort by score then label for stable ties.
   */
  search(options: PaletteSearchOptions): readonly PaletteSearchResult[] {
    const limit = Math.min(Math.max(Math.floor(options.limit ?? this.config.paletteMaxResults), 1), 100);
    const pool = this.commands().filter((command) => {
      if (options.risk !== undefined && command.risk !== options.risk) return false;
      if (options.group !== undefined && command.group !== options.group) return false;
      return true;
    });

    const query = options.query.trim();
    if (query.length === 0) {
      const results: PaletteSearchResult[] = [];
      const seen = new Set<string>();
      for (const recentId of this.state.listRecentPaletteIds(this.config.paletteRecentCap)) {
        const command = pool.find((candidate) => candidate.id === recentId);
        if (command !== undefined && !seen.has(command.id)) {
          seen.add(command.id);
          results.push({ command, score: 1000 });
        }
      }
      for (const command of pool) {
        if (results.length >= limit) break;
        if (!seen.has(command.id)) results.push({ command, score: 0 });
      }
      return results.slice(0, limit);
    }

    const scored: PaletteSearchResult[] = [];
    for (const command of pool) {
      const labelMatch = fuzzyScore(query, command.label);
      const haystackMatch = fuzzyScore(query, commandHaystack(command));
      const half = haystackMatch === null ? null : Math.floor(haystackMatch.score / 2);
      let best: number | null = null;
      if (labelMatch !== null) best = labelMatch.score;
      if (half !== null) best = best === null ? half : Math.max(best, half);
      if (best !== null) scored.push({ command, score: best });
    }
    scored.sort((a, b) => b.score - a.score || a.command.label.localeCompare(b.command.label));
    return scored.slice(0, limit);
  }

  /** Define or retitle one custom command under a closed kind vocabulary. */
  defineCustomCommand(input: CustomCommandInput): Result<PaletteCommand> {
    const label = input.label.trim();
    if (label.length === 0) {
      return { ok: false, error: domainError('INVALID_INPUT', 'custom command label is required') };
    }
    if (!KNOWN_COMMAND_KINDS.includes(input.kind)) {
      return {
        ok: false,
        error: domainError('INVALID_INPUT', `custom command kind "${input.kind}" is not a supported namespace action`),
      };
    }
    if (input.id === undefined && this.state.customCommandCount() >= this.config.paletteMaxCustomCommands) {
      return {
        ok: false,
        error: domainError('CONFLICT', `custom command limit reached (${this.config.paletteMaxCustomCommands})`),
      };
    }
    const command: PaletteCommand = {
      id: input.id ?? this.newId('palette'),
      label,
      group: input.group?.trim() || 'Custom',
      kind: input.kind as PaletteCommandKind,
      args: input.args ?? {},
      keywords: input.keywords ?? [],
      shortcut: input.shortcut ?? null,
      risk: input.risk ?? (WRITE_COMMAND_KINDS.includes(input.kind) ? 'write' : 'read'),
      custom: true,
      createdAt: this.now(),
    };
    this.state.upsertCustomCommand(command);
    return ok(command);
  }

  /** Remove one custom command; false for absent ids and built-ins. */
  removeCustomCommand(id: string): boolean {
    if (BUILT_IN_COMMANDS.some((built) => built.id === id)) return false;
    return this.state.removeCustomCommand(id);
  }

  /**
   * Execute one command through an injected router, then record the use.
   * Only dispatched commands enter the recency strip; validation failures
   * (not_found, rejected kinds) stay out.
   */
  execute(
    commandId: string,
    argsOverride: JsonObject | undefined,
    router: (command: PaletteCommand, args: JsonObject) => PaletteExecutionResult,
  ): PaletteExecutionResult {
    const command = this.command(commandId);
    if (command === null) {
      return { commandId, ok: false, code: 'not_found', message: `no command "${commandId}"` };
    }
    const result = router(command, argsOverride ?? command.args);
    if (result.ok || result.code === undefined) {
      this.state.recordPaletteUse(commandId, this.now());
    }
    return result;
  }
}
