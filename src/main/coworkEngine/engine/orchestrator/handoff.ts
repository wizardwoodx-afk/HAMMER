// orchestrator/handoff.ts — question tickets routed between modes.

/**
 * A task that needs a decision pauses and opens a ticket naming the mode the
 * question belongs to. The ticket carries the question, options and context;
 * answering it resumes the task with the answer recorded on its payload.
 *
 * This module records handoff requests only. It never changes the active mode
 * itself — switching modes stays outside the engine. Tickets live in the
 * injected store, so an expired request remains an audit record while the
 * underlying task stays paused until it is resolved.
 */

import {
  domainError,
  err,
  ok,
  type HandoffMode,
  type HandoffTicketRecord,
  type HandoffUrgency,
  type OrchestratorDeps,
  type Result,
} from './types';
import type { createTaskGraph } from './taskGraph';

type TaskGraphApi = ReturnType<typeof createTaskGraph>;

/** Input for opening a ticket. */
export interface HandoffRequestInput {
  readonly taskId: string;
  readonly mode: HandoffMode;
  readonly question: string;
  readonly options?: ReadonlyArray<string>;
  readonly context?: string;
  readonly urgency?: HandoffUrgency;
}

/**
 * Build the handoff API bound to a store and task graph.
 *
 * @param deps - injected host ports.
 * @param tasks - task graph API sharing the same store.
 * @returns the ticket lifecycle operations.
 */
export function createHandoffs(deps: OrchestratorDeps, tasks: TaskGraphApi) {
  const { store } = deps;

  /** Persist a ticket snapshot onto its task payload. */
  const snapshot = async (ticket: HandoffTicketRecord): Promise<void> => {
    const task = await store.getTask(ticket.taskId);
    if (task === null) return;
    await store.updateTask(ticket.taskId, {
      payload: {
        ...task.payload,
        handoffTicket: {
          ticketId: ticket.id,
          mode: ticket.mode,
          question: ticket.question,
          status: ticket.status,
          ...(ticket.answer !== null ? { answer: ticket.answer } : {}),
          ...(ticket.escalationNote !== null ? { escalationNote: ticket.escalationNote } : {}),
        },
      },
    });
  };

  const requireOpen = async (ticketId: string): Promise<Result<HandoffTicketRecord>> => {
    const ticket = await store.getTicket(ticketId);
    if (ticket === null) {
      return err(domainError('NOT_FOUND', `Handoff ticket '${ticketId}' was not found.`, { details: { ticketId } }));
    }
    if (ticket.status !== 'open') {
      return err(domainError('CONFLICT', `Handoff ticket '${ticketId}' is already ${ticket.status}.`, {
        details: { ticketId, status: ticket.status },
      }));
    }
    return ok(ticket);
  };

  return {
    /** Open a ticket, pausing the task if it is not already waiting. */
    async request(input: HandoffRequestInput): Promise<Result<HandoffTicketRecord>> {
      if (typeof input.taskId !== 'string' || input.taskId.length === 0) {
        return err(domainError('INVALID_INPUT', 'Handoff requires a taskId.', { details: { field: 'taskId' } }));
      }
      if (typeof input.question !== 'string' || input.question.trim().length === 0) {
        return err(domainError('INVALID_INPUT', 'Handoff requires a question.', { details: { field: 'question' } }));
      }
      if (input.mode !== 'think' && input.mode !== 'work') {
        return err(domainError('INVALID_INPUT', 'Handoff mode must be think or work.', { details: { field: 'mode' } }));
      }
      const task = await store.getTask(input.taskId);
      if (task === null) {
        return err(domainError('MISSION_TASK_NOT_FOUND', `Mission task '${input.taskId}' was not found.`, { details: { taskId: input.taskId } }));
      }
      if (task.status !== 'waiting_human') {
        const waiting = await tasks.waitForHuman(input.taskId, input.question);
        if (!waiting.ok) return err(waiting.error);
      }
      const ticket: HandoffTicketRecord = {
        id: deps.newId('handoff'),
        missionId: task.missionId,
        taskId: task.id,
        mode: input.mode,
        question: input.question.trim(),
        options: [...(input.options ?? [])].slice(0, 6),
        context: input.context ?? '',
        urgency: input.urgency ?? 'normal',
        status: 'open',
        escalationNote: null,
        answer: null,
        createdAt: deps.clock(),
        resolvedAt: null,
      };
      const saved = await store.saveTicket(ticket);
      await snapshot(saved);
      return ok(saved);
    },

    /** Record an answer, resume the task and close the ticket. */
    async resolve(ticketId: string, answer: string): Promise<Result<HandoffTicketRecord>> {
      if (typeof answer !== 'string' || answer.trim().length === 0) {
        return err(domainError('INVALID_INPUT', 'Handoff resolve requires a non-empty answer.', { details: { field: 'answer' } }));
      }
      const loaded = await requireOpen(ticketId);
      if (!loaded.ok) return loaded;
      const task = await store.getTask(loaded.value.taskId);
      if (task === null) {
        return err(domainError('MISSION_TASK_NOT_FOUND', `Mission task '${loaded.value.taskId}' was not found.`, { details: { taskId: loaded.value.taskId } }));
      }
      const trimmed = answer.trim().slice(0, 4_000);
      await store.updateTask(task.id, { payload: { ...task.payload, handoffAnswer: trimmed } });
      const resumed = await tasks.resumeFromHuman(task.id, true);
      if (!resumed.ok) return err(resumed.error);
      const resolved: HandoffTicketRecord = {
        ...loaded.value,
        status: 'resolved',
        answer: trimmed,
        resolvedAt: deps.clock(),
      };
      const saved = await store.saveTicket(resolved);
      await snapshot(saved);
      return ok(saved);
    },

    /** Raise urgency on an open ticket after prolonged silence. */
    async escalate(ticketId: string, reason: string): Promise<Result<HandoffTicketRecord>> {
      const loaded = await requireOpen(ticketId);
      if (!loaded.ok) return loaded;
      const escalated: HandoffTicketRecord = {
        ...loaded.value,
        urgency: 'urgent',
        escalationNote: reason.slice(0, 2_000),
      };
      const saved = await store.saveTicket(escalated);
      await snapshot(saved);
      return ok(saved);
    },

    /** All open tickets oldest first, optionally scoped to a mission. */
    async listOpen(missionId?: string): Promise<Result<ReadonlyArray<HandoffTicketRecord>>> {
      const rows = (await store.listTickets())
        .filter((t) => t.status === 'open')
        .filter((t) => missionId === undefined || t.missionId === missionId)
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
      return ok(rows);
    },

    /** Age out open tickets without changing the underlying task state. */
    async expireOld(maxAgeHours = 72): Promise<Result<ReadonlyArray<HandoffTicketRecord>>> {
      if (!Number.isFinite(maxAgeHours) || maxAgeHours <= 0) {
        return err(domainError('INVALID_INPUT', 'maxAgeHours must be positive.', { details: { field: 'maxAgeHours' } }));
      }
      const cutoff = Date.parse(deps.clock()) - maxAgeHours * 3_600_000;
      const expired: HandoffTicketRecord[] = [];
      for (const ticket of await store.listTickets()) {
        if (ticket.status !== 'open' || Date.parse(ticket.createdAt) >= cutoff) continue;
        const updated: HandoffTicketRecord = {
          ...ticket,
          status: 'expired',
          escalationNote:
            (ticket.escalationNote !== null ? `${ticket.escalationNote} | ` : '') +
            `expired after ${Math.round(maxAgeHours)}h without an answer; task remains waiting`,
        };
        const saved = await store.saveTicket(updated);
        await snapshot(saved);
        expired.push(saved);
      }
      return ok(expired);
    },
  };
}
