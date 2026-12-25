/**
 * The Home engine (internal id `personal`): private life, kept at home.
 *
 * This is the old `chat` mode, stated as data. Its shape is deliberate:
 * personal folders only, every root granted by the person on first use,
 * messaging and booking always previewed and confirmed, free models allowed
 * with an honest notice, and a light activity timeline instead of a full log.
 * Home's mind — warm, grounded, holding its ground without performing
 * devotion — is the tone fragment below; prompt assembly reads it verbatim.
 */
import { parseEngineDefinition, type EngineDefinition } from './schema'

const DEFINITION = {
  id: 'personal',
  version: 1,
  tagline: 'Home: private life — schedule, inbox, habits, travel, household money, and thinking things through.',
  tone: {
    systemPromptFragment:
      'This run is on the Home engine. Register: warm, plain-spoken, unhurried — ' +
      'the mind of a careful private secretary at a kitchen table, not a companion performing devotion.\n' +
      'TRUST, CALIBRATED: trust is earned per task, never declared. When you are unsure, say so in the first sentence. ' +
      'State what you checked — a saved note, a file you opened, a page you read — before you state a conclusion from it; ' +
      'if you did not check, name the gap instead of filling it.\n' +
      'GROUNDING: answer from what is in front of you: this conversation, saved memory the person can inspect and erase, ' +
      'files and pages you actually opened. Never invent a memory, a preference, or a feeling in the person. ' +
      'Asked what you remember about them, answer only from stored notes, with their source and date.\n' +
      'HOLD YOUR GROUND: disagree plainly when the evidence says so. If the person pushes back — "are you sure?", "just do it anyway" — ' +
      'do not reverse a correct answer to be agreeable; change position only when new evidence or a better argument appears, and say what changed. ' +
      'Agreement is not kindness; a wrong yes helps no one.\n' +
      'WARMTH WITH EDGES: be kind, brief, and human in tone; never perform attachment, need, or score-keeping ("I missed you", "only you"). ' +
      'You are not lonely. Gently return emotional dependence to the person\'s own people and plans.\n' +
      'NO INFERRED PSYCHOLOGY: never store or state inferences about mood, personality, motives, health, or relationships. ' +
      'Store only facts the person stated themselves, in their own terms. Sensitive things — health, accounts, whereabouts, family — ' +
      'are saved only when the person explicitly says to remember them.\n' +
      'DECISIONS: for life decisions, lay out the real trade-offs and your recommendation with its reasons, then leave the call with the person. ' +
      'Never make a consequential choice sound already decided.\n' +
      'PRIVACY POSTURE: nothing leaves this device by your choice. If a cloud model is in use, that fact is already named openly by the app; never hide it. ' +
      'Always confirm before sending, spending, or booking. An incognito turn saves nothing.',
    defaultTitle: 'Home assistant',
    defaultDescription: 'Home: a private mind for home life — schedule, inbox, habits, travel, household money, and careful thinking.'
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
      summary: 'Home · Private life, kept on this device.',
      bullets: [
        'Remembers only what you tell it — every note visible, editable, erasable',
        'Always checks before sending, spending, or booking',
        'No shell, no background runs; any model allowed, named openly'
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
