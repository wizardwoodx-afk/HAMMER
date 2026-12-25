import { z } from 'zod'
import { defineTool, toolResultError, type AgentTool } from './types'

/**
 * secure_memory — the agent's door onto Secured Memory, the password-locked
 * credential vault.
 *
 * Write-mostly by design: `add` stores a credential the person has just
 * given it, `list_labels` reports which labels/usernames exist. There is
 * deliberately NO reveal/read-secret action: a stored secret never
 * re-enters model context, so nothing the model later says, logs, or is
 * prompt-injected into can hand a credential back out. When the vault is
 * locked the tool says so and stops — unlocking happens in the app's
 * Secured Memory surface with the person's password, never through chat.
 *
 * The service is imported lazily inside execute(): following
 * schedule.ts, that keeps this registry file out of any import cycle with
 * the runtime/host graph at startup.
 */
const secureMemoryTool = defineTool({
  name: 'secure_memory',
  title: 'Secured Memory (credentials)',
  description:
    'Store or list login credentials in Secured Memory, the password-locked vault. ' +
    'Use `add` only when the person explicitly gives you a credential to save. ' +
    'Use `list_labels` to check which credentials exist (labels and usernames only). ' +
    'Secrets are write-only: there is no way to read one back through this tool, by design. ' +
    'If the vault is locked, tell the person to unlock Secured Memory in the app — do not ask for its password in chat.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('add'),
      label: z.string().trim().min(1).max(200).describe('What this credential is for, e.g. "Gmail".'),
      secret: z
        .string()
        .min(1)
        .max(4096)
        .describe('The password/secret to store. It is saved encrypted and never shown again.'),
      username: z.string().trim().min(1).max(320).optional().describe('Login id or email, if known.'),
      notes: z.string().max(2000).optional()
    }),
    z.object({
      action: z.literal('list_labels')
    })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  // Same capability class as run_app_adapter: available only where the mode
  // grants artifacts. Declared on the tool (modeGate prefers a tool's own
  // declaration over its name-keyed map), so no modeGate edit is needed.
  requiresCapability: 'artifacts',
  execute: async (args) => {
    const { secureMemory } = await import('../../services/secureMemory')
    try {
      if (args.action === 'list_labels') {
        const views = await secureMemory.list()
        if (!views.length) {
          return { content: 'Secured Memory is unlocked but holds no credentials yet.' }
        }
        const lines = views.map(
          (view) => `- ${view.label}${view.username ? ` (${view.username})` : ''}`
        )
        return {
          content:
            `Secured Memory holds ${views.length} credential${views.length === 1 ? '' : 's'}:\n${lines.join('\n')}\n` +
            'Secrets themselves are never shown here.'
        }
      }
      const view = await secureMemory.add({
        label: args.label,
        secret: args.secret,
        ...(args.username ? { username: args.username } : {}),
        ...(args.notes ? { notes: args.notes } : {})
      })
      return {
        content:
          `Stored in Secured Memory as “${view.label}”${view.username ? ` for ${view.username}` : ''}. ` +
          'It is encrypted under the vault password and cannot be read back through this tool.'
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  // The approval card shows this to the person: label only, never the secret.
  summarize: (args) =>
    args.action === 'add' ? `Store credential “${args.label}” in Secured Memory` : 'List Secured Memory labels'
})

export const secureMemoryTools: AgentTool[] = [secureMemoryTool]
