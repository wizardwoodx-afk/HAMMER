/**
 * The built-in tool space.
 *
 * Every capability the agent drives on its own lives here: web browsers,
 * computer use, the shell, file operations, documents, studio output. They are
 * mechanisms, not preferences. A person reaches them by asking for an outcome —
 * "research this", "fix the build" — never by finding a settings pane named
 * after the machinery.
 *
 * The rule this file encodes, so it cannot drift:
 *
 *  1. a built-in tool group is declared here before it is wired anywhere else;
 *  2. `userVisible` is literal `false` — there is no switch that promotes a
 *     tool into the settings rail;
 *  3. adding a tool means adding a group here and a module beside it, not a
 *     pane in `settingsNav.ts`.
 *
 * The agent's capability catalog (`src/main/agent/tools/toolCatalog.ts`) reads
 * this list to describe what it can activate, which keeps the two from
 * disagreeing about what exists.
 */

export type InbuiltToolGroupId =
  | 'core'
  | 'coding'
  | 'browser'
  | 'documents'
  | 'studio'
  | 'enterprise'
  | 'governance'
  | 'worker'
  | 'automation'

export interface InbuiltToolGroup {
  id: InbuiltToolGroupId
  /** What the group is called when the agent lists it. */
  name: string
  /** One line, written for the model, not for a settings pane. */
  summary: string
  /**
   * Literal `false`. Built-in tools never appear in the settings rail; the
   * union with `true` is deliberately absent so a caller cannot flip it.
   */
  userVisible: false
}

export const INBUILT_TOOL_GROUPS: readonly InbuiltToolGroup[] = [
  {
    id: 'core',
    name: 'Core workspace',
    summary: 'Files, shell, web access, planning, memory, and delegation.',
    userVisible: false
  },
  {
    id: 'coding',
    name: 'Coding and patching',
    summary: 'Chunked reads, symbol outlines, surgical patches, and code repair.',
    userVisible: false
  },
  {
    id: 'browser',
    name: 'Browser',
    summary: 'Anonymous search browser and the credential browser, kept apart.',
    userVisible: false
  },
  {
    id: 'documents',
    name: 'Documents',
    summary: 'Word, PDF, and spreadsheet reads and writes.',
    userVisible: false
  },
  {
    id: 'studio',
    name: 'Studio',
    summary: 'Decks, images, and rendered artifacts.',
    userVisible: false
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    summary: 'Missions, passports, and policy gates.',
    userVisible: false
  },
  {
    id: 'governance',
    name: 'Governance',
    summary: 'Kill switch, approvals, and the signed audit trail.',
    userVisible: false
  },
  {
    id: 'worker',
    name: 'Worker',
    summary: 'Long-running autonomous work with deliverable receipts.',
    userVisible: false
  },
  {
    id: 'automation',
    name: 'Automation',
    summary: 'Scheduled and triggered runs.',
    userVisible: false
  }
] as const

/** Group names for the agent's capability description, core first. */
export function inbuiltGroupNames(excludeCore = false): string[] {
  return INBUILT_TOOL_GROUPS.filter((group) => !(excludeCore && group.id === 'core')).map(
    (group) => group.name
  )
}

/** One group by id, or undefined when the id was never declared. */
export function inbuiltGroup(id: string): InbuiltToolGroup | undefined {
  return INBUILT_TOOL_GROUPS.find((group) => group.id === id)
}
