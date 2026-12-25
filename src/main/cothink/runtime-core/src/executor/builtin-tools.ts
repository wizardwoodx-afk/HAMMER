import { err, ok, type Result } from '../../../kernel/src/foundation.js';
import { ToolRegistry, ToolSafetyClass, FieldChecks, type ToolDefinition, type ToolArgs } from './tool-registry.js';

/** A locally stored note (memory-adjacent, journaled). */
export interface LocalNote {
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
  readonly createdAt: number;
  readonly pinned: boolean;
}

/** A reminder the heartbeat will surface. */
export interface LocalReminder {
  readonly message: string;
  readonly dueAt: number;
  readonly severity: 'soft' | 'normal' | 'hard';
  readonly createdAt: number;
  readonly done: boolean;
}

/** A text draft the user can edit before sending anywhere. */
export interface LocalDraft {
  readonly kind: 'email' | 'message' | 'post' | 'note';
  readonly subject: string;
  readonly body: string;
  readonly createdAt: number;
}

/** State the built-in tools share. */
export interface BuiltinToolState {
  readonly notes: Map<string, LocalNote>;
  readonly reminders: Map<string, LocalReminder>;
  readonly drafts: Map<string, LocalDraft>;
}

export interface BuiltinToolsOptions {
  /** Reference clock (defaults to Date.now). */
  readonly now?: () => number;
  /** Max notes retained. */
  readonly maxNotes?: number;
  /** Max reminders retained. */
  readonly maxReminders?: number;
}

/** Create the shared state bag. */
export function createBuiltinToolState(): BuiltinToolState {
  return {
    notes: new Map<string, LocalNote>(),
    reminders: new Map<string, LocalReminder>(),
    drafts: new Map<string, LocalDraft>(),
  };
}

/**
 * Register the built-in toolset into a registry.
 * Returns the list of registered tool names.
 */
export function registerBuiltinTools(registry: ToolRegistry, state: BuiltinToolState, options: BuiltinToolsOptions = {}): readonly string[] {
  const now = options.now ?? (() => Date.now());
  const maxNotes = options.maxNotes ?? 2_000;
  const maxReminders = options.maxReminders ?? 1_000;
  let seq = 0;
  const nextId = (prefix: string): string => `${prefix}-${++seq}`;

  const tools: readonly ToolDefinition[] = [
    {
      name: 'notes.create',
      description: 'Create a local note (title + body + tags).',
      safety: ToolSafetyClass.Local,
      blastRadius: 'none',
      spoonCost: 0.25,
      readOnly: false,
      fields: [
        { name: 'title', required: true, validate: FieldChecks.string(1, 160), description: 'Note title' },
        { name: 'body', required: false, validate: FieldChecks.string(0, 8_000), description: 'Note body' },
        { name: 'tags', required: false, validate: FieldChecks.stringList(12, 32), description: 'Tags' },
        { name: 'pinned', required: false, validate: FieldChecks.boolean, description: 'Pin to top' },
      ],
      dryRun: async (args: ToolArgs) => ok({ wouldCreate: true, title: String(args['title'] ?? '') }),
      execute: async (args: ToolArgs) => {
        const id = nextId('note');
        state.notes.set(id, {
          title: String(args['title'] ?? 'untitled'),
          body: String(args['body'] ?? ''),
          tags: Array.isArray(args['tags']) ? (args['tags'] as string[]) : [],
          createdAt: now(),
          pinned: args['pinned'] === true,
        });
        if (state.notes.size > maxNotes) {
          const oldest = [...state.notes.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
          if (oldest) state.notes.delete(oldest[0]);
        }
        return ok({ id, count: state.notes.size });
      },
    },
    {
      name: 'notes.search',
      description: 'Search local notes by substring across title, body, and tags.',
      safety: ToolSafetyClass.Local,
      blastRadius: 'none',
      spoonCost: 0.1,
      readOnly: true,
      fields: [
        { name: 'query', required: true, validate: FieldChecks.string(1, 200), description: 'Search text' },
        { name: 'limit', required: false, validate: FieldChecks.number(1, 50), description: 'Max hits' },
      ],
      dryRun: async (args: ToolArgs) => ok({ wouldSearch: true, query: String(args['query'] ?? '') }),
      execute: async (args: ToolArgs) => {
        const query = String(args['query'] ?? '').toLowerCase();
        const limit = typeof args['limit'] === 'number' ? args['limit'] : 10;
        const hits: { id: string; title: string; snippet: string }[] = [];
        for (const [id, note] of state.notes) {
          const haystack = `${note.title}\n${note.body}\n${note.tags.join(' ')}`.toLowerCase();
          if (haystack.includes(query)) {
            hits.push({ id, title: note.title, snippet: note.body.slice(0, 120) });
            if (hits.length >= limit) break;
          }
        }
        return ok({ hits, total: state.notes.size });
      },
    },
    {
      name: 'reminders.set',
      description: 'Set a local reminder the heartbeat will surface at dueAt.',
      safety: ToolSafetyClass.Local,
      blastRadius: 'none',
      spoonCost: 0.2,
      readOnly: false,
      fields: [
        { name: 'message', required: true, validate: FieldChecks.string(1, 240), description: 'What to remind' },
        { name: 'dueAt', required: true, validate: FieldChecks.epochMs, description: 'Due time (epoch ms)' },
        { name: 'severity', required: false, validate: FieldChecks.enumOf(['soft', 'normal', 'hard']), description: 'Importance' },
      ],
      dryRun: async (args: ToolArgs) => ok({ wouldSet: true, dueAt: args['dueAt'] }),
      execute: async (args: ToolArgs) => {
        const id = nextId('rem');
        state.reminders.set(id, {
          message: String(args['message'] ?? ''),
          dueAt: Number(args['dueAt']),
          severity: (args['severity'] as LocalReminder['severity']) ?? 'normal',
          createdAt: now(),
          done: false,
        });
        if (state.reminders.size > maxReminders) {
          const oldest = [...state.reminders.entries()].filter(([, r]) => !r.done).sort((a, b) => a[1].dueAt - b[1].dueAt)[0];
          if (oldest) state.reminders.delete(oldest[0]);
        }
        return ok({ id, count: state.reminders.size });
      },
    },
    {
      name: 'reminders.due',
      description: 'List reminders that are due now (and mark them done).',
      safety: ToolSafetyClass.Local,
      blastRadius: 'none',
      spoonCost: 0.1,
      readOnly: true,
      fields: [
        { name: 'markDone', required: false, validate: FieldChecks.boolean, description: 'Mark surfaced reminders done' },
      ],
      dryRun: async () => ok({ wouldList: true }),
      execute: async (args: ToolArgs) => {
        const current = now();
        const due: { id: string; message: string; severity: string; dueAt: number }[] = [];
        for (const [id, reminder] of state.reminders) {
          if (!reminder.done && reminder.dueAt <= current) {
            due.push({ id, message: reminder.message, severity: reminder.severity, dueAt: reminder.dueAt });
            if (args['markDone'] === true) {
              state.reminders.set(id, { ...reminder, done: true });
            }
          }
        }
        due.sort((a, b) => a.dueAt - b.dueAt);
        return ok({ due, at: current });
      },
    },
    {
      name: 'drafts.compose',
      description: 'Compose a local draft (email/message/post/note) for user review.',
      safety: ToolSafetyClass.Local,
      blastRadius: 'none',
      spoonCost: 0.3,
      readOnly: false,
      fields: [
        { name: 'kind', required: true, validate: FieldChecks.enumOf(['email', 'message', 'post', 'note']), description: 'Draft type' },
        { name: 'subject', required: true, validate: FieldChecks.string(1, 200), description: 'Subject or headline' },
        { name: 'body', required: true, validate: FieldChecks.string(1, 12_000), description: 'Draft body' },
      ],
      dryRun: async (args: ToolArgs) => ok({ wouldCompose: true, kind: args['kind'], subject: args['subject'] }),
      execute: async (args: ToolArgs) => {
        const id = nextId('draft');
        state.drafts.set(id, {
          kind: args['kind'] as LocalDraft['kind'],
          subject: String(args['subject'] ?? ''),
          body: String(args['body'] ?? ''),
          createdAt: now(),
        });
        return ok({ id, count: state.drafts.size });
      },
    },
    {
      name: 'drafts.list',
      description: 'List saved drafts, newest first.',
      safety: ToolSafetyClass.Local,
      blastRadius: 'none',
      spoonCost: 0.1,
      readOnly: true,
      fields: [
        { name: 'limit', required: false, validate: FieldChecks.number(1, 100), description: 'Max drafts' },
      ],
      dryRun: async () => ok({ wouldList: true }),
      execute: async (args: ToolArgs) => {
        const limit = typeof args['limit'] === 'number' ? args['limit'] : 20;
        const drafts = [...state.drafts.entries()]
          .sort((a, b) => b[1].createdAt - a[1].createdAt)
          .slice(0, limit)
          .map(([id, draft]) => ({ id, kind: draft.kind, subject: draft.subject, createdAt: draft.createdAt }));
        return ok({ drafts });
      },
    },
    {
      name: 'state.digest',
      description: 'Digest of local tool state (counts + pinned notes) for briefings.',
      safety: ToolSafetyClass.Local,
      blastRadius: 'none',
      spoonCost: 0.1,
      readOnly: true,
      fields: [],
      dryRun: async () => ok({ wouldDigest: true }),
      execute: async () => {
        const pinned = [...state.notes.values()].filter((n) => n.pinned).map((n) => n.title);
        return ok({
          notes: state.notes.size,
          remindersOpen: [...state.reminders.values()].filter((r) => !r.done).length,
          drafts: state.drafts.size,
          pinned,
        });
      },
    },
    {
      name: 'notes.delete',
      description: 'Delete a note by id.',
      safety: ToolSafetyClass.Local,
      blastRadius: 'single',
      spoonCost: 0.15,
      readOnly: false,
      fields: [
        { name: 'id', required: true, validate: FieldChecks.string(1, 64), description: 'Note id' },
      ],
      dryRun: async (args: ToolArgs) => ok({ wouldDelete: String(args['id'] ?? '') }),
      execute: async (args: ToolArgs) => {
        const id = String(args['id'] ?? '');
        if (!state.notes.has(id)) {
          return err({ code: 'NOT_FOUND', message: `no note ${id}`, subsystem: 'tools', details: {}, at: new Date().toISOString() });
        }
        state.notes.delete(id);
        return ok({ deleted: id });
      },
    },
    {
      name: 'reminders.complete',
      description: 'Mark a reminder done by id.',
      safety: ToolSafetyClass.Local,
      blastRadius: 'single',
      spoonCost: 0.1,
      readOnly: false,
      fields: [
        { name: 'id', required: true, validate: FieldChecks.string(1, 64), description: 'Reminder id' },
      ],
      dryRun: async (args: ToolArgs) => ok({ wouldComplete: String(args['id'] ?? '') }),
      execute: async (args: ToolArgs) => {
        const id = String(args['id'] ?? '');
        const reminder = state.reminders.get(id);
        if (!reminder) {
          return err({ code: 'NOT_FOUND', message: `no reminder ${id}`, subsystem: 'tools', details: {}, at: new Date().toISOString() });
        }
        state.reminders.set(id, { ...reminder, done: true });
        return ok({ completed: id });
      },
    },
    {
      name: 'reminders.upcoming',
      description: 'List not-yet-due reminders ordered by dueAt (preview for planning).',
      safety: ToolSafetyClass.Local,
      blastRadius: 'none',
      spoonCost: 0.1,
      readOnly: true,
      fields: [
        { name: 'horizonMs', required: false, validate: FieldChecks.number(60_000, 2_592_000_000), description: 'Lookahead window' },
      ],
      dryRun: async () => ok({ wouldList: true }),
      execute: async (args: ToolArgs) => {
        const horizon = typeof args['horizonMs'] === 'number' ? args['horizonMs'] : 86_400_000;
        const current = now();
        const upcoming = [...state.reminders.entries()]
          .filter(([, r]) => !r.done && r.dueAt > current && r.dueAt <= current + horizon)
          .sort((a, b) => a[1].dueAt - b[1].dueAt)
          .map(([id, r]) => ({ id, message: r.message, dueAt: r.dueAt, severity: r.severity }));
        return ok({ upcoming, horizonMs: horizon });
      },
    },
  ];

  const registered: string[] = [];
  for (const tool of tools) {
    const result = registry.register(tool);
    if (result.ok) registered.push(tool.name);
  }
  return registered;
}
