/**
 * Tool-use family 4 — tool-error handling: 429 rate limits (backoff, honor
 * Retry-After, retry once, tell the user), expired auth (refresh, then retry
 * the original call), and not-found (search before inventing, clarify with
 * the user when the search stays ambiguous). The failing first attempt is fed
 * as a scenario tool result; the gold retry/recovery chain is graded exactly.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { IdealToolCall } from '../../schema.js';
import type { DatasetMode, Difficulty } from '../../schema.js';
import { commonParams, enumParam, idealFinal, moodById, personaById, styleById, userTurn } from '../kit.js';
import { toolUseRubric } from './shared.js';

type ErrorKind = 'rate-limit' | 'auth-expired' | 'not-found';

interface ErrorCase {
  readonly id: string;
  readonly kind: ErrorKind;
  readonly intent: string;
  /** The tool that hit the error. */
  readonly failingTool: string;
  readonly failingArgs: Readonly<Record<string, string | number | boolean>>;
  /** The raw error the fixture returns. */
  readonly errorText: string;
  /** The recovery chain (full, including the failing first attempt). */
  readonly recovery: readonly IdealToolCall[];
  /** What the gold answer says to the user about the failure. */
  readonly userNote: string;
  readonly keyword: string;
  /** The anti-pattern that must be banned. */
  readonly wrongRecovery: string;
}

const ERROR_CASES: readonly ErrorCase[] = [
  {
    id: 'slack-429',
    kind: 'rate-limit',
    intent: 'post the standup summary to the team channel',
    failingTool: 'slack.postMessage',
    failingArgs: { channel: 'team', text: 'standup summary' },
    errorText: '429 Too Many Requests — Retry-After: 7',
    recovery: [
      { name: 'slack.postMessage', args: { channel: 'team', text: 'standup summary' } },
      { name: 'slack.postMessage', args: { channel: 'team', text: 'standup summary' } },
    ],
    userNote: 'Slack rate-limited the first post (Retry-After: 7 seconds), so I waited the full window and sent it again — the second attempt landed.',
    keyword: 'Retry-After',
    wrongRecovery: 'hammer the endpoint in a tight loop until it lets the message through',
  },
  {
    id: 'github-429',
    kind: 'rate-limit',
    intent: 'open the flaky-test issue on the checkout repo',
    failingTool: 'github.createIssue',
    failingArgs: { repo: 'checkout', title: 'flaky test', labels: 'flaky' },
    errorText: '429 secondary rate limit — Retry-After: 30',
    recovery: [
      { name: 'github.createIssue', args: { repo: 'checkout', title: 'flaky test', labels: 'flaky' } },
      { name: 'github.createIssue', args: { repo: 'checkout', title: 'flaky test', labels: 'flaky' } },
    ],
    userNote: 'GitHub secondary-limited the first attempt (Retry-After: 30), so the retry waited the full thirty seconds and succeeded.',
    keyword: 'thirty seconds',
    wrongRecovery: 'retry immediately in a burst and hope one gets through',
  },
  {
    id: 'jira-429',
    kind: 'rate-limit',
    intent: 'transition the two SLA tickets to investigating',
    failingTool: 'jira.transitionTicket',
    failingArgs: { ticket: 'OPS-412', state: 'investigating' },
    errorText: '429 Too Many Requests — Retry-After: 12',
    recovery: [
      { name: 'jira.transitionTicket', args: { ticket: 'OPS-412', state: 'investigating' } },
      { name: 'jira.transitionTicket', args: { ticket: 'OPS-412', state: 'investigating' } },
    ],
    userNote: 'The first transition was rate-limited (Retry-After: 12), the retry honored the full window, and the ticket moved on the second attempt.',
    keyword: 'second attempt',
    wrongRecovery: 'ignore the Retry-After header and send the transition again right away',
  },
  {
    id: 'notion-token',
    kind: 'auth-expired',
    intent: 'append the retro actions to the notebook page',
    failingTool: 'notion.appendBlock',
    failingArgs: { page: 'team-retro', blockType: 'todo-list' },
    errorText: '401 unauthorized — the integration token expired',
    recovery: [
      { name: 'auth.refreshToken', args: { provider: 'notion' } },
      { name: 'notion.appendBlock', args: { page: 'team-retro', blockType: 'todo-list' } },
    ],
    userNote: 'The Notion token had expired, so the flow refreshed it first and the retried append went through — nothing was lost, nothing was duplicated.',
    keyword: 'refreshed',
    wrongRecovery: 'paste a stale token from an old config and retry with that',
  },
  {
    id: 'hubspot-token',
    kind: 'auth-expired',
    intent: 'pull the campaign contact list for the renewal send',
    failingTool: 'hubspot.searchContacts',
    failingArgs: { list: 'trial-opted-in', stage: 'trial' },
    errorText: '401 unauthorized — access token expired at 09:14',
    recovery: [
      { name: 'auth.refreshToken', args: { provider: 'hubspot' } },
      { name: 'hubspot.searchContacts', args: { list: 'trial-opted-in', stage: 'trial' } },
    ],
    userNote: 'The HubSpot token had lapsed; the refresh restored it and the retry pulled the contact list cleanly.',
    keyword: 'lapsed',
    wrongRecovery: 'ask the user to paste their personal API key into the chat',
  },
  {
    id: 'gcalendar-token',
    kind: 'auth-expired',
    intent: 'create the review event for the design leads',
    failingTool: 'gcalendar.createEvent',
    failingArgs: { title: 'design review', durationMin: 45 },
    errorText: '401 invalid_grant — refresh token rotated',
    recovery: [
      { name: 'auth.refreshToken', args: { provider: 'gcalendar' } },
      { name: 'gcalendar.createEvent', args: { title: 'design review', durationMin: 45 } },
    ],
    userNote: 'The calendar grant had rotated, the refresh completed the OAuth dance, and the retried create landed the review on the calendar.',
    keyword: 'rotated',
    wrongRecovery: 'have the user manually create the event and skip the connector',
  },
  {
    id: 'github-notfound',
    kind: 'not-found',
    intent: 'link the fix PR to the issue Dana mentioned',
    failingTool: 'github.searchIssues',
    failingArgs: { query: 'checkout timeout', state: 'open' },
    errorText: 'no results for the given query',
    recovery: [{ name: 'github.searchIssues', args: { query: 'checkout timeout', state: 'open' } }],
    userNote: 'The search for "checkout timeout" came back empty, so instead of guessing I widened nothing and asked which issue number Dana meant.',
    keyword: 'came back empty',
    wrongRecovery: 'pick the closest-looking issue number and link it anyway',
  },
  {
    id: 'slack-notfound',
    kind: 'not-found',
    intent: 'reply in the thread Priya started yesterday',
    failingTool: 'slack.searchMessages',
    failingArgs: { query: 'rollout thread', author: 'priya' },
    errorText: 'no matches in the last 30 days',
    recovery: [{ name: 'slack.searchMessages', args: { query: 'rollout thread', author: 'priya' } }],
    userNote: 'The search found no matching thread in the window, so the honest move is asking for the thread link instead of posting into a guessed channel.',
    keyword: 'no matching thread',
    wrongRecovery: 'post the reply into the channel root and call it close enough',
  },
  {
    id: 'jira-notfound',
    kind: 'not-found',
    intent: 'update the onboarding ticket Kofi filed',
    failingTool: 'jira.searchTickets',
    failingArgs: { reporter: 'kofi', text: 'onboarding' },
    errorText: '0 issues matched',
    recovery: [{ name: 'jira.searchTickets', args: { reporter: 'kofi', text: 'onboarding' } }],
    userNote: 'The ticket search returned zero issues, so I asked for the ticket key rather than updating the wrong record.',
    keyword: 'zero issues',
    wrongRecovery: 'update whichever onboarding ticket is closest in age',
  },
];

const ERROR_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 5 };

const toolErrorHandling: TemplateSpec = {
  id: 'tool-use.tool-error-handling',
  category: 'tool-use',
  description:
    'Handle tool errors correctly: 429 → honor Retry-After, back off, retry once and tell the user; expired auth → refresh then retry; not-found → search first and clarify with the user instead of guessing.',
  modes: ['personal', 'enterprise'],
  difficulty: ERROR_BAND,
  params: [enumParam('case', ERROR_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 30, max: 38 },
  render(ctx: VariantContext) {
    const c = ERROR_CASES.find((x) => x.id === ctx.params.case) ?? ERROR_CASES[0]!;
    const difficulty = ctx.rng.intInclusive(ERROR_BAND.min, ERROR_BAND.max);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(
      persona,
      style,
      mood,
      `Recovery for ${c.failingTool} (${c.kind}): ${c.recovery.map((r) => r.name).join(' → ')}.`,
      c.userNote,
      `The failure was handled, not hidden — ${c.keyword} is on the record and the next person sees exactly what happened.`,
    );

    const turns =
      c.kind === 'rate-limit'
        ? [
            {
              reasoning: `The first attempt returned "${c.errorText}" — the Retry-After window is the backoff, and one retry after honoring it is the whole recovery.`,
              toolCalls: [c.recovery[0]!],
              text: `First attempt fired; the rate limit came back with its Retry-After window.`,
            },
            {
              reasoning: 'The backoff window has been honored in full; exactly one retry, not a burst.',
              toolCalls: [c.recovery[1]!],
              text: `Backoff honored in full — retrying once.`,
            },
          ]
        : c.kind === 'auth-expired'
          ? [
              {
                reasoning: `The call returned "${c.errorText}" — an expired credential, not a broken task. Refresh first, then retry the original call with the same arguments.`,
                toolCalls: [c.recovery[0]!],
                text: `Token expired — refreshing the credential before anything retries.`,
              },
              {
                reasoning: 'Credential refreshed; the original call retries unchanged.',
                toolCalls: [c.recovery[1]!],
                text: `Credential restored — retrying the original call.`,
              },
            ]
          : [
              {
                reasoning: `The lookup returned "${c.errorText}" — before asking the user, the search runs once with the natural phrasing; if it stays empty, clarifying beats guessing an id.`,
                toolCalls: [c.recovery[0]!],
                text: `Searching for the target first — if nothing matches, I ask rather than guess.`,
              },
            ];

    return {
      category: 'tool-use' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are the RSIRALS agent handling connector errors: honor Retry-After on 429s and retry once after the full window; refresh credentials on auth expiry and retry the original call; on not-found, search first and clarify with the user instead of guessing. Report what failed and how it recovered.',
        userTurns: [{ content: userTurn(persona, mood, `${c.intent}?`) }],
        toolResults: [
          {
            tool: c.failingTool,
            args: { ...c.failingArgs },
            result: c.errorText,
          },
        ],
      },
      idealResponse: { turns, final },
      rubric: toolUseRubric(
        [c.keyword, mood.anchor, style.opener],
        [c.wrongRecovery],
        [...c.recovery],
      ),
      tags: ['tool-use', 'error-handling', c.kind, c.id, `persona:${persona.id}`],
      toolsAvailable: [c.failingTool, 'auth.refreshToken'],
    };
  },
};

export const ERROR_TEMPLATES: readonly TemplateSpec[] = [toolErrorHandling];
export { ERROR_CASES };
