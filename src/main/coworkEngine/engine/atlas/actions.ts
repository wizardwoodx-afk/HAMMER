// Palette action router and built-in command seeds.

/**
 * The execution half of the command palette. A `PaletteCommandKind` plus its
 * JSON argument template maps onto the optional subsystem facades and the
 * atlas-owned services. Engine-level writes are deliberately not routed here:
 * the router answers `not_routable` rather than becoming a side door around
 * the surfaces that own those decisions.
 *
 * Every branch is total and returns a `PaletteExecutionResult`; nothing here
 * throws at a caller, and every output is JSON-safe.
 */

import type {
  AgentFacade,
  ApprovalQueueFacade,
  JsonObject,
  JsonValue,
  MissionCountFacade,
  PaletteExecutionResult,
  PaletteRisk,
  PinTargetKind,
} from './types';

/** JSON round-trip clamp used for all router outputs. */
function jsonOut(value: unknown): JsonValue {
  try {
    const round: unknown = JSON.parse(JSON.stringify(value ?? null));
    return round as JsonValue;
  } catch {
    return null;
  }
}

/** The narrow service slices the router dispatches to. */
export interface ActionRouterDeps {
  readonly missions?: MissionCountFacade;
  readonly agent?: AgentFacade;
  readonly approvals?: ApprovalQueueFacade;
  readonly pinOps: {
    readonly list: () => readonly {
      readonly id: string;
      readonly kind: PinTargetKind;
      readonly targetId: string;
      readonly label: string | null;
      readonly createdAt: number;
    }[];
    readonly add: (input: {
      readonly kind: PinTargetKind;
      readonly targetId: string;
      readonly label?: string;
    }) => { readonly ok: boolean; readonly message: string };
    readonly remove: (kind: PinTargetKind, targetId: string) => { readonly ok: boolean; readonly message: string };
  };
  readonly noteOps: {
    readonly search: (query: string | undefined) => readonly {
      readonly id: string;
      readonly title: string;
      readonly updatedAt: number;
    }[];
    readonly create: (input: {
      readonly title: string;
      readonly body?: string;
    }) => { readonly ok: boolean; readonly id?: string; readonly message: string };
  };
  readonly dashboard: () => JsonValue;
  readonly timelinePage: (limit: number) => JsonValue;
  readonly onboarding: () => JsonValue;
}

/**
 * Dispatch one command. `args` is the command's argument template, possibly
 * edited for a custom command. Validation is defensive and failures are
 * honest values, never thrown exceptions.
 */
export function executePaletteCommand(
  commandId: string,
  kind: string,
  args: JsonObject,
  deps: ActionRouterDeps,
): PaletteExecutionResult {
  try {
    switch (kind) {
      case 'mission.list':
        return readList(
          commandId,
          deps.missions?.list().map((mission) => ({
            id: mission.id,
            status: mission.status,
            text: mission.goal.text,
            createdAt: mission.createdAt,
          })),
          'missions facade absent — cannot list missions',
        );
      case 'mission.submit':
        return {
          commandId,
          ok: false,
          code: 'not_routable',
          message: 'mission submission routes through the orchestrator surface; atlas does not bypass it',
        };
      case 'mission.control':
        return {
          commandId,
          ok: false,
          code: 'not_routable',
          message: 'mission control routes through the orchestrator surface',
        };
      case 'agent.status':
        return readList(
          commandId,
          deps.agent === undefined ? undefined : [deps.agent.status()],
          'agent facade absent — cannot read status',
        );
      case 'approval.list':
        return readList(
          commandId,
          deps.approvals?.list('pending').map((request) => ({
            id: request.id,
            status: request.status,
            createdAt: request.createdAt,
          })),
          'approvals facade absent — cannot list the queue',
        );
      case 'approval.resolve':
        return {
          commandId,
          ok: false,
          code: 'not_routable',
          message: 'approval decisions route through the approval service surface',
        };
      case 'atlas.dashboard':
        return { commandId, ok: true, message: 'dashboard snapshot generated', output: deps.dashboard() };
      case 'atlas.timeline': {
        const limit = typeof args['limit'] === 'number' ? clampLimit(args['limit'], 50, 200) : 50;
        return { commandId, ok: true, message: 'timeline page generated', output: deps.timelinePage(limit) };
      }
      case 'atlas.onboarding':
        return { commandId, ok: true, message: 'onboarding state read', output: deps.onboarding() };
      case 'atlas.pin': {
        const op = args['op'];
        if (op === 'list') {
          return { commandId, ok: true, message: 'pins listed', output: jsonOut({ pins: deps.pinOps.list() }) };
        }
        if (op === 'add') {
          const kind = args['kind'];
          const targetId = args['targetId'];
          if (typeof kind !== 'string' || typeof targetId !== 'string' || targetId.length === 0) {
            return { commandId, ok: false, code: 'validation', message: 'pin add requires kind and targetId' };
          }
          const result = deps.pinOps.add({
            kind: kind as PinTargetKind,
            targetId,
            ...(typeof args['label'] === 'string' ? { label: args['label'] } : {}),
          });
          return result.ok
            ? { commandId, ok: true, message: result.message }
            : { commandId, ok: false, code: 'pin_rejected', message: result.message };
        }
        if (op === 'remove') {
          const kind = args['kind'];
          const targetId = args['targetId'];
          if (typeof kind !== 'string' || typeof targetId !== 'string') {
            return { commandId, ok: false, code: 'validation', message: 'pin remove requires kind and targetId' };
          }
          const result = deps.pinOps.remove(kind as PinTargetKind, targetId);
          return result.ok
            ? { commandId, ok: true, message: result.message }
            : { commandId, ok: false, code: 'pin_missing', message: result.message };
        }
        return { commandId, ok: false, code: 'validation', message: `unsupported pin op: ${String(op)}` };
      }
      case 'atlas.note': {
        const op = args['op'];
        if (op === 'search') {
          const query = typeof args['query'] === 'string' ? args['query'] : undefined;
          return { commandId, ok: true, message: 'notes searched', output: jsonOut({ notes: deps.noteOps.search(query) }) };
        }
        if (op === 'create') {
          const title = args['title'];
          if (typeof title !== 'string' || title.trim().length === 0) {
            return { commandId, ok: false, code: 'validation', message: 'note create requires a title' };
          }
          const result = deps.noteOps.create({
            title: title.trim(),
            ...(typeof args['body'] === 'string' ? { body: args['body'] } : {}),
          });
          return result.ok
            ? { commandId, ok: true, message: result.message, output: { noteId: result.id ?? null } }
            : { commandId, ok: false, code: 'note_rejected', message: result.message };
        }
        return { commandId, ok: false, code: 'validation', message: `unsupported note op: ${String(op)}` };
      }
      case 'custom':
        return {
          commandId,
          ok: false,
          code: 'not_routable',
          message: 'custom commands are inert templates; point them at a supported namespace action',
        };
      default:
        return {
          commandId,
          ok: false,
          code: 'unknown_kind',
          message: `command kind "${kind}" is not routable`,
        };
    }
  } catch (error) {
    return {
      commandId,
      ok: false,
      code: 'dispatch_error',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Clamp a limit into `[1, max]`. */
function clampLimit(value: number, fallback: number, max: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.floor(value), 1), max);
}

/** Shared shape for read-kind results (null-safe honest absence). */
function readList(
  commandId: string,
  items: readonly JsonValue[] | undefined,
  absentMessage: string,
): PaletteExecutionResult {
  if (items === undefined) {
    return { commandId, ok: false, code: 'facade_absent', message: absentMessage };
  }
  return { commandId, ok: true, message: `${items.length} item(s)`, output: jsonOut({ items }) };
}

/* -------------------------------------------------------------------------- */
/* Built-in command seeds                                                     */
/* -------------------------------------------------------------------------- */

/** Checked shape for one built-in command seed. */
export interface BuiltInCommandSpec {
  readonly id: string;
  readonly label: string;
  readonly group: string;
  readonly kind: string;
  readonly args: JsonObject;
  readonly keywords: readonly string[];
  readonly shortcut: string | null;
  readonly risk: PaletteRisk;
}

const BUILT_IN_SEEDS: readonly BuiltInCommandSpec[] = [
  {
    id: 'atlas.palette.mission.list',
    label: 'List missions',
    group: 'Missions',
    kind: 'mission.list',
    args: {},
    keywords: ['missions', 'queue', 'active'],
    shortcut: null,
    risk: 'read',
  },
  {
    id: 'atlas.palette.mission.submit',
    label: 'New mission',
    group: 'Missions',
    kind: 'mission.submit',
    args: {},
    keywords: ['goal', 'launch', 'compose', 'start'],
    shortcut: 'N',
    risk: 'write',
  },
  {
    id: 'atlas.palette.mission.control',
    label: 'Control mission',
    group: 'Missions',
    kind: 'mission.control',
    args: {},
    keywords: ['pause', 'cancel', 'resume', 'replan'],
    shortcut: null,
    risk: 'write',
  },
  {
    id: 'atlas.palette.agent.status',
    label: 'Inspect agent status',
    group: 'Agent',
    kind: 'agent.status',
    args: {},
    keywords: ['state', 'queue', 'status'],
    shortcut: null,
    risk: 'read',
  },
  {
    id: 'atlas.palette.approval.list',
    label: 'Open approval queue',
    group: 'Approvals',
    kind: 'approval.list',
    args: {},
    keywords: ['pending', 'gates', 'human-in-the-loop'],
    shortcut: null,
    risk: 'read',
  },
  {
    id: 'atlas.palette.approval.resolve',
    label: 'Resolve approval',
    group: 'Approvals',
    kind: 'approval.resolve',
    args: {},
    keywords: ['approve', 'deny', 'decision'],
    shortcut: null,
    risk: 'write',
  },
  {
    id: 'atlas.palette.atlas.dashboard',
    label: 'Refresh dashboard snapshot',
    group: 'Atlas',
    kind: 'atlas.dashboard',
    args: {},
    keywords: ['aggregate', 'overview', 'status'],
    shortcut: null,
    risk: 'read',
  },
  {
    id: 'atlas.palette.atlas.timeline',
    label: 'Open timeline page',
    group: 'Atlas',
    kind: 'atlas.timeline',
    args: { limit: 50 },
    keywords: ['activity', 'feed', 'events', 'history'],
    shortcut: 'T',
    risk: 'read',
  },
  {
    id: 'atlas.palette.atlas.onboarding',
    label: 'Show onboarding checklist',
    group: 'Atlas',
    kind: 'atlas.onboarding',
    args: {},
    keywords: ['setup', 'steps', 'checklist', 'progress'],
    shortcut: null,
    risk: 'read',
  },
  {
    id: 'atlas.palette.atlas.pin.list',
    label: 'List pinned items',
    group: 'Atlas',
    kind: 'atlas.pin',
    args: { op: 'list' },
    keywords: ['pins', 'favorites', 'pinned'],
    shortcut: null,
    risk: 'read',
  },
  {
    id: 'atlas.palette.atlas.pin.add',
    label: 'Pin mission, item or artifact',
    group: 'Atlas',
    kind: 'atlas.pin',
    args: { op: 'add' },
    keywords: ['pin', 'favorite', 'bookmark'],
    shortcut: null,
    risk: 'write',
  },
  {
    id: 'atlas.palette.atlas.note.search',
    label: 'Search notes',
    group: 'Atlas',
    kind: 'atlas.note',
    args: { op: 'search' },
    keywords: ['scratch', 'find', 'notes'],
    shortcut: null,
    risk: 'read',
  },
  {
    id: 'atlas.palette.atlas.note.create',
    label: 'New scratch note',
    group: 'Atlas',
    kind: 'atlas.note',
    args: { op: 'create' },
    keywords: ['jot', 'memo', 'write', 'notes'],
    shortcut: 'J',
    risk: 'write',
  },
];

/** Frozen built-in command registry. */
export const BUILT_IN_COMMANDS: readonly BuiltInCommandSpec[] = Object.freeze(BUILT_IN_SEEDS);

/** Closed vocabulary of command kinds the router can dispatch. */
export const KNOWN_COMMAND_KINDS: readonly string[] = Object.freeze([
  'mission.list',
  'mission.submit',
  'mission.control',
  'agent.status',
  'approval.list',
  'approval.resolve',
  'atlas.dashboard',
  'atlas.timeline',
  'atlas.onboarding',
  'atlas.pin',
  'atlas.note',
  'custom',
]);

/** Kinds that mutate state and therefore default to `write` risk. */
export const WRITE_COMMAND_KINDS: readonly string[] = Object.freeze([
  'mission.submit',
  'mission.control',
  'approval.resolve',
  'atlas.pin',
  'atlas.note',
]);
