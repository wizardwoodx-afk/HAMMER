/**
 * Engine bootstrap: the seams that need the whole app, kept out of the engine
 * itself so `../engine` stays importable in a bare Node test process.
 *
 * `attachProactiveEngine()` is the ONE line the ipc.ts owner has to add (its
 * anchor-able diff is parked in tools/redesign-inbox/proactive-ipc.md). It
 * wires three app-wide duties:
 *
 *   1. the durable journal — every engine decision writes a line into the
 *      app's single `action-journal.jsonl`, same record shape as the gateway's
 *      (PROACTIVE_SPEC.md §4: "one journal");
 *   2. the autonomous engine's event fan-out — every non-heartbeat pulse the
 *      app already emits is published into the trigger bus (the "one listener"
 *      rule: the bus never polls these sources twice) and gets a short journal
 *      line of its own;
 *   3. the agent rename — the name is one app-wide value (`settings.agentName`):
 *      when it changes, memory carries over, the label is re-published, the UI
 *      reloads. No per-surface name handling anywhere else.
 */
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { BrowserWindow } from 'electron'
import { getPaths } from '../../paths'
import { store } from '../../store'
import { atomicWriteFile } from '../../atomic'
import { actionJournal } from '../../agent/gateway/actionJournal'
import { selfImpulseAutonomousEngine, type AutonomousEvent } from '../autonomousEngine'
import { proactiveEmitter, surfacesProactively } from './engine'
import { proactiveService } from '../proactiveService'
import { createRoutineBridge, type RoutineBridge } from '../routineBridge'
import { teammateRoutines, teammateService } from '../agentSystems'
import type { ActivityEntry } from './types'

/** The single identity the UI, the memory and the journal all tag the running
 *  agent with. Renaming is a person-side decision (Attendant pane); everything
 *  else reads it from here. */
export function agentLabel(): string {
  const stored = store.getPublicSettings().agentName
  return stored && stored.trim() ? stored.trim() : 'SelfImpulse'
}

/** Where a rename is remembered: the local profile beside the data root, and
 *  the marker inside the durable memory folder. Deliberately not inside the
 *  memory folder itself — that folder is the ledger's own authority. */
function nameFile(): string {
  return join(storeDir(), 'agent-name.txt')
}

function storeDir(): string {
  try {
    return getPaths().root || process.cwd()
  } catch {
    return process.cwd()
  }
}

async function rememberName(name: string): Promise<void> {
  await atomicWriteFile(nameFile(), name).catch(() => undefined)
  try {
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(storeDir(), 'durable'), { recursive: true })
    await atomicWriteFile(join(storeDir(), 'durable', '.agent-name'), name).catch(() => undefined)
  } catch {
    // best effort; the label still lives in settings, which is authoritative
  }
}

function readRememberedName(): string {
  try {
    // Synchronous read at beat time only; settings remain the authority —
    // this catches the case where settings were restored from a pre-rename
    // backup while the rename marker survived next to it.
    return String(readFileSync(nameFile(), 'utf8')).trim()
  } catch {
    return ''
  }
}

let attached = false
/** The live routine bridge, kept so the quit path can stop its interval. */
let routineBridge: RoutineBridge | null = null

/** Idempotent: registers the journal listener, the autonomous-engine bridge,
 *  and the rename watcher. Called from `registerIpc()` (see the parked diff);
 *  safe to call again in tests. */
export function attachProactiveEngine(): void {
  if (attached) return
  attached = true

  /* Teammate routine bridge: schedule routines fire on their own clock
     (30s checks), landing as handoffs to their teammate plus a diary
     line. Best-effort — a store hiccup must never block engine attach. */
  try {
    routineBridge = createRoutineBridge({
      routines: teammateRoutines,
      logWork: (teammateId, text) => teammateService.logWork(teammateId, text)
    })
    routineBridge.start()
  } catch (error) {
    console.warn('[proactive] teammate routine bridge not started:', error)
  }

  // The engine's own decisions are journaled here — one line each, into the
  // app's single action journal. (The toast stays owned by the service's
  // notify seam so there is exactly one place that can interrupt.)
  for (const kind of ['raised', 'dismissed', 'restored', 'acted', 'undo', 'level', 'failed'] as const) {
    proactiveEmitter.on(kind, (entry: ActivityEntry) => {
      void actionJournal
        .append({
          actionId: `proactive:${entry.kind}:${(entry.insightId ?? entry.id).slice(0, 80)}`,
          agentId: agentLabel(),
          tool: `proactive:${entry.kind}`,
          timestamp: entry.at,
          idempotencyKey: entry.id,
          argsDigest: [entry.title, entry.detail].filter(Boolean).join(' — ').slice(0, 600),
          status: entry.kind === 'failed' ? 'failed' : 'executed'
        })
        .catch(() => undefined)
    })
  }

  selfImpulseAutonomousEngine.on('event', (event: AutonomousEvent) => {
    if (event.vector === 'heartbeat') {
      proactiveEmitter.emit('heartbeatBeat')
      return
    }
    if (event.workspacePath) selfImpulseAutonomousEngine.setActiveWorkspace(event.workspacePath)
    void actionJournal
      .append({
        actionId: `engine:${event.vector}:${event.taskId ?? event.workspacePath ?? 'app'}`.slice(0, 255),
        agentId: agentLabel(),
        tool: `engine:${event.vector}`,
        timestamp: event.timestamp,
        argsDigest: `${agentLabel()} woke on an engine ${event.vector} event${event.taskId ? ` (task ${event.taskId})` : ''}.`.slice(0, 600),
        status: 'executed'
      })
      .catch(() => undefined)
    // One bus wake per app pulse — the observers decide what it is worth.
    proactiveService.engineWake({
      kind: 'task_event',
      key: `engine:${event.vector}:${event.taskId ?? event.workspacePath ?? 'app'}`,
      cooldownMs: 60_000,
      taskId: event.taskId,
      workspacePath: event.workspacePath,
      payload: { source: 'autonomous-engine', vector: event.vector }
    })
  })

  /* registerIpc can run in environments (tests, early boot) where the store
     is not initialized yet — a rename watcher must never be the reason the
     app's IPC refuses to register. */
  const readAgentName = (): string => {
    try {
      return store.getPublicSettings().agentName?.trim() || readRememberedName()
    } catch {
      return readRememberedName()
    }
  }
  let lastName = readAgentName()

  // The rename watcher rides the heartbeat the app already beats — no second
  // clock. A rename lands in settings; the next beat notices it, remembers it,
  // announces it through the same budget-gated surface, and reloads the UI so
  // the new name is everywhere at once, from one value.
  proactiveEmitter.on('heartbeatBeat', () => {
    const current = readAgentName()
    if (!current || current === lastName) return
    lastName = current
    void rememberName(current)
    surfacesProactively(`“${current}” is the name now. Memory carries over; nothing you taught the old name is lost.`)
    proactiveEmitter.emit('nameChanged', current)
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.reload()
    }
  })
}

/**
 * Quit path: stop the teammate routine bridge's interval. The engine listeners
 * registered by {@link attachProactiveEngine} ride emitters that die with the
 * process, so the timer is the one thing that needs an explicit stop. Safe to
 * call when nothing was attached.
 */
export function detachProactiveEngine(): void {
  routineBridge?.stop()
  routineBridge = null
}
