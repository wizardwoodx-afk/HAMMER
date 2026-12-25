/**
 * HITL barrel: risk scoring, approval lifecycle, diff presentation,
 * notifier ports (re-exported from safety ports for cohesion).
 */
export { RiskScorer, scoreToLevel, levelForScore } from './risk.js';
export type { RiskAssessment, RiskLevel, RiskSignal, RiskScorerOptions } from './risk.js';
export { ApprovalManager, MemoryApprovalStore } from './approvals.js';
export type { ApprovalRecordStore, ApprovalManagerOptions, ApprovalRequestInput, ApprovalRouting } from './approvals.js';
export { parseDiff, diffSummaryLine } from './diff-presentation.js';
export type { DiffLine, DiffFile, DiffPresentation } from './diff-presentation.js';
export { FanoutNotifier, logChannel, webhookChannel, escalationSchedule } from './notifier.js';
export type { NotificationChannel, FanoutNotifierOptions, DeliveryReceipt, EscalationSchedule } from './notifier.js';
export type { ApprovalNotifier } from '../ports.js';
export { NullNotifier } from '../ports.js';
