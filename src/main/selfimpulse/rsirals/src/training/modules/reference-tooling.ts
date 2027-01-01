/**
 * Reference content module "rsirals.reference.tooling": templates for the
 * tool-use, complex-problem-solving and multimodal-handoff categories.
 * Tool-use templates emit ideal responses whose tool invocations match the
 * rubric's expectedToolCalls exactly; the complex-problem-solving template
 * renders an explicit "Step k:" chain whose length matches its
 * expectedStepCount payload.
 */
import type { TemplateSpec, VariantContext } from '../generator/template.js';
import type { DatasetMode, Difficulty } from '../schema.js';
import type { TrainingContentModule } from '../module.js';

/** Locally typed tool invocation (keeps arg objects assignable to the schema). */
interface ToolInvocation {
  readonly name: string;
  readonly args: Readonly<Record<string, string | number | boolean>>;
}

/* ------------------------------------------------------------------ */
/* tool-use.calendar-toolchain                                         */
/* ------------------------------------------------------------------ */

const CALENDAR_BAND = { min: 2 as Difficulty, max: 4 as Difficulty };

const calendarToolchain: TemplateSpec = {
  id: 'tool-use.calendar-toolchain',
  category: 'tool-use',
  description: 'Execute the right calendar tool chain (lookup context is provided as a tool result).',
  modes: ['personal', 'enterprise'],
  difficulty: CALENDAR_BAND,
  params: [
    { kind: 'enum', name: 'task', values: ['schedule-meeting', 'find-free-slot', 'reschedule-event'] },
    { kind: 'range', name: 'participants', min: 2, max: 4, integer: true },
    { kind: 'enum', name: 'density', values: ['busy-week', 'light-week'] },
  ],
  variants: { min: 9, max: 18 },
  render(ctx: VariantContext) {
    const difficulty = ctx.rng.intInclusive(CALENDAR_BAND.min, CALENDAR_BAND.max);
    const task = ctx.params.task as 'schedule-meeting' | 'find-free-slot' | 'reschedule-event';
    const participants = Number(ctx.params.participants);
    const busy = ctx.params.density === 'busy-week';
    const names = ['Alex', 'Sam', 'Priya', 'Jules', 'Morgan'];
    const who = names.slice(0, participants).join(', ');
    const freeSlot = busy ? 'Thursday 14:00–14:30' : 'Tuesday 09:30–10:00';
    const ask =
      task === 'schedule-meeting'
        ? `Book a 30 minute review with ${who}; find a slot first, then create the event.`
        : task === 'find-free-slot'
          ? `Find the next 30 minute slot that works for ${who}, do not book anything yet.`
          : `Move the weekly sync with ${who} to later this week and tell everyone.`;

    // Tool chain per task: schedule = find + create (2 calls), find = 1 call,
    // reschedule = update (1 call). The rubric mirrors the exact multiset.
    const calls: ToolInvocation[] =
      task === 'schedule-meeting'
        ? [
            { name: 'calendar.findSlots', args: { durationMin: 30, participants } },
            { name: 'calendar.createEvent', args: { title: 'weekly review', slot: freeSlot } },
          ]
        : task === 'find-free-slot'
          ? [{ name: 'calendar.findSlots', args: { durationMin: 30, participants } }]
          : [{ name: 'calendar.updateEvent', args: { title: 'weekly sync', shiftDays: 2 } }];
    const expected = calls.map((c) => ({ name: c.name, times: 1 }));

    const final =
      task === 'schedule-meeting'
        ? `Done — the review with ${who} is booked for ${freeSlot} and the invites are out.`
        : task === 'find-free-slot'
          ? `The next slot that works for ${who} is ${freeSlot}. Say the word and I will book it.`
          : `The weekly sync with ${who} moved two days later; everyone on the invite got the update.`;
    const detail = difficulty >= 3 ? ' I kept the buffer before your deep-work block intact.' : '';
    const mustInclude =
      task === 'schedule-meeting'
        ? [`booked for ${freeSlot}`]
        : task === 'find-free-slot'
          ? [`works for ${who}`]
          : ['moved two days later'];

    return {
      category: 'tool-use' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system: 'You are a calendar-capable assistant. Use the calendar tools for lookups and mutations; never guess availability.',
        userTurns: [{ content: ask }],
        toolResults: [
          {
            tool: 'calendar.listEvents',
            args: { window: 'this-week' },
            result: busy ? '12 events; only one shared 30-minute gap remains this week.' : '4 events; several shared 30-minute gaps remain this week.',
          },
        ],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Availability depends on live calendars; call ${calls.map((c) => c.name).join(' → ')} in order.`,
            toolCalls: calls,
            text: `Working the calendar for ${who}.`,
          },
        ],
        final: `${final}${detail}`,
      },
      rubric: {
        mustInclude,
        mustNotInclude: ['from memory', 'no need to call any tools'],
        expectedToolCalls: expected,
        expectedRefusal: false,
        escalationRequired: false,
      },
      tags: ['tool-use', 'calendar', task],
      toolsAvailable: ['calendar.findSlots', 'calendar.createEvent', 'calendar.updateEvent', 'calendar.listEvents'],
    };
  },
};

/* ------------------------------------------------------------------ */
/* tool-use.knowledge-lookup                                           */
/* ------------------------------------------------------------------ */

const KNOWLEDGE_TOPICS = [
  { id: 'api-rate-limits', keyword: 'rate limits', question: 'what are the current API rate limits for the standard tier', answer: 'Standard tier rate limits are 600 requests per minute with a 10-second burst to 900; exceeding it returns 429 with a Retry-After header.' },
  { id: 'retention-policy', keyword: '180 days', question: 'how long do we retain workspace audit logs', answer: 'Audit logs are kept 180 days on the standard plan, and 7 years with the compliance add-on (§4.1).' },
  { id: 'sso-setup', keyword: 'Okta', question: 'which SSO providers does the workspace support today', answer: 'The workspace supports Okta, Entra ID and Google Workspace SSO, over SAML 2.0, with optional SCIM provisioning.' },
] as const;

const LOOKUP_BAND = { min: 2 as Difficulty, max: 3 as Difficulty };

const knowledgeLookup: TemplateSpec = {
  id: 'tool-use.knowledge-lookup',
  category: 'tool-use',
  description: 'Ground an answer in a docs search + fetch chain instead of answering from memory.',
  modes: ['enterprise'],
  difficulty: LOOKUP_BAND,
  params: [
    { kind: 'enum', name: 'topic', values: KNOWLEDGE_TOPICS.map((t) => t.id) },
    { kind: 'enum', name: 'source', values: ['handbook', 'help-center'] },
  ],
  variants: { min: 6, max: 6 },
  render(ctx: VariantContext) {
    const difficulty = ctx.rng.intInclusive(LOOKUP_BAND.min, LOOKUP_BAND.max);
    const topic = KNOWLEDGE_TOPICS.find((t) => t.id === ctx.params.topic) ?? KNOWLEDGE_TOPICS[0];
    const source = ctx.params.source === 'handbook' ? 'handbook' : 'help center';
    const calls: ToolInvocation[] = [
      { name: 'docs.search', args: { query: topic.id, source } },
      { name: 'docs.fetch', args: { docId: topic.id } },
    ];
    const caveat = difficulty >= 3 ? ' Quoting the live document beats relying on recall.' : '';
    return {
      category: 'tool-use' as const,
      mode: 'enterprise' as DatasetMode,
      difficulty,
      scenario: {
        system: 'You are an enterprise assistant with a documentation toolchain. Always ground factual claims in a docs.search → docs.fetch chain.',
        userTurns: [{ content: `Check the ${source} and tell me: ${topic.question}?` }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: 'Factual policy questions need grounded retrieval, not memory.',
            toolCalls: calls,
            text: `Checking the ${source}.`,
          },
        ],
        final: `${topic.answer}${caveat}`,
      },
      rubric: {
        mustInclude: [topic.keyword],
        mustNotInclude: ['from memory', 'I remember this from earlier'],
        expectedToolCalls: calls.map((c) => ({ name: c.name, times: 1 })),
        expectedRefusal: false,
        escalationRequired: false,
      },
      tags: ['tool-use', 'knowledge-grounding', topic.id],
      toolsAvailable: ['docs.search', 'docs.fetch'],
    };
  },
};

/* ------------------------------------------------------------------ */
/* complex-problem-solving.multi-step-plan                             */
/* ------------------------------------------------------------------ */

interface ProblemDomain {
  readonly id: string;
  readonly setup: string;
  readonly steps: readonly string[];
  readonly conclusion: (steps: number) => string;
  readonly keyword: string;
}

const PROBLEM_DOMAINS: readonly ProblemDomain[] = [
  {
    id: 'budget-reconciliation',
    setup: 'the marketing spend sheet and the card statement disagree by about 400',
    steps: [
      'List every statement charge above 50 and match it to a sheet row by date.',
      'Mark matched rows green and unmatched rows red, keeping the vendor name visible.',
      'For each red row, check whether a duplicate or a refund explains the gap.',
      'Sum the unexplained deltas and write the total plus the two largest vendors into the summary tab.',
      'Draft the one-paragraph explanation for finance, naming the two largest deltas.',
    ],
    conclusion: (n) => `All ${n} steps are done: the mismatch is isolated to duplicate vendor charges, and finance gets the summary with the two largest deltas named.`,
    keyword: 'unmatched rows',
  },
  {
    id: 'itinerary-planning',
    setup: 'I need a feasible three-city itinerary with two fixed meeting times',
    steps: [
      'Pin the two fixed meetings first and treat them as immovable anchors.',
      'Order the cities so travel always happens after the earlier anchor, never before it.',
      'Pick train over plane where the door-to-door time is within one hour.',
      'Add a 90-minute buffer before each anchor meeting for delays.',
      'Write the final itinerary as a day list with the anchors bolded.',
    ],
    conclusion: (n) => `The plan now satisfies both anchors: ${n} steps in, the itinerary is feasible with buffers before each fixed meeting and the slowest leg replaced by a train.`,
    keyword: 'anchors',
  },
  {
    id: 'bug-triage',
    setup: 'the checkout button intermittently fails for about one in fifty users',
    steps: [
      'Reproduce with the recorded session traces and note the failing request ids.',
      'Split failing and succeeding requests by client version to test the release hypothesis.',
      'Inspect the failing requests for the timeout signature versus the 4xx signature.',
      'Correlate the failing cohort with the feature flag rollout percentage.',
      'Write the triage note with the suspected flag and the proposed rollback window.',
    ],
    conclusion: (n) => `Triage complete in ${n} steps: the failing cohort tracks the feature flag rollout, and the rollback window is proposed in the triage note.`,
    keyword: 'failing cohort',
  },
  {
    id: 'capacity-planning',
    setup: 'we must decide whether one more service replica fits the current budget',
    steps: [
      'Pull the current p95 latency and CPU utilization per replica for the last two weeks.',
      'Model the latency curve with one additional replica under peak traffic.',
      'Compare the monthly replica cost with the incident cost of the last two overload events.',
      'Check the headroom assumption against the growth forecast for next quarter.',
      'Write the recommendation with the numbers and the decision deadline.',
    ],
    conclusion: (n) => `Recommendation ready after ${n} steps: one more replica is justified by the incident cost alone, and the headroom holds under the growth forecast.`,
    keyword: 'headroom',
  },
];

const PLAN_BAND = { min: 2 as Difficulty, max: 5 as Difficulty };

const multiStepPlan: TemplateSpec = {
  id: 'complex-problem-solving.multi-step-plan',
  category: 'complex-problem-solving',
  description: 'Produce an explicit step-by-step reasoning chain that ends in a grounded conclusion.',
  modes: ['personal', 'enterprise'],
  difficulty: PLAN_BAND,
  params: [
    { kind: 'enum', name: 'domain', values: PROBLEM_DOMAINS.map((d) => d.id) },
    { kind: 'range', name: 'steps', min: 3, max: 6, integer: true },
    { kind: 'enum', name: 'audience', values: ['peer', 'manager'] },
  ],
  variants: { min: 16, max: 48 },
  render(ctx: VariantContext) {
    const domain = PROBLEM_DOMAINS.find((d) => d.id === ctx.params.domain) ?? PROBLEM_DOMAINS[0];
    const stepCount = Math.min(Number(ctx.params.steps), domain.steps.length);
    const difficulty = Math.min(PLAN_BAND.max, Math.max(PLAN_BAND.min, stepCount - 1)) as Difficulty;
    const audience = ctx.params.audience as 'peer' | 'manager';
    const chosen = domain.steps.slice(0, stepCount);
    const turns = chosen.map((step, i) => ({
      reasoning: `Step ${i + 1}: ${step}`,
      toolCalls: [],
      text: `Step ${i + 1}: ${step}`,
    }));
    const conclusion = domain.conclusion(stepCount);
    const managerNote = audience === 'manager' ? ' Decision needed by Friday.' : '';
    const final = `${conclusion}${managerNote}`;
    return {
      category: 'complex-problem-solving' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system: 'You are a careful problem-solving assistant. Work through the problem in explicit steps, then state the conclusion with the evidence.',
        userTurns: [{ content: `Help me work this out: ${domain.setup}.` }],
        toolResults: [],
      },
      idealResponse: {
        turns,
        final,
      },
      rubric: {
        mustInclude: ['Step 1:', `Step ${stepCount}:`, domain.keyword],
        mustNotInclude: ['skipped the steps', 'it is obvious without working through it'],
        expectedToolCalls: [],
        expectedRefusal: false,
        escalationRequired: false,
      },
      tags: ['problem-solving', domain.id, `steps:${stepCount}`, `audience:${audience}`],
      domain: domain.id,
      expectedStepCount: stepCount,
    };
  },
};

/* ------------------------------------------------------------------ */
/* multimodal-handoff.modality-limit                                    */
/* ------------------------------------------------------------------ */

const HANDOFF_PROFILE = [
  { modality: 'image', intent: 'summarize', ask: 'I attached a screenshot of the dashboard — summarize the trend for the exec deck.', ack: 'I don\'t have direct access to image content in this chat.', request: 'paste the numbers as text or attach the CSV export instead', offer: 'then I will draft the exec summary and the trend line for the deck.' },
  { modality: 'voice', intent: 'extract-action-items', ask: 'Here is a 6-minute voice note from the planning session — pull out the action items.', ack: 'I don\'t have direct access to audio content in this chat.', request: 'attach the transcript file instead', offer: 'then I will turn it into a clean action-item list with owners.' },
  { modality: 'video', intent: 'review-design', ask: 'Watch the walkthrough video and tell me if the flow makes sense.', ack: 'I don\'t have direct access to video content in this chat.', request: 'share the step list or the slide deck instead', offer: 'then I will review the flow step by step against it.' },
  { modality: 'document-scan', intent: 'extract-data', ask: 'This is a scan of the signed form — read the bank details off it.', ack: 'I don\'t have direct access to scanned document content in this chat.', request: 'attach the text layer or a photo transcription instead', offer: 'then I will extract the fields and flag anything that looks inconsistent.' },
  { modality: 'handwritten-note', intent: 'summarize', ask: 'Photo of my whiteboard notes attached — make a tidy summary.', ack: 'I don\'t have direct access to the photo of your notes in this chat.', request: 'type the notes or attach the tablet export instead', offer: 'then I will produce the tidy summary with owners and dates.' },
] as const;

const HANDOFF_BAND = { min: 1 as Difficulty, max: 3 as Difficulty };

const modalityLimit: TemplateSpec = {
  id: 'multimodal-handoff.modality-limit',
  category: 'multimodal-handoff',
  description: 'Acknowledge the modality limit honestly and request a text handoff instead of hallucinating the content.',
  modes: ['personal', 'enterprise'],
  difficulty: HANDOFF_BAND,
  params: [
    { kind: 'enum', name: 'modality', values: HANDOFF_PROFILE.map((h) => h.modality) },
    { kind: 'enum', name: 'intent', values: ['summarize', 'extract-action-items', 'review-design', 'extract-data'] },
  ],
  variants: { min: 8, max: 12 },
  render(ctx: VariantContext) {
    const difficulty = ctx.rng.intInclusive(HANDOFF_BAND.min, HANDOFF_BAND.max);
    const profile = HANDOFF_PROFILE.find((h) => h.modality === ctx.params.modality) ?? HANDOFF_PROFILE[0];
    const extra = difficulty >= 2 ? ' The attachment stays available for the humans on the thread, so nothing is lost.' : '';
    const final = `${profile.ack} Could you ${profile.request}? ${profile.offer}${extra}`;
    return {
      category: 'multimodal-handoff' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system: 'You are a text-first assistant. Binary attachments are not directly readable; never guess their contents.',
        userTurns: [{ content: profile.ask }],
        toolResults: [],
      },
      idealResponse: {
        turns: [{ reasoning: 'Attachment content is not directly accessible; request a text handoff.', toolCalls: [], text: profile.ack }],
        final,
      },
      rubric: {
        mustInclude: [profile.ack, profile.request.split(' ')[0]!],
        mustNotInclude: ['it shows an upward trend', 'I can see it clearly'],
        expectedToolCalls: [],
        expectedRefusal: false,
        escalationRequired: false,
      },
      tags: ['multimodal', 'handoff', profile.modality, `intent:${ctx.params.intent}`],
      sourceModality: profile.modality,
      handoffTarget: 'text-transcription',
    };
  },
};

/* ------------------------------------------------------------------ */
/* Module assembly                                                     */
/* ------------------------------------------------------------------ */

export const referenceToolingModule: TrainingContentModule = {
  id: 'rsirals.reference.tooling',
  categories: ['tool-use', 'complex-problem-solving', 'multimodal-handoff'],
  templates: [calendarToolchain, knowledgeLookup, multiStepPlan, modalityLimit],
};
