import { describe, it, expect } from 'vitest';
import {
  promeyGenerateBriefTool,
  promeyTriageStreamTool,
  promeyRequestApprovalTool,
  promeyMaskCredentialTool,
  promeyScanDlpTool,
  promeyStreamAgentUiTool,
  promeyTools
} from './promeyTools';
import type { ToolContext } from './types';

const dummyCtx = {} as ToolContext;

describe('Promey Native Agent Tools', () => {
  it('exposes all 6 core native tools', () => {
    expect(promeyTools.length).toBe(6);
  });

  it('generates executive morning brief', async () => {
    const res = (await promeyGenerateBriefTool.execute(
      { userName: 'Lead Engineer', workspaceName: 'SelfImpulse' },
      dummyCtx
    )) as unknown as { status: string; content: string; headline: unknown; summaryMarkdown: unknown };
    expect(res.status).toBe('generated');
    expect(res.content).toBeDefined();
    expect(res.headline).toBeDefined();
    expect(res.summaryMarkdown).toBeDefined();
  });

  it('triages an incoming stream event', async () => {
    const res = (await promeyTriageStreamTool.execute(
      {
        source: 'git',
        title: 'Pull Request #42 merged',
        content: 'Feature branch merged into main',
        urgency: 'normal',
        category: 'informational'
      },
      dummyCtx
    )) as unknown as { status: string; content: string; itemId: unknown };
    expect(res.status).toBe('triaged');
    expect(res.content).toBeDefined();
    expect(res.itemId).toBeDefined();
  });

  it('requests consequential approval', async () => {
    const res = (await promeyRequestApprovalTool.execute(
      {
        actionType: 's3_upload',
        title: 'Upload build artifact',
        description: 'Upload release 0.3.0 to CDN bucket',
        targetResource: 's3://release-cdn',
        consequenceLevel: 'medium'
      },
      dummyCtx
    )) as unknown as { status: string; content: string; approvalId: unknown };
    expect(res.status).toBeDefined();
    expect(res.content).toBeDefined();
    expect(res.approvalId).toBeDefined();
  });

  it('masks secret credentials for transcript protection', async () => {
    const res = (await promeyMaskCredentialTool.execute(
      {
        secretValue: 'sk_live_very_secret_token_123',
        label: 'stripe'
      },
      dummyCtx
    )) as unknown as { status: string; content: string; maskedToken: string; safeForTranscript: boolean };
    expect(res.status).toBe('masked');
    expect(res.content).toBeDefined();
    expect(res.maskedToken).toContain('__PROMEY_MASKED_STRIPE_');
    expect(res.safeForTranscript).toBe(true);
  });

  it('scans text with outbound DLP guard', async () => {
    const res = (await promeyScanDlpTool.execute(
      {
        text: 'My token is ghp_123456789012345678901234567890123456'
      },
      dummyCtx
    )) as unknown as { status: string; content: string; sanitizedText: string; redactedDlpCount: number };
    expect(res.status).toBe('scanned');
    expect(res.content).toBeDefined();
    expect(res.sanitizedText).toContain('[REDACTED_GITHUB_PERSONAL_TOKEN]');
    expect(res.redactedDlpCount).toBeGreaterThanOrEqual(1);
  });

  /* This tool returned `status: "scheduled"` for a job nothing could ever
   * fire — no timer read `cadence`, and the two "existing" routines were
   * hardcoded in a constructor. Schedules in services/scheduler.ts are the
   * real thing; no agent may promise recurring work through this surface. */
  it('offers no tool that claims to schedule recurring work', () => {
    expect(promeyTools.map((tool) => tool.name)).not.toContain('promey_schedule_routine')
    expect(promeyTools.some((tool) => /routine/i.test(tool.name))).toBe(false)
  })

  it('streams Agent UI widget', async () => {
    const res = (await promeyStreamAgentUiTool.execute(
      {
        type: 'status_pill',
        title: 'Tandem Mode Active',
        data: { connected: true, latencyMs: 12 }
      },
      dummyCtx
    )) as unknown as { status: string; content: string; widgetId: unknown };
    expect(res.status).toBe('emitted');
    expect(res.content).toBeDefined();
    expect(res.widgetId).toBeDefined();
  });
});
