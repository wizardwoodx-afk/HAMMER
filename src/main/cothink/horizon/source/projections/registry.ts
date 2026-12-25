import { deadlineCollisionProjector, deadlineCollisionProject, deadlineCollisionRisk, deadlineCollisionNote } from './deadline-collision';
import { overloadWeekProjector, overloadWeekProject, overloadWeekRisk, overloadWeekNote } from './overload-week';
import { energyDeficitProjector, energyDeficitProject, energyDeficitRisk, energyDeficitNote } from './energy-deficit';
import { commitmentPileupProjector, commitmentPileupProject, commitmentPileupRisk, commitmentPileupNote } from './commitment-pileup';
import { dependencyDragProjector, dependencyDragProject, dependencyDragRisk, dependencyDragNote } from './dependency-drag';
import { calendarStormProjector, calendarStormProject, calendarStormRisk, calendarStormNote } from './calendar-storm';
import { recoveryDeficitProjector, recoveryDeficitProject, recoveryDeficitRisk, recoveryDeficitNote } from './recovery-deficit';
import { budgetBreachProjector, budgetBreachProject, budgetBreachRisk, budgetBreachNote } from './budget-breach';
import { trustErosionProjector, trustErosionProject, trustErosionRisk, trustErosionNote } from './trust-erosion';
import { driftSlowdownProjector, driftSlowdownProject, driftSlowdownRisk, driftSlowdownNote } from './drift-slowdown';
import { sweepCatchupProjector, sweepCatchupProject, sweepCatchupRisk, sweepCatchupNote } from './sweep-catchup';
import { maintenanceWindowProjector, maintenanceWindowProject, maintenanceWindowRisk, maintenanceWindowNote } from './maintenance-window';
import { seasonShiftProjector, seasonShiftProject, seasonShiftRisk, seasonShiftNote } from './season-shift';
import { milestoneMissProjector, milestoneMissProject, milestoneMissRisk, milestoneMissNote } from './milestone-miss';
import { backlogGrowthProjector, backlogGrowthProject, backlogGrowthRisk, backlogGrowthNote } from './backlog-growth';
import { reviewStarvationProjector, reviewStarvationProject, reviewStarvationRisk, reviewStarvationNote } from './review-starvation';
import { sparePoolDrainProjector, sparePoolDrainProject, sparePoolDrainRisk, sparePoolDrainNote } from './spare-pool-drain';
import { handoffGapProjector, handoffGapProject, handoffGapRisk, handoffGapNote } from './handoff-gap';
import { focusFractureProjector, focusFractureProject, focusFractureRisk, focusFractureNote } from './focus-fracture';
import { promiseDecayProjector, promiseDecayProject, promiseDecayRisk, promiseDecayNote } from './promise-decay';
import { seasonCliffProjector, seasonCliffProject, seasonCliffRisk, seasonCliffNote } from './season-cliff';
import { quietSlipProjector, quietSlipProject, quietSlipRisk, quietSlipNote } from './quiet-slip';
import { peakCrowdingProjector, peakCrowdingProject, peakCrowdingRisk, peakCrowdingNote } from './peak-crowding';
import { followthroughGapProjector, followthroughGapProject, followthroughGapRisk, followthroughGapNote } from './followthrough-gap';
import { staleScaleProjector, staleScaleProject, staleScaleRisk, staleScaleNote } from './stale-scale';
import { restDebtProjector, restDebtProject, restDebtRisk, restDebtNote } from './rest-debt';
import { soloLoadProjector, soloLoadProject, soloLoadRisk, soloLoadNote } from './solo-load';
import { handoffAgeProjector, handoffAgeProject, handoffAgeRisk, handoffAgeNote } from './handoff-age';
import { scopeLeakProjector, scopeLeakProject, scopeLeakRisk, scopeLeakNote } from './scope-leak';
import { energyDesertProjector, energyDesertProject, energyDesertRisk, energyDesertNote } from './energy-desert';
import { decisionDebtProjectorProjector, decisionDebtProjectorProject, decisionDebtProjectorRisk, decisionDebtProjectorNote } from './decision-debt-projector';
import { knowledgeStalenessProjector, knowledgeStalenessProject, knowledgeStalenessRisk, knowledgeStalenessNote } from './knowledge-staleness';
import { dependencyDebtProjectorProjector, dependencyDebtProjectorProject, dependencyDebtProjectorRisk, dependencyDebtProjectorNote } from './dependency-debt-projector';
import { trustHalfLifeProjector, trustHalfLifeProject, trustHalfLifeRisk, trustHalfLifeNote } from './trust-half-life';
import { focusFragmentationProjectorProjector, focusFragmentationProjectorProject, focusFragmentationProjectorRisk, focusFragmentationProjectorNote } from './focus-fragmentation-projector';
import { energyCliffProjector, energyCliffProject, energyCliffRisk, energyCliffNote } from './energy-cliff';
import { launchCrunchProjector, launchCrunchProject, launchCrunchRisk, launchCrunchNote } from './launch-crunch';
import { onboardingSlipProjector, onboardingSlipProject, onboardingSlipRisk, onboardingSlipNote } from './onboarding-slip';
import { migrationWindowStormProjector, migrationWindowStormProject, migrationWindowStormRisk, migrationWindowStormNote } from './migration-window-storm';

import type { AttemptRecord, Projection, RunwayItem, ProjectorSpec } from '../types';

/** Every projector, in registry order. */
export const HORIZON_PROJECTORS: readonly ProjectorSpec[] = [
  deadlineCollisionProjector,
  overloadWeekProjector,
  energyDeficitProjector,
  commitmentPileupProjector,
  dependencyDragProjector,
  calendarStormProjector,
  recoveryDeficitProjector,
  budgetBreachProjector,
  trustErosionProjector,
  driftSlowdownProjector,
  sweepCatchupProjector,
  maintenanceWindowProjector,
  seasonShiftProjector,
  milestoneMissProjector,
  backlogGrowthProjector,
  reviewStarvationProjector,
  sparePoolDrainProjector,
  handoffGapProjector,
  focusFractureProjector,
  promiseDecayProjector,
  seasonCliffProjector,
  quietSlipProjector,
  peakCrowdingProjector,
  followthroughGapProjector,
  staleScaleProjector,
  restDebtProjector,
  soloLoadProjector,
  handoffAgeProjector,
  scopeLeakProjector,
  energyDesertProjector,
  decisionDebtProjectorProjector,
  knowledgeStalenessProjector,
  dependencyDebtProjectorProjector,
  trustHalfLifeProjector,
  focusFragmentationProjectorProjector,
  energyCliffProjector,
  launchCrunchProjector,
  onboardingSlipProjector,
  migrationWindowStormProjector,
];

export const PROJECTOR_COUNT = HORIZON_PROJECTORS.length;

/** Key to spec lookup. */
export const PROJECTOR_REGISTRY: Readonly<Record<string, ProjectorSpec>> = {
  "deadline-collision": deadlineCollisionProjector,
  "overload-week": overloadWeekProjector,
  "energy-deficit": energyDeficitProjector,
  "commitment-pileup": commitmentPileupProjector,
  "dependency-drag": dependencyDragProjector,
  "calendar-storm": calendarStormProjector,
  "recovery-deficit": recoveryDeficitProjector,
  "budget-breach": budgetBreachProjector,
  "trust-erosion": trustErosionProjector,
  "drift-slowdown": driftSlowdownProjector,
  "sweep-catchup": sweepCatchupProjector,
  "maintenance-window": maintenanceWindowProjector,
  "season-shift": seasonShiftProjector,
  "milestone-miss": milestoneMissProjector,
  "backlog-growth": backlogGrowthProjector,
  "review-starvation": reviewStarvationProjector,
  "spare-pool-drain": sparePoolDrainProjector,
  "handoff-gap": handoffGapProjector,
  "focus-fracture": focusFractureProjector,
  "promise-decay": promiseDecayProjector,
  "season-cliff": seasonCliffProjector,
  "quiet-slip": quietSlipProjector,
  "peak-crowding": peakCrowdingProjector,
  "followthrough-gap": followthroughGapProjector,
  "stale-scale": staleScaleProjector,
  "rest-debt": restDebtProjector,
  "solo-load": soloLoadProjector,
  "handoff-age": handoffAgeProjector,
  "scope-leak": scopeLeakProjector,
  "energy-desert": energyDesertProjector,
  "decision-debt-projector": decisionDebtProjectorProjector,
  "knowledge-staleness": knowledgeStalenessProjector,
  "dependency-debt-projector": dependencyDebtProjectorProjector,
  "trust-half-life": trustHalfLifeProjector,
  "focus-fragmentation-projector": focusFragmentationProjectorProjector,
  "energy-cliff": energyCliffProjector,
  "launch-crunch": launchCrunchProjector,
  "onboarding-slip": onboardingSlipProjector,
  "migration-window-storm": migrationWindowStormProjector,
};

/** Projection dispatch: projector id to project function. */
export const PROJECTOR_FNS: Readonly<Record<string, (items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number) => readonly Projection[]>> = {
  "deadline-collision": deadlineCollisionProject,
  "overload-week": overloadWeekProject,
  "energy-deficit": energyDeficitProject,
  "commitment-pileup": commitmentPileupProject,
  "dependency-drag": dependencyDragProject,
  "calendar-storm": calendarStormProject,
  "recovery-deficit": recoveryDeficitProject,
  "budget-breach": budgetBreachProject,
  "trust-erosion": trustErosionProject,
  "drift-slowdown": driftSlowdownProject,
  "sweep-catchup": sweepCatchupProject,
  "maintenance-window": maintenanceWindowProject,
  "season-shift": seasonShiftProject,
  "milestone-miss": milestoneMissProject,
  "backlog-growth": backlogGrowthProject,
  "review-starvation": reviewStarvationProject,
  "spare-pool-drain": sparePoolDrainProject,
  "handoff-gap": handoffGapProject,
  "focus-fracture": focusFractureProject,
  "promise-decay": promiseDecayProject,
  "season-cliff": seasonCliffProject,
  "quiet-slip": quietSlipProject,
  "peak-crowding": peakCrowdingProject,
  "followthrough-gap": followthroughGapProject,
  "stale-scale": staleScaleProject,
  "rest-debt": restDebtProject,
  "solo-load": soloLoadProject,
  "handoff-age": handoffAgeProject,
  "scope-leak": scopeLeakProject,
  "energy-desert": energyDesertProject,
  "decision-debt-projector": decisionDebtProjectorProject,
  "knowledge-staleness": knowledgeStalenessProject,
  "dependency-debt-projector": dependencyDebtProjectorProject,
  "trust-half-life": trustHalfLifeProject,
  "focus-fragmentation-projector": focusFragmentationProjectorProject,
  "energy-cliff": energyCliffProject,
  "launch-crunch": launchCrunchProject,
  "onboarding-slip": onboardingSlipProject,
  "migration-window-storm": migrationWindowStormProject,
};

/** Risk dispatch: projector id to theme risk function. */
export const PROJECTOR_RISKS: Readonly<Record<string, (items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number) => number>> = {
  "deadline-collision": deadlineCollisionRisk,
  "overload-week": overloadWeekRisk,
  "energy-deficit": energyDeficitRisk,
  "commitment-pileup": commitmentPileupRisk,
  "dependency-drag": dependencyDragRisk,
  "calendar-storm": calendarStormRisk,
  "recovery-deficit": recoveryDeficitRisk,
  "budget-breach": budgetBreachRisk,
  "trust-erosion": trustErosionRisk,
  "drift-slowdown": driftSlowdownRisk,
  "sweep-catchup": sweepCatchupRisk,
  "maintenance-window": maintenanceWindowRisk,
  "season-shift": seasonShiftRisk,
  "milestone-miss": milestoneMissRisk,
  "backlog-growth": backlogGrowthRisk,
  "review-starvation": reviewStarvationRisk,
  "spare-pool-drain": sparePoolDrainRisk,
  "handoff-gap": handoffGapRisk,
  "focus-fracture": focusFractureRisk,
  "promise-decay": promiseDecayRisk,
  "season-cliff": seasonCliffRisk,
  "quiet-slip": quietSlipRisk,
  "peak-crowding": peakCrowdingRisk,
  "followthrough-gap": followthroughGapRisk,
  "stale-scale": staleScaleRisk,
  "rest-debt": restDebtRisk,
  "solo-load": soloLoadRisk,
  "handoff-age": handoffAgeRisk,
  "scope-leak": scopeLeakRisk,
  "energy-desert": energyDesertRisk,
  "decision-debt-projector": decisionDebtProjectorRisk,
  "knowledge-staleness": knowledgeStalenessRisk,
  "dependency-debt-projector": dependencyDebtProjectorRisk,
  "trust-half-life": trustHalfLifeRisk,
  "focus-fragmentation-projector": focusFragmentationProjectorRisk,
  "energy-cliff": energyCliffRisk,
  "launch-crunch": launchCrunchRisk,
  "onboarding-slip": onboardingSlipRisk,
  "migration-window-storm": migrationWindowStormRisk,
};

/** Usage notes keyed by projector id. */
export const PROJECTION_NOTES: Readonly<Record<string, string>> = {
  "deadline-collision": deadlineCollisionNote,
  "overload-week": overloadWeekNote,
  "energy-deficit": energyDeficitNote,
  "commitment-pileup": commitmentPileupNote,
  "dependency-drag": dependencyDragNote,
  "calendar-storm": calendarStormNote,
  "recovery-deficit": recoveryDeficitNote,
  "budget-breach": budgetBreachNote,
  "trust-erosion": trustErosionNote,
  "drift-slowdown": driftSlowdownNote,
  "sweep-catchup": sweepCatchupNote,
  "maintenance-window": maintenanceWindowNote,
  "season-shift": seasonShiftNote,
  "milestone-miss": milestoneMissNote,
  "backlog-growth": backlogGrowthNote,
  "review-starvation": reviewStarvationNote,
  "spare-pool-drain": sparePoolDrainNote,
  "handoff-gap": handoffGapNote,
  "focus-fracture": focusFractureNote,
  "promise-decay": promiseDecayNote,
  "season-cliff": seasonCliffNote,
  "quiet-slip": quietSlipNote,
  "peak-crowding": peakCrowdingNote,
  "followthrough-gap": followthroughGapNote,
  "stale-scale": staleScaleNote,
  "rest-debt": restDebtNote,
  "solo-load": soloLoadNote,
  "handoff-age": handoffAgeNote,
  "scope-leak": scopeLeakNote,
  "energy-desert": energyDesertNote,
  "decision-debt-projector": decisionDebtProjectorNote,
  "knowledge-staleness": knowledgeStalenessNote,
  "dependency-debt-projector": dependencyDebtProjectorNote,
  "trust-half-life": trustHalfLifeNote,
  "focus-fragmentation-projector": focusFragmentationProjectorNote,
  "energy-cliff": energyCliffNote,
  "launch-crunch": launchCrunchNote,
  "onboarding-slip": onboardingSlipNote,
  "migration-window-storm": migrationWindowStormNote,
};

/** Severity sort order: critical first, then warning, then info. */
const SEVERITY_ORDER: Readonly<Record<string, number>> = { critical: 0, warning: 1, info: 2 };

/** Run every projector and merge findings, worst first. */
export function projectAll(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  const all: Projection[] = [];
  for (const projector of HORIZON_PROJECTORS) {
    const project = PROJECTOR_FNS[projector.id];
    if (project) all.push(...project(items, attempts, now));
  }
  return all.sort((a, b) =>
    (SEVERITY_ORDER[a.severity] ?? 3) - (SEVERITY_ORDER[b.severity] ?? 3) ||
    a.projectorId.localeCompare(b.projectorId) ||
    a.id.localeCompare(b.id),
  );
}

/** Critical findings only. */
export function criticalProjections(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly Projection[] {
  return projectAll(items, attempts, now).filter((projection) => projection.severity === 'critical');
}

/** Base severity per projector id, for severity-selective dashboards. */
const PROJECTOR_SEVERITIES: Readonly<Record<string, 'info' | 'warning' | 'critical'>> = {
  "deadline-collision": "warning",
  "overload-week": "warning",
  "energy-deficit": "warning",
  "commitment-pileup": "warning",
  "dependency-drag": "warning",
  "calendar-storm": "info",
  "recovery-deficit": "warning",
  "budget-breach": "warning",
  "trust-erosion": "warning",
  "drift-slowdown": "info",
  "sweep-catchup": "info",
  "maintenance-window": "info",
  "season-shift": "info",
  "milestone-miss": "warning",
  "backlog-growth": "warning",
  "review-starvation": "info",
  "spare-pool-drain": "warning",
  "handoff-gap": "warning",
  "focus-fracture": "info",
  "promise-decay": "warning",
  "season-cliff": "warning",
  "quiet-slip": "warning",
  "peak-crowding": "warning",
  "followthrough-gap": "warning",
  "stale-scale": "info",
  "rest-debt": "warning",
  "solo-load": "warning",
  "handoff-age": "info",
  "scope-leak": "warning",
  "energy-desert": "info",
  "decision-debt-projector": "warning",
  "knowledge-staleness": "info",
  "dependency-debt-projector": "warning",
  "trust-half-life": "warning",
  "focus-fragmentation-projector": "info",
  "energy-cliff": "warning",
  "launch-crunch": "warning",
  "onboarding-slip": "warning",
  "migration-window-storm": "info",
};

/** Projectors whose base severity matches, for selective dashboards. */
export function projectorsForSeverity(severity: 'info' | 'warning' | 'critical'): readonly ProjectorSpec[] {
  return HORIZON_PROJECTORS.filter((projector) => PROJECTOR_SEVERITIES[projector.id] === severity);
}

/** Risk rollup across every theme: worst themes first. */
export function projectionRiskRollup(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly { projectorId: string; risk: number }[] {
  const rollup: { projectorId: string; risk: number }[] = [];
  for (const projector of HORIZON_PROJECTORS) {
    const risk = PROJECTOR_RISKS[projector.id];
    if (risk) rollup.push({ projectorId: projector.id, risk: risk(items, attempts, now) });
  }
  return rollup.sort((a, b) => b.risk - a.risk);
}

/** Prose note for one projector id, or a stable fallback line. */
export function projectionNoteFor(projectorId: string): string {
  return PROJECTION_NOTES[projectorId] ?? 'No note recorded for this projector.';
}

/** Digest prose for the merged projection list across every projector. */
export function projectionDigest(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): string {
  const all = projectAll(items, attempts, now);
  if (all.length === 0) return 'All projectors quiet; the horizon holds no warnings.';
  const critical = all.filter((projection) => projection.severity === 'critical').length;
  const heads = all.slice(0, 3).map((projection) => '[' + projection.severity + '] ' + projection.title).join('; ');
  return String(all.length) + ' finding(s), ' + String(critical) + ' critical. ' + heads;
}

/** Projectors ranked by how many findings they emit, busiest first. */
export function busiestProjectors(items: readonly RunwayItem[], attempts: readonly AttemptRecord[], now: number): readonly { projectorId: string; findings: number }[] {
  const counts = new Map<string, number>();
  for (const projection of projectAll(items, attempts, now)) {
    counts.set(projection.projectorId, (counts.get(projection.projectorId) ?? 0) + 1);
  }
  const rows: { projectorId: string; findings: number }[] = [];
  for (const [projectorId, findings] of counts) rows.push({ projectorId, findings });
  return rows.sort((a, b) => b.findings - a.findings);
}
