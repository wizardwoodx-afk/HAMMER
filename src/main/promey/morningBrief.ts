/**
 * The engine's morning brief: what needs attention today, in one place.
 */

import crypto from 'node:crypto';
import type {
  PromeyMorningBrief,
  PromeyTriageItem,
  PromeyApprovalItem
} from './types';

export class PromeyMorningBriefEngine {
  private briefsHistory: Map<string, PromeyMorningBrief> = new Map();

  /**
   * Synthesize a structured morning brief
   */
  public generateBrief(params: {
    userName?: string;
    workspaceName?: string;
    triageItems: PromeyTriageItem[];
    pendingApprovals: PromeyApprovalItem[];
    recentAccomplishments?: string[];
  }): PromeyMorningBrief {
    const briefId = `brief-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const today = new Date().toISOString().split('T')[0];
    const user = params.userName?.trim() ?? '';
    const workspace = params.workspaceName?.trim() || 'this workspace';
    const greeting = user ? `Good morning, ${user}.` : 'Good morning.';

    const highPriority = params.triageItems.filter(
      (item) => (item.urgency === 'critical' || item.urgency === 'high') && item.status !== 'resolved'
    );

    const headline = highPriority.length > 0
      ? `${greeting} ${highPriority.length} item${highPriority.length === 1 ? '' : 's'} need${highPriority.length === 1 ? 's' : ''} your attention in ${workspace}.`
      : `${greeting} Nothing needs you in ${workspace} right now.`;

    let summaryMarkdown = `## Daily briefing · ${today}\n\n`;
    summaryMarkdown += `**${headline}**\n\n`;

    if (params.pendingApprovals.length > 0) {
      summaryMarkdown += `### Pending approvals (${params.pendingApprovals.length})\n`;
      for (const app of params.pendingApprovals.slice(0, 5)) {
        summaryMarkdown += `* **[${app.consequenceLevel.toUpperCase()}]** ${app.title} — *${app.description}*\n`;
      }
      summaryMarkdown += `\n`;
    }

    if (highPriority.length > 0) {
      summaryMarkdown += `### Critical and high priority (${highPriority.length})\n`;
      for (const item of highPriority.slice(0, 5)) {
        summaryMarkdown += `* **[${item.source}]** ${item.title} — *${item.content}*\n`;
      }
      summaryMarkdown += `\n`;
    }

    if (params.recentAccomplishments && params.recentAccomplishments.length > 0) {
      summaryMarkdown += `### Background progress\n`;
      for (const acc of params.recentAccomplishments) {
        summaryMarkdown += `* ${acc}\n`;
      }
    }

    const brief: PromeyMorningBrief = {
      briefId,
      date: today,
      headline,
      summaryMarkdown,
      highPriorityItems: highPriority,
      pendingApprovals: params.pendingApprovals,
      generatedAt: new Date().toISOString()
    };

    this.briefsHistory.set(briefId, brief);
    return brief;
  }

  public getLatestBrief(): PromeyMorningBrief | undefined {
    const list = Array.from(this.briefsHistory.values());
    return list[list.length - 1];
  }

  public listBriefs(): PromeyMorningBrief[] {
    return Array.from(this.briefsHistory.values());
  }
}
