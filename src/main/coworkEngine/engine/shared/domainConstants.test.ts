import { describe, expect, it } from 'vitest'
import {
  APPROVAL_ACTIONS,
  APPROVAL_STATUSES,
  BLOCKED_IP_RANGES_V4,
  CAPABILITY_SINKS,
  CONFIDENTIALITIES,
  FAILURE_CLASSES,
  PROVENANCES,
  PROVENANCE_SINK_MATRIX,
  RISK_TIERS,
  RISK_TIER_META,
  RUN_PHASES,
  RUN_STATUSES,
  SUBSYSTEM_TAGS,
  TOOL_NAMES,
  TOOL_REGISTRY,
  isToolName,
  toolDescription,
  toolIsMutating,
  toolRiskTier
} from './domainConstants'
import type { ApiRunStatus } from './domainConstants'

describe('domainConstants', () => {
  describe('TOOL_REGISTRY', () => {
    it('exposes one complete entry per exported tool name', () => {
      expect(TOOL_NAMES.length).toBeGreaterThan(0)
      expect([...TOOL_NAMES].sort()).toEqual(Object.keys(TOOL_REGISTRY).sort())

      for (const name of TOOL_NAMES) {
        const entry = TOOL_REGISTRY[name]
        expect(RISK_TIERS).toContain(entry.riskTier)
        expect(typeof entry.mutating).toBe('boolean')
        expect(entry.description.length).toBeGreaterThan(0)
      }
    })

    it('keeps the four-gate ladder semantics for representative tools', () => {
      // Reads are safe; snapshot mutations are tier 1; irreversible / external
      // actions are tier 3 and must remain that way for the policy gate.
      expect(toolRiskTier('fs.read')).toBe(0)
      expect(toolRiskTier('fs.write')).toBe(1)
      expect(toolRiskTier('fs.delete')).toBe(3)
      expect(toolRiskTier('http.fetch')).toBe(3)
      expect(toolIsMutating('fs.read')).toBe(false)
      expect(toolIsMutating('fs.write')).toBe(true)
      expect(toolIsMutating('browser.navigate')).toBe(false)
    })

    it('resolves every helper from the same registry and rejects unknown names', () => {
      for (const name of TOOL_NAMES) {
        expect(isToolName(name)).toBe(true)
        expect(toolRiskTier(name)).toBe(TOOL_REGISTRY[name].riskTier)
        expect(toolIsMutating(name)).toBe(TOOL_REGISTRY[name].mutating)
        expect(toolDescription(name)).toBe(TOOL_REGISTRY[name].description)
      }
      expect(isToolName('not.a.tool')).toBe(false)
    })
  })

  describe('risk tiers', () => {
    it('is the contiguous 0..3 ladder with metadata for every tier', () => {
      expect(RISK_TIERS).toEqual([0, 1, 2, 3])
      expect(Object.keys(RISK_TIER_META).map(Number).sort((a, b) => a - b)).toEqual([...RISK_TIERS])

      for (const tier of RISK_TIERS) {
        const meta = RISK_TIER_META[tier]
        expect(meta.shortLabel).toBe(`T${tier}`)
        expect(meta.label.length).toBeGreaterThan(0)
        expect(meta.behavior.length).toBeGreaterThan(0)
        expect(typeof meta.pausesRun).toBe('boolean')
        expect(typeof meta.allowsSessionTrust).toBe('boolean')
      }
    })

    it('offers scoped session trust only to the shell tier, never to the irreversible one', () => {
      expect(RISK_TIER_META[2].allowsSessionTrust).toBe(true)
      expect(RISK_TIER_META[3].allowsSessionTrust).toBe(false)
      expect(RISK_TIER_META[3].pausesRun).toBe(true)
      expect(RISK_TIER_META[0].pausesRun).toBe(false)
    })
  })

  describe('PROVENANCE_SINK_MATRIX', () => {
    it('is total over every provenance and capability sink', () => {
      expect(Object.keys(PROVENANCE_SINK_MATRIX).sort()).toEqual([...PROVENANCES].sort())
      for (const provenance of PROVENANCES) {
        expect(Object.keys(PROVENANCE_SINK_MATRIX[provenance]).sort()).toEqual([...CAPABILITY_SINKS].sort())
        for (const sink of CAPABILITY_SINKS) {
          expect(typeof PROVENANCE_SINK_MATRIX[provenance][sink]).toBe('boolean')
        }
      }
    })

    it('never lets untrusted data reach the workspace or egress', () => {
      const untrusted = PROVENANCE_SINK_MATRIX.untrusted_external
      expect(untrusted.ui_render).toBe(true)
      expect(untrusted.local_workspace).toBe(false)
      expect(untrusted.same_origin_api).toBe(false)
      expect(untrusted.explicit_approved_egress).toBe(false)

      // Quarantine restores local reachability, but still not egress.
      expect(PROVENANCE_SINK_MATRIX.quarantined_extract.local_workspace).toBe(true)
      expect(PROVENANCE_SINK_MATRIX.quarantined_extract.explicit_approved_egress).toBe(false)

      // Only user/policy provenance may ever leave the process.
      for (const provenance of PROVENANCES) {
        expect(PROVENANCE_SINK_MATRIX[provenance].explicit_approved_egress).toBe(
          provenance === 'trusted_user' || provenance === 'pinned_policy'
        )
      }
    })
  })

  describe('enum invariants', () => {
    it('keeps approval statuses and actions as distinct vocabularies', () => {
      expect(APPROVAL_STATUSES).toContain('pending')
      expect(APPROVAL_STATUSES).toContain('trusted_session')
      expect(APPROVAL_ACTIONS).toContain('trust_session')
      expect(APPROVAL_ACTIONS).not.toContain('pending')
      expect(new Set(APPROVAL_ACTIONS).size).toBe(APPROVAL_ACTIONS.length)
    })

    it('keeps failure classes unique with an unknown fallback', () => {
      expect(new Set(FAILURE_CLASSES).size).toBe(FAILURE_CLASSES.length)
      expect(FAILURE_CLASSES).toContain('unknown')
      expect(FAILURE_CLASSES).toEqual(
        expect.arrayContaining(['transient_network', 'rate_limited', 'permanent_policy'])
      )
    })

    it('keeps blocked ranges and subsystem tags unique and stable', () => {
      expect(new Set(BLOCKED_IP_RANGES_V4.map((range) => range.cidr)).size).toBe(BLOCKED_IP_RANGES_V4.length)
      expect(BLOCKED_IP_RANGES_V4.map((range) => range.cidr)).toContain('127.0.0.0/8')
      expect(new Set(SUBSYSTEM_TAGS).size).toBe(SUBSYSTEM_TAGS.length)
      expect(SUBSYSTEM_TAGS).toContain('vfs')
      expect(CONFIDENTIALITIES).toContain('secret_redacted')
    })

    it('exposes the collision-renamed run status as a usable lifecycle type', () => {
      const terminal: ApiRunStatus = 'aborted'
      expect(RUN_STATUSES).toContain(terminal)
      expect(new Set(RUN_STATUSES).size).toBe(RUN_STATUSES.length)
      for (const phase of RUN_PHASES) {
        expect((RUN_STATUSES as readonly string[])).toContain(phase)
      }
    })
  })
})
