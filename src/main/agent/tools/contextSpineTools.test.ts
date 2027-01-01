import { describe, expect, it } from 'vitest'
import { contextSpineTools } from './contextSpineTools'
import { contextSpine } from '../../services/contextSpine/spineEngine'
import type { ToolContext } from './types'

describe('contextSpineTools', () => {
  it('requires per-call approval, source filtering, and no standing grant', () => {
    const search = contextSpineTools.find((t) => t.name === 'context_spine_search')!
    expect(search.approval).toBe('always')
    expect(search.allowAlways).toBe(false)
    expect(search.sideEffect).toBe('read')
    expect(search.inputSchema.required).toContain('source')
  })

  it('exposes context_spine_search and returns citations', async () => {
    const searchTool = contextSpineTools.find((t) => t.name === 'context_spine_search')
    expect(searchTool).toBeDefined()

    contextSpine.insertOrUpdateEntry({
      id: 'tool_test_1',
      uri: 'file:///D:/app/config.json',
      title: 'config.json',
      source: 'files',
      snippet: 'server_port: 8080',
      fullText: 'server_port: 8080 local configuration',
      hash: '',
      citationId: 'cite-fl-cfg8080',
      timestamp: new Date().toISOString()
    })

    const res = await searchTool!.execute({ query: 'server_port', source: 'files' }, {} as unknown as ToolContext)
    const text = res.content
    expect(text).toContain('cite-fl-cfg8080')
    expect(text).toContain('config.json')
  })

  it('exposes context_spine_verify_citation and verifies valid citation', async () => {
    const verifyTool = contextSpineTools.find((t) => t.name === 'context_spine_verify_citation')
    expect(verifyTool).toBeDefined()

    const res = await verifyTool!.execute({ citationId: 'cite-fl-cfg8080' }, {} as unknown as ToolContext)
    const text = res.content
    expect(text).toContain('is VERIFIED')
  })
})
