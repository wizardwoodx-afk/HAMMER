import { modeCapabilities, type ModeCapabilities } from './modes'
import type { TaskMode } from './types'

/**
 * The slash vocabulary, in one place, so both composers gate against the same
 * capability matrix and neither can invent a command the other cannot run.
 * Data only — anything touching IPC stays in the renderer.
 */
export interface SlashCommandSpec {
  id: string
  /** The short name shown on the row. */
  label: string
  /** A few words under the name. */
  detail?: string
  /** Extra words the row answers to that are not in the label. */
  keywords: string
  /** Every capability the current mode must carry; absent means both modes. */
  requires?: readonly (keyof ModeCapabilities)[]
  /** Text typed in place of the token. */
  insert?: string
  /** The runner the host composer must supply; a runnerless row is not shown. */
  run?: SlashRunId
}

export type SlashRunId = 'compact' | 'manage-models' | 'manage-skills' | 'manage-mcp'

export const SLASH_COMMANDS: readonly SlashCommandSpec[] = [
  {
    id: 'hands-off',
    label: 'Hands-off run',
    detail: 'Carries the goal to the end',
    keywords: 'hands off autonomous unattended objective continue worker',
    requires: ['handsOff'],
    /* The literal command, because the main process opens the goal by parsing
       this text. A runner that flipped the task to skip-all-approvals would
       grant full access without being asked for it. */
    insert: '/hands-off '
  },
  {
    id: 'target',
    label: 'Target run',
    detail: 'Research, build, verify',
    keywords: 'target outcome build research verify subagents autonomous',
    requires: ['handsOff'],
    /* The literal command, because the main process opens the run by parsing
       this text (src/main/services/targetMode.ts: /^\/target/). */
    insert: '/target '
  },
  {
    id: 'research',
    label: 'Research a topic',
    detail: 'Sources and a brief',
    keywords: 'research report sources brief',
    requires: ['browser'],
    insert: 'Research: in-depth report on '
  },
  {
    id: 'browser',
    label: 'Browser task',
    detail: 'Pages, UI, docs',
    keywords: 'browser web navigate inspect scrape crawl',
    requires: ['browser'],
    insert: 'Open browser and navigate to: '
  },
  {
    id: 'change-request',
    label: 'File a change request',
    detail: 'Changes ready for review',
    keywords: 'cr git pull request change request branch',
    requires: ['shell', 'workspace'],
    insert: 'Change request for '
  },
  {
    id: 'review-diffs',
    label: 'Review workspace diffs',
    detail: 'Security and regressions',
    keywords: 'review audit diff security git',
    requires: ['shell'],
    insert: 'Review current workspace changes and git diffs'
  },
  {
    id: 'daily-brief',
    label: 'Daily brief',
    detail: 'Morning summary',
    keywords: 'brief morning daily summary',
    insert: 'Generate morning brief'
  },
  {
    id: 'triage',
    label: 'Triage inbox and stream',
    detail: 'Priority and decisions',
    keywords: 'triage inbox stream priority alerts',
    insert: 'Triage inbox and prioritize tasks'
  },
  {
    id: 'manage-models',
    label: 'Manage models',
    detail: 'Provider settings',
    keywords: 'model provider api key settings manage',
    run: 'manage-models'
  },
  {
    id: 'manage-skills',
    label: 'Manage skills',
    detail: 'Skills settings',
    keywords: 'skill install catalog settings manage',
    run: 'manage-skills'
  },
  {
    id: 'manage-mcp',
    label: 'Manage MCP servers',
    detail: 'MCP settings',
    keywords: 'mcp server connector install settings manage',
    run: 'manage-mcp'
  },
  {
    id: 'compact',
    label: 'Compact context',
    detail: 'Fold history, free tokens',
    keywords: 'compact compress context tokens history',
    run: 'compact'
  }
]

/** Only the commands this mode can actually run. */
export function slashCommandsForMode(mode: TaskMode): SlashCommandSpec[] {
  const caps = modeCapabilities(mode)
  return SLASH_COMMANDS.filter((spec) => (spec.requires ?? []).every((key) => caps[key]))
}

/** Label and keywords carry the match; the detail line never does. */
export function matchesSlashCommand(spec: SlashCommandSpec, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return spec.label.toLowerCase().includes(q) || spec.keywords.toLowerCase().includes(q)
}
