import { z } from 'zod'
import type { ApiInsightDismissReason } from '@shared/backendApi'

/**
 * Boundary validation for the local API.
 *
 * Every body arrives as an unknown JSON value and goes through a strict
 * schema: unknown fields are rejected, not dropped, because a misspelled
 * `permisionMode` silently ignored is worse than a 400 that names it. Query
 * parameters go through the same discipline. The field notes produced here
 * are the only detail the API ever echoes back — never the input itself.
 */

/** Task and skill ids as the app mints them: `<prefix>_<base36>` or a slug. */
export const IdSchema = z.string().regex(/^[A-Za-z0-9_@.:>-]{1,120}$/, {
  message: 'must be a plain id'
})

/** A string that must be present: "is required" when absent, "must be text"
 *  when something else arrived — the two failures a driver can tell apart. */
const requiredText = z.string({
  error: (issue) => (issue.input === undefined ? 'is required' : 'must be text')
})

const ObjectiveSchema = requiredText.trim().min(1, 'is required').max(200_000)
const FolderSchema = z.string().min(1).max(4096)

export const CreateTaskBodySchema = z
  .object({
    objective: ObjectiveSchema,
    title: z.string().trim().max(500).optional(),
    mode: z.enum(['chat', 'cowork']).optional(),
    permissionMode: z.enum(['plan', 'manual', 'auto', 'skip']).optional(),
    folders: z.array(FolderSchema).max(20).optional(),
    run: z.boolean().optional()
  })
  .strict()

export const TaskMessageBodySchema = z
  .object({
    text: requiredText.min(1, 'is required').max(200_000)
  })
  .strict()

export const SkillInvokeBodySchema = z
  .object({
    instruction: z.string().trim().min(1).max(20_000).optional()
  })
  .strict()

const DismissReasons = ['not_useful', 'noisy', 'wrong', 'later'] as const satisfies readonly ApiInsightDismissReason[]
export const InsightDismissBodySchema = z
  .object({
    reason: z.enum(DismissReasons).optional()
  })
  .strict()

export const MemorySearchQuerySchema = z.object({
  q: z.string().trim().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional()
})

export type CreateTaskBody = z.infer<typeof CreateTaskBodySchema>
export type TaskMessageBody = z.infer<typeof TaskMessageBodySchema>
export type SkillInvokeBody = z.infer<typeof SkillInvokeBodySchema>
export type InsightDismissBody = z.infer<typeof InsightDismissBodySchema>
export type MemorySearchQuery = z.infer<typeof MemorySearchQuerySchema>

export type ParseResult<T> = { ok: true; value: T } | { ok: false; fields: Record<string, string> }

/** Issues flatten to `field -> first note`. An unknown field reports under
 *  its own name so the driver can fix the request instead of guessing. */
function issuesToFields(issues: z.ZodIssue[]): Record<string, string> {
  const fields: Record<string, string> = {}
  for (const issue of issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        if (!fields[key]) fields[key] = 'is not a known field'
      }
      continue
    }
    const name = issue.path.join('.') || 'body'
    if (fields[name]) continue
    fields[name] = issue.message || issue.code
  }
  return fields
}

export function parseWith<T extends z.ZodTypeAny>(schema: T, body: unknown): ParseResult<z.infer<T>> {
  const result = schema.safeParse(body)
  if (result.success) return { ok: true, value: result.data as z.infer<T> }
  return { ok: false, fields: issuesToFields(result.error.issues) }
}

/** Reads a request body as JSON. Anything that is not a JSON object fails
 *  validation the same way a strict schema would — top-level arrays and
 *  scalars are not bodies here. */
export function parseJsonBody(raw: string): { ok: true; value: unknown } | { ok: false; message: string } {
  if (!raw.trim()) return { ok: true, value: {} }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, message: 'The request body is not valid JSON.' }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, message: 'The request body must be a JSON object.' }
  }
  return { ok: true, value: parsed }
}

export function parseQuery<T extends z.ZodTypeAny>(
  schema: T,
  search: URLSearchParams
): ParseResult<z.infer<T>> {
  const raw: Record<string, string> = {}
  for (const [key, value] of search) raw[key] = value
  return parseWith(schema, raw)
}
