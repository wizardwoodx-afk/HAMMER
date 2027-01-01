import {
  app,
  type BrowserWindow,
  crashReporter,
  dialog,
  Menu,
  nativeImage,
  Notification,
  powerMonitor,
  protocol,
  Tray
} from 'electron'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  watch,
  type FSWatcher
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { getPaths, taskWorkspace } from './paths'
import { store } from './store'
import { coWorkAgentService } from './coworkEngine/service'
import {
  cancelPendingCoThinkQuestions,
  closeCoThinkEngine,
  initCoThinkEngine,
  setCoThinkEventTarget
} from './cothinkService/service'
import { initSelfImpulseEngine } from './selfimpulse/bridge/facade'
import { registerIpc, getSecurityShell } from './ipc'
import {
  createAntidebugRuntime,
  DEFAULT_MANIFEST_FILE_NAME,
  protect,
  tamperCanary,
  verifyManifestFs,
  type ProtectHandle
} from './antitamper'
import { migrateToEngines } from './engines/migration'
import { copyLegacyUserData } from './userDataMigration'
import { installSessionPolicy } from './security/sessionPolicy'
import { getHostOs, shutdownHostOs } from './agent/os/hostOs'
import { startPluginHost, stopPluginHost } from './agent/plugins/host'
import {
  applicationMenuTemplate,
  createMainWindow,
  getMainWindow,
  installElectronVaultPartitionsAndEgress,
  registerAppDesktopProtocol,
  getWindowPresentation,
  isMainWindowFocused,
  loadMainWindow,
  onMainWindowPresentationChange,
  planApprovalAttention,
  showMainWindow
} from './window'
import { bootMark } from './bootMarks'
import { subscribeTaskEvents } from './emitter'
import { mcpManager } from './services/mcp'
import { agentRuntime } from './agent/runtime'
import { setCompanyRuntime } from './company'
import { createCompanyRuntimeAdapter } from './company/runtimeAdapter'
import { scheduler } from './services/scheduler'
import { browserService } from './services/browser'
import { terminalService } from './services/terminal'
import { memoryService } from './services/memory'
import { memoryEngine } from './services/memoryEngine/engine'
import { runtimeAudit } from './audit/runtime'
import { tableService } from './services/table'
import { channelService } from './services/channels'
import { approvals } from './approvals'
import {
  SELFIMPULSE_FILE_PRIVILEGES,
  handleSelfImpulseFileRequest,
  selfimpulseFileAllowedOrigins
} from './fileProtocol'
import { mimeForPath } from './services/documents'
import { setBackendEventTarget } from './backend/ipc'
import { bridgeAguiToWindow } from './selfimpulse/selfimpulse/engine/agui'
import { initTriggerRuntime } from './triggers/runtime'
import { startLocalApi, stopLocalApi } from './backend/api'
import { stopEngine } from './engine'
import { proactiveLoop } from './services/agentSystems'
import { proactiveService } from './services/proactiveService'
import { detachProactiveEngine } from './services/proactive/bootstrap'
import { stopAllShellJobs } from './agent/tools/shell'
import { getBackend } from './backend'
import { missionsOrchestrator } from './missions'
import { kardiaHeartbeat } from './services/kardia'
import { actionJournal, ActionJournal } from './agent/gateway/actionJournal'
import { impulseAutonomousEngine } from './services/autonomousEngine'
import { passportManager } from './sphragis/passport'
import { loadKeychainSigner } from './sphragis/signer'
import { contextSpine } from './services/contextSpine/spineEngine'
import { APP_NAME, signatureLine } from '@shared/identity'
import { CrashGuard } from './crashGuard'
import { runOffThreadTask } from './services/workerPool'

// Pre-warm worker thread pool helper for off-thread digest verification (M4)
void runOffThreadTask('sha256-batch', { items: [] }).catch(() => undefined)

// Fixed before anything resolves `userData`, including the single-instance lock.
app.setName('SelfImpulse')

/* GPU escape hatch (crash-dump findings, 2026-12-12): the two Dec 11 exits
 * left minidumps — an ACCESS_VIOLATION inside the AMD display driver
 * (atidxx64.dll) in the GPU process, and a fail-fast abort in KERNELBASE
 * under memory pressure. Neither is an app-code defect; the driver fault
 * is. SELFIMPULSE_DISABLE_GPU=1 turns hardware acceleration off for
 * troubleshooting affected machines (rendering falls back to software). */
if (process.env.SELFIMPULSE_DISABLE_GPU === '1') {
  app.disableHardwareAcceleration()
}

try {
  const crashDir = join(app.getPath('userData'), 'logs', 'crash-dumps')
  mkdirSync(crashDir, { recursive: true })
  app.setPath('crashDumps', crashDir)
  crashReporter.start({
    productName: 'SelfImpulse',
    submitURL: '',
    uploadToServer: false,
    compress: true
  })
} catch (error) {
  console.warn('[crashReporter] local dump setup failed:', error instanceof Error ? error.message : String(error))
}

// Fatal-error policy (audit C001). Installed before any subsystem starts work,
// so a rejection or exception during boot is recorded instead of vanishing.
const crashGuard = new CrashGuard({
  logDir: () => {
    try {
      const logs = getPaths()?.logs
      if (typeof logs === 'string' && logs.length > 0) return logs
    } catch {
      /* profile not resolvable yet */
    }
    try {
      const userData = app.getPath('userData')
      if (typeof userData === 'string' && userData.length > 0) return userData
    } catch {
      /* app not ready */
    }
    // The temp directory is writable; the launch directory may be System32.
    return tmpdir()
  },
  flush: () => {
    // Best effort: the backend collection is the state most worth landing.
    try {
      const backend = getBackend() as unknown as { flushNow?: () => void }
      backend?.flushNow?.()
    } catch {
      /* nothing else can be done from inside a crash handler */
    }
  },
  notify: (title, detail) => {
    try {
      dialog.showErrorBox(title, detail)
    } catch {
      /* no window yet; crash.log is the record */
    }
  }
})
crashGuard.install()

/* Belt and braces: every window already asks for `sandbox: true`, and this
   makes the sandbox the default for any window a future edit forgets to
   configure. Must run before `ready`. */
app.enableSandbox()

// Chromium performance switches: disable background occlusion throttle & unnecessary media service
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,HardwareMediaKeyHandling')

// F-06: the CDP debug port is a development convenience only. It used to be
// opened by the ambient presence of SELFIMPULSE_DATA_DIR, which any packaged
// build could satisfy, exposing a remote-control port in production. Gate
// strictly on an unpackaged build. Verify/profile runs use an unpackaged build
// too, so they keep their dev port. Packaged support sessions must be a
// separate, explicit opt-in with a random per-launch token — never implied by
// an environment variable — and are intentionally not enabled here (fail
// closed).
if (!app.isPackaged) {
  app.commandLine.appendSwitch('remote-debugging-port', '9222')
}

// The portable.flag profile is resolved by ./paths at module scope, which is
// the only place that can run before an imported module reads `userData`.

let tray: Tray | null = null
let isQuitting = false
let trayNoticeShown = false
// The window that already carries the close handler, so repeated `activate`
// events cannot stack a second listener on the same instance.
let closeBehaviourWindow: BrowserWindow | null = null
/* Deferred subsystem startup timer; cleared on quit so a fast close cannot
 * start services after their teardown has already run. */
let deferredStartTimer: ReturnType<typeof setTimeout> | null = null

const TRAY_TOOLTIP_IDLE = APP_NAME
const TRAY_TOOLTIP_WAITING = `${APP_NAME} - approval waiting`
/* One balloon per pending request: the same decision re-reported by a stray
 * focus or blur event must not nag. Cleared whenever the balloon is not the
 * signal in play. */
let balloonApprovalId: string | null = null

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'selfimpulse-file',
    privileges: SELFIMPULSE_FILE_PRIVILEGES
  },
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true
    }
  }
])

/**
 * The orbit glyph on its own, generated alongside the lockup by
 * `scripts/brand-assets.mjs`. The tray and notifications draw at ~16px, where
 * shrinking the lockup turns the wordmark into an unreadable smear.
 */
function glyphIconPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'tray.png')
    : join(__dirname, '../../resources/tray.png')
}

function setupMenu(): void {
  /* Single source of truth in window.ts: a packaged build gets no reload /
   * DevTools roles. This used to duplicate the template unconditionally,
   * which left the packaged menu exposing Toggle Developer Tools. */
  Menu.setApplicationMenu(Menu.buildFromTemplate(applicationMenuTemplate(app.isPackaged)))
}

/* A stable tray identity. Windows remembers notification-area icons by GUID, and
 * Electron derives one from the executable path when the app does not supply it.
 * This build is upgraded by copying a new exe and app.asar over the same path, so
 * a registration left behind by an earlier session can keep the icon's slot and
 * the new process is refused — Chromium then logs "Unable to create status tray
 * icon" and the approval balloon never appears. Pinning our own GUID makes the
 * registration ours across upgrades instead of per-exe. */
/* Chromium base::Uuid requires standard unbraced 36-char lowercase UUID.
 * Braced UUIDs throw: Error: Invalid GUID format - GUID must be a string. */
const TRAY_GUID = '7df3b2f0-1a6e-4f8a-9d2c-5b8e0c3f6a21'

function setupTray(): void {
  try {
    const iconFile = glyphIconPath()
    if (!existsSync(iconFile)) {
      console.warn('Tray icon missing at', iconFile)
      return
    }
    const image = nativeImage.createFromPath(iconFile)
    if (image.isEmpty()) {
      console.warn('Tray icon missing or empty at', iconFile)
      return
    }
    // tray.png is authored at 32px, twice the 1x tray cell, so the notification
    // area downsamples from a source that still has detail in it.
    tray = process.platform === 'win32' ? new Tray(image, TRAY_GUID) : new Tray(image)
    setTrayToolTip(TRAY_TOOLTIP_IDLE)
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open SelfImpulse', click: () => showMainWindow() },
        { type: 'separator' },
        {
          label: 'Quit',
          click: () => {
            isQuitting = true
            app.quit()
          }
        }
      ])
    )
    tray.on('click', () => showMainWindow())
    tray.on('double-click', () => showMainWindow())
  } catch (err) {
    console.warn('Could not initialize system tray:', err)
    tray = null
  }
}

function setTrayToolTip(text: string): void {
  try {
    tray?.setToolTip(text)
  } catch {
    // Not every desktop environment gives the tray somewhere to put a tooltip.
  }
}

function flashMainWindow(on: boolean): void {
  const win = getMainWindow()
  if (!win) return
  try {
    win.flashFrame(on)
  } catch {
    // Taskbar flashing is not implemented on every platform.
  }
}

function showTrayBalloon(content: string): void {
  /* Inline tray notifications are a Windows affordance and the call throws
   * elsewhere, so the other platforms keep the tooltip and the flash alone. */
  if (!tray || process.platform !== 'win32') return
  try {
    tray.displayBalloon({ title: 'Approval waiting', content, iconType: 'info' })
  } catch {
    // A notification area that is missing or full is not worth failing a task over.
  }
}

/**
 * The approval dialog lives in the renderer, so a window nobody can see leaves
 * the task blocked with nothing on screen to answer it — and closing to the
 * tray is a normal state here, not an edge case. This puts whatever the platform
 * does have onto the pending request and drops all of it again the moment the
 * decision lands or the window comes back.
 */
function applyApprovalAttention(): void {
  if (isQuitting) return
  const pending = approvals.listPending()
  const plan = planApprovalAttention({
    hasPendingApproval: pending.length > 0,
    presentation: getWindowPresentation(),
    focused: isMainWindowFocused()
  })

  setTrayToolTip(plan.tooltipWaiting ? TRAY_TOOLTIP_WAITING : TRAY_TOOLTIP_IDLE)
  flashMainWindow(plan.flash)

  if (plan.balloon) {
    const first = pending[0]
    if (first && first.id !== balloonApprovalId) {
      showTrayBalloon('Open SelfImpulse to answer')
      balloonApprovalId = first.id
    }
  } else {
    balloonApprovalId = null
  }

  // Last, so the dialog is painted against the window the user lands on.
  if (plan.showWindow) showMainWindow()
}

/**
 * The signal this process raised has to come down even after the quit flag has
 * muted `applyApprovalAttention`, so quitting clears it by hand.
 */
function clearApprovalAttention(): void {
  balloonApprovalId = null
  setTrayToolTip(TRAY_TOOLTIP_IDLE)
  flashMainWindow(false)
}

function setupApprovalAttention(): void {
  approvals.onPendingChanged(applyApprovalAttention)
  onMainWindowPresentationChange(applyApprovalAttention)
  // A request left pending by an earlier state of the window is picked up here.
  applyApprovalAttention()
}

function notify(title: string, body: string): void {
  if (!Notification.isSupported()) return
  const notification = new Notification({ title, body, icon: glyphIconPath() })
  notification.on('click', () => showMainWindow())
  notification.show()
}

const TASK_NOTIFICATION_MEMORY = 500

function setupTaskNotifications(): void {
  const previous = new Map<string, string>()
  subscribeTaskEvents((event) => {
    if (event.type !== 'task') return
    const task = event.task
    const before = previous.get(task.id)
    previous.set(task.id, task.status)
    // Map keeps insertion order, so dropping from the front evicts the oldest
    // task ids and keeps the map bounded for the lifetime of the process.
    while (previous.size > TASK_NOTIFICATION_MEMORY) {
      const oldest = previous.keys().next()
      if (oldest.done) break
      previous.delete(oldest.value)
    }
    if (!before || before === task.status) return
    if (task.status !== 'done' && task.status !== 'error') return
    const win = getMainWindow()
    const visible = Boolean(win && win.isVisible() && win.isFocused())
    if (visible) return
    if (task.status === 'error') {
      notify('Task needs attention', task.error || task.title)
    } else {
      notify('Task complete', task.title)
    }
  })
}

function registerFileProtocol(): void {
  const handler = (request: Request) =>
    handleSelfImpulseFileRequest(request, {
      taskExists: (taskId) => Boolean(store.getTask(taskId)),
      workspaceFor: taskWorkspace,
      mimeTypeFor: mimeForPath,
      /* Packaged builds never pin a dev-server origin from the launch env. */
      allowedOrigins: () =>
        selfimpulseFileAllowedOrigins(app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'])
    })

  protocol.handle('selfimpulse-file', handler)
}

function setupWindowCloseBehavior(): void {
  const win = getMainWindow()
  if (!win) return
  if (closeBehaviourWindow === win) return
  closeBehaviourWindow = win
  win.on('close', (event) => {
    if (isQuitting) return
    /* Before init() resolves, listSchedules() is empty because nobody has read
       the schedule file yet — not because the user has no schedules. Treating
       that as "no schedules" let a close during the first moments of startup
       quit the app. Until the store answers, assume work is pending. */
    const hasSchedules = !store.isInitialized()
      ? true
      : store.listSchedules().some((schedule) => schedule.enabled)
    // Only hide to tray if schedules are active AND the system tray was successfully created.
    // If tray is null, hiding the window would leave the process completely invisible and unreachable.
    if (hasSchedules && tray) {
      event.preventDefault()
      win.hide()
      if (!trayNoticeShown) {
        trayNoticeShown = true
        notify(
          'SelfImpulse is still running',
          'Your scheduled tasks stay active. Open the app from the tray, or choose Quit in the tray menu.'
        )
      }
    }
  })
  win.on('closed', () => {
    if (closeBehaviourWindow === win) {
      closeBehaviourWindow = null
    }
  })
}

/* ── Security shell host hooks ───────────────────────────────────────────────
 * The shell in src/main/ipc.ts owns the lock state; this file owns the OS and
 * window signals that drive it. All of them are idempotent on the receiving
 * side, so a repeated event is a no-op rather than a second wipe. */

let securityPowerHooksInstalled = false
let securityPresentationHookInstalled = false

function wireSecurityShellHooks(): void {
  const shell = getSecurityShell()
  if (!shell) return

  if (!securityPowerHooksInstalled) {
    securityPowerHooksInstalled = true
    const lockOnSuspend = (): void => {
      void shell.appLock.notifySystemSleep().catch((error) => {
        console.warn('[security] could not lock the shell on suspend:', error)
      })
    }
    powerMonitor.on('suspend', lockOnSuspend)
    powerMonitor.on('lock-screen', lockOnSuspend)
  }

  if (!securityPresentationHookInstalled) {
    securityPresentationHookInstalled = true
    /* The presentation listeners live on the window module, not on one window
     * instance, so a recreated window keeps them. Visible is activity (never
     * an unlock); anything else - hidden to tray, minimized - locks. */
    onMainWindowPresentationChange(() => {
      const win = getMainWindow()
      if (!win || win.isDestroyed()) return
      if (win.isVisible()) {
        shell.appLock.notifyWindowShown()
      } else {
        void shell.appLock.notifyWindowHidden().catch((error) => {
          console.warn('[security] could not lock the shell on window hide:', error)
        })
      }
    })
  }
}

/* ── Anti-tamper boot (packaged builds only) ────────────────────────────────
 * Development keeps a clean debugging surface; a shipped build watches itself
 * for debugger attachment and for a repacked tree. */

let antidebugInterval: ReturnType<typeof setInterval> | null = null
let integrityWatchdog: ProtectHandle | null = null
let tamperListenerInstalled = false

function bootAntiTamper(): void {
  if (!app.isPackaged) return
  const shell = getSecurityShell()

  const lockdown = (reason: string): void => {
    console.error(`[antitamper] lockdown: ${reason}`)
    if (!shell) return
    void shell.lock('policy').catch((error) => {
      console.error('[antitamper] could not lock the security shell:', error)
    })
  }

  if (!tamperListenerInstalled) {
    tamperListenerInstalled = true
    tamperCanary.onTrip((event) => {
      /* Advisory only: the trip itself is the record. The responders that
       * matter (anti-debug policy, manifest watchdog) call lockdown directly. */
      console.error(`[antitamper] canary tripped: ${event.label} (${event.tokenId})`)
    })
  }

  const runtime = createAntidebugRuntime({
    /* The environment sweep (inspector flags, NODE_OPTIONS, run-as-node) must
     * reach the policy, not just be returned: those are the findings that
     * actually mean "someone is attached". */
    runInitialScan: true,
    tripCanary: (id, context) => tamperCanary.trip(id, context),
    onFinding: (finding) =>
      console.warn(
        `[antidebug] ${finding.kind} confidence=${finding.confidence.toFixed(2)} ${finding.detail}`
      ),
    onLockdown: (finding) => lockdown(`${finding.kind}: ${finding.detail}`)
  })
  const sweep = (): void => {
    try {
      runtime.sweep()
    } catch (error) {
      console.warn('[antidebug] sweep failed:', error instanceof Error ? error.message : String(error))
    }
  }
  /* After the first paint: the timing probe is real CPU work on the main
   * thread, and startup is the one moment it must not compete. */
  setTimeout(sweep, 15_000)
  antidebugInterval = setInterval(sweep, 5 * 60_000)
  antidebugInterval.unref?.()

  integrityWatchdog = installIntegrityWatchdog(lockdown)
}

/**
 * Re-verifies the packaged tree against the signed integrity manifest.
 *
 * The trust anchor and the manifest are build outputs (the signing key exists
 * only at release time), so a tree that ships neither has no watchdog to arm -
 * it is not faked with an always-passing verifier. When packaging drops
 * `selfimpulse-integrity-manifest.bin` and `selfimpulse-integrity-public-key.der`
 * into the app resources, the watchdog runs on them.
 */
function installIntegrityWatchdog(onViolation: (reason: string) => void): ProtectHandle | null {
  const manifestPath = join(process.resourcesPath, DEFAULT_MANIFEST_FILE_NAME)
  const publicKeyPath = join(process.resourcesPath, 'selfimpulse-integrity-public-key.der')
  if (!existsSync(manifestPath) || !existsSync(publicKeyPath)) {
    console.warn(
      '[antitamper] no integrity manifest/public key shipped; the manifest watchdog is not armed'
    )
    return null
  }
  const manifestBytes = new Uint8Array(readFileSync(manifestPath))
  const publicKey = new Uint8Array(readFileSync(publicKeyPath))
  return protect({
    intervalMs: 10 * 60_000,
    immediate: true,
    canary: { trip: (id, context) => tamperCanary.trip(id, context) },
    verify: () => verifyManifestFs(app.getAppPath(), manifestBytes, publicKey),
    onViolation: (report) =>
      onViolation(
        `integrity manifest: ${report.failures.map((failure) => failure.kind).join(', ') || 'verification failed'}`
      )
  })
}

app.setAppUserModelId('com.selfimpulse.app')

function wakeSignalPath(): string {
  try {
    return join(app.getPath('userData'), 'wake.signal')
  } catch {
    return ''
  }
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  // If lock is held (e.g. by an elevated or background instance), drop a wake signal file
  // so the running instance wakes up immediately even across Windows UIPI / elevation boundaries.
  try {
    const signal = wakeSignalPath()
    if (signal) {
      writeFileSync(signal, Date.now().toString(), 'utf8')
    }
  } catch {
    // Best-effort
  }
  app.quit()
} else {
  let wakeWatcher: FSWatcher | null = null

  function checkAndHandleWakeSignal(): void {
    const signal = wakeSignalPath()
    if (!signal) return
    try {
      if (existsSync(signal)) {
        unlinkSync(signal)
        showMainWindow()
      }
    } catch {
      // Ignore
    }
  }

  app.on('second-instance', (_event, argv) => {
    if (argv && Array.isArray(argv) && argv.includes('--run-job')) {
      const idx = argv.indexOf('--run-job')
      const jobId = argv[idx + 1]
      if (jobId) {
        void scheduler.executeJobDirectly(jobId)
        return
      }
    }
    showMainWindow()
  })

  app.whenReady().then(async () => {
    /* Before any window exists: a renderer must never reach a session that has
       no permission policy attached. */
    installSessionPolicy()
    registerAppDesktopProtocol()
    installElectronVaultPartitionsAndEgress()
    getHostOs()
    /* Memory engine vault authority: the DualVault mode owns which vault is
     * active; the engine only ever reads through this resolver. */
    memoryEngine.setVaultResolver(() => getHostOs().mode.getActiveVault())
    /* The plugin kernel loads before the first window: a contributed tool has
       to exist when the tool list is first assembled. Failures are reported,
       never fatal - an empty plugin set is the pre-existing behaviour. */
    const pluginReport = startPluginHost()
    if (pluginReport.failed.length > 0) {
      console.error('[plugins] failed to load:', pluginReport.failed)
    } else {
      console.log(`[plugins] loaded ${pluginReport.loaded.length}: ${pluginReport.loaded.join(', ')}`)
    }
    try {
      const signal = wakeSignalPath()
      if (signal) {
        try {
          if (existsSync(signal)) unlinkSync(signal)
        } catch {
          // Clean stale signal
        }
        try {
          wakeWatcher = watch(app.getPath('userData'), (_eventType, filename) => {
            if (filename === 'wake.signal') {
              checkAndHandleWakeSignal()
            }
          })
        } catch {
          // Watch fallback
        }
      }
      // paths initialized

      /* The window goes on screen before the database is opened. Nothing the
         person can see depends on the store, and waiting for it made startup
         look like a hang: the process was busy and the desktop was empty. The
         renderer is NOT navigated yet — it is loaded by loadMainWindow() once
         IPC is wired, so it never talks to a main process that cannot answer
         it. installSessionPolicy() has already run above, which is the
         ordering that matters: no window may exist before the session policy
         is attached. */
      bootMark('boot sequence entered')
      createMainWindow({ deferLoad: true })
      showMainWindow()
      bootMark('main window created and shown')
      setupMenu()
      setupTray()
      /* Attach the close handler now, while the window already exists. It used
         to be wired after store.init(), which left a window where closing the
         app quit it instead of hiding it to the tray. The handler is idempotent
         (see closeBehaviourWindow), so the later call stays harmless. */
      setupWindowCloseBehavior()
      setupTaskNotifications()
      setupApprovalAttention()

      try {
        const legacyUserData = join(app.getPath('appData'), 'knight-cowork')
        const currentUserData = app.getPath('userData')
        if (legacyUserData !== currentUserData && existsSync(legacyUserData)) {
          const copied = copyLegacyUserData(legacyUserData, currentUserData)
          if (copied.length > 0) bootMark(`migrated legacy profile entries: ${copied.join(', ')}`)
        }
      } catch (error) {
        console.warn('[startup] legacy userData migration skipped:', error instanceof Error ? error.message : String(error))
      }

      await store.init()
      bootMark('store initialised')
      /* The company control plane's only exit to the runtime: an admitted
         heartbeat becomes a normal Work task through the same
         create-then-send path a schedule uses. Wired after the store opens
         and before IPC can start a proactive heartbeat tick. */
      setCompanyRuntime(
        createCompanyRuntimeAdapter({
          createTask: (input) => store.createTask(input),
          runTask: async (taskId, text) => {
            await agentRuntime.sendMessage({ taskId, text })
          },
          permissionMode: () => store.getPublicSettings().defaultPermissionMode,
          findTaskByMarker: (marker) => {
            const task = store.listAllTasks().find((summary) => summary.objective.includes(marker))
            return task ? { id: task.id, status: task.status } : undefined
          },
          abandonTask: (taskId) => agentRuntime.stop(taskId)
        })
      )
      /* Pre-engine coworker records gain their Engine field once, before IPC
         can serve them. A failure is reported, never fatal: the marker makes
         the next launch retry, and the backup written first keeps a rollback
         possible (see engines/migration). */
      try {
        const migration = await migrateToEngines(getPaths().root)
        if (migration.ran) bootMark(`engine migration ran (${migration.changed} records)`)
      } catch (error) {
        console.error('[engines] migration failed; data left unchanged:', error)
      }
      registerIpc()
      wireSecurityShellHooks()
      bootAntiTamper()
      initTriggerRuntime()
      registerFileProtocol()
      setupWindowCloseBehavior()
      const mainWindow = getMainWindow()
      if (mainWindow) {
        setBackendEventTarget(mainWindow)
        bridgeAguiToWindow(mainWindow)
      }
      setCoThinkEventTarget(mainWindow?.webContents ?? null)
      loadMainWindow()
      bootMark('renderer navigation started')

      app.on('activate', () => {
        if (getMainWindow()) showMainWindow()
        else createMainWindow()
        setupWindowCloseBehavior()
      })

      /* Autonomous routines run through the same agent runtime. Registered
       * here (composition root) because agent/runtime imports the
       * autonomous engine — the engine cannot import it back. */
      impulseAutonomousEngine.setRoutineRunner({
        sendMessage: (input) => agentRuntime.sendMessage(input)
      })
      void scheduler.init().catch((error: unknown) => {
        console.error(
          '[scheduler] could not initialize:',
          error instanceof Error ? error.message : String(error)
        )
      })
      if (process.argv.includes('--run-job')) {
        const idx = process.argv.indexOf('--run-job')
        const jobId = process.argv[idx + 1]
        if (jobId) {
          console.log(`[main] Executing Windows Task Scheduler job directly: ${jobId}`)
          void scheduler.executeJobDirectly(jobId)
        }
      }
      actionJournal.setPath(join(getPaths().root, 'action-journal.jsonl'))

      /* Everything below is a subsystem the person cannot see until they use
         it. It used to run inline on the boot path, so a slow engine delayed
         the scheduler, the MCP servers and the local API behind it. It now
         starts once the renderer has painted, and a failure in any of it is
         logged rather than taking startup down — the same contract these calls
         already had, just later. */
      const startDeferredSubsystems = (): void => {
        try {
          void Promise.allSettled([coWorkAgentService.init(), initCoThinkEngine()]).then(
            ([, coThinkResult]) => {
              if (coThinkResult.status !== 'fulfilled') return
              const coThinkStatus = coThinkResult.value
              console.log(
                `[cothink] engine ${coThinkStatus.ready ? 'ready' : 'not ready'}` +
                  (coThinkStatus.problem ? ` · problem=${coThinkStatus.problem}` : '') +
                  (coThinkStatus.recovery ? ` · ${coThinkStatus.recovery}` : '')
              )
            }
          )

          contextSpine.init()
          /* Passports are signed with the profile's keychain key, so a passport
             minted in an earlier run stays verifiable after a restart. Without it
             every stored passport would report an unverifiable signature. */
          const passportSigner = loadKeychainSigner(getPaths().root)
          if (passportSigner) passportManager.setSigner(passportSigner)
          void memoryService.consolidate().catch((error) =>
            console.warn('[memory] startup consolidation failed:', error)
          )
          void runtimeAudit
            .status()
            .then((integrity) => {
              if (!integrity.ok) {
                console.warn(
                  '[audit] startup chain verification failed:',
                  integrity.reason ?? 'integrity problem'
                )
              }
            })
            .catch(() => undefined)
          console.log(`[${APP_NAME.toLowerCase()}] ${signatureLine(app.getVersion())}`)
          const engine = initSelfImpulseEngine()
          console.log(
            `[selfimpulse] engine ${engine.wired ? 'wired' : 'not wired'} · provider=${engine.providerId ?? 'none'} · model=${engine.model ?? 'none'} · tools=${engine.tools.length}` +
              (engine.reason ? ` · ${engine.reason}` : '')
          )

          /* Initialize Composio native connector. */
          void getBackend()
            .composio.initialize()
            .catch((error) => {
              console.warn('[composio] native connector initialization failed:', error)
            })
          bootMark('deferred subsystems started')
        } catch (error) {
          console.error('[startup] a deferred subsystem failed to start:', error)
        }

        /* Neither service may take the app down if it fails to start: startup
           continues, the failure is logged, and the service's own page reports
           the state it is actually in. */
        void mcpManager.startAll().catch((error) => {
          console.error('[mcp] could not start configured servers:', error)
        })
        void channelService.start().catch((error) => {
          console.error('[channels] could not start the channel service:', error)
        })
        /* The local API is the app's own loopback door: one versioned surface
           over tasks, skills, memory, findings and engine readiness, guarded by
           a token minted for this session only. A failure here never takes the
           app down; the app's pages keep working over IPC either way. */
        void startLocalApi().catch((error) => {
          console.error('[backend-api] could not start the local API:', error)
        })

        /* Missions left behind by the previous process come back exactly as
           they were: parked at an approval, sleeping on a durable timer, or
           settled by the interrupted step's own reconcile hook — and the ones
           that cannot settle themselves come back marked for reconciliation.
           Driven, not awaited: startup must not wait on parked work, and
           nothing replays on its own. */
        void missionsOrchestrator()
          .resumeAll()
          .then((resumed) => {
            if (resumed.length) console.log(`[missions] resumed ${resumed.length} mission(s) from the journal`)
          })
          .catch((error) => {
            console.error('[missions] could not resume missions from the journal:', error)
          })

        /* Same honesty for ordinary tasks: a turn cut short by the previous
           process must not keep showing a live spinner. */
        void agentRuntime
          .reconcileInterrupted()
          .then((cleared) => {
            if (cleared) console.log(`[runtime] cleared ${cleared} interrupted task(s)`)
          })
          .catch((error) => {
            console.error('[runtime] could not reconcile interrupted tasks:', error)
          })
      }

      /* Deferred until the renderer has painted, so the first frame is not
         competing with engine start-up for the main thread. The timer is the
         fallback for a load that never finishes: deferred work must still run. */
      let deferredStarted = false
      const runDeferredOnce = (): void => {
        if (deferredStarted || isQuitting) return
        deferredStarted = true
        if (deferredStartTimer) {
          clearTimeout(deferredStartTimer)
          deferredStartTimer = null
        }
        startDeferredSubsystems()
      }
      mainWindow?.webContents.once('did-finish-load', runDeferredOnce)
      deferredStartTimer = setTimeout(runDeferredOnce, 15000)
      /* The engine emitted its events with no listener attached, so a fired
       * routine or a workspace signal vanished without a trace. Heartbeats
       * only restate what the app already knows; every other vector is a
       * proactive pulse worth a durable line. */
      impulseAutonomousEngine.on(
        'event',
        (event: import('./services/autonomousEngine').AutonomousEvent) => {
          if (event.vector === 'heartbeat') return
          void actionJournal
            .append({
              actionId: `autonomous:${event.vector}:${event.timestamp}`,
              agentId: 'system',
              tool: `autonomous.${event.vector}`,
              timestamp: event.timestamp,
              argsDigest: ActionJournal.digest(event.payload ?? {}),
              // An emitted engine event is an observation, not a completed tool
              // call. Labelling it 'executed' made the tamper-evident trail
              // claim effects that never ran (audit B003).
              status: 'observed'
            })
            .catch((error) => console.warn('[autonomous] could not journal the event:', error))
        }
      )
      kardiaHeartbeat.setContextProvider(async () => {
        checkAndHandleWakeSignal()
        return {
          pendingApprovalsCount: approvals.listPending().length,
          enabledSchedulesCount: store.listSchedules().filter((s) => s.enabled).length,
          workspaces: store.listAllTasks().map((t) => taskWorkspace(t.id))
        }
      })
      kardiaHeartbeat.setNotificationHandler((evaluation) => {
        if (evaluation.summary) {
          notify('SelfImpulse Proactive Notice', evaluation.summary)
        }
      })
      kardiaHeartbeat.start()
      /* Autonomous routines start here, after the journal listener above is
       * attached — the engine used to self-start at import, before any
       * listener existed (see autonomousEngine.ts). Same boot duty as the
       * kardia heartbeat right next to it. */
      impulseAutonomousEngine.start()
      bootMark('critical startup path complete')
    } catch (error) {
      console.error('[startup] SelfImpulse could not start:', error)
      await dialog.showMessageBox({
        type: 'error',
        title: 'SelfImpulse could not start',
        message: error instanceof Error ? error.message : String(error),
        detail: `Data folder: ${getPaths().root}`
      })
      app.quit()
    }
  }).catch((error) => {
    /* The handler above already reports startup failures; this guard covers a
     * failure inside that reporting (the dialog itself), so the rejection can
     * never go unhandled. */
    console.error('[startup] SelfImpulse could not finish starting:', error)
    app.quit()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  /** Await every teardown but never past the deadline: quitting must not hang
   *  on a subsystem that refuses to close. */
  const boundedAllSettled = async (work: Array<Promise<unknown>>, ms: number): Promise<void> => {
    let timer: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        Promise.allSettled(work).then(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, ms)
          timer.unref?.()
        })
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /* One quit path: the first before-quit holds the quit while the bounded
   * teardown list lands, and only then lets the next quit through. Previously
   * the async closers were fire-and-forget and the app exited underneath
   * them - pending audit flushes, debounced backend writes and engine stops
   * were simply lost. */
  const QUIT_TEARDOWN_MS = 5_000
  let quitTeardownStarted = false
  let quitMayProceed = false
  app.on('before-quit', (event) => {
    isQuitting = true
    if (quitTeardownStarted) {
      /* A second quit request while teardown runs (or the app.quit() at its
       * end) must not cut the teardown short. */
      if (!quitMayProceed) event.preventDefault()
      return
    }
    quitTeardownStarted = true
    event.preventDefault()
    if (deferredStartTimer) {
      clearTimeout(deferredStartTimer)
      deferredStartTimer = null
    }
    try {
      wakeWatcher?.close()
    } catch {
      // Ignore
    }
    wakeWatcher = null
    if (antidebugInterval) {
      clearInterval(antidebugInterval)
      antidebugInterval = null
    }
    integrityWatchdog?.stop()
    integrityWatchdog = null
    getSecurityShell()?.dispose()
    scheduler.shutdown()
    setCompanyRuntime(undefined)
    kardiaHeartbeat.stop()
    impulseAutonomousEngine.stop()
    cancelPendingCoThinkQuestions()
    closeCoThinkEngine()
    approvals.cancelAll()
    clearApprovalAttention()
    browserService.disposeAll()
    terminalService.disposeAll()
    tableService.dispose()
    channelService.dispose()
    stopPluginHost()
    shutdownHostOs()
    tray?.destroy()
    tray = null
    proactiveLoop.stop()
    proactiveService.detach()
    /* The teammate routine bridge polls on its own interval; stop it here so
       nothing keeps ticking after the window is gone. */
    detachProactiveEngine()
    /* Background shell jobs are child processes of this app, and the tool
       text promises they die with it: quit stops every job and its tree
       before the bounded async flush below. */
    stopAllShellJobs()

    const teardown: Array<Promise<unknown>> = [
      coWorkAgentService.close(),
      stopLocalApi(),
      mcpManager.closeAll(),
      stopEngine(),
      runtimeAudit.flush()
    ]
    /* The backend's debounced collections and gateway exist only once the
     * backend was constructed; flushing them is the difference between the
     * last actions landing on disk and vanishing. */
    try {
      const backend = getBackend()
      backend.store.flush()
      if (backend.gateway) teardown.push(backend.gateway.stop())
    } catch (error) {
      console.error('[quit] backend teardown unavailable:', error)
    }
    void boundedAllSettled(teardown, QUIT_TEARDOWN_MS).finally(() => {
      quitMayProceed = true
      app.quit()
    })
  })
}

export * as appDiagnostics from './services/diagnostics'
export * as utilityTools from './services/utilityTools'
export * as headless from './services/headless'
