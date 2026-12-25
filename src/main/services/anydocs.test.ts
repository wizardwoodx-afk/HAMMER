import { describe, expect, it, vi } from 'vitest'
import { AnyDocsService } from './anydocs'

describe('AnyDocsService', () => {
  it('initializes status correctly without API key', () => {
    const service = new AnyDocsService()
    const status = service.getStatus()
    expect(status.hasApiKey).toBe(false)
    expect(status.activeEngine).toBe('builtin_offline_engine')
    expect(status.apiUrl).toContain('firecrawl')
  })

  it('updates API key and transitions status to firecrawl_api', () => {
    const service = new AnyDocsService()
    service.setApiKey('fc_test_key_12345')
    const status = service.getStatus()
    expect(status.hasApiKey).toBe(true)
    expect(status.activeEngine).toBe('firecrawl_api')
  })

  it('scrapes via builtin engine with semantic markdown extraction', async () => {
    const mockHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <title>ERPNext API Guide - Documentation</title>
          <meta name="description" content="Complete guide to ERPNext REST API endpoints.">
        </head>
        <body>
          <nav>Sidebar Navigation</nav>
          <main>
            <h1>ERPNext REST API</h1>
            <p>Use the REST API to interact with DocTypes.</p>
            <h2>Authentication</h2>
            <p>Pass API secret in Authorization header.</p>
            <pre><code class="language-bash">curl -X GET https://example.erpnext.com/api/resource/Customer</code></pre>
            <table>
              <tr><th>Field</th><th>Type</th></tr>
              <tr><td>customer_name</td><td>Data</td></tr>
            </table>
            <a href="https://docs.erpnext.com/api/v14/methods">Methods Reference</a>
          </main>
        </body>
      </html>
    `

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => mockHtml
    }) as unknown as typeof fetch

    const service = new AnyDocsService(undefined, undefined, mockFetch)

    const result = await service.scrapeDoc({
      url: 'https://docs.erpnext.com/api/v14/rest'
    })

    expect(result.url).toBe('https://docs.erpnext.com/api/v14/rest')
    expect(result.title).toContain('ERPNext API Guide')
    expect(result.description).toContain('ERPNext REST API')
    expect(result.markdown).toContain('# ERPNext REST API')
    expect(result.markdown).toContain('## Authentication')
    expect(result.markdown).toContain('curl -X GET')
    expect(result.markdown).toContain('| Field | Type |')
    expect(result.markdown).toContain('| customer_name | Data |')
    expect(result.source).toBe('builtin_offline_engine')
    expect(result.links).toContain('https://docs.erpnext.com/api/v14/methods')
  })

  it('maps doc URLs under base domain using builtin scraper links', async () => {
    const mockHtml = `
      <html>
        <head><title>Docs Home</title></head>
        <body>
          <main>
            <h1>Home</h1>
            <a href="https://docs.example.com/getting-started">Getting Started</a>
            <a href="https://docs.example.com/tutorials">Tutorials</a>
            <a href="https://external.com/irrelevant">External</a>
          </main>
        </body>
      </html>
    `

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => mockHtml
    }) as unknown as typeof fetch

    const service = new AnyDocsService(undefined, undefined, mockFetch)

    const map = await service.mapDocs('https://docs.example.com')
    expect(map.url).toBe('https://docs.example.com')
    expect(map.links).toContain('https://docs.example.com/getting-started')
    expect(map.links).toContain('https://docs.example.com/tutorials')
    expect(map.links).not.toContain('https://external.com/irrelevant')
  })
})
