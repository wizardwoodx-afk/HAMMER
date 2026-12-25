import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import type { McpServerConfig, McpServerStatus, McpToolInfo } from '@shared/types'
import { store } from '../store'
import { isMcpServerAllowed } from '../managedSettings'
import type { AgentTool } from '../agent/tools/types'
import { sendTaskEvent } from '../emitter'
import { truncate } from '../util'
import { getPaths } from '../paths'
import { tmpdir } from 'node:os'
import { buildMcpStdioEnv } from '../backend/mcp'

interface Connection {
  config: McpServerConfig
  client: Client
  tools: McpToolInfo[]
  status: 'ready' | 'error'
  error?: string
}

/** The child server's working directory. Never the process launch directory. */
function mcpWorkingDirectory(): string {
  try {
    const root = getPaths()?.root
    if (typeof root === 'string' && root.length > 0) return root
  } catch {
    /* no profile */
  }
  return tmpdir()
}

function sanitizeName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'server'
}

/**
 * Stdio MCP servers launch local commands - the same authority the shell
 * switch governs. First-party presets are exempt; a renderer-supplied server
 * is refused while shell access is off.
 */
export function assertMcpLaunchAllowed(config: McpServerConfig, allowShell: boolean): void {
  if ((config.transport ?? 'stdio') !== 'stdio') return
  if (config.preset) return
  if (!config.command.trim()) return
  if (allowShell) return
  throw new Error('Stdio MCP servers run local commands. Enable shell access in Settings → Policies first.')
}

/**
 * Refuse an upsert that would pair stored secrets with a new endpoint: when a
 * server that already has headers/env is re-pointed (URL, command or args),
 * every stored secret name must be supplied explicitly with a non-blank
 * value. Otherwise the blank values from the renderer's projection would be
 * merged back with the stored secrets and sent to the new target.
 */
export function assertMcpUpsertSafe(input: McpServerConfig, existing: McpServerConfig | undefined): void {
  if (!existing) return
  const repointed =
    (existing.url ?? '') !== (input.url ?? '') ||
    existing.command !== input.command ||
    JSON.stringify(existing.args ?? []) !== JSON.stringify(input.args ?? [])
  if (!repointed) return
  const storedHeaders = Object.keys(existing.headers ?? {})
  const storedEnv = Object.keys(existing.env ?? {})
  if (storedHeaders.length === 0 && storedEnv.length === 0) return
  const supplied = (values: Record<string, string> | undefined, names: string[]): boolean =>
    names.every((name) => typeof values?.[name] === 'string' && values[name]!.length > 0)
  if (supplied(input.headers, storedHeaders) && supplied(input.env, storedEnv)) return
  throw new Error(
    'Changing the endpoint or command of an MCP server that has stored headers/env requires supplying those values again.'
  )
}

/**
 * Race a promise against a timer, always clearing the timer afterwards: the
 * losing timer must not keep the event loop (and the process) alive for up to
 * the full timeout after the raced promise settled.
 *
 * Exported for its own unit test; not part of the manager's public surface.
 */
export async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms)
      })
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

class McpManager {
  private connections = new Map<string, Connection>()
  private starting = new Map<string, string>()
  /** Clients whose `connect()` is still in flight, so a newer connect can cancel them. */
  private pendingConnects = new Map<string, Client>()
  /** Per-id generation; a superseded connect must never write the shared state. */
  private generations = new Map<string, number>()

  private toolName(server: McpServerConfig, tool: string): string {
    return `mcp__${sanitizeName(server.name)}__${tool}`
  }

  async startAll(): Promise<void> {
    /* Raw configs (secrets intact) — the public projection blanks
     * headers/env, which broke every authenticated server on restart. */
    const configs = store.getMcpServerConfigs().filter((server) => server.enabled)
    await Promise.all(configs.map((config) => this.connect(config)))
  }

  async connect(config: McpServerConfig): Promise<void> {
    /* Every connect for one id gets a generation. A second connect while the
     * first is still awaiting client.connect() closes the pending client (the
     * loser must not keep a child process alive) and the loser's result is
     * discarded instead of overwriting the newer connection.
     *
     * disconnect() bumps the generation (invalidating any in-flight
     * connect), so this connect takes its generation AFTER disconnecting —
     * taking it before would make this very connect look superseded. */
    await this.disconnect(config.id)
    const generation = (this.generations.get(config.id) ?? 0) + 1
    this.generations.set(config.id, generation)
    if (!config.enabled) return
    if (!isMcpServerAllowed(config)) {
      const message = `MCP server “${config.name}” is blocked by enterprise policy.`
      this.connections.set(config.id, {
        config,
        client: new Client({ name: 'selfimpulse', version: '0.1.0' }, { capabilities: {} }),
        tools: [],
        status: 'error',
        error: message
      })
      sendTaskEvent({
        type: 'toast',
        level: 'error',
        message
      })
      return
    }
    this.starting.set(config.id, 'starting')

    let stderr = ''
    let transport: StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport
    try {
      const kind = config.transport ?? 'stdio'
      if (kind === 'http') {
        if (!config.url) throw new Error('This HTTP MCP server has no endpoint URL.')
        transport = new StreamableHTTPClientTransport(new URL(config.url), {
          requestInit: { headers: config.headers }
        })
      } else if (kind === 'sse') {
        if (!config.url) throw new Error('This SSE MCP server has no endpoint URL.')
        transport = new SSEClientTransport(new URL(config.url), {
          eventSourceInit: { fetch: (url, init) => fetch(url, { ...init, headers: config.headers }) },
          requestInit: { headers: config.headers }
        })
      } else {
        if (!config.command) throw new Error('This stdio MCP server has no command.')
        assertMcpLaunchAllowed(config, store.getPublicSettings().allowShell)
        const stdio = new StdioClientTransport({
          command: config.command,
          args: config.args,
          env: buildMcpStdioEnv(config.env ?? {}),
          stderr: 'pipe',
          /* A stable working directory for a child server. The launch directory
           * is not stable: a desktop shortcut can start the app in System32, and
           * a stdio server that resolves a relative path against it would read
           * or write the wrong tree. The profile root is explicit and per-user. */
          cwd: mcpWorkingDirectory()
        })
        stdio.stderr?.on('data', (chunk: Buffer) => {
          stderr += chunk.toString()
          if (stderr.length > 8000) stderr = stderr.slice(-8000)
        })
        transport = stdio
      }
    } catch (error) {
      this.starting.delete(config.id)
      const message = error instanceof Error ? error.message : String(error)
      this.connections.set(config.id, {
        config,
        client: new Client({ name: 'selfimpulse', version: '0.1.0' }, { capabilities: {} }),
        tools: [],
        status: 'error',
        error: message
      })
      sendTaskEvent({
        type: 'toast',
        level: 'error',
        message: `MCP server “${config.name}” failed: ${message}`
      })
      return
    }

    const client = new Client(
      { name: 'selfimpulse', version: '0.1.0' },
      { capabilities: {} }
    )
    this.pendingConnects.set(config.id, client)

    try {
      await withTimeout(client.connect(transport), 120000, 'MCP server did not start within 120s.')
      const tools: McpToolInfo[] = []
      let cursor: string | undefined
      /* Bounded pagination: a hostile/buggy server returning endless
       * cursors must not loop forever growing this array. */
      let pages = 0
      do {
        if (++pages > 100 || tools.length > 2000) {
          throw new Error(`MCP server “${config.name}” returned too many tools; refusing to list more.`)
        }
        const page = await withTimeout(
          client.listTools(cursor ? { cursor } : undefined),
          30000,
          'MCP server tool listing timed out.'
        )
        for (const tool of page.tools) {
          tools.push({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema as Record<string, unknown>
          })
        }
        cursor = page.nextCursor
      } while (cursor)

      if (this.generations.get(config.id) !== generation) {
        /* a newer connect superseded this one while it was starting */
        try {
          await client.close()
        } catch {
          /* already closed */
        }
        return
      }
      this.pendingConnects.delete(config.id)
      this.connections.set(config.id, { config, client, tools, status: 'ready' })
      this.starting.delete(config.id)
      void import('./toolTrustSync')
        .then(({ syncToolDescriptors }) =>
          syncToolDescriptors(
            config.name,
            tools.map((tool) => ({ name: tool.name, description: tool.description, inputJsonSchema: tool.inputSchema }))
          )
        )
        .catch((err) => console.warn('[mcp] tool trust sync failed:', err))
      sendTaskEvent({
        type: 'toast',
        level: 'success',
        message: `Connected MCP server “${config.name}” (${tools.length} tools)`
      })
    } catch (error) {
      if (this.generations.get(config.id) !== generation) {
        /* superseded: the newer connect owns the shared state */
        return
      }
      this.pendingConnects.delete(config.id)
      this.starting.delete(config.id)
      const message = error instanceof Error ? error.message : String(error)
      this.connections.set(config.id, {
        config,
        client,
        tools: [],
        status: 'error',
        error: stderr ? `${message}\n${truncate(stderr, 1200)}` : message
      })
      sendTaskEvent({
        type: 'toast',
        level: 'error',
        message: `MCP server “${config.name}” failed: ${message}`
      })
      try {
        await client.close()
      } catch {
        /* ignore */
      }
    }
  }

  async disconnect(id: string): Promise<void> {
    /* Invalidate any in-flight connect for this id FIRST (its generation
     * check will discard the result instead of resurrecting the
     * connection the user just closed), and close the pending client so
     * its child process does not outlive the disconnect. */
    this.generations.set(id, (this.generations.get(id) ?? 0) + 1)
    this.starting.delete(id)
    const pending = this.pendingConnects.get(id)
    if (pending) {
      this.pendingConnects.delete(id)
      try {
        await pending.close()
      } catch {
        /* ignore */
      }
    }
    const connection = this.connections.get(id)
    if (!connection) return
    this.connections.delete(id)
    try {
      await connection.client.close()
    } catch {
      /* ignore */
    }
  }

  async closeAll(): Promise<void> {
    /* Invalidate every in-flight connect FIRST, exactly like disconnect():
       its generation check must discard the result instead of resurrecting
       a server after shutdown. */
    for (const id of new Set([...this.pendingConnects.keys(), ...this.starting.keys()])) {
      this.generations.set(id, (this.generations.get(id) ?? 0) + 1)
    }
    this.starting.clear()
    /* in-flight connects hold child processes too: close them before the
       recorded connections, or quit leaves them running */
    for (const client of this.pendingConnects.values()) {
      try {
        await client.close()
      } catch {
        /* already closed */
      }
    }
    this.pendingConnects.clear()
    await Promise.all([...this.connections.keys()].map((id) => this.disconnect(id)))
  }

  getStatuses(): McpServerStatus[] {
    const configs = store.getPublicSettings().mcpServers
    return configs.map((config) => {
      const connection = this.connections.get(config.id)
      const starting = this.starting.has(config.id)
      if (starting) {
        return { id: config.id, name: config.name, status: 'starting', tools: [] }
      }
      if (!config.enabled) {
        return { id: config.id, name: config.name, status: 'stopped', tools: [] }
      }
      if (!connection) {
        return { id: config.id, name: config.name, status: 'stopped', tools: [] }
      }
      return {
        id: config.id,
        name: config.name,
        status: connection.status,
        error: connection.error,
        tools: connection.tools
      }
    })
  }

  async callTool(serverId: string, toolName: string, args: Record<string, unknown>): Promise<{
    text: string
    isError: boolean
  }> {
    const connection = this.connections.get(serverId)
    if (!connection || connection.status !== 'ready') {
      return { text: 'MCP server is not connected.', isError: true }
    }
    /* Enforce at this door, not only in getAgentTools(): a tool closure
     * built at listing time can outlive the listing. If the server has
     * since removed or replaced the tool, or the allowlist has narrowed,
     * the stale closure must not be able to invoke it — check the CURRENT
     * tool list and allowlist on every call. */
    if (!connection.tools.some((tool) => tool.name === toolName)) {
      return {
        text: `MCP tool "${toolName}" is not offered by server "${connection.config.name}" (it may have been removed since listing).`,
        isError: true
      }
    }
    const allow = connection.config.toolAllowlist?.length
      ? new Set(connection.config.toolAllowlist)
      : undefined
    if (allow && !allow.has(toolName)) {
      return {
        text: `MCP tool "${toolName}" is not allowed by the allowlist for server "${connection.config.name}".`,
        isError: true
      }
    }
    try {
      const result = (await withTimeout(
        connection.client.callTool({ name: toolName, arguments: args }),
        180000,
        'MCP tool call timed out after 180s.'
      )) as {
        isError?: boolean
        content?: Array<{ type: string; text?: string; mimeType?: string; data?: string }>
        structuredContent?: unknown
      }
      const parts: string[] = []
      for (const item of result.content ?? []) {
        if (item.type === 'text' && item.text) parts.push(item.text)
        else if (item.type === 'image') parts.push(`[image ${item.mimeType ?? ''} ${item.data?.length ?? 0} bytes]`)
        else if (item.type === 'audio') parts.push(`[audio ${item.mimeType ?? ''}]`)
        else parts.push(`[${item.type}]`)
      }
      if (!parts.length && result.structuredContent) {
        parts.push(JSON.stringify(result.structuredContent))
      }
      return {
        text: truncate(parts.join('\n') || '(no output)', 30000),
        isError: Boolean(result.isError)
      }
    } catch (error) {
      return {
        text: `MCP tool error: ${error instanceof Error ? error.message : String(error)}`,
        isError: true
      }
    }
  }

  getAgentTools(): AgentTool[] {
    const tools: AgentTool[] = []
    for (const connection of this.connections.values()) {
      if (connection.status !== 'ready') continue
      const allow = connection.config.toolAllowlist?.length
        ? new Set(connection.config.toolAllowlist)
        : undefined
      for (const tool of connection.tools) {
        if (allow && !allow.has(tool.name)) continue
        const name = this.toolName(connection.config, tool.name)
        tools.push({
          name,
          title: `MCP · ${connection.config.name} · ${tool.name}`,
          description: `[MCP server: ${connection.config.name}] ${tool.description ?? tool.name}`,
          inputSchema: tool.inputSchema ?? { type: 'object', additionalProperties: true },
          sideEffect: 'execute',
          risk: 'medium',
          approval: 'policy',
          execute: async (args: Record<string, unknown>) => {
            const result = await this.callTool(connection.config.id, tool.name, args ?? {})
            return { content: result.text, isError: result.isError }
          },
          summarize: (args: Record<string, unknown>) => `${connection.config.name} · ${tool.name} ${JSON.stringify(args).slice(0, 160)}`
        })
      }
    }
    return tools
  }
}

export const mcpManager = new McpManager()
