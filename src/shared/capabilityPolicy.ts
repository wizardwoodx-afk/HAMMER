/**
 * The capability permission matrix - what an autonomy mode permits, underneath
 * the four user-facing modes.
 *
 * A mode is a promise ("Auto runs routine work"), but a promise needs an
 * enforcement table: which capability runs, which asks, which never runs. This
 * module is that table, shared by the main process (NOMOS policy),
 * the preload bridge and the settings UI so all three read the same answer.
 *
 * The rule the table exists to keep: a mode can never lift a `block`. Blocked
 * capabilities, workspace boundaries, protected locations, identity and the
 * kill switch are decided before the mode is consulted at all.
 */
import type { PermissionMode } from './types'

/** The capabilities a person can reason about, one row each in Advanced permissions. */
export type AutonomyCapability =
  | 'read-files'
  | 'edit-files'
  | 'delete-files'
  | 'terminal'
  | 'install-software'
  | 'internet'
  | 'browser'
  | 'send-email'
  | 'send-messages'
  | 'payments'
  | 'deploy'
  | 'credentials'

export const AUTONOMY_CAPABILITIES: readonly AutonomyCapability[] = [
  'read-files',
  'edit-files',
  'delete-files',
  'terminal',
  'install-software',
  'internet',
  'browser',
  'send-email',
  'send-messages',
  'payments',
  'deploy',
  'credentials'
]

/** Allow runs it, Ask stops for a person, Block never runs it. */
export type CapabilitySetting = 'allow' | 'ask' | 'block'

export const CAPABILITY_SETTINGS: readonly CapabilitySetting[] = ['allow', 'ask', 'block']

/** Sparse user overrides; anything absent falls back to the mode's default. */
export type CapabilityOverrides = Partial<Record<AutonomyCapability, CapabilitySetting>>

export type CapabilityMatrix = Record<AutonomyCapability, CapabilitySetting>

export const CAPABILITY_LABELS: Record<AutonomyCapability, { label: string; hint: string }> = {
  'read-files': { label: 'Read files', hint: 'Open, search and inspect files and folders.' },
  'edit-files': { label: 'Edit files', hint: 'Create or change files in the workspace.' },
  'delete-files': { label: 'Delete files', hint: 'Remove files or folders. Cannot be undone.' },
  terminal: { label: 'Terminal', hint: 'Run commands and scripts on this machine.' },
  'install-software': { label: 'Install software', hint: 'Install apps, plugins and packages.' },
  internet: { label: 'Internet access', hint: 'Fetch pages and call web APIs directly.' },
  browser: { label: 'Browser', hint: 'Drive the in-app browser: open, click, type, scroll.' },
  'send-email': { label: 'Send email', hint: 'Send mail as you through a connected account.' },
  'send-messages': { label: 'Send messages', hint: 'Post to chats, channels and connected messengers.' },
  payments: { label: 'Payments', hint: 'Spend money, credits or quota.' },
  deploy: { label: 'Deploy & publish', hint: 'Publish, release or deploy outward-facing changes.' },
  credentials: { label: 'Access credentials', hint: 'Read or change saved logins, API keys and secrets.' }
}

/**
 * Defaults per mode.
 *
 * - Read only (`plan`): reads, search and browsing pass; everything that
 *   changes anything is blocked. It is the seatbelt mode.
 * - Manual approval (`manual`): every effectful capability asks.
 * - Auto (`auto`): the recommended default - routine editing, browsing and
 *   in-workspace terminals run; anything that leaves the machine, spends,
 *   installs or deletes asks first; payments are blocked.
 * - Full autonomy (`skip`): everything runs except payments (hard block) and
 *   credentials (still asks - a secret is never handed out unattended).
 *
 * The terminal row is "allow within the task's workspace" in Auto and Full:
 * the policy rule refuses to treat it as allowed for a command whose working
 * directory is outside the granted roots.
 */
export const DEFAULT_CAPABILITY_MATRIX: Record<PermissionMode, CapabilityMatrix> = {
  plan: {
    'read-files': 'allow',
    'edit-files': 'block',
    'delete-files': 'block',
    terminal: 'block',
    'install-software': 'block',
    internet: 'allow',
    browser: 'allow',
    'send-email': 'block',
    'send-messages': 'block',
    payments: 'block',
    deploy: 'block',
    credentials: 'block'
  },
  manual: {
    'read-files': 'allow',
    'edit-files': 'ask',
    'delete-files': 'ask',
    terminal: 'ask',
    'install-software': 'ask',
    internet: 'ask',
    browser: 'ask',
    'send-email': 'ask',
    'send-messages': 'ask',
    payments: 'block',
    deploy: 'ask',
    credentials: 'ask'
  },
  auto: {
    'read-files': 'allow',
    'edit-files': 'allow',
    'delete-files': 'ask',
    terminal: 'allow',
    'install-software': 'ask',
    internet: 'allow',
    browser: 'allow',
    'send-email': 'ask',
    'send-messages': 'ask',
    payments: 'block',
    deploy: 'ask',
    credentials: 'ask'
  },
  skip: {
    'read-files': 'allow',
    'edit-files': 'allow',
    'delete-files': 'allow',
    terminal: 'allow',
    'install-software': 'allow',
    internet: 'allow',
    browser: 'allow',
    'send-email': 'allow',
    'send-messages': 'allow',
    payments: 'block',
    deploy: 'allow',
    credentials: 'ask'
  }
}

/** The mode's default for a capability, with any stored override applied. */
export function resolveCapabilitySetting(
  mode: PermissionMode | undefined,
  capability: AutonomyCapability,
  overrides?: CapabilityOverrides | null
): CapabilitySetting {
  const override = overrides?.[capability]
  if (override === 'allow' || override === 'ask' || override === 'block') return override
  return DEFAULT_CAPABILITY_MATRIX[mode ?? 'manual'][capability]
}

/**
 * Which row a tool belongs to. Side effect and NOMOS capability do most of the
 * work; a tool that names a more specific thing (mail, chat, wallet, deploy,
 * vault) wins over the generic mapping because the row is what the person reads.
 */
export function autonomyCapabilityOf(tool: string, sideEffect: 'none' | 'read' | 'write' | 'execute' | 'network'): AutonomyCapability {
  const name = tool.toLowerCase()
  const has = (pattern: RegExp) => pattern.test(name)

  if (has(/pay|purchase|billing|invoice|checkout|spend|wallet|payment|charge|stripe|refund|subscription/)) return 'payments'
  if (has(/credential|vault|secret|api[_-]?key|login|password|oauth|token/)) return 'credentials'
  if (has(/email|mail|smtp|gmail|outlook/)) return 'send-email'
  if (has(/telegram|discord|slack|whatsapp|matrix|channel|message|chat|reply|post_/)) return 'send-messages'
  if (has(/deploy|publish|release|submit|push|ship/)) return 'deploy'
  if (has(/install|marketplace|package|plugin|skill/)) return 'install-software'
  if (has(/delete|remove|trash|wipe/)) return 'delete-files'
  if (sideEffect === 'execute') return 'terminal'
  if (sideEffect === 'network') return 'internet'
  if (has(/browser|page_|navigate|click|scroll|selector/)) return 'browser'
  if (sideEffect === 'write') return 'edit-files'
  if (sideEffect === 'read' || sideEffect === 'none') return 'read-files'
  return 'edit-files'
}
