import { weekLadderStrategy, weekLadderPlan, weekLadderOrder, weekLadderEnergyFit, weekLadderWarnings, weekLadderLadder, weekLadderNote } from './week-ladder';
import { monthLadderStrategy, monthLadderPlan, monthLadderOrder, monthLadderEnergyFit, monthLadderWarnings, monthLadderLadder, monthLadderNote } from './month-ladder';
import { quarterLadderStrategy, quarterLadderPlan, quarterLadderOrder, quarterLadderEnergyFit, quarterLadderWarnings, quarterLadderLadder, quarterLadderNote } from './quarter-ladder';
import { dependencyChainStrategy, dependencyChainPlan, dependencyChainOrder, dependencyChainEnergyFit, dependencyChainWarnings, dependencyChainLadder, dependencyChainNote } from './dependency-chain';
import { deadlineBackplanStrategy, deadlineBackplanPlan, deadlineBackplanOrder, deadlineBackplanEnergyFit, deadlineBackplanWarnings, deadlineBackplanLadder, deadlineBackplanNote } from './deadline-backplan';
import { spoonBudgetWeekStrategy, spoonBudgetWeekPlan, spoonBudgetWeekOrder, spoonBudgetWeekEnergyFit, spoonBudgetWeekWarnings, spoonBudgetWeekLadder, spoonBudgetWeekNote } from './spoon-budget-week';
import { deepWorkReservationStrategy, deepWorkReservationPlan, deepWorkReservationOrder, deepWorkReservationEnergyFit, deepWorkReservationWarnings, deepWorkReservationLadder, deepWorkReservationNote } from './deep-work-reservation';
import { bufferSchedulingStrategy, bufferSchedulingPlan, bufferSchedulingOrder, bufferSchedulingEnergyFit, bufferSchedulingWarnings, bufferSchedulingLadder, bufferSchedulingNote } from './buffer-scheduling';
import { slipForgivingStrategy, slipForgivingPlan, slipForgivingOrder, slipForgivingEnergyFit, slipForgivingWarnings, slipForgivingLadder, slipForgivingNote } from './slip-forgiving';
import { milestoneFirstStrategy, milestoneFirstPlan, milestoneFirstOrder, milestoneFirstEnergyFit, milestoneFirstWarnings, milestoneFirstLadder, milestoneFirstNote } from './milestone-first';
import { quickWinsFirstStrategy, quickWinsFirstPlan, quickWinsFirstOrder, quickWinsFirstEnergyFit, quickWinsFirstWarnings, quickWinsFirstLadder, quickWinsFirstNote } from './quick-wins-first';
import { riskFirstStrategy, riskFirstPlan, riskFirstOrder, riskFirstEnergyFit, riskFirstWarnings, riskFirstLadder, riskFirstNote } from './risk-first';
import { energyMatchedStrategy, energyMatchedPlan, energyMatchedOrder, energyMatchedEnergyFit, energyMatchedWarnings, energyMatchedLadder, energyMatchedNote } from './energy-matched';
import { meetingDensityAwareStrategy, meetingDensityAwarePlan, meetingDensityAwareOrder, meetingDensityAwareEnergyFit, meetingDensityAwareWarnings, meetingDensityAwareLadder, meetingDensityAwareNote } from './meeting-density-aware';
import { handoffAwareStrategy, handoffAwarePlan, handoffAwareOrder, handoffAwareEnergyFit, handoffAwareWarnings, handoffAwareLadder, handoffAwareNote } from './handoff-aware';
import { reviewCadenceStrategy, reviewCadencePlan, reviewCadenceOrder, reviewCadenceEnergyFit, reviewCadenceWarnings, reviewCadenceLadder, reviewCadenceNote } from './review-cadence';
import { momentumStackingStrategy, momentumStackingPlan, momentumStackingOrder, momentumStackingEnergyFit, momentumStackingWarnings, momentumStackingLadder, momentumStackingNote } from './momentum-stacking';
import { themeWeeksStrategy, themeWeeksPlan, themeWeeksOrder, themeWeeksEnergyFit, themeWeeksWarnings, themeWeeksLadder, themeWeeksNote } from './theme-weeks';
import { recoveryWeeksStrategy, recoveryWeeksPlan, recoveryWeeksOrder, recoveryWeeksEnergyFit, recoveryWeeksWarnings, recoveryWeeksLadder, recoveryWeeksNote } from './recovery-weeks';
import { rolloverHonestStrategy, rolloverHonestPlan, rolloverHonestOrder, rolloverHonestEnergyFit, rolloverHonestWarnings, rolloverHonestLadder, rolloverHonestNote } from './rollover-honest';
import { promiseMinimumStrategy, promiseMinimumPlan, promiseMinimumOrder, promiseMinimumEnergyFit, promiseMinimumWarnings, promiseMinimumLadder, promiseMinimumNote } from './promise-minimum';
import { visibilityFirstStrategy, visibilityFirstPlan, visibilityFirstOrder, visibilityFirstEnergyFit, visibilityFirstWarnings, visibilityFirstLadder, visibilityFirstNote } from './visibility-first';
import { auditPrepWeekStrategy, auditPrepWeekPlan, auditPrepWeekOrder, auditPrepWeekEnergyFit, auditPrepWeekWarnings, auditPrepWeekLadder, auditPrepWeekNote } from './audit-prep-week';
import { yearOpenStrategy, yearOpenPlan, yearOpenOrder, yearOpenEnergyFit, yearOpenWarnings, yearOpenLadder, yearOpenNote } from './year-open';
import { yearCloseStrategy, yearClosePlan, yearCloseOrder, yearCloseEnergyFit, yearCloseWarnings, yearCloseLadder, yearCloseNote } from './year-close';
import { taxSeasonStrategy, taxSeasonPlan, taxSeasonOrder, taxSeasonEnergyFit, taxSeasonWarnings, taxSeasonLadder, taxSeasonNote } from './tax-season';
import { conferenceSeasonStrategy, conferenceSeasonPlan, conferenceSeasonOrder, conferenceSeasonEnergyFit, conferenceSeasonWarnings, conferenceSeasonLadder, conferenceSeasonNote } from './conference-season';
import { hiringSeasonStrategy, hiringSeasonPlan, hiringSeasonOrder, hiringSeasonEnergyFit, hiringSeasonWarnings, hiringSeasonLadder, hiringSeasonNote } from './hiring-season';
import { onboardingWeekStrategy, onboardingWeekPlan, onboardingWeekOrder, onboardingWeekEnergyFit, onboardingWeekWarnings, onboardingWeekLadder, onboardingWeekNote } from './onboarding-week';
import { offboardingWeekStrategy, offboardingWeekPlan, offboardingWeekOrder, offboardingWeekEnergyFit, offboardingWeekWarnings, offboardingWeekLadder, offboardingWeekNote } from './offboarding-week';
import { migrationCutoverStrategy, migrationCutoverPlan, migrationCutoverOrder, migrationCutoverEnergyFit, migrationCutoverWarnings, migrationCutoverLadder, migrationCutoverNote } from './migration-cutover';
import { dataHygieneWeekStrategy, dataHygieneWeekPlan, dataHygieneWeekOrder, dataHygieneWeekEnergyFit, dataHygieneWeekWarnings, dataHygieneWeekLadder, dataHygieneWeekNote } from './data-hygiene-week';
import { securityReviewWeekStrategy, securityReviewWeekPlan, securityReviewWeekOrder, securityReviewWeekEnergyFit, securityReviewWeekWarnings, securityReviewWeekLadder, securityReviewWeekNote } from './security-review-week';
import { blackoutWeekStrategy, blackoutWeekPlan, blackoutWeekOrder, blackoutWeekEnergyFit, blackoutWeekWarnings, blackoutWeekLadder, blackoutWeekNote } from './blackout-week';
import { platformMigrationStrategy, platformMigrationPlan, platformMigrationOrder, platformMigrationEnergyFit, platformMigrationWarnings, platformMigrationLadder, platformMigrationNote } from './platform-migration';
import { dataRetentionAuditStrategy, dataRetentionAuditPlan, dataRetentionAuditOrder, dataRetentionAuditEnergyFit, dataRetentionAuditWarnings, dataRetentionAuditLadder, dataRetentionAuditNote } from './data-retention-audit';
import { knowledgeCleanupStrategy, knowledgeCleanupPlan, knowledgeCleanupOrder, knowledgeCleanupEnergyFit, knowledgeCleanupWarnings, knowledgeCleanupLadder, knowledgeCleanupNote } from './knowledge-cleanup';
import { decisionDebtStrategy, decisionDebtPlan, decisionDebtOrder, decisionDebtEnergyFit, decisionDebtWarnings, decisionDebtLadder, decisionDebtNote } from './decision-debt';
import { dependencyDebtStrategy, dependencyDebtPlan, dependencyDebtOrder, dependencyDebtEnergyFit, dependencyDebtWarnings, dependencyDebtLadder, dependencyDebtNote } from './dependency-debt';
import { attentionReserveStrategy, attentionReservePlan, attentionReserveOrder, attentionReserveEnergyFit, attentionReserveWarnings, attentionReserveLadder, attentionReserveNote } from './attention-reserve';
import { focusFragmentationStrategy, focusFragmentationPlan, focusFragmentationOrder, focusFragmentationEnergyFit, focusFragmentationWarnings, focusFragmentationLadder, focusFragmentationNote } from './focus-fragmentation';
import { contextCarryoverStrategy, contextCarryoverPlan, contextCarryoverOrder, contextCarryoverEnergyFit, contextCarryoverWarnings, contextCarryoverLadder, contextCarryoverNote } from './context-carryover';
import { relocationWeekStrategy, relocationWeekPlan, relocationWeekOrder, relocationWeekEnergyFit, relocationWeekWarnings, relocationWeekLadder, relocationWeekNote } from './relocation-week';
import { launchQuarterStrategy, launchQuarterPlan, launchQuarterOrder, launchQuarterEnergyFit, launchQuarterWarnings, launchQuarterLadder, launchQuarterNote } from './launch-quarter';
import { debtPayoffPlanStrategy, debtPayoffPlanPlan, debtPayoffPlanOrder, debtPayoffPlanEnergyFit, debtPayoffPlanWarnings, debtPayoffPlanLadder, debtPayoffPlanNote } from './debt-payoff-plan';

import type { HorizonScaleValue, MilestoneLadder, RunwayItem, RunwayPlan, RunwayStrategySpec } from '../types';

/** Constraints every runway planner accepts (structural twin of the per-file interfaces). */
export interface RunwayConstraints {
  readonly now: number;
  readonly horizonEnd: number;
  readonly dailySpoons: number;
  readonly meetingLoadMinutes: number;
}

/** A planner turns items plus constraints into a full runway plan. */
export type RunwayPlanner = (items: readonly RunwayItem[], constraints: RunwayConstraints, now: number) => RunwayPlan;

/** Every runway strategy, in registry order. */
export const HORIZON_RUNWAY_STRATEGIES: readonly RunwayStrategySpec[] = [
  weekLadderStrategy,
  monthLadderStrategy,
  quarterLadderStrategy,
  dependencyChainStrategy,
  deadlineBackplanStrategy,
  spoonBudgetWeekStrategy,
  deepWorkReservationStrategy,
  bufferSchedulingStrategy,
  slipForgivingStrategy,
  milestoneFirstStrategy,
  quickWinsFirstStrategy,
  riskFirstStrategy,
  energyMatchedStrategy,
  meetingDensityAwareStrategy,
  handoffAwareStrategy,
  reviewCadenceStrategy,
  momentumStackingStrategy,
  themeWeeksStrategy,
  recoveryWeeksStrategy,
  rolloverHonestStrategy,
  promiseMinimumStrategy,
  visibilityFirstStrategy,
  auditPrepWeekStrategy,
  yearOpenStrategy,
  yearCloseStrategy,
  taxSeasonStrategy,
  conferenceSeasonStrategy,
  hiringSeasonStrategy,
  onboardingWeekStrategy,
  offboardingWeekStrategy,
  migrationCutoverStrategy,
  dataHygieneWeekStrategy,
  securityReviewWeekStrategy,
  blackoutWeekStrategy,
  platformMigrationStrategy,
  dataRetentionAuditStrategy,
  knowledgeCleanupStrategy,
  decisionDebtStrategy,
  dependencyDebtStrategy,
  attentionReserveStrategy,
  focusFragmentationStrategy,
  contextCarryoverStrategy,
  relocationWeekStrategy,
  launchQuarterStrategy,
  debtPayoffPlanStrategy,
];

export const RUNWAY_STRATEGY_COUNT = HORIZON_RUNWAY_STRATEGIES.length;

/** Key to spec lookup. */
export const RUNWAY_REGISTRY: Readonly<Record<string, RunwayStrategySpec>> = {
  "week-ladder": weekLadderStrategy,
  "month-ladder": monthLadderStrategy,
  "quarter-ladder": quarterLadderStrategy,
  "dependency-chain": dependencyChainStrategy,
  "deadline-backplan": deadlineBackplanStrategy,
  "spoon-budget-week": spoonBudgetWeekStrategy,
  "deep-work-reservation": deepWorkReservationStrategy,
  "buffer-scheduling": bufferSchedulingStrategy,
  "slip-forgiving": slipForgivingStrategy,
  "milestone-first": milestoneFirstStrategy,
  "quick-wins-first": quickWinsFirstStrategy,
  "risk-first": riskFirstStrategy,
  "energy-matched": energyMatchedStrategy,
  "meeting-density-aware": meetingDensityAwareStrategy,
  "handoff-aware": handoffAwareStrategy,
  "review-cadence": reviewCadenceStrategy,
  "momentum-stacking": momentumStackingStrategy,
  "theme-weeks": themeWeeksStrategy,
  "recovery-weeks": recoveryWeeksStrategy,
  "rollover-honest": rolloverHonestStrategy,
  "promise-minimum": promiseMinimumStrategy,
  "visibility-first": visibilityFirstStrategy,
  "audit-prep-week": auditPrepWeekStrategy,
  "year-open": yearOpenStrategy,
  "year-close": yearCloseStrategy,
  "tax-season": taxSeasonStrategy,
  "conference-season": conferenceSeasonStrategy,
  "hiring-season": hiringSeasonStrategy,
  "onboarding-week": onboardingWeekStrategy,
  "offboarding-week": offboardingWeekStrategy,
  "migration-cutover": migrationCutoverStrategy,
  "data-hygiene-week": dataHygieneWeekStrategy,
  "security-review-week": securityReviewWeekStrategy,
  "blackout-week": blackoutWeekStrategy,
  "platform-migration": platformMigrationStrategy,
  "data-retention-audit": dataRetentionAuditStrategy,
  "knowledge-cleanup": knowledgeCleanupStrategy,
  "decision-debt": decisionDebtStrategy,
  "dependency-debt": dependencyDebtStrategy,
  "attention-reserve": attentionReserveStrategy,
  "focus-fragmentation": focusFragmentationStrategy,
  "context-carryover": contextCarryoverStrategy,
  "relocation-week": relocationWeekStrategy,
  "launch-quarter": launchQuarterStrategy,
  "debt-payoff-plan": debtPayoffPlanStrategy,
};

/** Planner dispatch: strategy id to plan function. */
export const RUNWAY_PLANNERS: Readonly<Record<string, RunwayPlanner>> = {
  "week-ladder": weekLadderPlan,
  "month-ladder": monthLadderPlan,
  "quarter-ladder": quarterLadderPlan,
  "dependency-chain": dependencyChainPlan,
  "deadline-backplan": deadlineBackplanPlan,
  "spoon-budget-week": spoonBudgetWeekPlan,
  "deep-work-reservation": deepWorkReservationPlan,
  "buffer-scheduling": bufferSchedulingPlan,
  "slip-forgiving": slipForgivingPlan,
  "milestone-first": milestoneFirstPlan,
  "quick-wins-first": quickWinsFirstPlan,
  "risk-first": riskFirstPlan,
  "energy-matched": energyMatchedPlan,
  "meeting-density-aware": meetingDensityAwarePlan,
  "handoff-aware": handoffAwarePlan,
  "review-cadence": reviewCadencePlan,
  "momentum-stacking": momentumStackingPlan,
  "theme-weeks": themeWeeksPlan,
  "recovery-weeks": recoveryWeeksPlan,
  "rollover-honest": rolloverHonestPlan,
  "promise-minimum": promiseMinimumPlan,
  "visibility-first": visibilityFirstPlan,
  "audit-prep-week": auditPrepWeekPlan,
  "year-open": yearOpenPlan,
  "year-close": yearClosePlan,
  "tax-season": taxSeasonPlan,
  "conference-season": conferenceSeasonPlan,
  "hiring-season": hiringSeasonPlan,
  "onboarding-week": onboardingWeekPlan,
  "offboarding-week": offboardingWeekPlan,
  "migration-cutover": migrationCutoverPlan,
  "data-hygiene-week": dataHygieneWeekPlan,
  "security-review-week": securityReviewWeekPlan,
  "blackout-week": blackoutWeekPlan,
  "platform-migration": platformMigrationPlan,
  "data-retention-audit": dataRetentionAuditPlan,
  "knowledge-cleanup": knowledgeCleanupPlan,
  "decision-debt": decisionDebtPlan,
  "dependency-debt": dependencyDebtPlan,
  "attention-reserve": attentionReservePlan,
  "focus-fragmentation": focusFragmentationPlan,
  "context-carryover": contextCarryoverPlan,
  "relocation-week": relocationWeekPlan,
  "launch-quarter": launchQuarterPlan,
  "debt-payoff-plan": debtPayoffPlanPlan,
};

/** Pure ordering dispatch: strategy id to order function. */
export const RUNWAY_ORDERINGS: Readonly<Record<string, (items: readonly RunwayItem[]) => readonly RunwayItem[]>> = {
  "week-ladder": weekLadderOrder,
  "month-ladder": monthLadderOrder,
  "quarter-ladder": quarterLadderOrder,
  "dependency-chain": dependencyChainOrder,
  "deadline-backplan": deadlineBackplanOrder,
  "spoon-budget-week": spoonBudgetWeekOrder,
  "deep-work-reservation": deepWorkReservationOrder,
  "buffer-scheduling": bufferSchedulingOrder,
  "slip-forgiving": slipForgivingOrder,
  "milestone-first": milestoneFirstOrder,
  "quick-wins-first": quickWinsFirstOrder,
  "risk-first": riskFirstOrder,
  "energy-matched": energyMatchedOrder,
  "meeting-density-aware": meetingDensityAwareOrder,
  "handoff-aware": handoffAwareOrder,
  "review-cadence": reviewCadenceOrder,
  "momentum-stacking": momentumStackingOrder,
  "theme-weeks": themeWeeksOrder,
  "recovery-weeks": recoveryWeeksOrder,
  "rollover-honest": rolloverHonestOrder,
  "promise-minimum": promiseMinimumOrder,
  "visibility-first": visibilityFirstOrder,
  "audit-prep-week": auditPrepWeekOrder,
  "year-open": yearOpenOrder,
  "year-close": yearCloseOrder,
  "tax-season": taxSeasonOrder,
  "conference-season": conferenceSeasonOrder,
  "hiring-season": hiringSeasonOrder,
  "onboarding-week": onboardingWeekOrder,
  "offboarding-week": offboardingWeekOrder,
  "migration-cutover": migrationCutoverOrder,
  "data-hygiene-week": dataHygieneWeekOrder,
  "security-review-week": securityReviewWeekOrder,
  "blackout-week": blackoutWeekOrder,
  "platform-migration": platformMigrationOrder,
  "data-retention-audit": dataRetentionAuditOrder,
  "knowledge-cleanup": knowledgeCleanupOrder,
  "decision-debt": decisionDebtOrder,
  "dependency-debt": dependencyDebtOrder,
  "attention-reserve": attentionReserveOrder,
  "focus-fragmentation": focusFragmentationOrder,
  "context-carryover": contextCarryoverOrder,
  "relocation-week": relocationWeekOrder,
  "launch-quarter": launchQuarterOrder,
  "debt-payoff-plan": debtPayoffPlanOrder,
};

/** Energy-fit dispatch: strategy id to fit function. */
export const RUNWAY_ENERGY_FITS: Readonly<Record<string, (items: readonly RunwayItem[], constraints: RunwayConstraints) => number>> = {
  "week-ladder": weekLadderEnergyFit,
  "month-ladder": monthLadderEnergyFit,
  "quarter-ladder": quarterLadderEnergyFit,
  "dependency-chain": dependencyChainEnergyFit,
  "deadline-backplan": deadlineBackplanEnergyFit,
  "spoon-budget-week": spoonBudgetWeekEnergyFit,
  "deep-work-reservation": deepWorkReservationEnergyFit,
  "buffer-scheduling": bufferSchedulingEnergyFit,
  "slip-forgiving": slipForgivingEnergyFit,
  "milestone-first": milestoneFirstEnergyFit,
  "quick-wins-first": quickWinsFirstEnergyFit,
  "risk-first": riskFirstEnergyFit,
  "energy-matched": energyMatchedEnergyFit,
  "meeting-density-aware": meetingDensityAwareEnergyFit,
  "handoff-aware": handoffAwareEnergyFit,
  "review-cadence": reviewCadenceEnergyFit,
  "momentum-stacking": momentumStackingEnergyFit,
  "theme-weeks": themeWeeksEnergyFit,
  "recovery-weeks": recoveryWeeksEnergyFit,
  "rollover-honest": rolloverHonestEnergyFit,
  "promise-minimum": promiseMinimumEnergyFit,
  "visibility-first": visibilityFirstEnergyFit,
  "audit-prep-week": auditPrepWeekEnergyFit,
  "year-open": yearOpenEnergyFit,
  "year-close": yearCloseEnergyFit,
  "tax-season": taxSeasonEnergyFit,
  "conference-season": conferenceSeasonEnergyFit,
  "hiring-season": hiringSeasonEnergyFit,
  "onboarding-week": onboardingWeekEnergyFit,
  "offboarding-week": offboardingWeekEnergyFit,
  "migration-cutover": migrationCutoverEnergyFit,
  "data-hygiene-week": dataHygieneWeekEnergyFit,
  "security-review-week": securityReviewWeekEnergyFit,
  "blackout-week": blackoutWeekEnergyFit,
  "platform-migration": platformMigrationEnergyFit,
  "data-retention-audit": dataRetentionAuditEnergyFit,
  "knowledge-cleanup": knowledgeCleanupEnergyFit,
  "decision-debt": decisionDebtEnergyFit,
  "dependency-debt": dependencyDebtEnergyFit,
  "attention-reserve": attentionReserveEnergyFit,
  "focus-fragmentation": focusFragmentationEnergyFit,
  "context-carryover": contextCarryoverEnergyFit,
  "relocation-week": relocationWeekEnergyFit,
  "launch-quarter": launchQuarterEnergyFit,
  "debt-payoff-plan": debtPayoffPlanEnergyFit,
};

/** Warning dispatch: strategy id to warning function. */
export const RUNWAY_WARNING_FNS: Readonly<Record<string, (items: readonly RunwayItem[], constraints: RunwayConstraints) => readonly string[]>> = {
  "week-ladder": weekLadderWarnings,
  "month-ladder": monthLadderWarnings,
  "quarter-ladder": quarterLadderWarnings,
  "dependency-chain": dependencyChainWarnings,
  "deadline-backplan": deadlineBackplanWarnings,
  "spoon-budget-week": spoonBudgetWeekWarnings,
  "deep-work-reservation": deepWorkReservationWarnings,
  "buffer-scheduling": bufferSchedulingWarnings,
  "slip-forgiving": slipForgivingWarnings,
  "milestone-first": milestoneFirstWarnings,
  "quick-wins-first": quickWinsFirstWarnings,
  "risk-first": riskFirstWarnings,
  "energy-matched": energyMatchedWarnings,
  "meeting-density-aware": meetingDensityAwareWarnings,
  "handoff-aware": handoffAwareWarnings,
  "review-cadence": reviewCadenceWarnings,
  "momentum-stacking": momentumStackingWarnings,
  "theme-weeks": themeWeeksWarnings,
  "recovery-weeks": recoveryWeeksWarnings,
  "rollover-honest": rolloverHonestWarnings,
  "promise-minimum": promiseMinimumWarnings,
  "visibility-first": visibilityFirstWarnings,
  "audit-prep-week": auditPrepWeekWarnings,
  "year-open": yearOpenWarnings,
  "year-close": yearCloseWarnings,
  "tax-season": taxSeasonWarnings,
  "conference-season": conferenceSeasonWarnings,
  "hiring-season": hiringSeasonWarnings,
  "onboarding-week": onboardingWeekWarnings,
  "offboarding-week": offboardingWeekWarnings,
  "migration-cutover": migrationCutoverWarnings,
  "data-hygiene-week": dataHygieneWeekWarnings,
  "security-review-week": securityReviewWeekWarnings,
  "blackout-week": blackoutWeekWarnings,
  "platform-migration": platformMigrationWarnings,
  "data-retention-audit": dataRetentionAuditWarnings,
  "knowledge-cleanup": knowledgeCleanupWarnings,
  "decision-debt": decisionDebtWarnings,
  "dependency-debt": dependencyDebtWarnings,
  "attention-reserve": attentionReserveWarnings,
  "focus-fragmentation": focusFragmentationWarnings,
  "context-carryover": contextCarryoverWarnings,
  "relocation-week": relocationWeekWarnings,
  "launch-quarter": launchQuarterWarnings,
  "debt-payoff-plan": debtPayoffPlanWarnings,
};

/** Ladder dispatch: strategy id to ladder builder. */
export const RUNWAY_LADDERS: Readonly<Record<string, (items: readonly RunwayItem[], now: number) => MilestoneLadder | null>> = {
  "week-ladder": weekLadderLadder,
  "month-ladder": monthLadderLadder,
  "quarter-ladder": quarterLadderLadder,
  "dependency-chain": dependencyChainLadder,
  "deadline-backplan": deadlineBackplanLadder,
  "spoon-budget-week": spoonBudgetWeekLadder,
  "deep-work-reservation": deepWorkReservationLadder,
  "buffer-scheduling": bufferSchedulingLadder,
  "slip-forgiving": slipForgivingLadder,
  "milestone-first": milestoneFirstLadder,
  "quick-wins-first": quickWinsFirstLadder,
  "risk-first": riskFirstLadder,
  "energy-matched": energyMatchedLadder,
  "meeting-density-aware": meetingDensityAwareLadder,
  "handoff-aware": handoffAwareLadder,
  "review-cadence": reviewCadenceLadder,
  "momentum-stacking": momentumStackingLadder,
  "theme-weeks": themeWeeksLadder,
  "recovery-weeks": recoveryWeeksLadder,
  "rollover-honest": rolloverHonestLadder,
  "promise-minimum": promiseMinimumLadder,
  "visibility-first": visibilityFirstLadder,
  "audit-prep-week": auditPrepWeekLadder,
  "year-open": yearOpenLadder,
  "year-close": yearCloseLadder,
  "tax-season": taxSeasonLadder,
  "conference-season": conferenceSeasonLadder,
  "hiring-season": hiringSeasonLadder,
  "onboarding-week": onboardingWeekLadder,
  "offboarding-week": offboardingWeekLadder,
  "migration-cutover": migrationCutoverLadder,
  "data-hygiene-week": dataHygieneWeekLadder,
  "security-review-week": securityReviewWeekLadder,
  "blackout-week": blackoutWeekLadder,
  "platform-migration": platformMigrationLadder,
  "data-retention-audit": dataRetentionAuditLadder,
  "knowledge-cleanup": knowledgeCleanupLadder,
  "decision-debt": decisionDebtLadder,
  "dependency-debt": dependencyDebtLadder,
  "attention-reserve": attentionReserveLadder,
  "focus-fragmentation": focusFragmentationLadder,
  "context-carryover": contextCarryoverLadder,
  "relocation-week": relocationWeekLadder,
  "launch-quarter": launchQuarterLadder,
  "debt-payoff-plan": debtPayoffPlanLadder,
};

/** Usage notes keyed by strategy id. */
export const RUNWAY_NOTES: Readonly<Record<string, string>> = {
  "week-ladder": weekLadderNote,
  "month-ladder": monthLadderNote,
  "quarter-ladder": quarterLadderNote,
  "dependency-chain": dependencyChainNote,
  "deadline-backplan": deadlineBackplanNote,
  "spoon-budget-week": spoonBudgetWeekNote,
  "deep-work-reservation": deepWorkReservationNote,
  "buffer-scheduling": bufferSchedulingNote,
  "slip-forgiving": slipForgivingNote,
  "milestone-first": milestoneFirstNote,
  "quick-wins-first": quickWinsFirstNote,
  "risk-first": riskFirstNote,
  "energy-matched": energyMatchedNote,
  "meeting-density-aware": meetingDensityAwareNote,
  "handoff-aware": handoffAwareNote,
  "review-cadence": reviewCadenceNote,
  "momentum-stacking": momentumStackingNote,
  "theme-weeks": themeWeeksNote,
  "recovery-weeks": recoveryWeeksNote,
  "rollover-honest": rolloverHonestNote,
  "promise-minimum": promiseMinimumNote,
  "visibility-first": visibilityFirstNote,
  "audit-prep-week": auditPrepWeekNote,
  "year-open": yearOpenNote,
  "year-close": yearCloseNote,
  "tax-season": taxSeasonNote,
  "conference-season": conferenceSeasonNote,
  "hiring-season": hiringSeasonNote,
  "onboarding-week": onboardingWeekNote,
  "offboarding-week": offboardingWeekNote,
  "migration-cutover": migrationCutoverNote,
  "data-hygiene-week": dataHygieneWeekNote,
  "security-review-week": securityReviewWeekNote,
  "blackout-week": blackoutWeekNote,
  "platform-migration": platformMigrationNote,
  "data-retention-audit": dataRetentionAuditNote,
  "knowledge-cleanup": knowledgeCleanupNote,
  "decision-debt": decisionDebtNote,
  "dependency-debt": dependencyDebtNote,
  "attention-reserve": attentionReserveNote,
  "focus-fragmentation": focusFragmentationNote,
  "context-carryover": contextCarryoverNote,
  "relocation-week": relocationWeekNote,
  "launch-quarter": launchQuarterNote,
  "debt-payoff-plan": debtPayoffPlanNote,
};

/** The strategy the engine reaches for when nothing else is chosen. */
export const RUNWAY_DEFAULT_STRATEGY = 'deadline-backplan';

/** Plan with one strategy by id; unknown ids plan with the default and say so. */
export function planWithStrategy(strategyId: string, items: readonly RunwayItem[], constraints: RunwayConstraints, now: number): RunwayPlan | null {
  const planner = RUNWAY_PLANNERS[strategyId];
  if (planner) return planner(items, constraints, now);
  const fallback = RUNWAY_PLANNERS[RUNWAY_DEFAULT_STRATEGY];
  if (!fallback) return null;
  const plan = fallback(items, constraints, now);
  return { ...plan, warnings: [...plan.warnings, 'Unknown strategy ' + strategyId + '; planned with the default instead.'] };
}

/** Strategies that serve a given horizon scale. */
export function strategiesForScale(scale: HorizonScaleValue): readonly RunwayStrategySpec[] {
  return HORIZON_RUNWAY_STRATEGIES.filter((strategy) => strategy.scales.includes(scale));
}

/** Prose note for one strategy id, or a stable fallback line. */
export function runwayNoteFor(strategyId: string): string {
  return RUNWAY_NOTES[strategyId] ?? 'No note recorded for this strategy.';
}

/** The default plan, for hosts that just want a sensible runway. */
export function defaultRunwayPlan(items: readonly RunwayItem[], constraints: RunwayConstraints, now: number): RunwayPlan | null {
  return planWithStrategy(RUNWAY_DEFAULT_STRATEGY, items, constraints, now);
}

/** Energy fit of every strategy over one horizon, best first. */
export function energyFitRollup(items: readonly RunwayItem[], constraints: RunwayConstraints): readonly { strategyId: string; energyFit: number }[] {
  const rollup: { strategyId: string; energyFit: number }[] = [];
  for (const strategy of HORIZON_RUNWAY_STRATEGIES) {
    const fit = RUNWAY_ENERGY_FITS[strategy.id];
    if (fit) rollup.push({ strategyId: strategy.id, energyFit: fit(items, constraints) });
  }
  return rollup.sort((a, b) => b.energyFit - a.energyFit);
}

/** The plan with the best energy fit across every strategy. */
export function bestPlanFor(items: readonly RunwayItem[], constraints: RunwayConstraints, now: number): RunwayPlan | null {
  let best: RunwayPlan | null = null;
  for (const strategy of HORIZON_RUNWAY_STRATEGIES) {
    const planner = RUNWAY_PLANNERS[strategy.id];
    if (!planner) continue;
    const plan = planner(items, constraints, now);
    if (best === null || plan.energyFit > best.energyFit) best = plan;
  }
  return best;
}

/** Prose leaderboard of strategies for one horizon. */
export function runwayLeaderboard(items: readonly RunwayItem[], constraints: RunwayConstraints): string {
  const rows = energyFitRollup(items, constraints);
  if (rows.length === 0) return 'No strategies available to rank.';
  const top = rows.slice(0, 3).map((row) => row.strategyId + ' (' + Math.round(row.energyFit * 100) + '%)').join(', ');
  return 'Top fits: ' + top + '; ' + String(rows.length) + ' strategies compared.';
}

/** Scales actually covered by the registry, for coverage checks. */
export function coveredScales(): readonly HorizonScaleValue[] {
  const all: HorizonScaleValue[] = ['today', 'week', 'month', 'quarter'];
  return all.filter((scale) => strategiesForScale(scale).length > 0);
}
