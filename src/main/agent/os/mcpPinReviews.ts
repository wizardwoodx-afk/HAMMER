import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/* ============================================================================
   MCP PIN REVIEWS (round twenty-four) — the review queue behind schema
   pinning.
   ----------------------------------------------------------------------------
   Round 22 wired the rug-pull refusal: an MCP server whose pinned tool
   schema changes silently is refused at connect. Refusing forever with no
   way to review would strand legitimate updates, so every refusal now
   lands here — the server, the tool, the pinned hash, the new hash, and
   the new schema itself — until the person decides:

     · "Trust the new schema" re-pins (explicit allowRepin) and clears the
       record; the server connects normally next time.
     · "Keep it refused" clears the record without pinning; the server
       stays refused until it stops changing (or is reviewed again).

   Persistence mirrors RouterInsights: a JSON sidecar in the profile root,
   sync read/write, advisory — a torn write yields an empty queue, never a
   blocked boot. The queue is per-install, like the pins themselves.
   ============================================================================ */

export interface McpPinReviewRecord {
  server: string
  tool: string
  toolId: string
  /** pinned schema hash being replaced (short display form kept full) */
  expected: string
  /** hash of the schema the server now presents */
  actual: string
  /** the new schema object {name, description, inputSchema} */
  schema: unknown
  /** ISO timestamp of the refusal */
  at: string
}

export interface McpPinReviewInfo {
  server: string
  tool: string
  toolId: string
  expected: string
  actual: string
  schema: unknown
}

interface PinLike {
  pin(toolId: string, schema: unknown, options?: { allowRepin?: boolean }): string
}

const MAX_RECORDS = 50

function isRecord(v: unknown): v is McpPinReviewRecord {
  if (!v || typeof v !== 'object') return false
  const r = v as Record<string, unknown>
  return (
    typeof r.server === 'string' &&
    typeof r.tool === 'string' &&
    typeof r.toolId === 'string' &&
    typeof r.expected === 'string' &&
    typeof r.actual === 'string' &&
    typeof r.at === 'string'
  )
}

export class McpPinReviews {
  constructor(private readonly rootDir: string) {}

  private path(): string {
    return join(this.rootDir, 'mcp-pin-reviews.json')
  }

  private read(): McpPinReviewRecord[] {
    try {
      const parsed = JSON.parse(readFileSync(this.path(), 'utf8')) as { reviews?: unknown }
      if (!Array.isArray(parsed.reviews)) return []
      return parsed.reviews.filter(isRecord)
    } catch {
      /* first run (or a torn write): empty queue */
      return []
    }
  }

  private write(records: McpPinReviewRecord[]): void {
    try {
      mkdirSync(this.rootDir, { recursive: true })
      writeFileSync(
        this.path(),
        JSON.stringify({ reviews: records.slice(-MAX_RECORDS) }, null, 2),
        'utf8',
      )
    } catch {
      /* the queue is advisory; a failed write never blocks a connect */
    }
  }

  /** Queue one refused tool for review (newest refusal wins per tool). */
  record(info: McpPinReviewInfo, at = new Date().toISOString()): McpPinReviewRecord[] {
    const records = this.read().filter((r) => r.toolId !== info.toolId)
    records.push({ ...info, at })
    this.write(records)
    return this.list()
  }

  /** Pending reviews, newest first. */
  list(): McpPinReviewRecord[] {
    return this.read().sort((a, b) => b.at.localeCompare(a.at))
  }

  /**
   * Trust the new schema: re-pin it explicitly and clear the record.
   * Returns the remaining queue. Throws when no review is pending.
   */
  accept(server: string, tool: string, pinner: PinLike): McpPinReviewRecord[] {
    const records = this.read()
    const hit = records.find((r) => r.server === server && r.tool === tool)
    if (!hit) {
      throw new Error(`No pending schema review for ${server}/${tool}.`)
    }
    pinner.pin(hit.toolId, hit.schema, { allowRepin: true })
    this.write(records.filter((r) => r.toolId !== hit.toolId))
    return this.list()
  }

  /** Keep the server refused: clear the record without pinning. */
  reject(server: string, tool: string): McpPinReviewRecord[] {
    const records = this.read()
    this.write(records.filter((r) => !(r.server === server && r.tool === tool)))
    return this.list()
  }
}
