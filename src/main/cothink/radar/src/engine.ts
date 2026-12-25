/** The sweep loop: consult what the host collected, dedup, rank, surface within budget. */

import { stableHash, SweepIntent, type EpochMs } from './types.js';
import type {
  RadarDiagnostics,
  RadarFind,
  RadarSource,
  RankProfile,
  SurfacingEntry,
  SweepIntentValue,
  SweepReport,
} from './types.js';

export interface RadarOptions {
  sources?: readonly RadarSource[];
  profile?: RankProfile;
}

/** Sweeps retained for diagnostics; older reports fall out as new ones arrive. */
const HISTORY_LIMIT = 200;

/** Rank a find under a given profile without changing the find. */
export function rankWith(find: RadarFind, profile: RankProfile): SurfacingEntry {
  const w = profile;
  const urgency = find.windowClosesAt ? 1 : 0.4;
  const alignment = find.alignsWith.length > 0 ? 1 : 0.5;
  const value = find.expectedValue * w.valueWeight;
  const cost = find.energyCost * w.costWeight;
  const urgencyScore = urgency * w.urgencyWeight;
  const alignmentScore = alignment * w.alignmentWeight;
  const denominator = w.valueWeight + w.costWeight + w.urgencyWeight + w.alignmentWeight;
  const rank = Math.max(0, Math.round(((value - cost + urgencyScore + alignmentScore) / denominator) * 100));
  const reason = `value ${find.expectedValue.toFixed(2)}, cost ${find.energyCost.toFixed(2)}${find.windowClosesAt ? ', window closing' : ''}, ${find.alignsWith.length} goal alignment(s)`;
  return { find, rank, reason };
}

/** One radar per process. It ranks and reports; it never acts on a find. */
export class RadarEngine {
  private readonly sourceList: readonly RadarSource[];
  private profile: RankProfile;
  private readonly history: SweepReport[] = [];

  constructor(options: RadarOptions = {}) {
    this.sourceList = options.sources ?? [];
    this.profile = options.profile ?? DEFAULT_RANK_PROFILE;
  }

  /** The active ranking profile. */
  activeProfile(): RankProfile {
    return this.profile;
  }

  setProfile(profile: RankProfile): void {
    this.profile = profile;
  }

  /** Rank one find under the active profile. */
  rank(find: RadarFind): SurfacingEntry {
    return rankWith(find, this.profile);
  }

  /** Run one sweep; the host passes finds it has already collected per source. */
  sweep(
    at: EpochMs,
    intent: SweepIntentValue,
    collected: readonly { sourceId: string; finds: RadarFind[] }[],
  ): SweepReport {
    const consulted = collected.map((c) => c.sourceId);

    // Keep the first find for each id in this sweep; later copies are dropped.
    const idsInSweep = new Set<string>();
    const finds: RadarFind[] = [];
    let deduped = 0;
    for (const c of collected) {
      for (const f of c.finds) {
        if (intent !== SweepIntent.Both && f.kind !== intent) continue;
        if (idsInSweep.has(f.id)) {
          deduped++;
          continue;
        }
        idsInSweep.add(f.id);
        finds.push(f);
      }
    }

    const ranked = finds.map((f) => this.rank(f)).sort((a, b) => b.rank - a.rank);
    const surfaced = ranked.slice(0, this.profile.surfaceBudget);
    const held = ranked.slice(this.profile.surfaceBudget);
    const report: SweepReport = { at, intent, consulted, finds, deduped, ranked, surfaced, held };
    this.history.push(report);
    if (this.history.length > HISTORY_LIMIT) this.history.shift();
    return report;
  }

  /** Counts over the sweeps held. */
  diagnostics(): RadarDiagnostics {
    const finds = this.history.reduce((sum, r) => sum + r.finds.length, 0);
    const deduped = this.history.reduce((sum, r) => sum + r.deduped, 0);
    const surfaced = this.history.reduce((sum, r) => sum + r.surfaced.length, 0);
    const held = this.history.reduce((sum, r) => sum + r.held.length, 0);
    return {
      sources: this.sourceList.length,
      sweeps: this.history.length,
      finds,
      deduped,
      surfaced,
      held,
    };
  }
}

/** The default profile: value leads, cost discounts. */
export const DEFAULT_RANK_PROFILE: RankProfile = {
  key: 'balanced',
  name: 'Balanced',
  description: 'Value leads, cost discounts, urgency breaks ties.',
  valueWeight: 3,
  costWeight: 2,
  urgencyWeight: 2,
  alignmentWeight: 1,
  surfaceBudget: 3,
};

/** Build a find id deterministically. */
export function findIdFor(sourceId: string, title: string, at: EpochMs): string {
  return `find_${stableHash(`${sourceId}|${title}|${at}`)}`;
}
