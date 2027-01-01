import type { MarkdownAgentKind, MarkdownAgentSpec } from './types'

export class MarkdownSpecError extends Error {
  constructor(
    readonly filePath: string,
    message: string
  ) {
    super(`${filePath}: ${message}`)
    this.name = 'MarkdownSpecError'
  }
}

const FRONTMATTER_DELIMITER = '---'

/** Strip one matching pair of matching quotes, if present. */
function unquote(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 2) {
    const first = trimmed[0]
    const last = trimmed[trimmed.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      const inner = trimmed.slice(1, -1)
      if (first === '"') return inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\')
      return inner.replace(/\\'/g, "'").replace(/\\\\/g, '\\')
    }
  }
  return trimmed
}

/**
 * Parse the small YAML subset the roster uses: scalars, inline `[a, b]` lists,
 * and block lists (`- item` indented under a key). Nested maps are not part of
 * the format; keeping it small is what makes the specs diffable and auditable.
 */
export function parseFrontmatter(text: string, filePath: string): Record<string, unknown> {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  if (lines[0]?.trim() !== FRONTMATTER_DELIMITER) {
    throw new MarkdownSpecError(filePath, 'missing opening --- frontmatter delimiter')
  }
  const end = lines.indexOf(FRONTMATTER_DELIMITER, 1)
  if (end < 0) {
    throw new MarkdownSpecError(filePath, 'missing closing --- frontmatter delimiter')
  }

  const data: Record<string, unknown> = {}
  let lastKey: string | null = null

  for (const rawLine of lines.slice(1, end)) {
    const line = rawLine.replace(/\s+$/, '')
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue

    const listMatch = /^(\s*)-\s+(.*)$/.exec(rawLine)
    if (listMatch) {
      if (lastKey === null) {
        throw new MarkdownSpecError(filePath, 'list item before any key')
      }
      const value = unquote(listMatch[2] ?? '')
      const existing = data[lastKey]
      const list = Array.isArray(existing) ? existing : []
      list.push(value)
      data[lastKey] = list
      continue
    }

    const keyMatch = /^([^:#][^:]*):\s*(.*)$/.exec(line)
    if (!keyMatch) {
      throw new MarkdownSpecError(filePath, `invalid frontmatter line: ${line}`)
    }
    const key = keyMatch[1]!.trim()
    const rawValue = (keyMatch[2] ?? '').trim()
    lastKey = key

    if (rawValue === '') {
      // A block list may follow; an empty scalar is invalid unless one does.
      data[key] = []
      continue
    }
    if (rawValue.startsWith('[') && rawValue.endsWith(']')) {
      const inner = rawValue.slice(1, -1).trim()
      data[key] = inner
        ? inner.split(',').map((item) => unquote(item))
        : []
      continue
    }
    data[key] = unquote(rawValue)
  }

  return data
}

function toStringArray(value: unknown, filePath: string, key: string): string[] {
  if (!Array.isArray(value)) {
    throw new MarkdownSpecError(filePath, `${key} must be a list`)
  }
  return value.map((item) => {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new MarkdownSpecError(filePath, `${key} must contain non-empty strings`)
    }
    return item.trim()
  })
}

function requireString(data: Record<string, unknown>, key: string, filePath: string): string {
  const value = data[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new MarkdownSpecError(filePath, `${key} is required and must be a non-empty string`)
  }
  return value.trim()
}

/**
 * Parse one agent spec. The body is everything after the frontmatter; the
 * parser does not interpret it, so roles can carry prose, headings, and
 * examples without the loader needing to know their shape.
 */
export function parseMarkdownAgent(source: string, filePath: string): MarkdownAgentSpec {
  const text = source.replace(/\r\n?/g, '\n')
  const lines = text.split('\n')
  if (lines[0]?.trim() !== FRONTMATTER_DELIMITER) {
    throw new MarkdownSpecError(filePath, 'missing opening --- frontmatter delimiter')
  }
  const end = lines.indexOf(FRONTMATTER_DELIMITER, 1)
  if (end < 0) {
    throw new MarkdownSpecError(filePath, 'missing closing --- frontmatter delimiter')
  }

  const frontmatterText = lines.slice(0, end + 1).join('\n')
  const body = lines.slice(end + 1).join('\n').trim()
  const data = parseFrontmatter(frontmatterText, filePath)
  const kindValue = data.kind
  const kind: MarkdownAgentKind =
    kindValue === 'workflow' || kindValue === 'root' ? kindValue : 'role'

  const spec: MarkdownAgentSpec = {
    id: requireString(data, 'id', filePath),
    title: requireString(data, 'title', filePath),
    department: typeof data.department === 'string' ? data.department.trim() : 'Unassigned',
    reportsTo: typeof data.reportsTo === 'string' ? data.reportsTo.trim() : 'board',
    autonomy: typeof data.autonomy === 'string' ? data.autonomy.trim() : 'L1-supervised',
    riskCeiling: typeof data.riskCeiling === 'string' ? data.riskCeiling.trim() : 'high',
    kind,
    tools: toStringArray(data.tools, filePath, 'tools'),
    mission: requireString(data, 'mission', filePath),
    successCriteria: toStringArray(data.successCriteria ?? [], filePath, 'successCriteria'),
    body,
    source: typeof data.source === 'string' ? data.source.trim() : 'unspecified',
    filePath
  }

  if (spec.kind === 'role' && spec.tools.length === 0) {
    throw new MarkdownSpecError(filePath, 'tools must contain at least one entry')
  }
  if (spec.kind === 'role' && spec.successCriteria.length === 0) {
    throw new MarkdownSpecError(filePath, 'role specs must declare at least one success criterion')
  }
  return spec
}