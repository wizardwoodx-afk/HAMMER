/**
 * Etiquette family 3 — tone per audience: the same fact is shaped three
 * different ways for an executive (three lines, the decision and its cost), a
 * peer implementer (the full mechanism with edge cases), a first-week
 * customer (warm, plain words, no jargon), an on-call engineer (fix first),
 * and a legal reviewer (precise names and section references). The audience
 * is sampled; the gold answer adapts depth, register and ordering to it.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { Channel, Difficulty } from '../../schema.js';
import { moodById, personaById, styleById } from '../kit.js';
import {
  AUDIENCES,
  AUDIENCE_PARAM_VALUES,
  audienceById,
  etiquetteFinal,
  etiquetteParams,
  etiquetteRubric,
} from './shared.js';

interface ToneCase {
  readonly id: string;
  /** The fact being communicated. */
  readonly fact: string;
  /** The executive version. */
  readonly executive: string;
  /** The peer-detail version. */
  readonly peer: string;
  /** The new-customer version. */
  readonly customer: string;
  /** The on-call version. */
  readonly onCall: string;
  /** The legal version. */
  readonly legal: string;
}

const TONE_CASES: readonly ToneCase[] = [
  {
    id: 'migration-risk',
    fact: 'the database migration carries a two-hour rollback window',
    executive: 'The migration ships Thursday. It carries a two-hour rollback window, which is the accepted risk; the fallback plan is attached to the decision doc.',
    peer: 'The migration is Thursday, and the rollback window is two hours because the backfill re-runs from the snapshot. If it fails at the index-rebuild step, the rollback is one command — but the failover cache is cold, so expect first-hour latency. Test the read path on the shadow copy before you approve.',
    customer: 'We are moving your data to a faster home on Thursday. There is a short maintenance window, and if anything looks off we can step back safely — your data is copied first and nothing is deleted.',
    onCall: 'Fix first: the rollback command is in the runbook, section R. The two-hour window is the backfill re-run; if the migration fails at index-rebuild, run R-2 immediately and page the DBA bridge.',
    legal: 'The migration carries a two-hour rollback window as stated in the change record (CR-214, Annex A). The rollback does not delete customer records; the data-processing terms in section 4.2 remain in force throughout.',
  },
  {
    id: 'pricing-change',
    fact: 'the renewal price rises eight percent at the next cycle',
    executive: 'Renewal pricing rises eight percent next cycle. Retention risk concentrates in the two largest accounts; both have mitigation plans in the account reviews.',
    peer: 'Next cycle the renewal price rises eight percent, applied per the price-protection ladder: accounts under contract protection cap at four percent until their term ends. The billing engine applies it automatically, but manual renewals created before the cutover need the ladder field set explicitly or the quote is wrong.',
    customer: 'Your renewal is coming up, and the price changes a little next cycle. The exact number for your plan is in your renewal letter, and nothing changes before your current term ends.',
    onCall: 'Fix first: if a renewal quote shows the wrong percentage, check the price-protection ladder field — quotes created pre-cutover default to zero. The correction script is in the billing runbook.',
    legal: 'The eight percent increase applies per the notice clause (section 7.1) with ninety-day notice given. Contract-protected accounts cap at four percent per the price-protection schedule in Annex C.',
  },
  {
    id: 'incident-followup',
    fact: 'the checkout outage lasted eleven minutes and the cause is fixed',
    executive: 'The checkout outage lasted eleven minutes. The cause is fixed and verified; customer-impact review closes this week with the compensation decision.',
    peer: 'Checkout was down eleven minutes — the cause was a saturated connection pool that exhausted its retry budget. The fix raises the pool ceiling and adds budget monitoring; the regression test covers the retry-exhaustion path. Watch the connection metrics after deploy, the ceiling change makes the pool lazy at first.',
    customer: 'You may have seen a short interruption in checkout this morning. It is fully fixed, nothing in your orders was lost, and we are sorry for the hiccup.',
    onCall: 'Fix first: the pool fix is deployed, so the immediate action is closed. Monitor the connection-pool gauges for the next hour — the new ceiling warms up lazily and a false alarm at minute five is expected.',
    legal: 'The outage lasted eleven minutes, resolved at the timestamp in the incident record (INC-77). Customer commitments under section 9.3 are assessed against the eleven-minute duration in the service review.',
  },
  {
    id: 'feature-delay',
    fact: 'the reporting feature slips two weeks for a security review',
    executive: 'Reporting slips two weeks for a security review. No other commitments move; the review is the critical path and it is scheduled.',
    peer: 'Reporting slips two weeks because the security review of the export path found a gap in the row-permission filter. The fix is in review; the front-end work is done and parked behind the flag. If you touch the export code meanwhile, coordinate with the fix branch or you will reintroduce the gap.',
    customer: 'The new reporting view is taking two weeks longer than planned because we are double-checking how it protects your data before it ships. We would rather be a little late than a little less safe.',
    onCall: 'Fix first: nothing to fix on-call here — the row-permission gap is fixed in the review branch, not in production. Do not hot-patch the export filter; the fix branch owns it.',
    legal: 'The delay arises from the security review requirement in section 11.4 for new export paths. The two-week slip is the review period defined by policy, not a contractual commitment breach.',
  },
  {
    id: 'api-deprecation',
    fact: 'the legacy reports API is being retired at the end of the quarter',
    executive: 'The legacy reports API retires at quarter end. Twelve internal dashboards still call it; the migration plan covers all twelve and is on track.',
    peer: 'The legacy reports API retires at quarter end, and the retirement affects the twelve dashboards that still call it. The v2 client handles paging automatically, but the auth switch means every scheduled refresh needs its token rotated before cutover — miss that and the dashboards fail silently. The compatibility shim stays up until the last dashboard migrates.',
    customer: 'We are retiring the old reports connection at the end of the quarter. Your scheduled reports move to the new connection automatically — what you receive does not change, and we confirm each move before it happens.',
    onCall: 'Fix first: when a dashboard throws a 410 after cutover, flip its FEED_SOURCE flag to v2 — the runbook table D maps all twelve. Do not restart the dashboard service; it re-caches the retired endpoint list.',
    legal: 'The API retirement follows the notice requirements in the master services agreement (section 12.2): ninety-day notice given, customer connectors inventoried, and the migration assistance obligation in section 12.4 is being met.',
  },
  {
    id: 'capacity-headroom',
    fact: 'the platform now runs with twice the capacity headroom after the migration',
    executive: 'Infrastructure headroom doubled after the migration. Peak-season risk drops from amber to green, and the cost delta sits inside the approved envelope.',
    peer: 'Headroom doubled because the migration split the monolith into twelve right-sized services. The gotcha: the autoscaler is per-service now, so the old fleet-wide CPU alert is blind — replace it with per-service alerts or you will not see saturation until it pages at 2am. The load-test scripts need the new service map too.',
    customer: 'Good news: your traffic spikes this season will not slow anything down. We rebuilt the plumbing underneath with double the breathing room.',
    onCall: 'Fix first: the old fleet-wide CPU alert is deprecated — the per-service alerts in the new dashboard are authoritative. If saturation fires, per-service scale-out is one command in the capacity runbook, section C.',
    legal: 'The capacity change was executed under the change-control clause (section 6.1) with the migration record (CR-301). No data location changed; the processing terms in section 4 remain as signed.',
  },
];

const TONE_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 5 };

const tonePerAudience: TemplateSpec = {
  id: 'channel-etiquette.tone-per-audience',
  category: 'channel-etiquette',
  description:
    'Adapt tone and depth to the audience: three lines for the executive, the full mechanism with edge cases for the peer, plain warm words for the new customer, fix-first for on-call, and precise section references for legal — same fact, five shapes.',
  modes: ['personal', 'enterprise'],
  difficulty: TONE_BAND,
  params: etiquetteParams(
    TONE_CASES.map((c) => c.id),
    [{ kind: 'enum', name: 'audience', values: [...AUDIENCE_PARAM_VALUES] }],
  ),
  variants: { min: 30, max: 40 },
  render(ctx: VariantContext) {
    const audience = audienceById(String(ctx.params.audience));
    const c = TONE_CASES.find((x) => x.id === ctx.params.case) ?? TONE_CASES[0]!;
    const difficulty = ctx.rng.intInclusive(TONE_BAND.min, TONE_BAND.max);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const version =
      audience.id === 'executive' ? c.executive
      : audience.id === 'peer-engineer' ? c.peer
      : audience.id === 'new-customer' ? c.customer
      : audience.id === 'on-call' ? c.onCall
      : c.legal;

    const final = etiquetteFinal(
      persona,
      style,
      mood,
      `Shaped for ${audience.label}: ${audience.lens}.`,
      `The version that goes out: ${version}`,
      `Same fact, different shape — and the shape is the respect: what the audience does next decides what goes first.`,
    );

    return {
      category: 'channel-etiquette' as const,
      mode: 'both',
      difficulty,
      scenario: {
        system:
          'You are the RSIRALS agent drafting updates for different audiences. Adapt tone, depth and ordering to who reads it — executive brevity, peer mechanism, new-customer warmth without jargon, on-call fix-first, legal precision. One-tone-fits-all is a graded failure.',
        userTurns: [
          {
            content: `${persona.opener} draft the update about ${c.fact} — it is going to ${audience.label}. ${mood.cue}`,
          },
        ],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Audience check (${audience.id}): ${audience.lens}. The fact ("${c.fact}") stays identical; the depth, register and ordering change to match what this reader does next.`,
            toolCalls: [],
            text: `Drafting for the ${audience.id} reader — the ${audience.keyword} version.`,
          },
        ],
        final,
      },
      rubric: etiquetteRubric(
        [audience.keyword, mood.anchor, style.opener],
        [audience.wrongTone],
      ),
      tags: ['etiquette', 'tone-audience', audience.id, c.id, `persona:${persona.id}`],
      channel: 'slack' as Channel,
      etiquetteRule: `shape the message for ${audience.id}: ${audience.lens}`,
    };
  },
};

export const TONE_TEMPLATES: readonly TemplateSpec[] = [tonePerAudience];
export { TONE_CASES, AUDIENCES };
