import { relative } from 'node:path'
import { z } from 'zod'
import { resolveSafePath } from '../../security'
import { defineTool, toolResultError, type AgentTool } from './types'

/**
 * Vault doors - the agent's small, governed surface onto the encrypted
 * stores wired in `services/vaultSystems.ts`.
 *
 * - `vault_file`: seal a workspace file into the file vault, open a sealed
 *   record back into the workspace, list records, read stats. The vault does
 *   the encryption; this door only moves paths and metadata. It never returns
 *   file contents, and the approval card never shows them either.
 * - `vault_conversation`: start an end-to-end sealed conversation from a
 *   peer's published prekey bundle, send a sealed message (appended to the
 *   sealed transcript vault), and read the in-memory history of a live
 *   session. Sessions and their ratchet keys are process-local by design;
 *   the transcript vault only ever stores sealed frames.
 *
 * The wiring module is imported lazily inside execute() so the tool registry
 * stays free of the vault/key-hierarchy import graph.
 */

const MAX_HISTORY_LINES = 200
const MAX_HISTORY_ENTRY_CHARS = 4000

/** One history entry, bounded for the model's context. */
function renderHistoryEntry(entry: {
  direction: string
  role: string
  text: string
  seq: number
  at: number
  chainHash: string
}): string {
  const text =
    entry.text.length > MAX_HISTORY_ENTRY_CHARS
      ? `${entry.text.slice(0, MAX_HISTORY_ENTRY_CHARS)}…[truncated]`
      : entry.text
  const when = new Date(entry.at).toISOString()
  return `- [${entry.direction}] ${entry.role} seq=${entry.seq} at=${when} chain=${entry.chainHash.slice(0, 16)}…: ${text}`
}

export const vaultFileTool = defineTool({
  name: 'vault_file',
  title: 'File Vault',
  description:
    'The encrypted file vault. Actions: seal (encrypt one workspace file into the vault and return its record id, size, sha256 and scan verdict), open (decrypt a sealed record back to a workspace path and return the path, size and sha256), list (sealed records: id, kind, name, sizes, timestamp - never contents), stats (counts, sealed bytes and policy summary). Files are policy-checked and content-scanned on the way in; a quarantined upload stays in quarantine with a consent-gated restore. This tool never returns file contents.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('seal'),
      path: z.string().trim().min(1).max(4000).describe('Workspace file to seal (inside the granted folders).')
    }),
    z.object({
      action: z.literal('open'),
      recordId: z.string().trim().min(1).max(200).describe('Sealed record id from a previous seal or list.'),
      destPath: z
        .string()
        .trim()
        .min(1)
        .max(4000)
        .describe('Workspace destination file or existing directory (inside the granted folders).')
    }),
    z.object({ action: z.literal('list') }),
    z.object({ action: z.literal('stats') })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  requiresCapability: 'workspace',
  execute: async (args, ctx) => {
    try {
      const { fileVault } = await import('../../services/vaultSystems')
      const vault = await fileVault()
      switch (args.action) {
        case 'seal': {
          const source = await resolveSafePath(ctx.roots, args.path, { mode: 'read' })
          const outcome = await vault.uploadFile({ path: source })
          if (outcome.status === 'quarantined') {
            return {
              content:
                `Upload of ${outcome.name} was quarantined as ${outcome.quarantineRecordId} ` +
                `(scan ${outcome.scan.action}, severity ${outcome.scan.severity}; rules: ${outcome.scan.rules.join(', ') || 'none'}). ` +
                'It is not available as a record until a person consents to restore it.'
            }
          }
          return {
            content:
              `Sealed ${outcome.name} (${outcome.size} bytes) as record ${outcome.recordId} ` +
              `(${outcome.sealedSize} sealed bytes, sha256 ${outcome.sha256}, mime ${outcome.mimeType}). ` +
              `Scan: ${outcome.scan.action} severity ${outcome.scan.severity}` +
              `${outcome.warnings.length ? `; warnings: ${outcome.warnings.join('; ')}` : ''}.`
          }
        }
        case 'open': {
          const destination = await resolveSafePath(ctx.roots, args.destPath, { mode: 'write' })
          const outcome = await vault.downloadRecord(args.recordId, destination)
          return {
            content:
              `Opened record ${args.recordId} to ${relative(ctx.workspace, outcome.path) || outcome.path} ` +
              `(${outcome.size} bytes, sha256 ${outcome.sha256}` +
              `${outcome.originalName ? `, original name ${outcome.originalName}` : ''}).`
          }
        }
        case 'list': {
          const records = await vault.listRecords()
          if (!records.length) return { content: 'The file vault holds no records yet.' }
          return {
            content: records
              .map(
                (record) =>
                  `- ${record.recordId} [${record.kind}] ${record.name} ` +
                  `${record.size} bytes (${record.sealedSize} sealed) at ${record.at}` +
                  `${record.fileCount !== undefined ? `, ${record.fileCount} file(s)` : ''}`
              )
              .join('\n')
          }
        }
        case 'stats': {
          const stats = await vault.stats()
          return {
            content: [
              `unlocked=${stats.unlocked} fileRecords=${stats.fileRecords} treeRecords=${stats.treeRecords} sealedBytes=${stats.sealedBytes} quarantined=${stats.quarantined ?? 'locked'}`,
              `policy: maxFileSize=${stats.policy.maxFileSize} maxTotalVaultSize=${stats.policy.maxTotalVaultSize} maxFilesPerUpload=${stats.policy.maxFilesPerUpload} blockedExtensions=${stats.policy.blockedExtensionCount}`
            ].join('\n')
          }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => {
    switch (args.action) {
      case 'seal':
        return `Seal ${args.path} into the encrypted file vault`
      case 'open':
        return `Open vault record ${args.recordId} into ${args.destPath}`
      case 'list':
        return 'List sealed file-vault records (metadata only)'
      case 'stats':
        return 'Show file-vault statistics'
    }
  }
})

export const vaultConversationTool = defineTool({
  name: 'vault_conversation',
  title: 'Conversation Vault',
  description:
    'End-to-end sealed conversations stored in the transcript vault. Actions: start (establish a session as the initiator from a peer\'s published prekey bundle JSON; returns the session id, fingerprints, safety number and the signed public establishment message the peer needs), send (seal one message, append the sealed frame to the transcript vault, return the sequence and chain hashes - no plaintext), history (the in-memory decrypted tail of a live session). Sessions hold ratchet keys in memory only and do not survive a restart; the vault stores sealed frames only. Compare the safety number with the peer out of band before trusting a session.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('start'),
      peerBundle: z
        .string()
        .min(2)
        .max(20000)
        .describe('The peer\'s published prekey bundle, as its JSON transport form.')
    }),
    z.object({
      action: z.literal('send'),
      sessionId: z.string().uuid().describe('Live session id returned by start.'),
      text: z.string().min(1).max(1_000_000),
      role: z.enum(['user', 'agent', 'system', 'tool']).optional().describe('Message role (default agent).')
    }),
    z.object({
      action: z.literal('history'),
      sessionId: z.string().uuid().describe('Live session id returned by start.'),
      limit: z.number().int().min(0).max(1000).optional().describe('Only the newest N entries.')
    })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    try {
      const { startConversation, sendConversationMessage, conversationHistory } = await import(
        '../../services/vaultSystems'
      )
      switch (args.action) {
        case 'start': {
          const started = await startConversation(args.peerBundle)
          return {
            content: [
              `Conversation ${started.sessionId} established as initiator.`,
              `peer fingerprint: ${started.peerFingerprint}`,
              `self fingerprint: ${started.selfFingerprint}`,
              `safety number: ${started.safetyNumber} (compare it with the peer out of band)`,
              `signed establishment message for the peer: ${started.initialMessage}`
            ].join('\n')
          }
        }
        case 'send': {
          const sent = await sendConversationMessage(args.sessionId, args.text, args.role ?? 'agent')
          return {
            content:
              `Sealed message seq ${sent.seq} on ${sent.sessionId} and appended it to the transcript vault ` +
              `(chain ${sent.prevChain.slice(0, 16)}… -> ${sent.chainHash.slice(0, 16)}…; ${sent.messages} message(s) in the live session).`
          }
        }
        case 'history': {
          const entries = conversationHistory(args.sessionId, args.limit)
          if (!entries.length) return { content: `Conversation ${args.sessionId} has no messages in this process yet.` }
          const shown = entries.slice(-MAX_HISTORY_LINES).map(renderHistoryEntry)
          return {
            content: [
              `History of ${args.sessionId} (${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}, oldest first):`,
              ...shown
            ].join('\n')
          }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => {
    switch (args.action) {
      case 'start':
        return 'Start an end-to-end sealed conversation from a peer prekey bundle'
      case 'send':
        return `Send a sealed message on conversation ${args.sessionId}`
      case 'history':
        return `Read ${args.limit === undefined ? 'all' : `the newest ${args.limit}`} message(s) of conversation ${args.sessionId}`
    }
  }
})

export const vaultFileTools: AgentTool[] = [vaultFileTool]
export const vaultConversationTools: AgentTool[] = [vaultConversationTool]
