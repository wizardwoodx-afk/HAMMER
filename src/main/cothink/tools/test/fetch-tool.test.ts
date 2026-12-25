import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as dns from 'node:dns'
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ToolExecutionContext } from '@co-think/contracts'

/**
 * The guarded fetch connects to the address it validated.
 *
 * The resolver is mocked, never the network: the pinned dispatcher's lookup
 * must answer from the validated addresses, so a resolver that changes its
 * answer between the check and the connect cannot move the socket. The
 * address classifier is stubbed to allow loopback only so the test can run a
 * real server locally; the refusal test uses the real classifier.
 */

vi.mock('@co-think/policy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@co-think/policy')>()
  return { ...actual, checkResolvedAddress: vi.fn(actual.checkResolvedAddress) }
})

import { NetFetchTool, pinnedLookup } from '@co-think/tools'
import { checkResolvedAddress } from '@co-think/policy'

const lookup = vi.spyOn(dns.promises, 'lookup')
const classifier = vi.mocked(checkResolvedAddress)
let realClassifier: typeof checkResolvedAddress

function context(): ToolExecutionContext {
  return {
    signal: new AbortController().signal,
    now: () => new Date().toISOString()
  } as unknown as ToolExecutionContext
}

let server: http.Server
let origin: string
const hits: string[] = []

beforeAll(async () => {
  realClassifier = (await vi.importActual<typeof import('@co-think/policy')>('@co-think/policy')).checkResolvedAddress
  server = http.createServer((request, response) => {
    hits.push(request.url ?? '')
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('hello from the pinned address')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  origin = `http://rebind.example:${address.port}`
})

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  )
})

beforeEach(() => {
  hits.length = 0
  lookup.mockReset()
  classifier.mockReset()
  classifier.mockImplementation(realClassifier)
})

describe('the guarded fetch pins the validated address', () => {
  it('pinnedLookup answers from the pin and refuses anything else', () => {
    const pin = {
      hostname: 'example.test',
      addresses: [{ address: '93.184.216.34', family: 4 }]
    }
    const lookupFn = pinnedLookup(() => pin)

    const answers: unknown[] = []
    lookupFn('example.test', { all: true }, (_err, address) => answers.push(address))
    expect(answers).toEqual([[{ address: '93.184.216.34', family: 4 }]])

    // A hostname the pin was not validated for never resolves.
    let wrongHost: string | undefined
    lookupFn('other.test', { all: true }, (err) => {
      wrongHost = (err as NodeJS.ErrnoException | null)?.code
    })
    expect(wrongHost).toBe('ENOTFOUND')

    // A family the pin has no address for never resolves either.
    let wrongFamily: string | undefined
    lookupFn('example.test', { family: 6 }, (err) => {
      wrongFamily = (err as NodeJS.ErrnoException | null)?.code
    })
    expect(wrongFamily).toBe('ENOTFOUND')
  })

  it('refuses a private resolved address before any connection', async () => {
    lookup.mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }])

    const tool = new NetFetchTool()
    await expect(
      tool.execute({ url: `${origin}/private`, maxBytes: 1000 }, context())
    ).rejects.toMatchObject({ code: 'policy/ssrf-blocked' })
    expect(hits).toEqual([])
  })

  it('connects to the address the resolver returned at validation time', async () => {
    classifier.mockReturnValue({ allowed: true })
    lookup.mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }])

    const tool = new NetFetchTool()
    const result = await tool.execute({ url: `${origin}/ok`, maxBytes: 1000 }, context())

    expect(result.status).toBe('ok')
    expect(hits).toContain('/ok')
  })

  it('cannot be redirected when the resolver changes its answer before connect', async () => {
    classifier.mockReturnValue({ allowed: true })
    // The check sees loopback (the local server); a re-resolution at connect
    // time would see an unroutable address instead.
    lookup.mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }])
    lookup.mockResolvedValue([{ address: '10.9.9.9', family: 4 }])

    const tool = new NetFetchTool()
    const result = await tool.execute({ url: `${origin}/pinned`, maxBytes: 1000 }, context())

    expect(result.status).toBe('ok')
    expect(hits).toContain('/pinned')
    // Exactly one resolution: the validation. The connect never asked again.
    expect(lookup).toHaveBeenCalledTimes(1)
  })
})
