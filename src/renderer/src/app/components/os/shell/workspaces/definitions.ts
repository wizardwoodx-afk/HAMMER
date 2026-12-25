/**
 * Workspace definitions: what each Engine's workspace puts first.
 *
 * An Engine is a coworker's operating profile (see `@shared/engines`); a
 * Workspace is that engine's face in the shell's navigation. One shell renders
 * both: the table below answers which modules lead, which nav sections show,
 * and which quick actions sit under the header. Components never check an
 * engine id themselves - they read the resolved definition.
 *
 * Every module id here is a real `ModuleId` the shell already routes
 * (`@/lib/types/selfimpulse`), and the shared surfaces (the proactive inbox,
 * the browser, settings and agents) appear in both workspaces. The difference
 * is emphasis and order, never capability: switching workspaces never rewrites
 * an engine, it only selects which coworker is active.
 */
import {
  engineForMode,
  resolveEngine,
  type EngineId,
} from '@shared/engines'
import { NAV_BY_MODULE, SECTION_LABELS } from '@/lib/nav'
import type { ModuleId, NavSection } from '@/lib/types/selfimpulse'

/* ── the shape ─────────────────────────────────────────────────────────── */

/** One row in the sidebar's quick-action cluster. */
export interface WorkspaceQuickAction {
  id: string
  label: string
  /** The module this row opens, when it opens one. */
  module?: ModuleId
  /** A shell action the sidebar runs itself, when the row is not a module. */
  command?: 'search' | 'new-session'
  /** The real shortcut hinted on the row, when one exists. */
  kbd?: string
}

/** Everything the shell needs to draw one engine's workspace. */
export interface WorkspaceDefinition {
  engineId: EngineId
  /** Nav sections in reading order. A section with no module is dropped. */
  sections: readonly NavSection[]
  /** This workspace's modules, in the order its engine leads with. */
  modules: readonly ModuleId[]
  /** The rows under the header: what this workspace puts one click away. */
  quickActions: readonly WorkspaceQuickAction[]
}

/* ── the table ─────────────────────────────────────────────────────────── */

/**
 * Personal leads with everyday-life surfaces: conversations, the proactive
 * inbox, the calendar, notes and files. Work leads with delivery surfaces:
 * documents, spaces, data, research and the terminal belt. Both keep the
 * shared spine (home, sessions, inbox, agents, browser, settings).
 */
export const WORKSPACES: Readonly<Record<EngineId, WorkspaceDefinition>> = {
  personal: {
    engineId: 'personal',
    sections: ['workspace', 'company', 'customize', 'system'],
    modules: [
      'home',
      'desk',
      'sessions',
      'live',
      'proof',
      'inbox',
      'schedule',
      'memory',
      'drive',
      'goals',
      'review',
      'apps',
      'support',
      'agents',
      'browser',
      'connectors',
      'extensions',
      'settings',
      'profile',
      'guide',
      'whatsnew'
    ],
    quickActions: [
      { id: 'home', label: 'Home', module: 'home' },
      { id: 'search', label: 'Search sessions', command: 'search', kbd: '⌘K' },
      { id: 'schedule', label: 'Automations', module: 'schedule' },
      { id: 'new-session', label: 'New session', command: 'new-session' }
    ]
  },
  work: {
    engineId: 'work',
    sections: ['workspace', 'company', 'customize', 'system'],
    modules: [
      'home',
      'desk',
      'sessions',
      'live',
      'proof',
      'inbox',
      'docs',
      'drive',
      'spaces',
      'analytics',
      'review',
      'goals',
      'computer',
      'apps',
      'people',
      'roadmap',
      'activity',
      'security',
      'billing',
      'support',
      'agents',
      'browser',
      'connectors',
      'extensions',
      'settings',
      'profile',
      'guide',
      'whatsnew'
    ],
    quickActions: [
      { id: 'home', label: 'Home', module: 'home' },
      { id: 'search', label: 'Search sessions', command: 'search', kbd: '⌘K' },
      { id: 'documents', label: 'Documents', module: 'docs' },
      { id: 'new-session', label: 'New session', command: 'new-session' }
    ]
  }
}

/** The definition for an engine id; an unknown id resolves like the engine registry does. */
export function workspaceFor(engineId: EngineId | string): WorkspaceDefinition {
  return WORKSPACES[resolveEngine(engineId).id]
}

/* ── identity (badge tones, one record per engine) ────────────────────── */

export interface WorkspaceIdentity {
  /** The engine's dot. */
  dot: string
  /** The badge's border/fill/ink. */
  chip: string
}

export const WORKSPACE_IDENTITY: Readonly<Record<EngineId, WorkspaceIdentity>> = {
  personal: {
    dot: 'bg-muted-foreground/60',
    chip: 'border-border bg-secondary/50 text-muted-foreground'
  },
  work: {
    dot: 'bg-ring',
    chip: 'border-ring/25 bg-ring/10 text-ring'
  }
}

/* ── navigation derivation ────────────────────────────────────────────── */

/** One section of the workspace-scoped module launcher. */
export interface WorkspaceNavSection {
  id: NavSection
  label: string
  modules: ModuleId[]
}

/**
 * The launcher's sections for one workspace: the workspace's module order is
 * kept inside each section, and a section the workspace carries nothing for
 * is dropped instead of rendering an empty heading.
 */
export function workspaceNavSections(workspace: WorkspaceDefinition): WorkspaceNavSection[] {
  return workspace.sections
    .map((id) => ({
      id,
      label: SECTION_LABELS[id] ?? id,
      modules: workspace.modules.filter((module) => NAV_BY_MODULE[module]?.section === id)
    }))
    .filter((section) => section.modules.length > 0)
}

/* ── active engine resolution ─────────────────────────────────────────── */

/**
 * What the shell knows about the active coworker/session. Every field is
 * optional because the bridge may not have answered yet - an unreported
 * signal is skipped, never guessed.
 */
export interface WorkspaceSignals {
  /** A session is open in the main area. */
  sessionOpen: boolean
  /** The open session's task mode ('chat' | 'cowork'), when the backend route is known. */
  sessionMode?: string | null
  /** The coworker answering in the open session. */
  sessionAgentId?: string | null
  /** The coworker picked for the next session. */
  draftAgentId?: string | null
  /** The coworker focused in a module. */
  activeAgentId?: string | null
}

/**
 * The engine the shell is showing. Precedence, most specific first:
 *
 *   1. the open session's task mode (the backend's own record)
 *   2. the open session's coworker
 *   3. the coworker picked for the next session
 *   4. the coworker focused elsewhere
 *   5. personal - the engine every existing record starts as
 *
 * While a session is open it is authoritative: an open session with nothing
 * reported resolves to personal rather than borrowing a stale draft pick.
 */
export function resolveWorkspaceEngine(
  signals: WorkspaceSignals,
  engineOfCoworker: (coworkerId: string) => EngineId | undefined
): EngineId {
  if (signals.sessionOpen) {
    if (signals.sessionMode) return engineForMode(signals.sessionMode)
    const fromSession = signals.sessionAgentId
      ? engineOfCoworker(signals.sessionAgentId)
      : undefined
    return fromSession ?? 'personal'
  }
  const fromDraft = signals.draftAgentId
    ? engineOfCoworker(signals.draftAgentId)
    : undefined
  if (fromDraft) return fromDraft
  const fromActive = signals.activeAgentId
    ? engineOfCoworker(signals.activeAgentId)
    : undefined
  return fromActive ?? 'personal'
}
