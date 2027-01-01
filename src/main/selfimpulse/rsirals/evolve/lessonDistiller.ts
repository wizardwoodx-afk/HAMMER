/**
 * PROPRIETARY - SelfImpulse RSIRALS
 * Evolution Stage 2: Reflection Distiller — turns harvested episodes into
 * compact lesson records. Deterministic: same episodes in, same lessons out.
 *
 * Consolidation discipline: one sighting is an event, repetition is a lesson
 * (self-critique needs the retry, skill compilation keeps only successes),
 * every lesson carries the evidence that produced it, and the store is capped
 * so memory cannot grow without bound.
 */

import crypto from 'node:crypto';
import { EVOLUTION_LIMITS } from './types';
import type { Episode, GroundTruth, LearnedLesson, LessonKind } from './types';

export const DECAY_PER_DAY = 0.98;

function sanitizeSubject(subject: string): string {
  return subject.replace(/["'`\\]/g, '').trim().slice(0, 48) || 'this kind of work';
}

function clusterKey(episode: Episode): string {
  return `${episode.groundTruth}:${episode.subject.toLowerCase().trim()}`;
}

/** Sightings buy confidence; silence costs it. Never anything else. */
export function confidenceFor(kind: LessonKind, sightings: number): number {
  const s = Math.max(1, Math.floor(sightings));
  const raw =
    kind === 'avoid'
      ? 0.4 + 0.1 * s
      : kind === 'prefer'
        ? 0.2 + 0.12 * s
        : 0.3 + 0.15 * s;
  return Number(Math.min(1, raw).toFixed(4));
}

export function decayedConfidence(lesson: LearnedLesson, now: number): number {
  const days = Math.max(0, (now - lesson.lastReinforcedAt) / 86_400_000);
  return Number((lesson.confidence * Math.pow(DECAY_PER_DAY, days)).toFixed(4));
}

function lessonText(kind: LessonKind, subject: string, sightings: number, evidence: string): string {
  const short = evidence.slice(0, 80);
  const text =
    kind === 'avoid'
      ? `When "${subject}" failed ${sightings} times (last: ${short}), check what actually broke before repeating it.`
      : kind === 'prefer'
        ? `"${subject}" worked and was accepted ${sightings} times — keep approaching it this way.`
        : `Predictions about "${subject}" missed the real outcome ${sightings} times — widen the checks before actions like this.`;
  return text.slice(0, EVOLUTION_LIMITS.lessonTextChars);
}

function lessonIdFor(key: string): string {
  return `learn-${crypto.createHash('sha256').update(key).digest('hex').substring(0, 12)}`;
}

export interface DistillResult {
  /** Lessons newly created by this pass. */
  created: LearnedLesson[];
  /** The full merged-and-capped lesson store after this pass. */
  lessons: LearnedLesson[];
  /** Episode ids whose cluster produced or reinforced a lesson — the harvester may drop them. */
  consumedEpisodeIds: string[];
}

/**
 * A cluster needs repetition to become a lesson: two sightings for failure and
 * divergence, two for success. Singles stay in the queue and either pair up
 * later or age out under the episode cap.
 */
export const MIN_SIGHTINGS: Record<GroundTruth, number> = {
  success: 2,
  failure: 2,
  divergence: 2
};

export function distillEpisodes(
  episodes: Episode[],
  existingLessons: LearnedLesson[],
  now: number
): DistillResult {
  const clusters = new Map<string, Episode[]>();
  for (const episode of episodes) {
    const key = clusterKey(episode);
    const bucket = clusters.get(key) ?? [];
    bucket.push(episode);
    clusters.set(key, bucket);
  }

  const ready = [...clusters.entries()]
    .filter(([, bucket]) => bucket.length >= MIN_SIGHTINGS[bucket[0].groundTruth])
    .sort((a, b) => b[1].length - a[1].length || Math.max(...b[1].map((e) => e.at)) - Math.max(...a[1].map((e) => e.at)));

  const chosen = ready.slice(0, EVOLUTION_LIMITS.lessonsPerSettle);

  const lessons = existingLessons.map((lesson) => ({
    ...lesson,
    confidence: decayedConfidence(lesson, now)
  }));
  const created: LearnedLesson[] = [];
  const consumedEpisodeIds: string[] = [];

  for (const [key, bucket] of chosen) {
    const kind: LessonKind =
      bucket[0].groundTruth === 'success' ? 'prefer' : bucket[0].groundTruth === 'failure' ? 'avoid' : 'calibrate';
    const subject = sanitizeSubject(bucket[0].subject);
    const id = lessonIdFor(key);
    const sightings = bucket.length;
    const evidence = [
      ...new Set([...(lessons.find((l) => l.id === id)?.evidence ?? []), ...bucket.map((e) => e.evidence)])
    ].slice(-EVOLUTION_LIMITS.evidenceCap);
    const confidence = confidenceFor(kind, (lessons.find((l) => l.id === id)?.sightings ?? 0) + sightings);
    const text = lessonText(kind, subject, (lessons.find((l) => l.id === id)?.sightings ?? 0) + sightings, bucket[bucket.length - 1].evidence);
    const lastAt = Math.max(...bucket.map((e) => e.at));

    const prior = lessons.find((lesson) => lesson.id === id);
    if (prior) {
      prior.sightings += sightings;
      prior.confidence = confidence;
      prior.evidence = evidence;
      prior.text = text;
      prior.lastReinforcedAt = lastAt;
    } else {
      const lesson: LearnedLesson = {
        id,
        kind,
        text,
        groundTruth: bucket[0].groundTruth,
        evidence,
        confidence,
        sightings,
        createdAt: lastAt,
        lastReinforcedAt: lastAt,
        enabled: true,
        suspendedByGuard: false
      };
      lessons.push(lesson);
      created.push(lesson);
    }
    consumedEpisodeIds.push(...bucket.map((e) => e.id));
  }

  // Cap: newest-evidence, strongest-confidence survive; disabled rows cost the
  // person nothing to keep, so they are evicted last.
  lessons.sort(
    (a, b) =>
      Number(b.enabled) - Number(a.enabled) ||
      decayedConfidence(b, now) * (b.enabled ? 1 : 0.5) - decayedConfidence(a, now) * (a.enabled ? 1 : 0.5)
  );
  const kept = lessons.slice(0, EVOLUTION_LIMITS.lessonCap);

  return { created, lessons: kept, consumedEpisodeIds };
}
