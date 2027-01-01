/**
 * The enterprise layers, exposed to the renderer.
 *
 * One door per question the audit pane asks:
 *
 *   Nomos    — what has the gate decided lately, and the emergency control.
 *             Engaging the kill switch denies every governed action for every
 *             agent until it is released, and survives a restart; the renderer
 *             never holds that state itself, it reads it back from the gate.
 *   Sphragis — what does the receipt chain say, and does it still verify.
 *             Verification runs over the journal as written, independently of
 *             the minting path, so a "passed" here means an auditor with the
 *             same file would agree.
 *   Missions     — what durable missions exist, and the two things a human may do
 *             to a parked one: approve it or cancel it.
 *
 * Nothing here decides anything. These are read-and-command doors over layers
 * whose semantics live in their own modules; the renderer gets views, never
 * the layers' own objects.
 */
import { promises as fs } from 'node:fs'
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import {
  MISSIONS_IPC,
  NOMOS_IPC,
  SPHRAGIS_IPC,
  type GovernanceRecordView,
  type GovernanceSummaryView,
  type MissionSummaryView,
  type ReceiptSummaryView,
  type ReceiptVerifyView,
  type ReceiptView
} from '@shared/enterprise'
import { GOVERNANCE_IPC, type SensitiveDataCategory } from '@shared/governance'
import { IPC } from '@shared/ipc'
import { inspectSensitiveText } from '../selfimpulse/governance/dlp'
import { LOCAL_PRINCIPAL_ID, nomosGate, type KillReleaseAuthorization } from '../nomos'
import { receiptService } from '../sphragis'
import { missionsOrchestrator, startRepoScanMissionForRoot, toMissionView } from '../missions'
import { taskWorkspace } from '../paths'
import { isWithin } from '../security'
import { assertTrustedMainFrame } from '../ipcTrust'
import { validateIpc } from '../ipcValidate'
import { store } from '../store'
import { secureMemory } from '../services/secureMemory'

/* ── Nomos ───────────────────────────────────────────────────────────────── */

/**
 * F-00: the fresh, single-use authorization minted by an explicit
 * re-authentication confirmation. It lives only in this main-process module:
 * the renderer never receives it, cannot supply one of its own, and a release
 * with no pending authorization is refused. A new engagement clears it, so an
 * authorization cannot survive into a later incident.
 */
let pendingKillRelease: KillReleaseAuthorization | null = null

function governanceSummary(): GovernanceSummaryView {
  const gate = nomosGate()
  const summary = gate.summary()
  const kill = gate.killState()
  /* The switch's details live on the switch, not in the counts — a released
   * switch keeps its last reason for the record but is not engaged. */
  return {
    ...summary,
    killReason: kill.reason,
    killAt: kill.at,
    killBy: kill.by
  }
}

function governanceRecent(limit = 60): GovernanceRecordView[] {
  return nomosGate()
    .recent(limit)
    .map((record) => ({
      actionId: record.actionId,
      ts: record.ts,
      decision: record.decision,
      rule: record.rule,
      reason: record.reason,
      detail: record.detail,
      tool: record.tool,
      agentId: record.agentId,
      trust: record.trust,
      outcome: record.outcome,
      approvedBy: record.approvedBy
    }))
}

/* ── Sphragis ────────────────────────────────────────────────────────────── */

async function receiptSummary(): Promise<ReceiptSummaryView> {
  const service = receiptService()
  await service.load()
  return service.summary()
}

async function receiptRecent(limit = 40): Promise<ReceiptView[]> {
  const service = receiptService()
  await service.load()
  return service.recent(limit).map((receipt) => ({
    seq: receipt.seq,
    ts: receipt.ts,
    kind: receipt.kind,
    tool: receipt.tool,
    action: receipt.action,
    actionId: receipt.ids.actionId,
    agentId: receipt.ids.agentId,
    outcome: receipt.outcome ?? null,
    signed: Boolean(receipt.signature)
  }))
}

async function receiptVerify(): Promise<ReceiptVerifyView> {
  const report = await receiptService().verify()
  return { ok: report.ok, signed: report.signed, receipts: report.receipts, problems: report.problems }
}

/* ── Missions ─────────────────────────────────────────────────────────────────── */

async function missionList(): Promise<MissionSummaryView[]> {
  const missions = await missionsOrchestrator().list()
  return missions.map(toMissionView)
}

async function missionGet(missionId: string): Promise<MissionSummaryView | null> {
  const state = await missionsOrchestrator().query(missionId)
  return state ? toMissionView(state) : null
}

async function missionApprove(input: {
  missionId: string
  approve: boolean
  /** Accepted for wire compatibility and deliberately ignored: the actor is
   *  the main process's own local identity, not a renderer-supplied string. */
  by?: string
  note?: string
}): Promise<MissionSummaryView | null> {
  const state = await missionsOrchestrator().approve(
    String(input?.missionId ?? ''),
    input?.approve === true,
    LOCAL_PRINCIPAL_ID,
    input?.note
  )
  return state ? toMissionView(state) : null
}

async function missionCancel(missionId: string): Promise<MissionSummaryView | null> {
  const state = await missionsOrchestrator().cancel(missionId)
  return state ? toMissionView(state) : null
}

async function missionResume(missionId: string): Promise<MissionSummaryView | null> {
  const state = await missionsOrchestrator().resume(missionId)
  return state ? toMissionView(state) : null
}

/** Settle an interrupted mission. Without a verdict the orchestrator asks the
 *  interrupted step's own hook; with one, the human overrides it. An
 *  unresolved mission comes back still parked, which is the honest answer. */
async function missionReconcile(input: {
  missionId: string
  resolution?: 'done' | 'failed'
}): Promise<MissionSummaryView | null> {
  const resolution =
    input?.resolution === 'done' || input?.resolution === 'failed' ? input.resolution : undefined
  const state = await missionsOrchestrator().reconcile(String(input?.missionId ?? ''), resolution, resolution === 'done' ? LOCAL_PRINCIPAL_ID : undefined)
  return state ? toMissionView(state) : null
}

/* ── scan roots ───────────────────────────────────────────────────────────── */

/**
 * Folders a human chose through one of the app's native folder dialogs this
 * session. A renderer may only ask a repository mission to read a path a
 * person actually pointed at: the string it sends is a request, not an
 * authority. Task workspaces count too — the app mints those itself.
 *
 * A task's `folders` list is deliberately NOT trusted here: that list is
 * persisted state the renderer can write through `taskCreate`, so trusting it
 * would just move the hole.
 */
const grantedFolders = new Set<string>()
const GRANTED_FOLDER_MEMORY = 50

/** Remember a folder chosen in a native dialog. Called from the main
 *  process's own dialog handlers, never from IPC input. */
export function noteGrantedFolder(folder: string): void {
  const value = String(folder ?? '').trim()
  if (!value) return
  // Re-insert on every pick so the eviction below stays least-recent-first.
  grantedFolders.delete(value)
  grantedFolders.add(value)
  while (grantedFolders.size > GRANTED_FOLDER_MEMORY) {
    const oldest = grantedFolders.values().next()
    if (oldest.done) break
    grantedFolders.delete(oldest.value)
  }
}

function allowedScanRoots(): string[] {
  const roots = [...grantedFolders]
  for (const summary of store.listAllTasks()) {
    const workspace = taskWorkspace(summary.id)
    if (workspace) roots.push(workspace)
  }
  return roots
}

async function realOrEmpty(path: string): Promise<string> {
  try {
    return await fs.realpath(path)
  } catch {
    return ''
  }
}

/**
 * Resolve a requested scan root and guarantee it is a directory inside a
 * folder the user granted. The mission walks up to 5,000 files wherever it is
 * pointed, so the boundary has to live here: this is the only arbitrary
 * directory the renderer can ask the main process to read in bulk.
 */
export async function resolveScanRoot(requested: string): Promise<string> {
  const target = String(requested ?? '').trim()
  if (!target || target.includes('\0')) throw new Error('Choose a folder to scan.')
  const real = await realOrEmpty(target)
  if (!real) throw new Error(`The folder to scan does not exist or cannot be read: ${target}`)
  const stat = await fs.stat(real).catch(() => null)
  if (!stat?.isDirectory()) throw new Error(`The scan root is not a folder: ${target}`)
  const granted = await grantedScanRoots()
  if (!granted.some((root) => isWithin(root, real))) {
    throw new Error(
      'Repository scans are limited to folders you chose in SelfImpulse. Grant this folder to a task, or pick it again with “Scan a repository”.'
    )
  }
  return real
}

export async function grantedScanRoots(): Promise<string[]> {
  return (await Promise.all(allowedScanRoots().map(realOrEmpty))).filter(Boolean)
}

async function missionStartRepoScan(input: { root: string }): Promise<MissionSummaryView> {
  const root = await resolveScanRoot(String(input?.root ?? ''))
  return startRepoScanMissionForRoot(root)
}

/* ── uniform IPC boundary (pattern published in ipcValidate.ts) ─────────── */

const EnterpriseId = z.string().trim().min(1).max(255)
const RecentLimit = z.number().int().min(1).max(500).optional()

/** Positional schemas, one per renderer argument in order. A channel with no
 *  entry takes no renderer argument and is frame-asserted only — wrapping it
 *  in `handleValidated` would force a parse of argument 0 and reject the
 *  legitimate no-arg invoke. */
const ChannelSchemas: Record<string, z.ZodTypeAny[]> = {
  [NOMOS_IPC.recent]: [RecentLimit],
  [NOMOS_IPC.kill]: [
    z.object({ reason: z.string().max(300).optional() }).passthrough().optional()
  ],
  [IPC.nomosAuthorizeKillRelease]: [
    z.object({ password: z.string().max(1024).optional() }).passthrough().optional()
  ],
  [SPHRAGIS_IPC.recent]: [RecentLimit],
  [MISSIONS_IPC.get]: [EnterpriseId],
  [MISSIONS_IPC.approve]: [z.object({ missionId: EnterpriseId }).passthrough()],
  [MISSIONS_IPC.cancel]: [EnterpriseId],
  [MISSIONS_IPC.resume]: [EnterpriseId],
  [MISSIONS_IPC.reconcile]: [
    z.object({
      missionId: EnterpriseId,
      resolution: z.enum(['done', 'failed']).optional()
    }).passthrough()
  ],
  [MISSIONS_IPC.startRepoScan]: [
    z.object({ root: z.string().min(1).max(4096) }).passthrough()
  ],
  [GOVERNANCE_IPC.inspect]: [
    z.string().max(100_000).optional(),
    z.array(z.string()).optional()
  ]
}

/* Rest args typed never[]: see backend/ipc.ts — concrete handlers stay
 * assignable, validated unknowns cast once at dispatch. */
type IpcHandler = (event: IpcMainInvokeEvent, ...args: never[]) => unknown

function handleTrusted(channel: string, handler: IpcHandler): void {
  ipcMain.handle(channel, (event, ...raw: unknown[]) => {
    assertTrustedMainFrame(event)
    const schemas = ChannelSchemas[channel] ?? []
    const args: unknown[] = [...raw]
    for (let i = 0; i < schemas.length; i += 1) {
      args[i] = validateIpc(schemas[i], args[i], `${channel}[${i}]`)
    }
    return (handler as (e: IpcMainInvokeEvent, ...a: unknown[]) => unknown)(event, ...args)
  })
}

/* ── registration ─────────────────────────────────────────────────────────── */

export function registerEnterpriseIpc(): void {
  handleTrusted(NOMOS_IPC.summary, () => governanceSummary())
  handleTrusted(NOMOS_IPC.recent, (_event, limit?: number) =>
    governanceRecent(typeof limit === 'number' ? limit : undefined)
  )
  handleTrusted(NOMOS_IPC.kill, (event, input: { reason?: string }) => {
    assertTrustedMainFrame(event)
    // Engaging is instant, but it invalidates any authorization minted for a
    // previous engagement.
    pendingKillRelease = null
    const gate = nomosGate()
    return gate.engageKill(String(input?.reason ?? 'Engaged from the audit pane'), LOCAL_PRINCIPAL_ID)
  })
  /* F-00: explicit re-authentication before a release. The operator proves
   * password knowledge by unlocking Secured Memory at this prompt (a wrong
   * password throws and mints nothing); the gate's proof function then sees
   * a fresh unlock and mints the single-use authorization held here. A
   * caller who never proves the password gets the gate's refusal — two
   * bare IPC calls can no longer disengage the emergency control. */
  handleTrusted(IPC.nomosAuthorizeKillRelease, async (event, input?: { password?: string }) => {
    assertTrustedMainFrame(event)
    const gate = nomosGate()
    if (!gate.killState().engaged) {
      throw new Error('The kill switch is not engaged; there is nothing to re-authenticate.')
    }
    const password = typeof input?.password === 'string' ? input.password : ''
    if (password) {
      await secureMemory.unlock(password)
    }
    pendingKillRelease = gate.authorizeKillRelease(LOCAL_PRINCIPAL_ID)
    return { ok: true as const, at: pendingKillRelease.at }
  })
  handleTrusted(NOMOS_IPC.release, (event) => {
    assertTrustedMainFrame(event)
    const authorization = pendingKillRelease
    pendingKillRelease = null
    if (!authorization) {
      throw new Error(
        'A fresh, explicit re-authentication is required to disengage the kill switch.'
      )
    }
    return nomosGate().releaseKill(LOCAL_PRINCIPAL_ID, authorization)
  })

  handleTrusted(SPHRAGIS_IPC.summary, () => receiptSummary())
  handleTrusted(SPHRAGIS_IPC.recent, (_event, limit?: number) =>
    receiptRecent(typeof limit === 'number' ? limit : undefined)
  )
  handleTrusted(SPHRAGIS_IPC.verify, () => receiptVerify())

  handleTrusted(MISSIONS_IPC.list, () => missionList())
  handleTrusted(MISSIONS_IPC.get, (_event, missionId: string) =>
    missionGet(String(missionId ?? ''))
  )
  handleTrusted(MISSIONS_IPC.approve, (event, input) => {
    assertTrustedMainFrame(event)
    return missionApprove(input)
  })
  handleTrusted(MISSIONS_IPC.cancel, (_event, missionId: string) =>
    missionCancel(String(missionId ?? ''))
  )
  handleTrusted(MISSIONS_IPC.resume, (_event, missionId: string) =>
    missionResume(String(missionId ?? ''))
  )
  handleTrusted(MISSIONS_IPC.reconcile, (_event, input) => missionReconcile(input))
  handleTrusted(MISSIONS_IPC.startRepoScan, (_event, input) => missionStartRepoScan(input))

  /* The policy pane previews what the detector would catch on a sample the
   * person pastes. It runs the same function as the runtime path, so the
   * preview cannot drift from what actually happens to task text. */
  handleTrusted(
    GOVERNANCE_IPC.inspect,
    (_event, text: string, categories?: SensitiveDataCategory[]) =>
      inspectSensitiveText(String(text ?? ''), categories)
  )
}
