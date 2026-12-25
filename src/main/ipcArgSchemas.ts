import { z } from 'zod'
import { IPC } from '@shared/ipc'
import { AUDIT_IPC } from '@shared/audit'
import { COWORK_CONTROL_IPC } from '@shared/coworkControl'
import { SELFIMPULSE_ENTERPRISE_IPC } from '@shared/selfimpulseCowork/ipc'

/**
 * Argument schemas for the channels that are registered straight through
 * `ipcMain.handle` with positional parameters.
 *
 * `handleValidated` parses argument 0 from a schema, which covers the 100+ single
 * payload channels. The channels below were registered with two or three
 * positional arguments (`terminalResize(sessionId, cols, rows)`,
 * `rookReviewChangeRequest(id, decision)`), so they could not use that wrapper
 * without rewriting every matching call in `src/preload/index.ts` — a contract
 * change for a validation fix. `installIpcBoundary()` parses these instead, in
 * order, before the handler runs.
 *
 * A bounded string is not decoration: every one of these values is either stored,
 * passed to a shell, a path, a vault record, or an approval decision, and an
 * unbounded `unknown` from the renderer reaching `child_process` is the shape of
 * the bugs this file exists to stop.
 *
 * Where the service narrows further (the Promey triage kernel assigns its own
 * defaults and urgency heuristics, the harmonia and work-discovery services look
 * the id up and refuse a miss), the schema pins the shape and size and lets the
 * service own the meaning. That split is stated per entry rather than assumed.
 */
const id = z.string().min(1).max(200)
const text = z.string().max(8_000)
const longText = z.string().max(200_000)
/** Typed terminal input and pasted buffers; bounded, but not a page. */
const keystrokes = z.string().max(1_000_000)
const pathLike = z.string().min(1).max(1_000)
const smallEnum = <const T extends readonly [string, ...string[]]>(values: T) => z.enum(values)
const port = (max: number) => z.number().int().min(1).max(max)

export const IPC_ARG_SCHEMAS: Readonly<Record<string, readonly z.ZodType[]>> = {
  /* ── tasks & files ──────────────────────────────────────────────────────── */
  [IPC.taskRevert]: [id, z.string().min(1).max(200).optional()],
  [IPC.browserShow]: [id, z.string().min(1).max(300).optional()],
  [IPC.skillsHubList]: [z.string().max(120).optional(), z.string().max(300).optional()],
  [IPC.marketspaceList]: [z.string().max(300).optional()],
  [IPC.marketspaceCreate]: [
    z.object({ name: text, description: text, design: longText })
  ],

  /* ── terminal: the surface with the most blast radius ───────────────────── */
  [IPC.terminalCreate]: [
    z.object({
      taskId: id,
      cols: port(10_000).optional(),
      rows: port(10_000).optional(),
      title: z.string().max(300).optional()
    })
  ],
  [IPC.terminalWrite]: [id, keystrokes],
  [IPC.terminalResize]: [id, port(10_000), port(10_000)],

  /* ── attendant memory & hands-off ───────────────────────────────────────── */
  [IPC.attendantStated]: [
    z.object({
      category: smallEnum(['role', 'domain', 'habit', 'preference', 'decision', 'goal']),
      claim: text,
      evidence: z.array(id).max(200)
    })
  ],
  [IPC.attendantCorrect]: [
    z.object({ id, claim: text, evidence: z.array(id).max(200) })
  ],
  [IPC.attendantSetRecording]: [z.boolean()],
  [IPC.handsOffStart]: [
    z.object({ taskId: id, objective: text, criteria: z.array(text).max(100).optional() })
  ],
  [IPC.connectorsState]: [z.boolean().optional()],

  /* ── shared tables & team playbooks ─────────────────────────────────────── */
  [IPC.tableHost]: [z.object({ name: z.string().min(1).max(300) })],
  [IPC.tableJoin]: [
    z.object({
      code: z.string().min(1).max(120),
      address: z.string().max(300).optional(),
      name: z.string().min(1).max(300)
    })
  ],
  [IPC.teamPlaybookSnapshot]: [
    z.object({ sessionId: id, title: z.string().min(1).max(300), description: text.optional() })
  ],
  [IPC.teamPlaybookInstantiate]: [
    z.object({ playbookId: id, workspacePath: pathLike })
  ],
  [IPC.proofOfWorkList]: [id.optional()],
  [IPC.proofOfWorkExportCertificate]: [
    /* Mirrors Schemas.proofOfWorkExport in ipcValidate.ts: the handler is
       registered through `handleValidated`, so this entry documents the same
       shape for the boundary table rather than being the only check. */
    z.object({
      teamSessionId: id.optional(),
      taskId: id.optional(),
      outputPath: pathLike.optional(),
      playbookTitle: z.string().max(300).optional()
    })
  ],

  /* ── harmonia decisions ─────────────────────────────────────────────────── */
  [IPC.harmoniaList]: [smallEnum(['pending', 'accepted', 'rejected', 'applied']).optional()],
  [IPC.harmoniaCreate]: [
    z.object({
      agentId: id,
      agentName: z.string().min(1).max(200),
      title: z.string().min(1).max(300),
      summary: text,
      kind: smallEnum(['patch', 'action', 'insight', 'review']),
      diff: longText.optional(),
      suggestedAction: text,
      // The card carries provenance the service renders as-is; the shape is
      // bounded, the meaning belongs to harmonia.
      metadata: z.record(z.string(), z.unknown()).optional()
    })
  ],
  [IPC.harmoniaDecide]: [
    z.object({
      cardId: id,
      decision: smallEnum(['accept', 'reject']),
      comment: text.optional()
    })
  ],

  /* ── rook: permission regime is a human decision, and this is that door ─── */
  [IPC.rookSetPermission]: [smallEnum(['plan', 'build', 'yolo'])],
  [IPC.rookReviewChangeRequest]: [id, smallEnum(['approved', 'rejected'])],

  /* ── promey brief, triage, approvals ────────────────────────────────────── */
  [IPC.promeyGenerateBrief]: [z.string().max(200).optional(), z.string().max(300).optional()],
  [IPC.promeyIngestTriage]: [
    z.object({
      source: z.string().min(1).max(120),
      title: z.string().min(1).max(500),
      content: longText,
      urgency: z.string().max(60).optional(),
      category: z.string().max(60).optional()
    })
  ],
  [IPC.promeyResolveTriage]: [id, text.optional()],
  [IPC.promeySubmitApproval]: [
    id,
    smallEnum(['allow_once', 'always_allowed', 'refused']),
    text.optional()
  ],

  /* ── vault: secrets cross this boundary, so nothing unbounded may ───────── */
  [IPC.vaultSaveLogin]: [
    z.object({
      id: id.optional(),
      website: z.string().min(1).max(500),
      username: z.string().min(1).max(300),
      password: z.string().max(1_000).optional(),
      notes: text.optional(),
      addedBy: z.string().max(200).optional()
    })
  ],
  [IPC.vaultSaveApiKey]: [
    z.object({
      id: id.optional(),
      provider: z.string().min(1).max(200),
      key: z.string().min(1).max(1_000),
      label: z.string().max(200).optional()
    })
  ],

  /* ── work discovery ─────────────────────────────────────────────────────── */
  [IPC.workDiscoveryList]: [smallEnum(['pending', 'approved', 'dismissed']).optional()],
  [IPC.workDiscoveryDecide]: [id, smallEnum(['approved', 'dismissed'])],

  /* ── marketplace & autonomous routines ──────────────────────────────────── */
  [IPC.marketplaceInstall]: [
    z.string().min(1).max(200),
    z.record(z.string().max(200), z.string().max(2_000)).optional()
  ],
  [IPC.autonomousScheduleRoutine]: [
    z.object({
      id: id.optional(),
      name: z.string().min(1).max(300),
      cronOrInterval: z.string().max(200).optional(),
      intervalMinutes: port(60 * 24 * 365).optional(),
      taskObjective: text,
      mode: smallEnum(['chat', 'cowork']).optional(),
      triggerType: smallEnum(['schedule', 'file_change', 'git_commit', 'webhook', 'event']).optional(),
      eventPattern: z.string().max(500).optional(),
      workspacePath: pathLike.optional()
    })
  ],

  /* ── audit query ────────────────────────────────────────────────────────── */
  [AUDIT_IPC.events]: [
    z.object({
      query: z.string().max(500).optional(),
      action: z.string().max(120).optional(),
      taskId: id.optional(),
      outcome: z.string().max(60).optional(),
      limit: port(100_000).optional()
    }).optional()
  ],

  /* ── channels added once the boundary enumerated every raw registration ─── */
  /* F-07: (channelId, candidateToken). The candidate is bounded to the same
   * maximum the channel upsert door accepts; the handler answers with a boolean
   * only, so neither the decrypted secret nor a timing oracle crosses IPC. */
  [IPC.channelTestWebhook]: [id, z.string().min(1).max(4096)],
  [IPC.mcpRestart]: [z.string().min(1).max(200).optional()],
  [IPC.handsOffAmend]: [
    z.object({
      taskId: id,
      objective: text.optional(),
      criteria: z.array(text).max(100).optional()
    })
  ],
  [COWORK_CONTROL_IPC.mutate]: [
    z.object({
      expectedRevision: z.number().int().min(0),
      reason: z.string().min(1).max(2_000),
      // The operation union is wide and owned by the control plane; the door
      // still refuses anything that is not an object of known shape.
      operation: z.record(z.string(), z.unknown())
    })
  ]
}

/**
 * Channels whose handler body parses its own arguments.
 *
 * `ipcMain.handle(IPC.x, (event, input) => { const valid = validateIpc(...) })`
 * is the same guarantee delivered one step later, and in several of these the
 * refusal is a *structured result* the renderer expects (`knowledge:decide`
 * answers `{ ok: false, error: 'That is not a knowledge proposal…' }` rather than
 * throwing). Putting a schema in the table for those would replace a graceful
 * refusal with an exception, so they are listed here instead — each one checked
 * by reading the body, not assumed.
 *
 * The boundary still enforces the trusted frame on every one of them.
 */
export const SELF_VALIDATED_CHANNELS: ReadonlySet<string> = new Set<string>([
  // Parse each positional argument through validateIpc in the body.
  IPC.mcpUpsert,
  IPC.browserViewNavigate,
  IPC.libraryPageUpdate,
  IPC.contextSpineSearch,
  IPC.contextSpineIndexAll,
  IPC.egressGatewayToggle,
  IPC.marketspaceApply,
  IPC.workDiscoveryScan,
  IPC.proactiveDismiss,
  IPC.proactiveSetConfig,
  IPC.proactiveSetLevel,
  IPC.proactiveQuietSet,
  IPC.proactiveBudgetSet,
  IPC.proactiveLog,
  // Parse each positional argument through validateIpc(Schemas.*) in the body.
  IPC.permissionsRulesAdd,
  IPC.permissionsRulesRemove,
  IPC.horizonMissionCreate,
  IPC.horizonMissionGet,
  IPC.horizonMissionCancel,
  IPC.horizonMissionResume,
  // Hand-checks the id against a pattern and answers with a structured refusal.
  IPC.knowledgeDecide,
  // Control plane: pins the principal, or requires an integer revision.
  COWORK_CONTROL_IPC.authorize,
  COWORK_CONTROL_IPC.revision,
  // Every enterprise door calls `Schema.parse(input)` before touching state.
  SELFIMPULSE_ENTERPRISE_IPC.missionStart,
  SELFIMPULSE_ENTERPRISE_IPC.missionPlan,
  SELFIMPULSE_ENTERPRISE_IPC.missionCancel,
  SELFIMPULSE_ENTERPRISE_IPC.policySimulate,
  SELFIMPULSE_ENTERPRISE_IPC.approvalResolve,
  SELFIMPULSE_ENTERPRISE_IPC.auditQuery,
  SELFIMPULSE_ENTERPRISE_IPC.killSwitchEngage,
  SELFIMPULSE_ENTERPRISE_IPC.killSwitchRelease,
  SELFIMPULSE_ENTERPRISE_IPC.blackboardList
])
