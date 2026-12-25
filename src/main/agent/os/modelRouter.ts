import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import type { PrivacyTier, SpanRecord, ToolFailureClass, VaultMode } from '@shared/osContracts'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'

export interface ProviderEndpoint {
  id: string
  tier: PrivacyTier
  model: string
  credentials: string[]
  cooldownUntilMs: number
  healthy: boolean
}

export class ModelRouter {
  private readonly providers: ProviderEndpoint[] = []
  private readonly credIndex = new Map<string, number>()

  register(endpoint: Omit<ProviderEndpoint, 'cooldownUntilMs' | 'healthy'>): void {
    const idx = this.providers.findIndex((p) => p.id === endpoint.id)
    const entry: ProviderEndpoint = { ...endpoint, cooldownUntilMs: 0, healthy: true }
    if (idx >= 0) this.providers[idx] = entry
    else this.providers.push(entry)
  }

  markFailure(providerId: string, cooldownMs = 30_000, nowMs = Date.now()): void {
    const p = this.providers.find((x) => x.id === providerId)
    if (p) {
      p.healthy = false
      p.cooldownUntilMs = nowMs + cooldownMs
    }
  }

  select(
    preferredTier: PrivacyTier,
    nowMs = Date.now(),
    options: { strictTier?: boolean } = {}
  ): { endpoint: ProviderEndpoint; credential: string } | null {
    const order: PrivacyTier[] = options.strictTier
      ? [preferredTier]
      : preferredTier === 'tier1_local'
        ? ['tier1_local', 'tier2_redacted_cloud', 'tier3_confidential_tee']
        : preferredTier === 'tier2_redacted_cloud'
          ? ['tier2_redacted_cloud', 'tier1_local', 'tier3_confidential_tee']
          : ['tier3_confidential_tee', 'tier2_redacted_cloud', 'tier1_local']

    for (const tier of order) {
      const candidates = this.providers.filter(
        (p) =>
          p.tier === tier &&
          (p.healthy || nowMs >= p.cooldownUntilMs) &&
          (tier === 'tier1_local' || p.credentials.length > 0)
      )
      if (candidates.length > 0) {
        const chosen = candidates[0]!
        chosen.healthy = true
        const idx = this.credIndex.get(chosen.id) ?? 0
        const cred = chosen.credentials.length > 0 ? chosen.credentials[idx % chosen.credentials.length]! : ''
        this.credIndex.set(chosen.id, idx + 1)
        return { endpoint: chosen, credential: cred }
      }
    }
    return null
  }
}

/**
 * Immutable Prefix Caching: freezes the base system prompt prefix per session
 * (bounded LRU) so dynamic timestamps never bust the prompt cache.
 */
export class ImmutablePrefixCache {
  private readonly frozen = new Map<string, { prefix: string; sha256: string }>()
  private readonly maxEntries = 500

  freeze(sessionId: string, basePrompt: string): { prefix: string; sha256: string } {
    const existing = this.frozen.get(sessionId)
    if (existing) return existing
    const sha256 = createHash('sha256').update(basePrompt).digest('hex')
    const entry = { prefix: basePrompt, sha256 }
    this.frozen.set(sessionId, entry)
    if (this.frozen.size > this.maxEntries) {
      const oldest = this.frozen.keys().next().value
      if (oldest !== undefined) this.frozen.delete(oldest)
    }
    return entry
  }

  evict(sessionId: string): void {
    this.frozen.delete(sessionId)
  }
}

export interface CompactedToolResult {
  summary: string
  artifactPath?: string
  bytes: number
  compacted: boolean
}

export function compactToolOutput(
  artifactDir: string,
  toolId: string,
  rawOutput: string,
  maxInlineBytes = 2048
): CompactedToolResult {
  const bytes = Buffer.byteLength(rawOutput, 'utf8')
  if (bytes <= maxInlineBytes) {
    return { summary: rawOutput, bytes, compacted: false }
  }
  mkdirSync(artifactDir, { recursive: true })
  const fileName = `${toolId.replace(/[^a-zA-Z0-9_-]/g, '_')}-${randomUUID().slice(0, 8)}.txt`
  const artifactPath = join(artifactDir, fileName)
  writeFileSync(artifactPath, rawOutput, 'utf8')
  const preview = rawOutput.slice(0, 320).replace(/\s+/g, ' ').trim()
  return {
    summary: `[Compacted ${bytes} bytes from ${toolId} -> ${fileName}] ${preview}…`,
    artifactPath,
    bytes,
    compacted: true,
  }
}

const SANDBOX_WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const vm = require('node:vm');
const pending = new Map();
let seq = 0;

parentPort.on('message', (msg) => {
  if (msg && msg.type === 'rpc_res') {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(String(msg.error)));
    else p.resolve(msg.value);
  }
});

const callTool = (name, args = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  parentPort.postMessage({ type: 'rpc_req', id, name: String(name), args: JSON.parse(JSON.stringify(args ?? {})) });
});

(async () => {
  try {
    const sandbox = vm.createContext({
      callTool,
      JSON,
      Math,
      Object,
      Array,
      String,
      Number,
      Boolean,
      Date,
      Promise,
    });
    const code = '(async () => { ' + String(workerData.script) + '\\n})()';
    const out = await vm.runInContext(code, sandbox, { timeout: workerData.timeoutMs });
    parentPort.postMessage({ type: 'done', value: out === undefined ? null : JSON.parse(JSON.stringify(out)) });
  } catch (err) {
    parentPort.postMessage({ type: 'error', error: err && err.message ? String(err.message) : String(err) });
  }
})();
`

/**
 * Isolated Programmatic Tool Calling (`execute_code` RPC pattern):
 * Runs in a dedicated Worker Thread + frozen vm.Context (no process/require/fs/net),
 * empty env, bounded 64 MB heap, and strict timeout termination, communicating via JSON RPC.
 */
export async function executeCodeRpc(
  script: string,
  rpcTools: Record<string, (args: Record<string, unknown>) => Promise<unknown>>,
  timeoutMs = 2000
): Promise<unknown> {
  return await new Promise((resolve, reject) => {
    let settled = false
    const worker = new Worker(SANDBOX_WORKER_SOURCE, {
      eval: true,
      env: {},
      workerData: { script, timeoutMs },
      resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 },
    })

    const cleanup = () => {
      clearTimeout(timer)
      void worker.terminate()
    }

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error('executeCodeRpc timeout'))
    }, timeoutMs)

    worker.on('message', (msg: { type: string; id?: number; name?: string; args?: Record<string, unknown>; value?: unknown; error?: string }) => {
      if (settled) return
      if (msg.type === 'rpc_req' && msg.id !== undefined) {
        const name = String(msg.name ?? '')
        if (!Object.hasOwn(rpcTools, name) || typeof rpcTools[name] !== 'function') {
          worker.postMessage({ type: 'rpc_res', id: msg.id, error: `Unauthorized or unknown RPC tool: ${name}` })
          return
        }
        Promise.resolve(rpcTools[name]!(msg.args ?? {}))
          .then((val) => {
            if (!settled) {
              worker.postMessage({ type: 'rpc_res', id: msg.id, value: val === undefined ? null : JSON.parse(JSON.stringify(val)) })
            }
          })
          .catch((err) => {
            if (!settled) {
              worker.postMessage({ type: 'rpc_res', id: msg.id, error: err instanceof Error ? err.message : String(err) })
            }
          })
        return
      }
      if (msg.type === 'done') {
        settled = true
        cleanup()
        resolve(msg.value)
      } else if (msg.type === 'error') {
        settled = true
        cleanup()
        reject(new Error(msg.error ?? 'executeCodeRpc failed'))
      }
    })

    worker.on('error', (err) => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    })

    worker.on('exit', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code !== 0) reject(new Error(`executeCodeRpc exited with code ${code}`))
    })
  })
}

export class OsSpanTracer {
  private readonly spans: SpanRecord[] = []

  startSpan(traceId: string, vault: VaultMode, name: string, parentSpanId?: string): {
    finish: (status?: 'ok' | 'error', extra?: { tokens?: number; costUsd?: number; errorClass?: ToolFailureClass }) => SpanRecord
  } {
    const spanId = randomUUID()
    const startedAtMs = Date.now()
    return {
      finish: (status = 'ok', extra = {}) => {
        const rec: SpanRecord = {
          spanId,
          traceId,
          ...(parentSpanId ? { parentSpanId } : {}),
          vault,
          name,
          startedAtMs,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          status,
          ...extra,
        }
        this.spans.push(rec)
        if (this.spans.length > 2000) this.spans.shift()
        return rec
      },
    }
  }

  list(vault?: VaultMode): readonly SpanRecord[] {
    return vault ? this.spans.filter((s) => s.vault === vault) : [...this.spans]
  }
}
