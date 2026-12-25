import { describe, expect, it, vi } from 'vitest'
import { safeEgressFetch } from '../selfimpulse/security/egressNet'
import { coWorkPageReader } from './web'

vi.mock('../selfimpulse/security/egressNet', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../selfimpulse/security/egressNet')>()
  return { ...actual, safeEgressFetch: vi.fn() }
})

describe('coWorkPageReader', () => {
  it('reads an HTML page through the guarded fetch and strips non-content markup', async () => {
    const html = `<!DOCTYPE html>
      <html>
        <head><title>Readable</title></head>
        <body>
          <script>evil()</script>
          <style>.x { color: red }</style>
          <p>Hello <b>cowork</b>.</p>
        </body>
      </html>`
    vi.mocked(safeEgressFetch).mockResolvedValueOnce(
      new Response(html, { status: 200, headers: { 'content-type': 'text/html' } })
    )

    const page = await coWorkPageReader.read('https://example.com/doc')

    expect(page.ok).toBe(true)
    if (!page.ok) return
    expect(page.title).toBe('Readable')
    expect(page.status).toBe(200)
    expect(page.text).toContain('Hello cowork.')
    expect(page.text).not.toContain('evil()')
    expect(page.text).not.toContain('color: red')
  })

  it('reports an HTTP failure without throwing', async () => {
    vi.mocked(safeEgressFetch).mockResolvedValueOnce(new Response('missing', { status: 404 }))

    const page = await coWorkPageReader.read('https://example.com/missing')

    expect(page).toEqual({ ok: false, code: 'http_error', message: 'The page answered HTTP 404.' })
  })

  it('returns plain text for non-HTML responses', async () => {
    vi.mocked(safeEgressFetch).mockResolvedValueOnce(
      new Response('plain words', { status: 200, headers: { 'content-type': 'text/plain' } })
    )

    const page = await coWorkPageReader.read('https://example.com/file.txt')

    expect(page.ok).toBe(true)
    if (!page.ok) return
    expect(page.title).toBe('example.com')
    expect(page.text).toBe('plain words')
  })
})
