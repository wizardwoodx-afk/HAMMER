import { contextSpine } from '../../services/contextSpine/spineEngine'
import type { CorpusSource } from '../../services/contextSpine/types'
import type { AgentTool, ToolContext, ToolResult } from './types'

export const contextSpineTools: AgentTool[] = [
  {
    name: 'context_spine_search',
    title: 'Search Context Spine',
    description:
      'Search the local-first Context Spine across local workspace files, git commit logs, PowerShell console history, Chrome/Edge browser history, and notes. Returns cryptographic citations with cite IDs.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search terms or natural language query to match against local history and files.'
        },
        source: {
          type: 'string',
          enum: ['files', 'git', 'powershell', 'browser', 'notes'],
          description: 'Optional filter to narrow down the corpus source.'
        }
      },
      required: ['query', 'source']
    },
    sideEffect: 'read',
    risk: 'low',
    approval: 'always',
    allowAlways: false,
    async execute(args: Record<string, unknown>, _ctx: ToolContext): Promise<ToolResult> {
      const query = String(args.query || '')
      const source = args.source as CorpusSource
      const res = contextSpine.search(query, source)

      if (res.citations.length === 0) {
        return {
          content: `No evidence found in Context Spine matching "${query}".`
        }
      }

      let text = `Found ${res.totalMatches} evidence citations:\n\n`
      for (const cite of res.citations) {
        text += `• [cite:${cite.citationId}] **${cite.title}** (${cite.source}):\n`
        text += `  URI: ${cite.uri}\n`
        text += `  Snippet: ${cite.snippet}\n`
        text += `  SHA256: ${cite.hash}\n\n`
      }
      text += `Guidance: When referencing this evidence in your response, include the citation tag (e.g. "[cite:${res.citations[0].citationId}]") so the verifier can cryptographically prove the citation.`

      return {
        content: text
      }
    }
  },
  {
    name: 'context_spine_verify_citation',
    title: 'Verify Evidence Citation',
    description:
      'Verify that an evidence citation ID exists in the local corpus, has an intact hash, and can be verified by the verifier.',
    inputSchema: {
      type: 'object',
      properties: {
        citationId: {
          type: 'string',
          description: 'The citation ID (e.g. cite-fl-abc12345, cite-ps-042) to verify.'
        }
      },
      required: ['citationId']
    },
    sideEffect: 'none',
    risk: 'low',
    approval: 'never',
    async execute(args: Record<string, unknown>, _ctx: ToolContext): Promise<ToolResult> {
      const citationId = String(args.citationId || '')
      const verification = contextSpine.verifyAnswerEvidence(`[cite:${citationId}]`)

      if (verification.ok) {
        return {
          content: `Citation ${citationId} is VERIFIED. Hash: ${verification.citations[0]?.hash}. Verified against local corpus.`
        }
      }
      return {
        content: `Citation ${citationId} verification FAILED. Reason: ${verification.reason}`,
        isError: true
      }
    }
  }
]
