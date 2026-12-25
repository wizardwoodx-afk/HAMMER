/**
 * PROPRIETARY - SelfImpulse RSIRALS
 * Evolution Stage 1: Outcome Harvester — turns the outcome signals the app
 * already emits into bounded, evidence-backed episodes. It classifies ground
 * truth and nothing else: no lesson text is written here, no parameter moves.
 *
 * Evidence discipline: only measured outcomes enter. A completion notice
 * is not acceptance; only tests, the person's accept/reject/undo, and errors
 * are ground truth.
 */

import { EVOLUTION_LIMITS } from './types';
import type { Episode, GroundTruth, OutcomeKind, OutcomeSignal } from './types';

export const OUTCOME_KINDS: readonly OutcomeKind[] = [
  'test-pass',
  'test-fail',
  'user-accept',
  'user-reject',
  'user-undo',
  'action-error',
  'action-divergence'
];

/** A user undo is the app's own "this was wrong" verdict; a test is the harness's. */
export function groundTruthFor(kind: OutcomeKind): GroundTruth {
  switch (kind) {
    case 'test-pass':
    case 'user-accept':
      return 'success';
    case 'test-fail':
    case 'user-reject':
    case 'user-undo':
    case 'action-error':
      return 'failure';
    case 'action-divergence':
      return 'divergence';
  }
}

const MAX_SUBJECT = 120;
const MAX_EVIDENCE = 300;

/** Stored strings get a hard hygiene pass before anything sees them. */
function clean(value: unknown, max: number): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .replace(/[\u0000-\u001f]/g, ' ')
    .trim()
    .slice(0, max);
}

export class OutcomeHarvester {
  private episodes: Episode[] = [];

  constructor(private readonly initial: Episode[] = []) {
    this.episodes = [...initial];
  }

  /** One claim per (episode, kind): a replay of the same signal teaches twice for nothing. */
  public record(signal: OutcomeSignal, now: number): Episode | null {
    const kind = OUTCOME_KINDS.includes(signal.kind as OutcomeKind) ? signal.kind : null;
    const episodeId = clean(signal.episodeId, MAX_SUBJECT);
    const subject = clean(signal.subject, MAX_SUBJECT);
    const evidence = clean(signal.evidence, MAX_EVIDENCE);
    if (!kind || !episodeId || !subject || !evidence) return null;

    const id = `${episodeId}:${kind}`;
    const at = typeof signal.at === 'number' && Number.isFinite(signal.at) ? signal.at : now;
    const prior = this.episodes.find((episode) => episode.id === id);
    if (prior) {
      // Same verdict again is reinforcement of the existing episode, not a new row.
      prior.evidence = evidence;
      prior.at = at;
      return prior;
    }

    const episode: Episode = { id, episodeId, kind, groundTruth: groundTruthFor(kind), subject, evidence, at };
    this.episodes.push(episode);
    while (this.episodes.length > EVOLUTION_LIMITS.episodeCap) this.episodes.shift();
    return episode;
  }

  /** The raw queue the distiller will consume; the harvester itself never empties it. */
  public pending(): Episode[] {
    return [...this.episodes];
  }

  /** The distiller consumed these; they leave the queue for good. */
  public discard(episodeIds: string[]): void {
    const consumed = new Set(episodeIds);
    this.episodes = this.episodes.filter((episode) => !consumed.has(episode.id));
  }

  public load(episodes: Episode[]): void {
    this.episodes = [...episodes];
  }

  public snapshot(): Episode[] {
    return [...this.episodes];
  }
}

/**
 * Map the process-wide TaskEvent stream onto outcome signals. Only the
 * measured-failure edge is learnable from this seam: an errored task carries a
 * ground-truth failure with its error text. Completion is deliberately NOT a
 * success signal — nothing here was verified — and accept/reject/undo arrive
 * through explicit `record()` calls from their owning seams.
 */
export function signalFromTaskEvent(event: {
  type: string;
  taskId?: string;
  status?: string;
  error?: string;
}): OutcomeSignal | null {
  if (event.type === 'status' && event.status === 'error') {
    return {
      kind: 'action-error',
      episodeId: String(event.taskId ?? 'unknown-task'),
      subject: 'the task run',
      evidence: clean(event.error ?? 'the task ended in an error state with no message', MAX_EVIDENCE)
    };
  }
  if (event.type === 'task') {
    const task = (event as { task?: { id?: string; status?: string; error?: string } }).task;
    if (task && task.status === 'error') {
      return {
        kind: 'action-error',
        episodeId: clean(task.id ?? 'unknown-task', MAX_SUBJECT),
        subject: 'the task run',
        evidence: clean(task.error ?? 'the task ended in an error state with no message', MAX_EVIDENCE)
      };
    }
  }
  return null;
}
