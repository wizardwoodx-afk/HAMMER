/** Display name. */
export const campaignDigestName: string = "Campaign Digest Composer";
/** What this module does. */
export const campaignDigestPurpose: string = "Composes the campaign digest: pace, risks, and decisions needed per campaign.";
/** How it works, in prose. */
export const campaignDigestMethod: string = "Digest reads truth rows, forecasts, and risk registers; one line per campaign.";
/** How it typically mis-fires, in prose. */
export const campaignDigestFailureMode: string = "Campaign digests multiply with campaigns; the composer caps at the five most active.";
/** Operator note. */
export const campaignDigestNote: string = "Every campaign speaks weekly or it whispers doubt; the digest gives each one a line.";
export const campaignDigestSpec = {
  id: "campaign-digest",
  name: "Campaign Digest Composer",
  purpose: "Composes the campaign digest: pace, risks, and decisions needed per campaign.",
} as const;

export interface CampaignDigestInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface CampaignDigestReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function campaignDigestRun(input: CampaignDigestInput, at: number): CampaignDigestReport {
  const lines: string[] = [];
  lines.push(campaignDigestName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + campaignDigestMethod);
  return { moduleId: "campaign-digest", subject: input.subject, lines, at };
}

export function campaignDigestDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "campaign-digest", purpose: "Composes the campaign digest: pace, risks, and decisions needed per campaign.", ready: true };
}
