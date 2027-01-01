import { z } from 'zod'
import { defineTool, toolResultError, type AgentTool } from './types'

/**
 * run_app_adapter — the agent door into the application-adapter registry.
 *
 * One validated execution path for every local app runtime (builtin
 * document engine, external craft CLIs): the registry checks the adapter
 * and operation exist, that the operation is executable, and that the
 * workspace is real; every file path in `params` resolves inside the task
 * workspace. Imported lazily inside execute() to avoid a startup cycle
 * (same pattern as schedule_reminder).
 */
const runAppAdapter = defineTool({
  name: 'run_app_adapter',
  title: 'Run an application adapter operation',
  description:
    'Execute a declared operation on a registered local application adapter (adapter IDs: documents, wordcraft, deckcraft, gridcraft, pdfcraft, photocraft, …). ' +
    'Operations: documents → create-document / create-pdf / create-spreadsheet / create-presentation / extract-text / convert-to-pdf; ' +
    'external CLIs → detect / run-commands / read-info / convert. All file paths in params are relative to the task workspace. ' +
    'Use for running an app the registry has probed ready, e.g. extract-text on a report, or convert a file through its native CLI.',
  schema: z.object({
    adapter: z.string().trim().min(1).max(128).describe('Adapter id, e.g. "documents" or "wordcraft".'),
    operation: z.string().trim().min(1).max(128).describe('Operation id declared by the adapter, e.g. "extract-text".'),
    params: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('Operation parameters as a JSON object; file paths are workspace-relative.')
  }),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args, ctx) => {
    try {
      const { appAdapters } = await import('../../services/appAdapters')
      const result = await appAdapters.execute(args.adapter, args.operation, args.params ?? {}, {
        workspace: ctx.workspace
      })
      let artifactNote = ''
      if (result.filePath) {
        const artifact = await ctx.addArtifact(result.filePath)
        artifactNote = artifact ? ` (artifact ${artifact.id})` : ''
      }
      const payload = result.text ?? (result.data !== undefined ? JSON.stringify(result.data, null, 2) : '')
      const clipped = payload.length > 20_000 ? `${payload.slice(0, 20_000)}\n… (truncated)` : payload
      return {
        content: `${result.summary}${artifactNote}${clipped ? `\n\n${clipped}` : ''}`
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Run ${args.adapter}:${args.operation}`
})

/**
 * app_adapter_history — read the persisted execution book: what ran, where,
 * whether it worked, and which revision of which file it produced.
 */
const appAdapterHistory = defineTool({
  name: 'app_adapter_history',
  title: 'Read adapter operation history',
  description:
    'List recent application-adapter executions recorded by the registry (adapter, operation, workspace, success or the error, produced file and its content revision). ' +
    'Use to answer "what did you run / when did that file last change" questions about adapter-driven work.',
  schema: z.object({
    adapter: z.string().trim().min(1).max(128).optional().describe('Only show this adapter id, e.g. "documents".'),
    limit: z.number().int().min(1).max(50).optional().describe('How many recent records to return (default 10).')
  }),
  sideEffect: 'read',
  execute: async (args) => {
    try {
      const { appAdapters } = await import('../../services/appAdapters')
      const records = await appAdapters.history({ adapterId: args.adapter, limit: args.limit ?? 10 })
      if (records.length === 0) {
        return { content: 'No adapter operations have been recorded yet.' }
      }
      const lines = records.map((r) => {
        const file = r.filePath ? ` → ${r.filePath.split(/[\\/]/).pop()}${r.fileRevision ? ` (rev ${r.fileRevision})` : ''}` : ''
        const outcome = r.ok ? r.summary : `FAILED: ${r.error ?? 'unknown error'}`
        return `[${r.at}] ${r.adapterId}:${r.operation} ${outcome}${file}`
      })
      return { content: lines.join('\n') }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => (args.adapter ? `History for ${args.adapter}` : 'Recent adapter history')
})

/**
 * manage_app_resource — the agent door into the draft lifecycle:
 * open a workspace resource in an adapter (captures its base revision),
 * stage replacement text, then commit — which lands only if the file
 * still matches the base revision. A changed file is a conflict error,
 * never a silent overwrite.
 */
const manageAppResource = defineTool({
  name: 'manage_app_resource',
  title: 'Open, stage, and commit workspace resources safely',
  description:
    'Revision-checked editing through an application adapter. action=open (adapter + path) captures the base revision and text preview; ' +
    'action=stage (draftId + content) stages replacement text without touching the file; action=commit (draftId) writes only if the file is unchanged since open — otherwise it fails with a conflict; ' +
    'action=discard abandons the draft; action=list shows drafts. Paths are workspace-relative; the adapter must handle the file extension.',
  schema: z.object({
    action: z.enum(['open', 'stage', 'commit', 'discard', 'list']).describe('Lifecycle action to perform.'),
    adapter: z.string().trim().min(1).max(128).optional().describe('Adapter id for action=open, e.g. "documents".'),
    path: z.string().trim().min(1).max(1024).optional().describe('Workspace-relative resource path for action=open.'),
    draftId: z.string().trim().min(1).max(256).optional().describe('Draft id returned by action=open (stage/commit/discard).'),
    content: z.string().max(5 * 1024 * 1024).optional().describe('Replacement text for action=stage.')
  }),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args, ctx) => {
    try {
      const { appAdapters } = await import('../../services/appAdapters')
      switch (args.action) {
        case 'open': {
          if (!args.adapter || !args.path) {
            return { content: 'action=open needs both adapter and path.', isError: true }
          }
          const opened = await appAdapters.openResource({
            adapterId: args.adapter,
            workspace: ctx.workspace,
            path: args.path
          })
          const d = opened.draft
          return {
            content:
              `Opened ${d.path} in ${d.adapterId} (draft ${d.id}) at base revision ${d.baseRevision}` +
              `${d.baseSha256 ? `, sha ${d.baseSha256.slice(0, 12)}…` : ' (new file)'}, ${opened.sizeBytes} bytes.` +
              (d.contentPreview !== undefined
                ? `\n\nCurrent content:\n${d.contentPreview.slice(0, 4000)}`
                : '\n\n(File is binary or too large for a text preview; stage replaces it as text.)')
          }
        }
        case 'stage': {
          if (!args.draftId || args.content === undefined) {
            return { content: 'action=stage needs draftId and content.', isError: true }
          }
          const draft = await appAdapters.stageResource(args.draftId, args.content)
          return { content: `Staged ${draft.path} (sha ${draft.stagedSha256?.slice(0, 12)}…). The file on disk is untouched until commit.` }
        }
        case 'commit': {
          if (!args.draftId) return { content: 'action=commit needs a draftId.', isError: true }
          const committed = await appAdapters.commitResource(args.draftId)
          const artifact = await ctx.addArtifact(committed.filePath)
          return {
            content:
              `Committed ${committed.draft.path}` +
              `${committed.fileRevision ? ` as revision ${committed.fileRevision}` : ''}` +
              `${artifact ? ` (artifact ${artifact.id})` : ''}.`
          }
        }
        case 'discard': {
          if (!args.draftId) return { content: 'action=discard needs a draftId.', isError: true }
          const draft = await appAdapters.discardResource(args.draftId)
          return { content: `Discarded draft for ${draft.path}. The file was not changed.` }
        }
        case 'list': {
          const drafts = await appAdapters.listResourceDrafts()
          if (drafts.length === 0) return { content: 'No resource drafts on record.' }
          return {
            content: drafts
              .map((d) => `${d.id} · ${d.adapterId} · ${d.path} · ${d.state} · base r${d.baseRevision}`)
              .join('\n')
          }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `${args.action} resource${args.path ? ` ${args.path}` : ''}`
})

/**
 * manage_context_bundles — named, revisioned sets of workspace files.
 * Creating a bundle pins each file's SHA-256 + history revision (plus a
 * text snapshot when small); checking re-hashes the live files and
 * reports unchanged / changed / missing per entry.
 */
const manageContextBundles = defineTool({
  name: 'manage_context_bundles',
  title: 'Create and check context bundles',
  description:
    'Manage named context bundles (revisioned sets of workspace files). action=create (name + paths) pins current SHA-256/revision per file; ' +
    'action=check (bundle id) reports unchanged/changed/missing per file against the pin; action=list shows bundles; action=delete removes one. ' +
    'Paths are workspace-relative; every file must exist at create time.',
  schema: z.object({
    action: z.enum(['create', 'list', 'check', 'delete']).describe('Bundle action to perform.'),
    name: z.string().trim().min(1).max(80).optional().describe('Bundle name for action=create.'),
    paths: z.array(z.string().trim().min(1).max(1024)).min(1).max(50).optional().describe('Workspace-relative file paths for action=create.'),
    bundleId: z.string().trim().min(1).max(256).optional().describe('Bundle id for action=check/delete (from create/list).')
  }),
  sideEffect: 'write',
  risk: 'low',
  approval: 'never',
  execute: async (args, ctx) => {
    try {
      const { appAdapters } = await import('../../services/appAdapters')
      switch (args.action) {
        case 'create': {
          if (!args.name || !args.paths?.length) {
            return { content: 'action=create needs a name and at least one path.', isError: true }
          }
          const bundle = await appAdapters.createContextBundle({
            name: args.name,
            workspace: ctx.workspace,
            paths: args.paths
          })
          return {
            content:
              `Created context bundle "${bundle.name}" (${bundle.id}) with ${bundle.entries.length} resource(s): ` +
              bundle.entries.map((e) => `${e.path} r${e.revision}`).join(', ') +
              '.'
          }
        }
        case 'list': {
          const bundles = await appAdapters.listContextBundles()
          if (bundles.length === 0) return { content: 'No context bundles on record.' }
          return {
            content: bundles
              .map((b) => `${b.id} · "${b.name}" · ${b.entries.length} resource(s) · created ${b.createdAt}`)
              .join('\n')
          }
        }
        case 'check': {
          if (!args.bundleId) return { content: 'action=check needs a bundleId.', isError: true }
          const check = await appAdapters.checkContextBundle(args.bundleId)
          const lines = check.entries.map((e) => {
            const base = `${e.path}: ${e.status} (captured r${e.capturedRevision}`
            return e.status === 'unchanged'
              ? `${base})`
              : e.status === 'changed'
                ? `${base} → now r${e.currentRevision})`
                : `${base}; file is now missing)`
          })
          return { content: `Bundle check at ${check.checkedAt}:\n${lines.join('\n')}` }
        }
        case 'delete': {
          if (!args.bundleId) return { content: 'action=delete needs a bundleId.', isError: true }
          const { deleted } = await appAdapters.deleteContextBundle(args.bundleId)
          return { content: deleted ? `Deleted bundle ${args.bundleId}.` : `No bundle named ${args.bundleId} exists.` }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `${args.action} context bundle${args.name ? ` "${args.name}"` : ''}`
})

/**
 * manage_app_instances — application tabs over the adapter registry.
 * An instance opened with a path holds that file's live draft; stage and
 * commit act through the instance (commit rotates to a fresh draft on
 * the new revision). Closing discards any uncommitted draft.
 */
const manageAppInstances = defineTool({
  name: 'manage_app_instances',
  title: 'Open and drive application instances',
  description:
    'Manage application instances (tabs). action=create (adapter, optional path/label) opens a tab — with a path it also opens a resource draft; ' +
    'action=stage/action=commit edit through the instance draft (revision-checked); action=activate touches last-active; ' +
    'action=close closes the tab and discards its uncommitted draft; action=list shows instances.',
  schema: z.object({
    action: z.enum(['create', 'list', 'activate', 'close', 'stage', 'commit']).describe('Instance action to perform.'),
    adapter: z.string().trim().min(1).max(128).optional().describe('Adapter id for action=create.'),
    path: z.string().trim().min(1).max(1024).optional().describe('Workspace-relative file to open in the instance.'),
    label: z.string().trim().max(80).optional().describe('Optional tab label for action=create.'),
    instanceId: z.string().trim().min(1).max(256).optional().describe('Instance id for activate/close/stage/commit.'),
    content: z.string().max(5 * 1024 * 1024).optional().describe('Replacement text for action=stage.')
  }),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args, ctx) => {
    try {
      const { appAdapters } = await import('../../services/appAdapters')
      switch (args.action) {
        case 'create': {
          if (!args.adapter) return { content: 'action=create needs an adapter id.', isError: true }
          const created = await appAdapters.createInstance({
            adapterId: args.adapter,
            workspace: ctx.workspace,
            label: args.label,
            path: args.path
          })
          const i = created.instance
          return {
            content:
              `Opened instance ${i.id} ("${i.label}") on ${i.adapterId}` +
              `${i.path ? ` editing ${i.path}` : ''}` +
              `${created.draft ? ` at base revision ${created.draft.baseRevision}` : ' (no file attached)'}.`
          }
        }
        case 'list': {
          const instances = await appAdapters.listInstances()
          if (instances.length === 0) return { content: 'No application instances on record.' }
          return {
            content: instances
              .map(
                (i) =>
                  `${i.id} · ${i.label} · ${i.adapterId} · ${i.state}` +
                  `${i.path ? ` · ${i.path}` : ''} · active ${i.lastActiveAt}`
              )
              .join('\n')
          }
        }
        case 'activate': {
          if (!args.instanceId) return { content: 'action=activate needs an instanceId.', isError: true }
          const i = await appAdapters.activateInstance(args.instanceId)
          return { content: `Instance "${i.label}" is active.` }
        }
        case 'stage': {
          if (!args.instanceId || args.content === undefined) {
            return { content: 'action=stage needs instanceId and content.', isError: true }
          }
          const draft = await appAdapters.stageInstanceDraft(args.instanceId, args.content)
          return { content: `Staged ${draft.path} through the instance. The file is untouched until commit.` }
        }
        case 'commit': {
          if (!args.instanceId) return { content: 'action=commit needs an instanceId.', isError: true }
          const result = await appAdapters.commitInstanceDraft(args.instanceId)
          const artifact = await ctx.addArtifact(result.commit.filePath)
          return {
            content:
              `Committed ${result.commit.draft.path}` +
              `${result.commit.fileRevision ? ` as revision ${result.commit.fileRevision}` : ''}` +
              `${artifact ? ` (artifact ${artifact.id})` : ''}. Instance rotated to a fresh draft.` +
              `${result.draft ? ` New base revision ${result.draft.baseRevision}.` : ''}`
          }
        }
        case 'close': {
          if (!args.instanceId) return { content: 'action=close needs an instanceId.', isError: true }
          const i = await appAdapters.closeInstance(args.instanceId)
          return { content: `Closed instance "${i.label}". Any uncommitted draft was discarded.` }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `${args.action} app instance`
})

/**
 * manage_mcp_hosts — supervised external MCP servers through the registry:
 * list hosts with health/tools, restart a host (bounded settle wait), or
 * call one of its tools. Calls are allowlist-checked and recorded in the
 * adapter history book (`mcp:<server>` / `tool:<name>`).
 */
const manageMcpHosts = defineTool({
  name: 'manage_mcp_hosts',
  title: 'List, restart, and call supervised MCP hosts',
  description:
    'Supervised MCP hosting. action=list shows configured servers with status and tools; action=restart reconnects one server and waits for it to settle; ' +
    'action=call invokes a tool on a ready server (serverId + tool from list, optional JSON args). Calls respect the server tool allowlist and are recorded in adapter history.',
  schema: z.object({
    action: z.enum(['list', 'restart', 'call']).describe('Host action to perform.'),
    serverId: z.string().trim().min(1).max(256).optional().describe('MCP server id (from action=list) for restart/call.'),
    tool: z.string().trim().min(1).max(256).optional().describe('Tool name on that server for action=call.'),
    args: z.record(z.string(), z.unknown()).optional().describe('Tool arguments as a JSON object for action=call.')
  }),
  sideEffect: 'execute',
  risk: 'medium',
  approval: 'policy',
  execute: async (args, ctx) => {
    try {
      const { appAdapters } = await import('../../services/appAdapters')
      switch (args.action) {
        case 'list': {
          const hosts = await appAdapters.listMcpHosts()
          if (hosts.length === 0) return { content: 'No MCP servers are configured in this workspace.' }
          return {
            content: hosts
              .map(
                (h) =>
                  `${h.serverId} · ${h.name} · ${h.status}` +
                  `${h.error ? ` (${h.error})` : ''} · tools: ${h.tools.join(', ') || '(none connected)'}`
              )
              .join('\n')
          }
        }
        case 'restart': {
          if (!args.serverId) return { content: 'action=restart needs a serverId.', isError: true }
          const host = await appAdapters.restartMcpHost(args.serverId)
          return {
            content:
              `MCP host "${host.name}" is ${host.status}` +
              `${host.error ? ` (${host.error})` : ''} with ${host.tools.length} tool(s)` +
              `${host.tools.length ? `: ${host.tools.join(', ')}` : ''}.`
          }
        }
        case 'call': {
          if (!args.serverId || !args.tool) {
            return { content: 'action=call needs serverId and tool.', isError: true }
          }
          const result = await appAdapters.executeMcpOperation(args.serverId, args.tool, args.args ?? {}, {
            workspace: ctx.workspace
          })
          return { content: result.text }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `${args.action} MCP host${args.serverId ? ` ${args.serverId}` : ''}`
})

export const appAdapterTools: AgentTool[] = [
  runAppAdapter,
  appAdapterHistory,
  manageAppResource,
  manageContextBundles,
  manageAppInstances,
  manageMcpHosts
]
