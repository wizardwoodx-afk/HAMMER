import { describe, expect, it } from 'vitest'
import {
  boundedText,
  egressCheckSchema,
  fileWriteSchema,
  idSchema,
  pathSchema,
  relPathSchema,
  runCreateSchema,
  vaultUpsertSchema,
  workspaceCreateSchema,
} from './apiSchemas'
import type {
  EgressRuleUpsertInput,
  FileWriteInput,
  InboxResolveInput,
  RunCreateInput,
  WorkspaceCreateInput,
} from './apiSchemas'
import type {
  ApiPlanStep,
  ApiRunStatus,
  ApiRunSummary,
  ApprovalCard,
  AuditRowView,
  ClassificationReport,
  DiffHunk,
  DiffPreview,
  EgressDecision,
  InboxItemView,
  LlmModelView,
  Page,
  RunDetailView,
  RunStreamEvent,
  SnapshotSummary,
  VfsDirectoryListing,
  VfsNodeSummary,
} from './apiContracts'
import * as apiContractsRuntime from './apiContracts'

// Compile-time negative assertions. These are enforced by
// `tsc -p tsconfig.node.json --noEmit`: if a forbidden bare name ever becomes
// exported from apiContracts, the directive becomes unused and TS2578 fails.
// @ts-expect-error - bare RunStatus must not be exported from apiContracts
import type { RunStatus as _RunStatus } from './apiContracts'
// @ts-expect-error - bare RunSummary must not be exported from apiContracts
import type { RunSummary as _RunSummary } from './apiContracts'
// @ts-expect-error - bare PlanStep must not be exported from apiContracts
import type { PlanStep as _PlanStep } from './apiContracts'
// @ts-expect-error - bare ToolContext must not be exported from apiContracts
import type { ToolContext as _ToolContext } from './apiContracts'

describe('apiBoundary request schemas', () => {
  describe('primitives', () => {
    it('accepts a bounded id and rejects empty or oversized ids', () => {
      expect(idSchema.safeParse('ws-42').success).toBe(true)
      expect(idSchema.safeParse('').success).toBe(false)
      expect(idSchema.safeParse('x'.repeat(65)).success).toBe(false)
    })

    it('keeps the absolute-path / traversal / NUL refinements intact', () => {
      expect(pathSchema.safeParse('/workspace/notes/a.txt').success).toBe(true)
      expect(pathSchema.safeParse('relative/notes/a.txt').success).toBe(false)
      expect(pathSchema.safeParse('/workspace/../../etc/passwd').success).toBe(false)
      expect(pathSchema.safeParse('/workspace/a/../b').success).toBe(false)
      expect(pathSchema.safeParse('/workspace/\0evil').success).toBe(false)
    })

    it('keeps the relative-path refinements intact', () => {
      expect(relPathSchema.safeParse('notes/a.txt').success).toBe(true)
      expect(relPathSchema.safeParse('/absolute/a.txt').success).toBe(false)
      expect(relPathSchema.safeParse('notes/\0a.txt').success).toBe(false)
    })

    it('bounds free text at the requested maximum and rejects empty text', () => {
      const short = boundedText(120)
      expect(short.safeParse('x'.repeat(120)).success).toBe(true)
      expect(short.safeParse('x'.repeat(121)).success).toBe(false)
      expect(short.safeParse('').success).toBe(false)
    })
  })

  describe('mutating request schemas', () => {
    it('accepts a valid workspace create and applies its defaults', () => {
      const parsed = workspaceCreateSchema.parse({ name: 'Alpha' })
      expect(parsed).toEqual({
        name: 'Alpha',
        description: '',
        accessMode: 'read_write_snapshot',
        enforcementMode: 'prompt_and_lint',
      })
    })

    it('rejects oversized workspace names', () => {
      expect(workspaceCreateSchema.safeParse({ name: 'x'.repeat(121) }).success).toBe(false)
    })

    it('rejects path traversal nested inside a file-write request', () => {
      const valid: FileWriteInput = {
        workspaceId: 'ws-1',
        path: '/workspace/ok/a.txt',
        text: 'hello',
        origin: 'user_upload',
      }
      expect(fileWriteSchema.safeParse(valid).success).toBe(true)
      expect(fileWriteSchema.safeParse({ ...valid, path: '/workspace/../../secret' }).success).toBe(false)
      expect(fileWriteSchema.safeParse({ ...valid, path: '/workspace/\0secret' }).success).toBe(false)
      expect(fileWriteSchema.safeParse({ ...valid, text: 'x'.repeat(4 * 1024 * 1024 + 1) }).success).toBe(false)
    })

    it('rejects oversized run goals and invalid run inputs', () => {
      const valid: RunCreateInput = {
        workspaceId: 'ws-1',
        goal: 'Ship the thing',
        budgetUsdMicros: 500_000,
        channelOrigin: 'desktop_ui',
        modelRoute: {},
      }
      expect(runCreateSchema.safeParse(valid).success).toBe(true)
      expect(runCreateSchema.safeParse({ ...valid, goal: 'x'.repeat(8001) }).success).toBe(false)
      expect(runCreateSchema.safeParse({ ...valid, workspaceId: '' }).success).toBe(false)
    })

    it('enforces the vault key-path allowlist and egress URL shape', () => {
      const secretBase = { displayName: 'Provider', secret: 's3cr3t' }
      expect(vaultUpsertSchema.safeParse({ ...secretBase, keyPath: 'providers.openai.key' }).success).toBe(true)
      expect(vaultUpsertSchema.safeParse({ ...secretBase, keyPath: '../escape' }).success).toBe(false)
      expect(egressCheckSchema.safeParse({ url: 'https://example.com/a' }).success).toBe(true)
      expect(egressCheckSchema.safeParse({ url: 'not a url' }).success).toBe(false)
    })

    it('keeps the other inferred input types usable at compile time', () => {
      const inbox: InboxResolveInput = { action: 'approve_once', note: 'ok' }
      const egress: EgressRuleUpsertInput = {
        workspaceId: 'ws-1',
        pattern: 'example.com',
        matchType: 'suffix_domain',
        effect: 'allow',
        rationale: '',
      }
      expect(inbox.action).toBe('approve_once')
      expect(egress.effect).toBe('allow')
    })
  })

  describe('projection types', () => {
    it('round-trips a representative request input through its zod schema', () => {
      const input: WorkspaceCreateInput = {
        name: 'Beta',
        description: 'second workspace',
        accessMode: 'execute_sandboxed',
        enforcementMode: 'hard_validator',
      }
      const roundTripped: WorkspaceCreateInput = workspaceCreateSchema.parse(input)
      expect(roundTripped).toEqual(input)
    })

    it('compiles and preserves representative view/projection objects', () => {
      const diffHunk: DiffHunk = {
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 1,
        header: '@@ -1 +1 @@',
        lines: [{ type: 'context', text: 'same', oldNumber: 1, newNumber: 1 }],
      }
      const diffPreview: DiffPreview = {
        path: '/workspace/a.txt',
        hunks: [diffHunk],
        additions: 0,
        deletions: 0,
        format: 'unified',
      }
      const approval: ApprovalCard = {
        approvalId: 'ap-1',
        toolName: 'fs.write',
        sink: 'local_workspace',
        riskTier: 1,
        riskReason: 'reversible local mutation',
        canonicalHash: 'abc123',
        argsJson: '{}',
        diff: diffPreview,
        params: [],
        sessionTrustEligible: false,
        expiresAt: null,
      }
      const inboxItem: InboxItemView = {
        id: 'in-1',
        runId: 'run-1',
        runTitle: 'Demo',
        kind: 'needs_approval',
        title: 'Approve write',
        summary: 'write a.txt',
        riskTier: 1,
        payload: { approval },
        resolution: 'open',
        createdAt: '2026-11-18T00:00:00.000Z',
      }
      const step: ApiPlanStep = {
        index: 0,
        kind: 'tool',
        title: 'Write file',
        detail: 'write a.txt',
        toolName: 'fs.write',
        argsJson: '{}',
        status: 'succeeded',
        riskTier: 1,
        resultJson: null,
        postconditionJson: null,
        durationMs: 5,
      }
      const runStatus: ApiRunStatus = 'completed'
      const summary: ApiRunSummary = {
        id: 'run-1',
        workspaceId: 'ws-1',
        status: runStatus,
        title: 'Demo',
        channelOrigin: 'desktop_ui',
        costUsdMicros: 0,
        tokensIn: 0,
        tokensOut: 0,
        budgetUsdMicros: 500_000,
        stepCount: 1,
        openInterrupts: 0,
        startedAt: '2026-11-18T00:00:00.000Z',
        completedAt: '2026-11-18T00:00:05.000Z',
      }
      const detail: RunDetailView = {
        ...summary,
        goal: 'Ship the thing',
        modelRoute: {},
        steps: [step],
        messages: [],
        artifactIds: [],
      }
      const page: Page<ApiRunSummary> = { items: [summary], total: 1, cursor: null }
      const egressDecision: EgressDecision = {
        allowed: false,
        host: 'evil.example',
        ruleMatched: null,
        reason: 'default-deny',
        ssrfBlocked: true,
      }
      const vfsNode: VfsNodeSummary = {
        id: 'node-1',
        name: 'a.txt',
        path: '/workspace/a.txt',
        isDirectory: false,
        byteSize: 5,
        origin: 'user_upload',
        mimeType: 'text/plain',
        semanticCategory: 'code',
        language: 'typescript',
        riskScore: 0,
        updatedAt: '2026-11-18T00:00:00.000Z',
        childCount: null,
      }
      const vfsListing: VfsDirectoryListing = { path: '/workspace', nodes: [vfsNode] }
      const snapshot: SnapshotSummary = {
        id: 'snap-1',
        workspaceId: 'ws-1',
        trigger: 'pre_mutation',
        reason: 'before write',
        fileCount: 1,
        totalBytes: 5,
        runId: 'run-1',
        createdAt: '2026-11-18T00:00:00.000Z',
        entries: [{ path: '/workspace/a.txt', isDirectory: false, byteSize: 5, wasDeleted: false }],
      }
      const auditRow: AuditRowView = {
        seq: 1,
        eventId: 'ev-1',
        runId: 'run-1',
        actorIdentity: 'agent',
        channelOrigin: 'desktop_ui',
        toolName: 'fs.write',
        canonicalArgsHash: 'hash',
        redactedArgsJson: '{}',
        riskTier: 1,
        approvalId: 'ap-1',
        postconditionPassed: 1,
        prevRowHash: 'genesis',
        rowHash: 'row1',
        timestampMs: '1763404800000',
      }
      const llmModel: LlmModelView = {
        id: 'model-1',
        slug: 'fast',
        displayName: 'Fast',
        provider: 'first-party',
        primaryRole: 'synthesizer',
        contextWindowTokens: 8000,
        inputPricePerMTokensMicros: 0,
        outputPricePerMTokensMicros: 0,
        capabilities: { vision: false, tools: true, jsonMode: true, reasoning: false, cache: true },
        availability: 'available',
        isDefault: true,
        notes: '',
      }
      const classification: ClassificationReport = {
        schemaVersion: 2,
        input: { fileName: 'a.txt', byteSize: 5, extension: 'txt', declaredMime: null },
        identity: {
          matchedSignatures: [],
          mimeType: 'text/plain',
          mimeSource: 'extension',
          structuralKind: 'text',
          formatFamily: 'text',
          formatVersion: null,
          description: 'plain text',
          confidence: 1,
          mismatches: [],
        },
        text: null,
        code: null,
        data: null,
        document: null,
        image: null,
        archive: null,
        semantics: { category: 'code', subcategory: '', roles: [], tags: [], rationale: '' },
        risk: {
          score: 0,
          band: 'clean',
          findings: [],
          secretCount: 0,
          piiCount: 0,
          isLikelySecretsFile: false,
          quarantineRecommended: false,
        },
        entropy: { shannon: 0, chiSquare: 0, printableRatio: 1, controlRatio: 0, verdict: 'low-entropy-text' },
        hashes: { sha256: '', md5: '', crc32: '' },
        deepProbes: null,
        media: null,
        deepBinary: null,
        processing: { stages: [], totalMs: 0 },
      }
      const streamEvent: RunStreamEvent = { type: 'run.status', runId: 'run-1', status: runStatus, at: 'now' }

      expect(inboxItem.payload.approval?.diff?.hunks[0]?.header).toBe('@@ -1 +1 @@')
      expect(detail.steps).toHaveLength(1)
      expect(page.items[0]?.status).toBe('completed')
      expect(egressDecision.ssrfBlocked).toBe(true)
      expect(vfsListing.nodes[0]?.name).toBe('a.txt')
      expect(snapshot.fileCount).toBe(1)
      expect(auditRow.rowHash).toBe('row1')
      expect(llmModel.availability).toBe('available')
      expect(classification.schemaVersion).toBe(2)
      expect(streamEvent.type).toBe('run.status')
    })

    it('exports the renamed aliases and no forbidden bare names at runtime', () => {
      // apiContracts is a pure type module: no runtime bindings leak across the
      // boundary, and in particular no bare RunStatus/RunSummary/PlanStep/
      // ToolContext value can be imported from it.
      expect(Object.keys(apiContractsRuntime).sort()).toEqual([])
      for (const forbidden of ['RunStatus', 'RunSummary', 'PlanStep', 'ToolContext']) {
        expect(Object.keys(apiContractsRuntime)).not.toContain(forbidden)
      }
    })
  })
})
