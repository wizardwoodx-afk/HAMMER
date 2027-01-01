/**
 * Risk tiers T0–T4, and the undo snapshot that makes T1 mean what it says.
 *
 * The app already carries three vocabularies for how dangerous an action is:
 * `sideEffect` and `risk` and `approval` on every `AgentTool`, plus nomos' own
 * irreversible class. What it did not have was one table that says, in words,
 * which tier an action sits in and what that tier owes the person — so the
 * answer was scattered across conditionals in the gate, the runtime and the
 * approval card. These tests pin the table.
 */
import { describe, expect, it } from 'vitest'
import {
  RISK_TIERS,
  TIER_ORDER,
  riskTierFor,
  snapshotPathsFor,
  tierLabel,
  type RiskTier
} from './riskTiers'
import type { GovernanceRequest } from './types'

function request(overrides: Partial<GovernanceRequest> = {}): GovernanceRequest {
  return {
    ids: { runId: 'r', taskId: 't', actionId: 'a', agentId: 'Captain', principalId: 'local-user' },
    tool: 'read_file',
    args: {},
    sideEffect: 'read',
    risk: 'low',
    approval: 'never',
    ...overrides
  }
}

describe('the tier table', () => {
  it('names five tiers, in order, each with what it owes the person', () => {
    expect(TIER_ORDER).toEqual(['T0', 'T1', 'T2', 'T3', 'T4'])
    expect(RISK_TIERS.T0).toMatchObject({
      label: 'read',
      autoAllow: true,
      undoSnapshot: false,
      approvers: 0,
      approvalScope: 'never',
      logged: true
    })
    expect(RISK_TIERS.T1).toMatchObject({
      label: 'reversible',
      autoAllow: true,
      /* The whole point of T1: the state goes back, so the tier can be trusted. */
      undoSnapshot: true,
      approvers: 0,
      approvalScope: 'never'
    })
    expect(RISK_TIERS.T2).toMatchObject({ label: 'external', approvers: 1, approvalScope: 'once-per-scope' })
    expect(RISK_TIERS.T3).toMatchObject({ label: 'destructive', approvers: 1, diffPreview: true })
    expect(RISK_TIERS.T4).toMatchObject({ label: 'financial or legal', approvers: 2 })
    expect(tierLabel('T4')).toBe('financial or legal')
  })

  it('T0 covers the reads and logs them', () => {
    expect(riskTierFor(request({ tool: 'read_file' }))).toBe('T0')
    expect(riskTierFor(request({ tool: 'list_files', sideEffect: 'none', risk: 'low' }))).toBe('T0')
    expect(riskTierFor(request({ tool: 'recall_memory', sideEffect: 'read', risk: 'low' }))).toBe('T0')
  })

  it('T1 covers the writes the app can put back, and only those', () => {
    for (const tool of ['write_file', 'edit_file', 'apply_changes', 'apply_code_patch', 'make_directory']) {
      expect(riskTierFor(request({ tool, sideEffect: 'write', risk: 'medium', approval: 'policy' })), tool).toBe('T1')
    }
    /* A memory note is undoable by deleting it again. */
    expect(riskTierFor(request({ tool: 'remember', sideEffect: 'write', risk: 'medium' }))).toBe('T1')
  })

  it('T2 is the reach outside this machine that changes nothing here', () => {
    expect(riskTierFor(request({ tool: 'web_fetch', sideEffect: 'network', risk: 'medium' }))).toBe('T2')
    expect(riskTierFor(request({ tool: 'web_search', sideEffect: 'network', risk: 'low' }))).toBe('T2')
    expect(riskTierFor(request({ tool: 'browser_extract', sideEffect: 'network', risk: 'low' }))).toBe('T2')
  })

  it('T3 is what cannot be put back, or runs code as the person', () => {
    expect(riskTierFor(request({ tool: 'delete_path', sideEffect: 'write', risk: 'high' }))).toBe('T3')
    expect(riskTierFor(request({ tool: 'run_command', sideEffect: 'execute', risk: 'high', approval: 'always' }))).toBe('T3')
    expect(riskTierFor(request({ tool: 'vault_save_login', sideEffect: 'write', risk: 'high' }))).toBe('T3')
    /* Sends and publishes leave: a person sees the words first. */
    expect(riskTierFor(request({ tool: 'erpnext_submit_doc', sideEffect: 'network', risk: 'high' }))).toBe('T3')
    expect(riskTierFor(request({ tool: 'rsirals_publish_claim', sideEffect: 'network', risk: 'high' }))).toBe('T3')
    /* A caller that declares a class outranks any label on the tool. */
    expect(riskTierFor(request({ tool: 'mystery_tool', sideEffect: 'write', irreversible: 'destructive' }))).toBe('T3')
  })

  it('T4 is money and legal effect, and needs two people', () => {
    expect(riskTierFor(request({ tool: 'buy_domain', sideEffect: 'network', risk: 'high', irreversible: 'spend' }))).toBe('T4')
    expect(riskTierFor(request({ tool: 'marketspace_apply', sideEffect: 'write', risk: 'high', irreversible: 'spend' }))).toBe('T4')
  })

  it('a high-risk write with nothing to snapshot is escalated, not trusted', () => {
    /* Fail-closed: an unrecognised high-risk effect is never T0 or T1. */
    const tier = riskTierFor(request({ tool: 'unknown_heavy_tool', sideEffect: 'write', risk: 'high' }))
    expect(['T2', 'T3']).toContain(tier)
  })

  it('every tier the table can produce is one of the five', () => {
    const samples: GovernanceRequest[] = [
      request(),
      request({ sideEffect: 'write', risk: 'medium' }),
      request({ sideEffect: 'execute', risk: 'high', approval: 'always' }),
      request({ sideEffect: 'network', risk: 'medium' }),
      request({ tool: 'delete_path', sideEffect: 'write', risk: 'high', irreversible: 'destructive' }),
      request({ tool: 'spend', sideEffect: 'network', irreversible: 'spend' })
    ]
    for (const sample of samples) {
      expect(TIER_ORDER).toContain(riskTierFor(sample) as RiskTier)
    }
  })

  it('states the tier in words a person reads, never as a code', () => {
    const described = RISK_TIERS.T1.description
    /* Plain language: the sentence a nurse or a shop manager is shown. */
    expect(described).toMatch(/change/)
    expect(described).not.toMatch(/capability|principal|digest|clearance|policy|attenuation/)
  })
})

describe('the paths a T1 snapshot must capture', () => {
  it('reads every path-shaped argument a tool can carry', () => {
    expect(
      snapshotPathsFor({
        path: 'C:\\notes\\a.md',
        paths: ['C:\\notes\\b.md', 42],
        destination: 'C:\\notes\\c.md',
        file: 'C:\\notes\\d.md',
        source: 'C:\\notes\\e.md',
        cwd: 'C:\\workspace'
      })
    ).toEqual([
      'C:\\notes\\a.md',
      'C:\\notes\\b.md',
      'C:\\notes\\c.md',
      'C:\\notes\\d.md',
      'C:\\notes\\e.md',
      'C:\\workspace'
    ])
  })

  it('does not mistake a body of text for a path', () => {
    expect(snapshotPathsFor({ content: 'the whole file, written out', query: 'pdf' })).toEqual([])
  })

  it('keeps the folder a move leaves behind and the one it arrives at', () => {
    const paths = snapshotPathsFor({ from: 'C:\\a.txt', to: 'C:\\b.txt' })
    expect(paths).toEqual(['C:\\a.txt', 'C:\\b.txt'])
  })
})
