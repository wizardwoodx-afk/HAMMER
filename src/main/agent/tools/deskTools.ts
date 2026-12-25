/**
 * The owner's desk, for agents: the same lists and the same arithmetic the Desk
 * page shows. Reading is free; writing goes through the approval policy.
 */
import { z } from 'zod'
import { DESK_KINDS, localDay, openRows, readBrief, type DeskRow } from '@shared/desk'
import { ownerDesk, restUntil } from '../../services/ownerDesk'
import { defineTool, type AgentTool } from './types'

const KIND = z.enum(DESK_KINDS)
const DAY_WORDS = 'YYYY-MM-DD'

const line = (row: DeskRow): Record<string, unknown> => ({
  id: row.id,
  name: row.name,
  ref: row.ref,
  amount: row.amount,
  day: row.day,
  qty: row.qty,
  reorder_at: row.min,
  hours_lost: row.hours,
  contact: row.contact,
  note: row.note,
  followed_up: row.chase ? { times: row.chase.count, last: row.chase.lastAt.slice(0, 10), look_again: row.chase.nextOn } : undefined
})

export const deskReadTool: AgentTool = defineTool({
  name: 'desk_read',
  title: 'Read the desk',
  description:
    "Read the owner's desk: open orders, unpaid invoices, quotes, stock, machine stops, promises people made and renewals. Without `kind` it returns the brief: totals and what needs attention today. Use it whenever the person asks about late orders, who owes money, stock, downtime or what needs them. Never state a figure that is not in the result.",
  schema: z.object({
    kind: KIND.optional().describe('One list. Leave out for the brief.'),
    find: z.string().max(200).optional().describe('Only lines whose name or number contains this.')
  }),
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  execute: async ({ kind, find }) => {
    const view = ownerDesk.view()
    const today = localDay()
    if (!kind && !find) {
      const brief = readBrief(view, today)
      if (brief.empty) return { content: 'The desk is empty. The person can add lines or bring in a file on the Desk page.' }
      return { content: JSON.stringify({ currency: view.settings.currency, ...brief, lines: brief.lines.slice(0, 40) }) }
    }
    const word = find?.trim().toLowerCase()
    const rows = (kind ? [kind] : [...DESK_KINDS])
      .flatMap((each) => openRows(view.rows, each))
      .filter((row) => !word || row.name.toLowerCase().includes(word) || row.ref?.toLowerCase().includes(word))
    return {
      content: JSON.stringify({ today, currency: view.settings.currency, open: rows.length, shown: Math.min(rows.length, 80), lines: rows.slice(0, 80).map((row) => ({ kind: row.kind, ...line(row) })) })
    }
  },
  summarize: ({ kind, find }) => (find ? `Looked for ${find} on the desk` : kind ? `Read the ${kind} list` : 'Read the desk brief')
})

export const deskSaveTool: AgentTool = defineTool({
  name: 'desk_save',
  title: 'Write on the desk',
  description:
    `Add lines to the owner's desk or change one by id. Use kind "promise" for who said they would do what by when (contact = the person), for example from meeting notes; "money" for an unpaid invoice (day = due day); "order" (day = promised day); "quote" (day = sent day); "stock" (qty, min); "machine" (day = the day it stopped, hours); "renewal". Days are ${DAY_WORDS}. Only write what a person or a document said; leave out what you do not know.`,
  schema: z.object({
    lines: z
      .array(
        z.object({
          id: z.string().max(80).optional().describe('Only to change an existing line.'),
          kind: KIND,
          name: z.string().min(1).max(200),
          ref: z.string().max(80).optional(),
          amount: z.number().finite().optional(),
          day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          qty: z.number().finite().optional(),
          min: z.number().finite().optional(),
          hours: z.number().finite().min(0).optional(),
          contact: z.string().max(200).optional(),
          note: z.string().max(500).optional()
        })
      )
      .min(1)
      .max(50)
  }),
  sideEffect: 'write',
  risk: 'low',
  approval: 'policy',
  execute: async ({ lines }) => {
    const failed: string[] = []
    let saved = 0
    for (const row of lines) {
      try {
        await ownerDesk.save(
          Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)) as unknown as Parameters<typeof ownerDesk.save>[0],
          'agent'
        )
        saved += 1
      } catch (error) {
        failed.push(`${row.name}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return {
      content: `${saved} of ${lines.length} written to the desk.${failed.length ? ` Not written: ${failed.join('; ')}` : ''}`,
      ...(saved === 0 ? { isError: true } : {})
    }
  },
  summarize: ({ lines }) => `Wrote ${lines.length} ${lines.length === 1 ? 'line' : 'lines'} on the desk`
})

export const deskFollowedUpTool: AgentTool = defineTool({
  name: 'desk_followed_up',
  title: 'Mark as followed up',
  description:
    'Record on the desk that a line was really followed up (a message was sent, or a call was made), so it rests until the day you name. Never call this for a draft that has not been sent. Set closed to true only when it is settled: paid, delivered, answered, fixed.',
  schema: z.object({
    ids: z.array(z.string().max(80)).min(1).max(50),
    look_again_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Defaults to three days from now.'),
    closed: z.boolean().optional()
  }),
  sideEffect: 'write',
  risk: 'low',
  approval: 'policy',
  execute: async ({ ids, look_again_on, closed }, ctx) => {
    if (closed) for (const id of ids) await ownerDesk.close(id, true)
    else await ownerDesk.chased(ids, look_again_on ?? restUntil(), ctx.task?.id)
    return { content: closed ? 'Closed on the desk.' : `Marked. The desk will bring it up again on ${look_again_on ?? restUntil()}.` }
  },
  summarize: ({ ids, closed }) => `${closed ? 'Closed' : 'Followed up'} ${ids.length} ${ids.length === 1 ? 'line' : 'lines'}`
})

export const deskTools: AgentTool[] = [deskReadTool, deskSaveTool, deskFollowedUpTool]
