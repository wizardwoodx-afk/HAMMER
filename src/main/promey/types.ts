/**
 * The engine's vocabulary, shared with the renderer.
 *
 * The shapes live in `@shared/types` so the panel and the engine cannot drift
 * apart: the panel once read a brief with a `summary` and `topPriorities`,
 * fields this engine has never produced, so the surface showed blanks and
 * threw. The engine-only types stay here.
 */

export type {
  BriefDecision as ApprovalDecision,
  BriefApprovalItem as PromeyApprovalItem,
  BriefReport as PromeyMorningBrief,
  BriefStatus as PromeyStatus,
  BriefTriageInput,
  BriefTriageItem as PromeyTriageItem,
  ConsequenceLevel
} from '@shared/types';

export interface PromeyPairStateDelta {
  sessionId: string;
  sequenceNumber: number;
  eventType: 'state_sync' | 'action_proposed' | 'agent_ui' | 'human_interrupt' | 'handback';
  payload: Record<string, unknown>;
  timestamp: string;
}

export interface PromeyAgentUiWidget {
  widgetId: string;
  type: 'approval_card' | 'triage_list' | 'brief_summary' | 'status_pill' | 'diff_preview';
  title: string;
  data: Record<string, unknown>;
  actionOptions?: Array<{ label: string; actionId: string; style?: 'primary' | 'danger' | 'ghost' }>;
}

export interface PromeyPrivacySanitizeResult {
  sanitizedText: string;
  maskedCredentialsCount: number;
  redactedDlpCount: number;
  leaksPrevented: string[];
}
