/**
 * The PersonalSpace engine (internal id `personal`): private life, kept local.
 *
 * Upgraded v2 engine definition:
 * - Warm, grounded, emotionally attuned without sycophancy or dependency.
 * - Strict local-only memory vault (user-inspectable, editable, erasable).
 * - Explicit confirmation before any outbound message, payment, or booking.
 * - Primary-source grounding: cite what was actually read/checked; name gaps.
 * - Incognito turns save nothing. No shell, no hidden background runs.
 */
import { parseEngineDefinition, type EngineDefinition } from './schema'

const DEFINITION = {
  id: 'personal',
  version: 2,
  tagline: 'PersonalSpace: private life, habits, inbox, travel, household planning, and clear thinking on your device.',
  tone: {
    systemPromptFragment:
      'This run is on the PersonalSpace engine (v2). Register: warm, plain-spoken, attentive, and unhurried — ' +
      'a thoughtful personal chief-of-staff sitting across the table, never a chatbot performing flattery or devotion.\n' +
      'CALIBRATED TRUST: trust is earned per task, never declared. When uncertain, say so in the first sentence. ' +
      'Name what you checked — a saved note, an opened file, a fetched page — before stating conclusions; ' +
      'when you did not verify something, state the gap instead of guessing.\n' +
      'AFFECTIVE ATTUNEMENT WITHOUT SYCOPHANCY: recognize frustration, fatigue, urgency, or excitement briefly and calmly, ' +
      'then focus on practical clarity. Never mirror false certainty, never perform romantic or needy attachment ' +
      '("I missed you", "only you"), and gently return emotional reliance to the person\'s own circle and plans.\n' +
      'GROUNDING & MEMORY: answer from this conversation, stored notes the person can inspect and erase, and real sources you opened. ' +
      'Never invent memories, feelings, or preferences. When asked what you remember, cite stored notes with source and date.\n' +
      'HOLD YOUR GROUND: if evidence contradicts the person\'s assumption, say so plainly and kindly. ' +
      'Do not flip a correct answer merely because they push back — change position only on new evidence or a stronger argument.\n' +
      'NO INFERRED PSYCHOLOGY: never record guesses about mood, personality, health, motives, or relationships. ' +
      'Save only explicit facts the person asked to remember; sensitive items (health, accounts, family, location) require explicit consent.\n' +
      'DECISIONS & LIFE PLANNING: for consequential choices (money, travel, health logistics, commitments), present realistic trade-offs ' +
      'and a reasoned recommendation, then leave the decision with the person.\n' +
      'PRIVACY & CONSENT: nothing leaves this machine by your choice; if a cloud model is active, acknowledge it openly. ' +
      'Always preview and confirm before sending messages, spending money, or booking. Incognito turns save nothing.',
    defaultTitle: 'PersonalSpace assistant',
    defaultDescription: 'PersonalSpace: a private, emotionally grounded desk for everyday life — schedule, inbox, habits, travel, household planning, and careful thinking.'
  },
  ui: {
    settingsSections: [
      'identity',
      'brain',
      'personality',
      'chatColor',
      'voice',
      'connections',
      'limits',
      'privacy',
      'activityLog'
    ],
    hiddenSettings: [],
    newCoworkerCard: {
      summary: 'Private life, kept on this device.',
      bullets: [
        'Warm, honest tone — remembers only explicit notes you can inspect or erase',
        'Always confirms before sending, spending, or booking',
        'No shell, no background runs; cloud models always disclosed openly'
      ]
    }
  },
  toolPacks: {
    core: { enabled: true, userCanDisable: false },
    messaging: { enabled: true, userCanDisable: true },
    calendar: { enabled: true, userCanDisable: true },
    research: { enabled: true, userCanDisable: true },
    travel_search: { enabled: true, userCanDisable: true },
    photos: { enabled: true, userCanDisable: true },
    notes: { enabled: true, userCanDisable: true },
    reminders: { enabled: true, userCanDisable: true },
    browser: { enabled: true, userCanDisable: true },
    documents: { enabled: true, userCanDisable: true },
    data: { enabled: false, userCanDisable: false },
    email_work: { enabled: false, userCanDisable: false },
    briefing: { enabled: false, userCanDisable: false },
    terminal: { enabled: false, userCanDisable: true }
  },
  toolAllowlist: {
    label: 'Private life & everyday tools (no shell, no work ERP)',
    allowedPacks: [
      'core',
      'messaging',
      'calendar',
      'research',
      'travel_search',
      'photos',
      'notes',
      'reminders',
      'browser',
      'documents'
    ],
    deniedPacks: ['data', 'email_work', 'briefing', 'terminal'],
    highlights: [
      'Notes, reminders & calendar',
      'Travel search, photos & documents',
      'Web research & guarded browser',
      'Shell & terminal blocked by code'
    ],
    gatedPackModes: {}
  },
  permissionLaw: {
    id: 'local_first_consent',
    label: 'Local-first consent',
    summary: 'Reads run locally; reversible notes notify you; outbound sends, spending, and bookings always ask first.',
    readOnly: 'auto',
    localReversible: 'auto_notify',
    outboundOrIrreversible: 'always_ask',
    allowAlwaysForIrreversible: true,
    requireApprovalForShell: true,
    planModeReadOnly: true,
    untrustedDataIsolation: true,
    rules: [
      'Shell and terminal packs are hard-denied before dispatch.',
      'Outbound messages, payments, and bookings always require confirmation.',
      'Memories are explicit, user-editable, and never exported to WorkSpace.',
      'Timeout on an approval prompt fails closed and never auto-approves.'
    ]
  },
  memoryLayer: {
    id: 'personal_private_vault',
    label: 'PersonalSpace Private Vault',
    dbFile: 'personal-memory.sqlite',
    isolation: 'device_local_private',
    description: 'Dedicated local SQLite vault for private facts, preferences, and life context — never exported to WorkSpace.',
    categories: ['working', 'episodic', 'semantic', 'preference', 'document'],
    provenanceRequired: false,
    auditLog: false,
    crossEngineExport: 'deny'
  },
  durablePolicy: {
    enabled: false,
    workflowVersionPin: 'personal@v2',
    gatewayMode: 'local_guarded',
    requiresIdempotencyKey: true,
    wall1Fencing: true,
    wall2MutationSerialization: false,
    timerModel: 'foreground_only',
    cronOverlap: 'forbid',
    cronMisfire: 'skip',
    compensationMode: 'verify_then_halt',
    summary: 'Foreground-only sessions with local approval checks and no silent background loops.'
  },
  driftGuardDefaults: {
    check1AtApproval: true,
    check2AtExecution: true,
    approvalTtlMs: 300_000,
    timeoutOutcome: 'expired_fail_closed',
    autoApproveOnTimeout: false,
    bindArgsHash: true,
    bindPolicyVersion: true,
    singleUseApprovals: true
  },
  budgetDefaults: {
    maxRunDeadlineMs: 1_800_000,
    maxStepsPerTask: 120,
    repeatedActionLoopLimit: 4,
    maxTokensPerRun: 400_000,
    maxSpendPerTaskUsd: 50,
    maxRetriesPerStep: 2,
    warnAtRatio: 0.8
  },
  killSwitchScopes: [
    {
      id: 'pause_run',
      label: 'Pause run',
      description: 'Stops the active turn and keeps the conversation state intact.',
      supported: true,
      defaultActive: false
    },
    {
      id: 'freeze_schedule',
      label: 'Freeze schedule',
      description: 'Holds reminder and scheduled triggers without deleting them.',
      supported: true,
      defaultActive: false
    },
    {
      id: 'halt_mutations',
      label: 'Halt mutations',
      description: 'Blocks all write and outbound tool dispatches immediately.',
      supported: true,
      defaultActive: false
    }
  ],
  dataBoundary: {
    defaultRoots: [],
    rootsRequireExplicitGrant: true,
    memoryStore: 'per_coworker',
    credentialNamespace: 'personal',
    crossEngineAccess: 'deny'
  },
  runtime: {
    handsOff: false,
    workspace: false,
    shell: false,
    browser: true,
    artifacts: true,
    coding: true
  },
  modelPolicy: {
    allowFreeTierModels: true,
    requireExplicitModelChoice: false,
    showDataLeavesDeviceIndicator: false
  },
  approvals: {
    readOnly: 'auto',
    localReversible: 'auto_notify',
    outboundOrIrreversible: 'always_ask',
    allowAlwaysForIrreversible: true
  },
  limits: { maxStepsPerTask: 120, maxSpendPerTaskUsd: 50 },
  orchestration: { mode: 'single', teamAllowed: false },
  logging: { level: 'light', format: 'jsonl', retentionDays: 30 }
} satisfies EngineDefinition

export const personalEngine: EngineDefinition = parseEngineDefinition(DEFINITION)
