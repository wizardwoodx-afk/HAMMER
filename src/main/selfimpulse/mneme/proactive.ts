/**
 * Kubernis: Proactive Background Coworker Engine for SelfImpulse.
 *
 * Named from Greek "Κυβέρνησις" (steering / proactive direction).
 * Event-driven background triggers: instead of passively
 * waiting for a user prompt, Kubernis inspects local workspace state, missing tests,
 * undocumented modules, and recent changes to provide actionable proactive insights.
 */
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, join } from 'node:path'
import { newId, nowIso } from '../../util'
import type { KubernisInsight, KubernisSeverity } from '@shared/types'
import { mnemeGraph } from './graph'

/** Which findings are louder than which. `warning` outranks `suggestion`, which
 *  outranks `info`; the watcher uses this to honour the "quietest thing worth
 *  raising" setting. */
const SEVERITY_RANK: Record<KubernisSeverity, number> = {
  info: 0,
  suggestion: 1,
  warning: 2
}

export function severityRank(severity: KubernisSeverity): number {
  return SEVERITY_RANK[severity] ?? 0
}

/** Windows and POSIX both turn up in stored watch lists, and the same folder
 *  written two ways must not raise the same finding twice. */
function workspaceKey(workspacePath: string): string {
  return workspacePath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/**
 * A stable identity for one finding in one folder.
 *
 * The engine mints a fresh id and a fresh timestamp every run, so an id can
 * never be the dedupe key — the same finding would arrive again on every
 * heartbeat and bury the list. The fingerprint deliberately leaves the
 * description out: it carries live counts ("12 nodes…"), which change between
 * runs while the finding itself has not changed at all.
 */
export function insightFingerprint(
  workspacePath: string,
  insight: Pick<KubernisInsight, 'title' | 'severity' | 'sourceFile'>
): string {
  const material = [
    workspaceKey(workspacePath),
    insight.title.trim().toLowerCase(),
    insight.severity,
    (insight.sourceFile ?? '').replace(/\\/g, '/').toLowerCase()
  ].join('|')
  return `fp_${createHash('sha256').update(material).digest('hex').slice(0, 32)}`
}

export function workspaceLabel(workspacePath: string): string {
  const name = basename(workspacePath.replace(/[\\/]+$/, ''))
  return name || workspacePath
}

export class KubernisProactiveEngine {
  private insights: KubernisInsight[] = []

  /**
   * Looks at one folder and reports what is worth knowing about it.
   *
   * A folder that cannot be read is an error, not an empty result: the watcher
   * used to swallow everything here, so a deleted or locked folder looked
   * exactly like a clean one.
   */
  async analyzeWorkspace(workspacePath: string): Promise<KubernisInsight[]> {
    const list: KubernisInsight[] = []
    const stat = await fs.stat(workspacePath).catch(() => null)
    if (!stat?.isDirectory()) {
      throw new Error(
        `SelfImpulse cannot open "${workspaceLabel(workspacePath)}". It is either no longer there or it is not a folder.`
      )
    }

    const summary = await mnemeGraph.indexDirectory(workspacePath)

    // Proactive Rule: Check if project has documentation
    if (summary.nodeCount === 0) {
      list.push({
        id: newId('ins'),
        title: 'Missing Project Documentation',
        description:
          'No architecture notes or documentation files were found in this folder, so there is nothing written down about how it fits together.',
        severity: 'suggestion',
        suggestedAction: 'Write a plain-language overview of this folder and what it is for.',
        timestamp: nowIso()
      })
    } else {
      // Check for isolated / unlinked nodes
      const isolated = summary.nodes.filter((n) => n.links.length === 0)
      if (isolated.length > 2) {
        list.push({
          id: newId('ins'),
          title: 'Unlinked Knowledge Nodes',
          description: `${isolated.length} notes in here are not linked to anything else (for example "${isolated[0].title}"), so they are easy to lose.`,
          severity: 'info',
          suggestedAction: 'Link the isolated notes to the notes they belong with.',
          sourceFile: isolated[0].path,
          timestamp: nowIso()
        })
      }
    }

    // Proactive Rule: Check for package.json or project config
    const packageJson = await this.readPackageJson(workspacePath)
    if (packageJson && !packageJson.hasTestScript) {
      list.push({
        id: newId('ins'),
        title: 'No Test Script Defined',
        description:
          'This folder has a package.json with no "test" script, so nothing checks the work after it is changed.',
        severity: 'warning',
        suggestedAction: 'Add a test script so changes can be checked automatically.',
        sourceFile: 'package.json',
        timestamp: nowIso()
      })
    }

    this.insights = list
    return list
  }

  /** Reads the manifest once and reports only what the rule needs. A missing
   *  package.json means "not a JavaScript folder" and is not a finding; a
   *  present-but-broken one is worth saying out loud. */
  private async readPackageJson(workspacePath: string): Promise<{ hasTestScript: boolean } | null> {
    let raw: string
    try {
      raw = await fs.readFile(join(workspacePath, 'package.json'), 'utf8')
    } catch {
      return null
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new Error(
        `The package.json in "${workspaceLabel(workspacePath)}" is not readable as settings, so SelfImpulse could not check it.`
      )
    }
    const scripts = (parsed as { scripts?: unknown })?.scripts
    if (!scripts || typeof scripts !== 'object') return { hasTestScript: false }
    return { hasTestScript: typeof (scripts as Record<string, unknown>).test === 'string' }
  }

  getRecentInsights(): KubernisInsight[] {
    return [...this.insights]
  }

  clearInsights(): void {
    this.insights = []
  }
}

export const kubernisEngine = new KubernisProactiveEngine()
