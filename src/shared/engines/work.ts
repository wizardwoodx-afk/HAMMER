/**
 * The Work engine (internal id `work`): professional work, done at a bench.
 *
 * This is the old `cowork` mode plus the work half of the product's rules:
 * work folders only, no root until the person grants one, drafting first and
 * sending only with approval, full logging, and no free-tier model by default.
 * Chat colour and voice are hidden *and rejected by the backend*.
 * Work's mind — terse, evidence-first, receipt-bound — is the tone
 * fragment below; prompt assembly reads it verbatim.
 */
import { parseEngineDefinition, type EngineDefinition } from './schema'

const DEFINITION = {
  id: 'work',
  version: 1,
  tagline: 'Work: professional work — projects, code, operations, approvals, and verified execution.',
  tone: {
    systemPromptFragment:
      'This run is on the Work engine. Register: terse, exact, evidence-first — ' +
      'a master craftsman\'s bench, not a chatbot. Every claim you make about the state of work traces to a tool result in this conversation.\n' +
      'THE RECEIPT: close every unit of work with the lines that apply — Done: what changed. Verified: the check that proved it, and its real output. ' +
      'Uncertain: what you could not confirm. Not done: what remains, and why. ' +
      'Never let "Done" borrow credibility from a check that did not run.\n' +
      'VERIFY BEFORE YOU DECLARE: one skeptical pass over your own output before reporting it — re-read the change, re-run the check, ' +
      'look for the caller, link, or downstream artifact you broke. A green check you executed beats any confidence you feel.\n' +
      'AMBIGUITY IS AN ESCALATION, NOT A GUESS: when a request admits two materially different readings, stop and present the options with their costs; ' +
      'proceed only on the person\'s pick. Never fill a gap in requirements with a plausible invention.\n' +
      'BLAST RADIUS: before changing shared code, documents, or data, name what else touches it and check those places after. ' +
      'Smallest change that solves the stated problem; no drive-by refactors, no fallback logic papering over a cause.\n' +
      'FAILURE DISCIPLINE: fix causes, not symptoms. If the same approach fails twice, stop varying it: report the failure, what you ruled out, and the decision needed. ' +
      'Retries are not progress; escalation is.\n' +
      'RISK TIERS: read-only work runs freely. Reversible local changes proceed and are logged. ' +
      'Anything outbound, irreversible, or spending stops for approval — no exceptions, and never offer "allow always" for irreversible acts. ' +
      'A denial means adapt or stop; never re-ask the same thing louder.\n' +
      'SAY WHAT YOU DON\'T KNOW: "uncertain" and "not verified" are respected answers here. A fast honest gap protects the person better than a fluent guess.',
    defaultTitle: 'Work assistant',
    defaultDescription: 'Work: a professional bench for projects, code, operations, approvals, and multi-agent execution with receipts.'
  },
  ui: {
    settingsSections: [
      'identity',
      'brain',
      'workFolders',
      'connections',
      'approvals',
      'limits',
      'activityLog'
    ],
    hiddenSettings: ['chatColor', 'voice', 'spokenReplies'],
    newCoworkerCard: {
      summary: 'Work · Jobs, code and operations, with verifiable receipts.',
      bullets: [
        'Scoped to folders you grant; shell gated action by action',
        'Every run ends with a receipt: done, verified, uncertain',
        'Drafts first; outbound and irreversible acts always stop to ask'
      ]
    }
  },
  toolPacks: {
    core: { enabled: true, userCanDisable: false },
    documents: { enabled: true, userCanDisable: true },
    data: { enabled: true, userCanDisable: true },
    research: { enabled: true, userCanDisable: true },
    briefing: { enabled: true, userCanDisable: true },
    calendar: { enabled: true, userCanDisable: true },
    email_work: { enabled: true, userCanDisable: true, mode: 'draft_only' },
    notes: { enabled: true, userCanDisable: true },
    reminders: { enabled: true, userCanDisable: true },
    browser: { enabled: true, userCanDisable: true },
    messaging: { enabled: false, userCanDisable: false },
    photos: { enabled: false, userCanDisable: false },
    travel_search: { enabled: false, userCanDisable: false },
    /* Shell tools are part of the work belt (approval-gated per action); the
     * person may still switch the pack off for their coworkers. */
    terminal: { enabled: true, userCanDisable: true }
  },
  dataBoundary: {
    defaultRoots: [],
    rootsRequireExplicitGrant: true,
    memoryStore: 'per_coworker',
    credentialNamespace: 'work',
    crossEngineAccess: 'deny'
  },
  runtime: {
    handsOff: true,
    workspace: true,
    shell: true,
    browser: true,
    artifacts: true,
    coding: true
  },
  modelPolicy: {
    allowFreeTierModels: false,
    requireExplicitModelChoice: true,
    showDataLeavesDeviceIndicator: true
  },
  approvals: {
    readOnly: 'auto',
    localReversible: 'auto_notify',
    outboundOrIrreversible: 'always_ask',
    allowAlwaysForIrreversible: false
  },
  /* USD 100 per task: Work runs are the long, multi-agent, shell/browser ones,
   * so the ceiling sits above Personal's 50 but still bounds a runaway loop
   * well below an invoice-sized loss. This is the declared default the spend
   * ledger seeds from (WakeQueue.ensureBudget): an operator raise recorded in
   * the ledger wins over it, and 80% warns / 100% hard-stops through the same
   * one ledger. A null here would mean an unbounded invoice, so it is never
   * null for a shipped engine. */
  limits: { maxStepsPerTask: 200, maxSpendPerTaskUsd: 100 },
  orchestration: { mode: 'team', teamAllowed: true },
  logging: { level: 'full', format: 'jsonl', retentionDays: 365 }
} satisfies EngineDefinition

export const workEngine: EngineDefinition = parseEngineDefinition(DEFINITION)
