/**
 * PROPRIETARY - SelfImpulse RSIRALS
 * Evolution Stage persistence — one JSON file under the same data root as the
 * other cognitive stores (attendant.json lives there), written with the app's
 * existing atomic-write helper and per-file write chain.
 *
 * Store discipline copied from the cognitive stores this sits next to: a
 * damaged file is refused, never silently replaced ("Repair or remove it" —
 * attendant), and every value that arrives from disk is re-validated and
 * re-bounded before any of it can drive a parameter.
 */

import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWriteJson, dataFallbackDir } from '../../../util';
import { getPaths } from '../../../paths';
import type { RsiralsLearnedPanel } from '@shared/rsirals';
import { EVOLUTION_LIMITS } from './types';
import { DEFAULT_TUNING, sanitizeTuning } from './strategyUpdater';
import type { Episode, EvolutionRecord, GuardLog, LearnedLesson, TuningChange } from './types';

export const EVOLUTION_FILE_NAME = 'rsirals-evolution.json';

/** Test seam: an explicit path beats the profile root. Never used by product code. */
let fileOverride: string | null = null;
export function setEvolutionFileForTests(path: string | null): void {
  fileOverride = path;
}

export function evolutionFile(): string {
  if (fileOverride) return fileOverride;
  try {
    return join(getPaths().root, EVOLUTION_FILE_NAME);
  } catch {
    // getPaths() can throw before Electron reports a usable userData directory.
    return join(dataFallbackDir(), EVOLUTION_FILE_NAME);
  }
}

export function emptyEvolutionRecord(now: number): EvolutionRecord {
  return {
    version: 1,
    episodes: [],
    lessons: [],
    tuning: { ...DEFAULT_TUNING },
    tuningHistory: [],
    changes: [],
    guard: { baselinePassRate: null, events: [] },
    updatedAt: now
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validEpisode(value: unknown): value is Episode {
  const e = value as Episode;
  return (
    isRecord(value) &&
    typeof e.id === 'string' && typeof e.episodeId === 'string' &&
    typeof e.kind === 'string' && typeof e.groundTruth === 'string' &&
    typeof e.subject === 'string' && e.subject.length > 0 &&
    typeof e.evidence === 'string' && e.evidence.length > 0 &&
    typeof e.at === 'number' && Number.isFinite(e.at)
  );
}

function validLesson(value: unknown): value is LearnedLesson {
  const l = value as LearnedLesson;
  return (
    isRecord(value) &&
    typeof l.id === 'string' && l.id.length > 0 &&
    (l.kind === 'avoid' || l.kind === 'prefer' || l.kind === 'calibrate') &&
    typeof l.text === 'string' && l.text.trim().length > 0 &&
    typeof l.confidence === 'number' && Number.isFinite(l.confidence) &&
    Number.isFinite(l.sightings) && typeof l.createdAt === 'number' && typeof l.lastReinforcedAt === 'number'
  );
}

function validChange(value: unknown): value is TuningChange {
  const c = value as TuningChange;
  return isRecord(value) && typeof c.id === 'string' && typeof c.param === 'string' && typeof c.from === 'string' && typeof c.to === 'string';
}

function validGuard(value: unknown): value is GuardLog {
  const g = value as GuardLog;
  return (
    isRecord(value) &&
    (g.baselinePassRate === null || (typeof g.baselinePassRate === 'number' && Number.isFinite(g.baselinePassRate))) &&
    Array.isArray(g.events)
  );
}

/** Throws when the file exists but is not trustworthy — never overwrites it blind. */
export async function loadEvolutionRecord(): Promise<EvolutionRecord> {
  let text: string;
  try {
    text = await readFile(evolutionFile(), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyEvolutionRecord(Date.now());
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('The RSIRALS evolution file is not readable JSON. Repair or remove it before learning continues.');
  }
  const raw = parsed;
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.episodes) || !Array.isArray(raw.lessons)) {
    throw new Error('The RSIRALS evolution file holds invalid records. Repair or remove it before learning continues.');
  }
  if ((raw.episodes as unknown[]).some((row) => !validEpisode(row))) {
    throw new Error('The RSIRALS evolution file holds unreadable outcome rows. Repair or remove it before learning continues.');
  }
  if ((raw.lessons as unknown[]).some((row) => !validLesson(row))) {
    throw new Error('The RSIRALS evolution file holds unreadable lesson rows. Repair or remove it before learning continues.');
  }
  const episodes = (raw.episodes as Episode[]).slice(-EVOLUTION_LIMITS.episodeCap);
  const lessons = (raw.lessons as LearnedLesson[]).map((lesson) => ({
    ...lesson,
    // Disk values re-enter the bounded domain; a hand-edited 4.7 confidence is a 1.
    confidence: Math.max(0, Math.min(1, lesson.confidence)),
    sightings: Math.max(1, Math.floor(lesson.sightings)),
    evidence: Array.isArray(lesson.evidence) ? lesson.evidence.filter((e) => typeof e === 'string').slice(0, EVOLUTION_LIMITS.evidenceCap) : [],
    enabled: lesson.enabled !== false,
    suspendedByGuard: lesson.suspendedByGuard === true
  })).slice(0, EVOLUTION_LIMITS.lessonCap);
  const guardSource = raw.guard;
  const guard: GuardLog = validGuard(guardSource)
    ? { baselinePassRate: guardSource.baselinePassRate, events: guardSource.events.slice(-EVOLUTION_LIMITS.guardEventCap) }
    : { baselinePassRate: null, events: [] };
  return {
    version: 1,
    episodes,
    lessons,
    tuning: sanitizeTuning(isRecord(raw.tuning) ? ({ ...DEFAULT_TUNING, ...raw.tuning } as unknown as EvolutionRecord['tuning']) : DEFAULT_TUNING),
    // History entries are re-bounded on the way in: revert() re-applies them,
    // so a hand-edited entry must never carry an out-of-range knob.
    tuningHistory: Array.isArray(raw.tuningHistory)
      ? raw.tuningHistory
          .filter(isRecord)
          .map((entry) => sanitizeTuning(entry as unknown as EvolutionRecord['tuning']))
          .slice(-EVOLUTION_LIMITS.tuningHistoryCap)
      : [],
    changes: (Array.isArray(raw.changes) ? raw.changes : []).filter(validChange).slice(-EVOLUTION_LIMITS.changeLogCap) as TuningChange[],
    guard,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now()
  };
}

/** Never throws — the Settings snapshot and the briefing path must survive a damaged store. */
export async function loadEvolutionRecordQuietly(): Promise<EvolutionRecord | null> {
  try {
    return await loadEvolutionRecord();
  } catch {
    return null;
  }
}

export async function saveEvolutionRecord(record: EvolutionRecord, now: number): Promise<void> {
  await atomicWriteJson(evolutionFile(), {
    ...record,
    episodes: record.episodes.slice(-EVOLUTION_LIMITS.episodeCap),
    lessons: record.lessons.slice(0, EVOLUTION_LIMITS.lessonCap),
    changes: record.changes.slice(-EVOLUTION_LIMITS.changeLogCap),
    tuningHistory: record.tuningHistory.slice(-EVOLUTION_LIMITS.tuningHistoryCap),
    guard: { ...record.guard, events: record.guard.events.slice(-EVOLUTION_LIMITS.guardEventCap) },
    updatedAt: now
  });
}

/**
 * Plain-language panel for the Settings surface, built synchronously from the
 * store. A damaged file reports `storeReadable: false` — the pane says the
 * truth instead of pretending the app learned nothing. Entry texts are already
 * plain words by construction of the distiller; module codenames never appear.
 */
export function learnedPanelSync(now: number = Date.now()): RsiralsLearnedPanel {
  const unavailable: RsiralsLearnedPanel = {
    entries: [],
    generation: DEFAULT_TUNING.generation,
    fragments: [],
    baselinePassRate: null,
    lastGuardReason: null,
    lessonCount: 0,
    pendingEpisodes: 0,
    storeReadable: true
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(evolutionFile(), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return unavailable;
    return { ...unavailable, storeReadable: false };
  }
  const record = validateRecordShape(parsed, now);
  if (!record) return { ...unavailable, storeReadable: false };
  return {
    entries: record.lessons
      .map((lesson) => ({
        id: lesson.id,
        text: lesson.text,
        enabled: lesson.enabled,
        suspendedByGuard: lesson.suspendedByGuard,
        confidence: Number(Math.max(0, Math.min(1, lesson.confidence)).toFixed(3)),
        lastReinforcedAt: lesson.lastReinforcedAt
      }))
      .sort(
        (a, b) =>
          Number(b.enabled) - Number(a.enabled) ||
          b.confidence - a.confidence ||
          b.lastReinforcedAt - a.lastReinforcedAt
      )
      .slice(0, 20),
    generation: record.tuning.generation,
    fragments: [...record.tuning.fragments],
    baselinePassRate: record.guard.baselinePassRate,
    lastGuardReason: record.guard.events[record.guard.events.length - 1]?.reason ?? null,
    lessonCount: record.lessons.length,
    pendingEpisodes: record.episodes.length,
    storeReadable: true
  };
}

/** Sync mirror of `loadEvolutionRecord`'s validation, minus the throwing. */
function validateRecordShape(value: unknown, now: number): EvolutionRecord | null {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.episodes) || !Array.isArray(value.lessons)) return null;
  if ((value.episodes as unknown[]).some((row) => !validEpisode(row))) return null;
  if ((value.lessons as unknown[]).some((row) => !validLesson(row))) return null;
  const guardValue = value.guard;
  return {
    version: 1,
    episodes: value.episodes as Episode[],
    lessons: (value.lessons as LearnedLesson[]).map((lesson) => ({
      ...lesson,
      confidence: Math.max(0, Math.min(1, lesson.confidence)),
      sightings: Math.max(1, Math.floor(lesson.sightings)),
      evidence: Array.isArray(lesson.evidence) ? lesson.evidence.filter((e) => typeof e === 'string') : [],
      enabled: lesson.enabled !== false,
      suspendedByGuard: lesson.suspendedByGuard === true
    })),
    tuning: sanitizeTuning(isRecord(value.tuning) ? ({ ...DEFAULT_TUNING, ...value.tuning } as unknown as EvolutionRecord['tuning']) : DEFAULT_TUNING),
    tuningHistory: Array.isArray(value.tuningHistory) ? value.tuningHistory : [],
    changes: Array.isArray(value.changes) ? (value.changes as unknown[]).filter(validChange) as TuningChange[] : [],
    guard: validGuard(guardValue) ? guardValue : { baselinePassRate: null, events: [] },
    updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : now
  };
}
