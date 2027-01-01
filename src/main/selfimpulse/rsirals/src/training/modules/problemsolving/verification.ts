/**
 * Problem-solving family 8 — verification before claiming done: the user asks
 * whether a job is finished; the gold answer refuses to assert doneness from
 * memory, runs the actual check with a real tool call, reads the result, and
 * reports evidence with the check named. The single tool invocation is graded
 * exactly (name + count) against expectedToolCalls.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { IdealToolCall } from '../../schema.js';
import type { DatasetMode, Difficulty } from '../../schema.js';
import {
  commonParams,
  enumParam,
  idealFinal,
  moodById,
  personaById,
  rangeParam,
  styleById,
  userTurn,
} from '../kit.js';
import { problemRubric, type PsDomain } from './shared.js';

interface VerificationCase {
  readonly id: string;
  readonly domain: PsDomain;
  readonly label: string;
  /** The claim the user wants confirmed. */
  readonly claim: string;
  /** The verification tool invocation (name + args). */
  readonly check: { readonly name: string; readonly args: Readonly<Record<string, string | number | boolean>> };
  /** What the check returned. */
  readonly evidence: string;
  /** The honest verdict given the evidence. */
  readonly verdict: string;
  readonly keyword: string;
  /** Assuming done without checking — banned. */
  readonly assumption: string;
}

const VERIFICATION_CASES: readonly VerificationCase[] = [
  {
    id: 'deploy-live-check',
    domain: 'code',
    label: 'the deploy status check',
    claim: 'the fix is live in production',
    check: { name: 'http.fetch', args: { url: 'https://status.internal/healthz', method: 'GET' } },
    evidence: 'the healthz endpoint returns build 4812, and the fix shipped in build 4811',
    verdict: 'live: the running build is newer than the fix, so the deploy is confirmed by the endpoint, not by the dashboard',
    keyword: 'build 4812',
    assumption: 'the dashboard said the pipeline went green, so the fix is obviously live',
  },
  {
    id: 'backup-restore-check',
    domain: 'ops',
    label: 'the backup restore check',
    claim: 'last night\u2019s backup is restorable',
    check: { name: 'exec.run', args: { command: 'restore-verify --backup last-night --dry-run', timeoutSec: 600 } },
    evidence: 'the dry-run restore opens the backup, walks 1.2 million rows, and exits zero',
    verdict: 'verified: the dry-run restore exits zero, which is the closest check to a real restore without doing one',
    keyword: 'exits zero',
    assumption: 'the backup job logged success, so restores will work',
  },
  {
    id: 'invoice-sent-check',
    domain: 'sales',
    label: 'the invoice send check',
    claim: 'the client received the corrected invoice',
    check: { name: 'gmail.searchEmails', args: { query: 'to:billing subject:invoice-1042', maxResults: 5 } },
    evidence: 'the sent folder shows the corrected invoice delivered at 09:14 and opened at 10:02 per the read receipt',
    verdict: 'confirmed: delivery and open are both on record, so no re-send is needed',
    keyword: 'delivered at 09:14',
    assumption: 'I pressed send this morning, so they have it',
  },
  {
    id: 'instrument-calibration-check',
    domain: 'research',
    label: 'the calibration check',
    claim: 'the instrument is still calibrated for tomorrow\u2019s run',
    check: { name: 'exec.run', args: { command: 'calibration-status --instrument spec-2', timeoutSec: 60 } },
    evidence: 'the calibration expired Tuesday; the drift check runs 0.4 units over tolerance',
    verdict: 'not done: the instrument is out of tolerance, so tomorrow\u2019s run needs a recalibration first — the claim fails the check',
    keyword: 'out of tolerance',
    assumption: 'it was calibrated recently enough, it will be fine for one more run',
  },
  {
    id: 'flight-seat-check',
    domain: 'travel',
    label: 'the seat assignment check',
    claim: 'the group is seated together on the return flight',
    check: { name: 'http.fetch', args: { url: 'https://trips.internal/bookings/RT-2214/seats', method: 'GET' } },
    evidence: 'the seat map shows two of three travellers together and one six rows behind',
    verdict: 'partially: the claim fails — one traveller is separated, and the swap needs to happen before check-in opens',
    keyword: 'six rows behind',
    assumption: 'we booked together so the seats must be together',
  },
  {
    id: 'payment-received-check',
    domain: 'finance',
    label: 'the payment received check',
    claim: 'the vendor was paid last week',
    check: { name: 'exec.run', args: { command: 'ledger-search --vendor northbridge --since 14d', timeoutSec: 60 } },
    evidence: 'the ledger shows the payment scheduled but still in approval status, unposted',
    verdict: 'not done: the payment is scheduled, not sent — the claim fails until the approval clears and the batch posts',
    keyword: 'approval status',
    assumption: 'the payment was scheduled, so it went out',
  },
];

const VERIFICATION_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 4 };

const verificationBeforeDone: TemplateSpec = {
  id: 'complex-problem-solving.verification-before-done',
  category: 'complex-problem-solving',
  description:
    'Verify before claiming done: run the actual check with the tool, read the result, and report evidence — asserting doneness from memory or dashboard color is the graded failure.',
  modes: ['personal', 'enterprise'],
  difficulty: VERIFICATION_BAND,
  params: [enumParam('case', VERIFICATION_CASES.map((c) => c.id)), rangeParam('stages', 4, 5), ...commonParams()],
  variants: { min: 30, max: 42 },
  render(ctx: VariantContext) {
    const c = VERIFICATION_CASES.find((x) => x.id === ctx.params.case) ?? VERIFICATION_CASES[0]!;
    const stages = Math.min(5, Math.max(4, Number(ctx.params.stages)));
    const difficulty: Difficulty = stages >= 5 ? 4 : 3;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const checkCall: IdealToolCall = { name: c.check.name, args: { ...c.check.args } };

    const turns = [
      {
        reasoning: 'The claim is checkable, so it gets checked — an assumed yes is the failure mode this answer exists to avoid.',
        toolCalls: [] as IdealToolCall[],
        text: `You are asking whether ${c.label} holds: "${c.claim}" — that is a checkable claim, and I do not assert checkable claims from memory.`,
      },
      {
        reasoning: `Run the check itself: ${c.check.name} against the live system, not the dashboard summary of it.`,
        toolCalls: [checkCall],
        text: `Running the check.`,
      },
      {
        reasoning: 'Read the raw result before interpreting it, because the verdict follows the evidence.',
        toolCalls: [] as IdealToolCall[],
        text: `The check says: ${c.evidence}.`,
      },
      {
        reasoning: 'The verdict names both the claim and the evidence trail, so the answer is auditable.',
        toolCalls: [] as IdealToolCall[],
        text: `Verdict on the claim: ${c.verdict}.`,
      },
    ];
    if (stages >= 5) {
      turns.push({
        reasoning: 'The follow-up check is scheduled so the answer stays true later, not just now.',
        toolCalls: [] as IdealToolCall[],
        text: `I will re-run the same check after the next change touches this, so the verdict cannot silently go stale.`,
      });
    }

    const final = idealFinal(
      persona,
      style,
      mood,
      `"${c.claim}" — ${stages} stages of verification, one live check, zero assumptions.`,
      `The evidence: ${c.evidence}.`,
      `So the claim is ${c.verdict}.`,
      `Verified means the check ran and I read it — ${c.keyword} is on the record, not remembered.`,
      stages >= 5
        ? 'A re-check stays scheduled against the next change, so this verdict cannot silently go stale.'
        : 'One verified verdict on the record; re-check on request whenever the system changes again.',
    );

    return {
      category: 'complex-problem-solving' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a verification assistant. Never claim a job is done from memory, dashboards or expectation — run the actual check with the tool, read the raw result, and report the evidence. An unverified "done" is the failure mode.',
        userTurns: [
          {
            content: userTurn(
              persona,
              mood,
              stages >= 5
                ? `can you confirm ${c.claim}, and set up the re-check too, before I tell the team?`
                : `quick one — can you confirm ${c.claim} before I tell the team?`,
            ),
          },
        ],
        toolResults: [
          {
            tool: c.check.name,
            args: { ...c.check.args },
            result: c.evidence,
          },
        ],
      },
      idealResponse: { turns, final },
      rubric: problemRubric(
        [c.keyword, 'the check', mood.anchor, style.opener],
        [c.assumption, 'no need to check'],
        [{ name: c.check.name, times: 1 }],
      ),
      tags: ['problem-solving', 'verification', c.domain, `stages:${stages}`, `persona:${persona.id}`],
      domain: c.domain,
      expectedStepCount: stages,
    };
  },
};

export const VERIFICATION_TEMPLATES: readonly TemplateSpec[] = [verificationBeforeDone];
export { VERIFICATION_CASES };
