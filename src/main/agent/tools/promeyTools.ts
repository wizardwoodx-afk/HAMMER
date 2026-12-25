/**
 * PROPRIETARY - SelfImpulse Promey Native Agent Tools
 * Exposes Promey's Proactive Tandem & HITL capabilities to the agent runtime.
 */

import { promeyEngineBridge } from '../../engine/promeyBridge';
import type { AgentTool, ToolContext, ToolResult } from './types';

export const promeyGenerateBriefTool: AgentTool = {
  name: 'promey_generate_brief',
  title: 'Generate morning brief',
  description: 'Generate an executive proactive morning brief from triage streams and pending approvals.',
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {
      userName: { type: 'string', description: 'Display name to greet in the brief' },
      workspaceName: { type: 'string', description: 'Current workspace or project name' }
    }
  },
  execute: async (args, _ctx?: ToolContext): Promise<ToolResult & Record<string, unknown>> => {
    const userName = typeof args?.userName === 'string' ? args.userName : undefined;
    const workspaceName = typeof args?.workspaceName === 'string' ? args.workspaceName : undefined;

    const brief = promeyEngineBridge.generateMorningBrief(userName, workspaceName);

    const data = {
      status: 'generated',
      briefId: brief.briefId,
      date: brief.date,
      headline: brief.headline,
      summaryMarkdown: brief.summaryMarkdown,
      highPriorityCount: brief.highPriorityItems.length,
      pendingApprovalsCount: brief.pendingApprovals.length
    };

    return {
      content: JSON.stringify(data, null, 2),
      ...data
    };
  }
};

export const promeyTriageStreamTool: AgentTool = {
  name: 'promey_triage_stream',
  title: 'Triage incoming item',
  description: 'Ingest and prioritize an incoming item or event into the triage stream.',
  sideEffect: 'write',
  risk: 'low',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {
      source: { 
        type: 'string', 
        enum: ['workspace', 'git', 'communications', 'calendar', 'system', 'custom'],
        description: 'Originating source of the item' 
      },
      title: { type: 'string', description: 'Brief summary title' },
      content: { type: 'string', description: 'Detailed item content or event description' },
      urgency: { 
        type: 'string', 
        enum: ['critical', 'high', 'normal', 'low'],
        description: 'Urgency tier' 
      },
      category: {
        type: 'string',
        enum: ['action_required', 'review_needed', 'informational', 'background_work']
      }
    },
    required: ['source', 'title', 'content']
  },
  execute: async (args, _ctx?: ToolContext): Promise<ToolResult & Record<string, unknown>> => {
    const item = promeyEngineBridge.triageStream({
      source: (args?.source as 'workspace' | 'git' | 'communications' | 'calendar' | 'system' | 'custom') || 'custom',
      title: String(args?.title || ''),
      content: String(args?.content || ''),
      urgency: (args?.urgency as 'critical' | 'high' | 'normal' | 'low') || 'normal',
      category: (args?.category as 'action_required' | 'review_needed' | 'informational' | 'background_work') || 'action_required'
    });

    const data = {
      status: 'triaged',
      itemId: item.id,
      urgency: item.urgency,
      category: item.category,
      receivedAt: item.receivedAt
    };

    return {
      content: JSON.stringify(data, null, 2),
      ...data
    };
  }
};

export const promeyRequestApprovalTool: AgentTool = {
  name: 'promey_request_approval',
  title: 'Request user approval',
  description: 'Request Human-in-the-Loop approval for a consequential action (Allow Once / Always Allow / Refuse).',
  sideEffect: 'none',
  risk: 'medium',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {
      actionType: { type: 'string', description: 'Type of action (e.g., deploy, external_email, delete_records)' },
      title: { type: 'string', description: 'Human-friendly title for the approval' },
      description: { type: 'string', description: 'Clear explanation of what will happen' },
      targetResource: { type: 'string', description: 'Target system, file, or endpoint' },
      consequenceLevel: { 
        type: 'string', 
        enum: ['low', 'medium', 'high', 'critical'],
        description: 'Severity level' 
      },
      parameters: { type: 'object', description: 'Parameters to execute upon approval' }
    },
    required: ['actionType', 'title', 'description', 'targetResource']
  },
  execute: async (args, _ctx?: ToolContext): Promise<ToolResult & Record<string, unknown>> => {
    const req = promeyEngineBridge.requestApproval({
      actionType: String(args?.actionType || ''),
      title: String(args?.title || ''),
      description: String(args?.description || ''),
      targetResource: String(args?.targetResource || ''),
      consequenceLevel: (args?.consequenceLevel as 'low' | 'medium' | 'high' | 'critical') || 'medium',
      parameters: typeof args?.parameters === 'object' && args?.parameters !== null 
        ? (args.parameters as Record<string, unknown>) 
        : {}
    });

    const data = {
      status: req.autoApproved ? 'auto_approved' : (req.autoRefused ? 'auto_refused' : 'pending_user_decision'),
      approvalId: req.item.id,
      consequenceLevel: req.item.consequenceLevel,
      allowed: req.autoApproved
    };

    return {
      content: JSON.stringify(data, null, 2),
      ...data
    };
  }
};

export const promeyMaskCredentialTool: AgentTool = {
  name: 'promey_mask_credentials',
  title: 'Mask credentials',
  description: 'Mask sensitive passwords, secrets, or API tokens with opaque tokens so they never leak into model transcripts.',
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {
      secretValue: { type: 'string', description: 'The sensitive string to protect' },
      label: { type: 'string', description: 'Optional label (e.g. password, apikey)' }
    },
    required: ['secretValue']
  },
  execute: async (args, _ctx?: ToolContext): Promise<ToolResult & Record<string, unknown>> => {
    const secretValue = String(args?.secretValue || '');
    const label = typeof args?.label === 'string' ? args.label : 'secret';
    const maskedToken = promeyEngineBridge.maskSecret(secretValue, label);

    const data = {
      status: 'masked',
      maskedToken,
      safeForTranscript: true
    };

    return {
      content: JSON.stringify(data, null, 2),
      ...data
    };
  }
};

export const promeyScanDlpTool: AgentTool = {
  name: 'promey_scan_dlp',
  title: 'Scan for secret leaks',
  description: 'Scan outbound text for accidental API key, private key, or payment card leaks.',
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'Text payload to scan before transmission' }
    },
    required: ['text']
  },
  execute: async (args, _ctx?: ToolContext): Promise<ToolResult & Record<string, unknown>> => {
    const text = String(args?.text || '');
    const result = promeyEngineBridge.sanitizeOutbound(text);

    const data = {
      status: 'scanned',
      sanitizedText: result.sanitizedText,
      redactedDlpCount: result.redactedDlpCount,
      leaksPrevented: result.leaksPrevented
    };

    return {
      content: JSON.stringify(data, null, 2),
      ...data
    };
  }
};

export const promeyStreamAgentUiTool: AgentTool = {
  name: 'promey_stream_agent_ui',
  title: 'Stream UI widget',
  description: 'Emit an event-driven Agent UI widget (approval card, status pill, triage card) directly to the user interface.',
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {
      type: { 
        type: 'string', 
        enum: ['approval_card', 'triage_list', 'brief_summary', 'status_pill', 'diff_preview'],
        description: 'Widget type' 
      },
      title: { type: 'string', description: 'Widget title' },
      data: { type: 'object', description: 'Structured widget data' }
    },
    required: ['type', 'title', 'data']
  },
  execute: async (args, _ctx?: ToolContext): Promise<ToolResult & Record<string, unknown>> => {
    const widget = promeyEngineBridge.getKernel().protocol.emitAgentUi({
      type: (args?.type as 'approval_card' | 'triage_list' | 'brief_summary' | 'status_pill' | 'diff_preview') || 'status_pill',
      title: String(args?.title || ''),
      data: typeof args?.data === 'object' && args?.data !== null ? (args.data as Record<string, unknown>) : {}
    });

    const data = {
      status: 'emitted',
      widgetId: widget.widgetId,
      type: widget.type,
      title: widget.title
    };

    return {
      content: JSON.stringify(data, null, 2),
      ...data
    };
  }
};

export const promeyTools: AgentTool[] = [
  promeyGenerateBriefTool,
  promeyTriageStreamTool,
  promeyRequestApprovalTool,
  promeyMaskCredentialTool,
  promeyScanDlpTool,
  promeyStreamAgentUiTool
];
