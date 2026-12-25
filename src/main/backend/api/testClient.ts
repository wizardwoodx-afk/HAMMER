import { request as httpRequest, type IncomingMessage } from 'node:http'

/**
 * Raw HTTP helpers for the local API tests.
 *
 * Deliberately node:http and not fetch: the DNS-rebinding guard is tested by
 * sending a foreign Host header, and a high-level client would overwrite it.
 */

export interface RawRequestInput {
  port: number
  path: string
  method?: string
  token?: string
  body?: string
  /** Overrides the Host header entirely — for the rebinding test. */
  headers?: Record<string, string>
  contentType?: string
}

export interface RawResponse {
  status: number
  body: string
}

export function collectBody(res: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    res.on('data', (chunk: Buffer) => chunks.push(chunk))
    res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })
}

export async function rawRequest(input: RawRequestInput): Promise<RawResponse> {
  const headers: Record<string, string> = { ...input.headers }
  if (input.token) headers.Authorization = `Bearer ${input.token}`
  if (input.body !== undefined) {
    headers['Content-Type'] = input.contentType ?? 'application/json'
    headers['Content-Length'] = String(Buffer.byteLength(input.body))
  }
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port: input.port, path: input.path, method: input.method ?? 'GET', headers },
      (res) => {
        void collectBody(res).then((body) => resolve({ status: res.statusCode ?? 0, body }))
      }
    )
    req.on('error', reject)
    req.end(input.body)
  })
}

/** Parses a JSON body into the shape the test declares. `unknown` in the
 *  middle, never `any`. */
export function parseAs<T>(text: string): T {
  return JSON.parse(text) as unknown as T
}
