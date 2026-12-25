/** Barrel for the L4 gate module (iron rule #3 regression gate + HITL). */
export {
  RegressionGate,
  type RegressionGateThresholds,
  type RegressionGateInput,
} from './regression-gate.js';
export {
  HumanApprovalGate,
  type ApprovalGateThresholds,
  type ApprovalGateInput,
  type RiskLevel,
} from './approval-gate.js';
export { GateDecisionLog, type DecisionQuery, type DecisionLogEntry } from './decision-log.js';
