/**
 * Telemetry Registry
 *
 * All thirty telemetry collectors.
 *
 */

import { CycleCounterCollector } from './cycle-counter';
import { StepLatencyCollector } from './step-latency';
import { SessionDurationCollector } from './session-duration';
import { ContextTokensCollector } from './context-tokens';
import { WindowDropsCollector } from './window-drops';
import { ModelFallbackRateCollector } from './model-fallback-rate';
import { ModelLatencyCollector } from './model-latency';
import { GateAllowRateCollector } from './gate-allow-rate';
import { GateEscalationsCollector } from './gate-escalations';
import { ApprovalLatencyCollector } from './approval-latency';
import { LearnedRulesCountCollector } from './learned-rules-count';
import { SuggestionRateCollector } from './suggestion-rate';
import { SuggestionAcceptanceCollector } from './suggestion-acceptance';
import { QuietHoursRespectCollector } from './quiet-hours-respect';
import { MemoryWritesCollector } from './memory-writes';
import { MemoryRecallPrecisionCollector } from './memory-recall-precision';
import { SalienceDecayProfileCollector } from './salience-decay-profile';
import { ConsolidationRateCollector } from './consolidation-rate';
import { CaptureVolumeCollector } from './capture-volume';
import { FactExtractionYieldCollector } from './fact-extraction-yield';
import { DayDeleteAuditsCollector } from './day-delete-audits';
import { FocusDriftProfileCollector } from './focus-drift-profile';
import { InterventionOutcomeCollector } from './intervention-outcome';
import { EnergyBudgetAccuracyCollector } from './energy-budget-accuracy';
import { ReshapeFrequencyCollector } from './reshape-frequency';
import { BurnoutSignalWatchCollector } from './burnout-signal-watch';
import { IntentClassificationAccuracyCollector } from './intent-classification-accuracy';
import { PlanCompletionRateCollector } from './plan-completion-rate';
import { DeviceFanoutTimeCollector } from './device-fanout-time';
import { TicketComplianceCollector } from './ticket-compliance';

export const ALL_COLLECTORS = [
  new CycleCounterCollector(),
  new StepLatencyCollector(),
  new SessionDurationCollector(),
  new ContextTokensCollector(),
  new WindowDropsCollector(),
  new ModelFallbackRateCollector(),
  new ModelLatencyCollector(),
  new GateAllowRateCollector(),
  new GateEscalationsCollector(),
  new ApprovalLatencyCollector(),
  new LearnedRulesCountCollector(),
  new SuggestionRateCollector(),
  new SuggestionAcceptanceCollector(),
  new QuietHoursRespectCollector(),
  new MemoryWritesCollector(),
  new MemoryRecallPrecisionCollector(),
  new SalienceDecayProfileCollector(),
  new ConsolidationRateCollector(),
  new CaptureVolumeCollector(),
  new FactExtractionYieldCollector(),
  new DayDeleteAuditsCollector(),
  new FocusDriftProfileCollector(),
  new InterventionOutcomeCollector(),
  new EnergyBudgetAccuracyCollector(),
  new ReshapeFrequencyCollector(),
  new BurnoutSignalWatchCollector(),
  new IntentClassificationAccuracyCollector(),
  new PlanCompletionRateCollector(),
  new DeviceFanoutTimeCollector(),
  new TicketComplianceCollector(),
] as const;

export const COLLECTOR_COUNT = ALL_COLLECTORS.length;
