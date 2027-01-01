/**
 * Tool-descriptor sync — feeds freshly listed tool descriptors (currently
 * MCP servers' `listTools` output) into the Tool Trust registry.
 *
 * Per tool, in order: rug-pull drift check against the registered hash
 * (a drifted descriptor earns a violation outcome before it is refreshed),
 * a deterministic scan against the known tool names, then (re-)registration
 * under the originating server's label — re-registering refreshes the hash
 * and findings while preserving the accumulated outcome bonus, so a tool
 * cannot launder a bad history by re-registering. Any high-severity finding
 * earns a further violation outcome. `knownNames` defaults to a snapshot of
 * the registry's current names taken before the batch runs, which is what
 * makes typosquats of already-trusted tools detectable across syncs.
 *
 * This function never throws: a malformed or hostile descriptor (including
 * one whose property access throws) is skipped and the rest of the batch
 * still syncs. Callers on connection paths should treat it as
 * fire-and-forget — it must never block or alter tool listing.
 */
import { scanToolDescriptor } from './toolTrust'
import type { ScanFinding, ToolDescriptor } from './toolTrust'
import type { ToolTrustRegistry } from './toolTrust'
import { toolTrust } from './agentSystems'

export interface SyncReport {
  registered: string[]
  drifted: string[]
  findingsByTool: Record<string, ScanFinding[]>
  violationsRecorded: string[]
}

export function syncToolDescriptors(
  serverLabel: string,
  tools: ToolDescriptor[],
  opts?: { registry?: ToolTrustRegistry; knownNames?: string[] }
): SyncReport {
  const report: SyncReport = {
    registered: [],
    drifted: [],
    findingsByTool: {},
    violationsRecorded: []
  }
  const registry = opts?.registry ?? toolTrust
  if (!Array.isArray(tools)) return report

  let knownNames: string[]
  try {
    knownNames = opts?.knownNames ?? registry.list().map((entry) => entry.name)
  } catch {
    return report
  }

  for (const tool of tools) {
    try {
      if (!tool || typeof tool.name !== 'string' || tool.name.length === 0) continue

      const drift = registry.checkDrift(tool)
      if (drift.drifted) {
        registry.recordOutcome(tool.name, 'violation')
        report.drifted.push(tool.name)
        report.violationsRecorded.push(tool.name)
      }

      const findings = scanToolDescriptor(tool, knownNames)
      registry.registerTool(tool, serverLabel, knownNames)
      report.registered.push(tool.name)
      report.findingsByTool[tool.name] = findings

      if (findings.some((finding) => finding.severity === 'high')) {
        registry.recordOutcome(tool.name, 'violation')
        report.violationsRecorded.push(tool.name)
      }
    } catch {
      /* skip the failed tool; the rest of the batch still syncs */
    }
  }

  return report
}
