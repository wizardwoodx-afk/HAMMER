/* ============================================================================
   CONNECTOR RISK (round twenty-two) — per-capability facts for connectors
   and MCP servers.
   ----------------------------------------------------------------------------
   A connected app is never "just read": Gmail can search AND send; Slack
   can read AND post; GitHub can browse AND merge. The 2026 rule is
   per-capability approval — reads flow, writes ask, destructive waits for
   a person — so the surface needs per-tool FACTS before it can ask well.

   This module derives those facts from the tool NAME, the same evidence
   the sensitive-action classifier and the rewind guard already trust
   (write/send/delete/pay verbs). It is deliberately conservative: an
   unknown remote tool is treated as a write (it runs outside this app),
   mirroring wrapMcpTool's "REMOTE tools are never assumed safe".

   Facts feed ConnectorsToolInfo.capability so the connectors page can
   show "can write" chips per app, and they give the execution gate a
   stable place to escalate remote writes later.
   ============================================================================ */

export type ConnectorCapability = 'read' | 'write' | 'destructive'

export interface ConnectorToolFacts {
  tool: string
  capability: ConnectorCapability
  /** plain-words summary for chips and approval lines */
  label: string
}

const DESTRUCTIVE = [
  'delete', 'remove', 'drop', 'wipe', 'purge', 'destroy', 'erase', 'truncate',
]
const WRITE = [
  'create', 'update', 'send', 'post', 'publish', 'upload', 'insert', 'write',
  'edit', 'modify', 'patch', 'put', 'merge', 'pay', 'transfer', 'charge',
  'approve', 'reject', 'archive', 'move', 'rename', 'share', 'invite',
  'schedule', 'book', 'submit', 'execute', 'run', 'comment', 'reply',
]
const READ = [
  'get', 'list', 'search', 'read', 'fetch', 'find', 'query', 'lookup',
  'describe', 'count', 'check', 'view', 'show', 'download', 'export',
]

function segmentsOf(tool: string): string[] {
  const clean = tool
    .replace(/^mcp\.[^.]+\./, '')
    .replace(/^Composio\./, '')
    .replace(/^composio\./, '')
  return clean
    .split(/[^a-zA-Z0-9]+/)
    .filter((seg) => /^[a-zA-Z]/.test(seg))
    .map((seg) => seg.toLowerCase())
}

/** Classify one remote tool by its name segments (Composio names the verb
    second — GMAIL_SEND_EMAIL — MCP names it first — mcp.gmail.send).
    Destructive beats write beats read when several verbs appear;
    anything unrecognised is a write (remote ≠ safe). */
export function connectorToolCapability(tool: string): ConnectorCapability {
  const segments = segmentsOf(tool)
  if (segments.some((seg) => DESTRUCTIVE.includes(seg))) return 'destructive'
  if (segments.some((seg) => WRITE.includes(seg))) return 'write'
  if (segments.some((seg) => READ.includes(seg))) return 'read'
  return 'write'
}

const LABELS: Record<ConnectorCapability, string> = {
  read: 'Read only',
  write: 'Can write',
  destructive: 'Can delete',
}

/** Facts for one tool name. */
export function connectorToolFacts(tool: string): ConnectorToolFacts {
  const capability = connectorToolCapability(tool)
  return { tool, capability, label: LABELS[capability] }
}

/** The strongest capability across a set of tools — the app-level chip. */
export function worstCapability(tools: string[]): ConnectorCapability {
  let worst: ConnectorCapability = 'read'
  for (const tool of tools) {
    const c = connectorToolCapability(tool)
    if (c === 'destructive') return 'destructive'
    if (c === 'write') worst = 'write'
  }
  return worst
}

export function capabilityLabel(capability: ConnectorCapability): string {
  return LABELS[capability]
}
