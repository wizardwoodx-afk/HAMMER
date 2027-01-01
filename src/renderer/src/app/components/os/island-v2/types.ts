/**
 * SelfImpulse — Dynamic Island type vocabulary.
 *
 * This is the contract for the whole island system: the activity kinds
 * (every Live Activity iOS shows plus the enterprise ones this app
 * tracks), the island presentation states (idle → minimal → compact →
 * expanded → maximal), the lifecycle engine types and the gesture
 * contract. Every downstream module — geometry, engine, store, the
 * renderers, the playground — imports from here and nowhere else
 * defines these shapes.
 *
 * The vocabulary intentionally mirrors Apple's ActivityKit surface
 * (`start / update / updateState / end`) so the mental model of an
 * app developer who knows iOS carries over unchanged: an activity is
 * *started* with static content, *updated* as the world changes,
 * *state-swapped* when it moves to a new phase (Preparing → On the
 * way) and *ended* with an optional dismissal animation.
 */

/* ------------------------------------------------------------- island -- */

/**
 * The five canonical island presentations, named after Apple's
 * Human Interface Guidelines vocabulary:
 *
 * - `idle`      — the sensor cutout at rest (pill + camera dot).
 * - `minimal`   — a detached circular/oval bubble beside the pill.
 * - `compact`   — pill grows a leading icon + trailing content pair.
 * - `expanded`  — the long-press card (371 × 132 on a 393pt screen).
 * - `maximal`   — the lock-screen style banner (full width card).
 */
export type IslandState = 'idle' | 'minimal' | 'compact' | 'expanded' | 'maximal'

/**
 * Which slot of a *split* island a rendered activity occupies. At rest
 * with two activities the pill renders the primary and a detached
 * bubble renders the secondary; with three (18 Pro behaviour) a second
 * bubble joins on the far edge.
 */
export type IslandSlot = 'attached' | 'detached-leading' | 'detached-trailing'

/**
 * Visual emphasis of the island chrome. `solid` is the authentic
 * always-black pill; `glass` adds a subtle backdrop blur behind
 * expanded content for busy wallpapers; `tinted` lets a single
 * activity color the chrome (calls tint green, recordings red).
 */
export type IslandChrome = 'solid' | 'glass' | 'tinted'

/**
 * The device width class the geometry engine computes against.
 * Apple ships two island geometries — the standard (393pt logical)
 * and the wide (440pt Pro Max class) — plus the compact 18 Pro
 * narrow island and the Duo edge variant.
 */
export type IslandDeviceClass = 'standard' | 'wide' | 'narrow' | 'edge'

/**
 * Ambient render mode. `bright` is the normal lit display; `dim` is
 * the always-on state where content drops to ~40% and animations
 * throttle; `off` hides all content but keeps the sensor silhouette.
 */
export type IslandAmbient = 'bright' | 'dim' | 'off'

/* ---------------------------------------------------------- activities -- */

/**
 * Every activity kind the system can render. The first block is the
 * Apple-authentic set (what a stock iPhone shows in the island), the
 * second block is the SelfImpulse enterprise extension set.
 */
export type ActivityKind =
  // Apple-authentic Live Activities
  | 'call'            // ongoing phone / FaceTime call
  | 'audio'           // music / podcast playback
  | 'timer'            // countdown timer with interactive controls
  | 'stopwatch'        // stopwatch (elapsed, laps)
  | 'maps'            // turn-by-turn navigation
  | 'sports'          // live game score
  | 'flight'          // flight tracker with route progress
  | 'delivery'        // food / parcel delivery stages
  | 'ride'            // ride-hailing driver approach
  | 'charging'        // charging status + battery estimate
  | 'faceid'          // Face ID authentication animation
  | 'airdrop'         // AirDrop transfer progress
  | 'applepay'        // Apple Pay transaction confirmation
  | 'privacy'         // camera / microphone in-use indicator
  | 'recording'       // screen recording indicator
  | 'voice-memo'      // voice memo recording with waveform
  | 'hotspot'         // personal hotspot active
  | 'airpods'         // AirPods connected + battery
  | 'focus'           // Focus mode switch
  | 'silent'          // silent mode switch
  | 'flashlight'      // flashlight on indicator
  | 'findmy'          // Find My locate ring
  | 'shareplay'       // SharePlay session
  | 'weather'         // severe weather alert
  | 'translate'       // live translation
  | 'wallet-key'      // car key / hotel key unlock
  // SelfImpulse enterprise extensions
  | 'order'           // enterprise order pipeline
  | 'agent-run'       // agent / pipeline execution progress
  | 'build'           // CI build tracking
  | 'sync'            // file sync / upload / download job
  | 'print'           // print job progress
  | 'burn'            // long-running job with ETA (imports, exports)

/**
 * The lifecycle phase of one activity, straight from ActivityKit:
 * `active` renders everywhere, `stale` has passed its staleness date
 * and renders dimmed, `ended` plays its dismissal and leaves the
 * stack (Apple keeps ended content up to 4h in the archive).
 */
export type ActivityPhase = 'active' | 'stale' | 'ended'

/**
 * How an activity ends. `default` collapses gracefully, `pinned`
 * stays on the lock screen only, `dismissed` means the user swiped
 * it away and it should not come back for this id.
 */
export type ActivityEndDisposition = 'default' | 'pinned' | 'dismissed'

/**
 * Scheduling weight. Higher wins the attached pill slot when several
 * activities are active. Apple's real precedence (roughly): calls
 * beat recording, recording beats navigation, navigation beats media,
 * media beats everything informational.
 */
export type ActivityPriority =
  | 'critical' // 400 — Face ID, Apple Pay, call, recording
  | 'urgent'   // 300 — navigation, timer, delivery-arriving
  | 'normal'   // 200 — audio, sports, flight, ride
  | 'low'      // 100 — charging, focus, hotspot, airpods
  | 'ambient'  // 50 — flashlight, silent, badges

/**
 * The frame a renderer is being asked to draw. Renderers receive
 * exactly one and must degrade gracefully: every activity defines
 * `compact`, most define `minimal` (a glyph + one datum), and the
 * interactive controls only exist in `expanded` / `maximal`.
 */
export type ActivityFrame = IslandState

/**
 * Static descriptor every activity start carries. The engine never
 * inspects payload fields to make decisions — only these first-class
 * fields (kind, priority, grouping) drive scheduling; payloads are
 * opaque content for the renderers.
 */
export interface ActivityDescriptor {
  /** Stable identity — re-starting an existing id updates it. */
  readonly id: string
  /** Which renderer family draws this activity. */
  readonly kind: ActivityKind
  /** Scheduling weight. */
  readonly priority?: ActivityPriority
  /**
   * Group tag: activities sharing a tag replace each other in the
   * pill instead of stacking (a new `maps` route replaces the old
   * one). Defaults to the kind itself.
   */
  readonly group?: string
  /** Content date — when this payload became true. */
  readonly date?: number
  /** Staleness date — after this the activity dims (max 8h out). */
  readonly staleDate?: number
  /** Relevance score 0..1 nudging pill precedence. */
  readonly relevanceScore?: number
}

/** The stored activity: descriptor + current payload + engine state. */
export interface ActivityRecord<P = unknown> extends ActivityDescriptor {
  /** Current content payload, opaque to the engine. */
  payload: P
  /** Current lifecycle phase. */
  phase: ActivityPhase
  /** Started / last-updated wall-clock stamps (ms epoch). */
  startedAt: number
  updatedAt: number
  /** Which slot of a split island this occupies right now. */
  slot: IslandSlot
  /** Monotonic content version — bumps on every update. */
  revision: number
}

/**
 * An end request: disposition plus (for `dismissed`) whether the user
 * may restart it. Apple allows dismissal animation overrides; the
 * island keeps a simplified contract.
 */
export interface ActivityEndRequest {
  readonly disposition?: ActivityEndDisposition
}

/** What the engine emits when an activity phase changes. */
export interface ActivityEvent {
  readonly type: 'started' | 'updated' | 'state' | 'stale' | 'ended'
  readonly id: string
  readonly kind: ActivityKind
  readonly at: number
}

/* ----------------------------------------------------------- payloads -- */

/**
 * Payload contracts for the Apple-authentic activities. Each is
 * imported by its renderer and by the playground presets. They are
 * deliberately exhaustive — real fields the real features show.
 */

/** Ongoing call — voice or video, single or group. */
export interface CallPayload {
  /** Caller name as it should appear. */
  caller: string
  /** e.g. 'FaceTime Audio', 'iPhone', 'WhatsApp'. */
  service: string
  /** Avatar initials when no image is provided. */
  initials?: string
  /** Connection state: dialing, ringing, active, ended, failed. */
  status: 'dialing' | 'ringing' | 'active' | 'ended' | 'failed'
  /** Seconds elapsed since connect (0 while dialing). */
  elapsedSeconds: number
  /** Mute state for the expanded control row. */
  muted: boolean
  /** Video state for FaceTime video calls. */
  video: boolean
  /** Participant count when > 1 (group call). */
  participants?: number
}

/** Music / podcast playback. */
export interface AudioPayload {
  track: string
  artist: string
  album?: string
  /** Playback state drives the waveform animation. */
  playing: boolean
  /** Current position seconds + total duration seconds. */
  positionSeconds: number
  durationSeconds: number
  /** Volume 0..1 shown in expanded view. */
  volume: number
  /** Source app name (Music, Spotify, Overcast). */
  source: string
}

/** Countdown timer. */
export interface TimerPayload {
  label: string
  /** Remaining seconds — drives the ring. */
  remainingSeconds: number
  totalSeconds: number
  running: boolean
  /** Timer end wall-clock ms — lets views show "ends 14:32". */
  endsAt?: number
  /** Sound name shown in expanded view. */
  sound?: string
}

/** Stopwatch with laps. */
export interface StopwatchPayload {
  label: string
  elapsedSeconds: number
  running: boolean
  laps: number
  bestLapSeconds?: number
  lastLapSeconds?: number
}

/** Turn-by-turn navigation. */
export interface MapsPayload {
  /** Next instruction, e.g. 'Turn right onto Market St'. */
  instruction: string
  /** Distance in metres to the maneuver point. */
  distanceMetres: number
  /** Localized distance label, e.g. '400 ft'. */
  distanceLabel: string
  /** Maneuver glyph key: the icon vocabulary. */
  maneuver: 'left' | 'right' | 'slight-left' | 'slight-right'
    | 'sharp-left' | 'sharp-right' | 'uturn' | 'straight' | 'merge'
    | 'roundabout' | 'exit-right' | 'exit-left' | 'arrive'
  /** ETA label e.g. '9:41 AM'. */
  etaLabel: string
  /** Remaining minutes. */
  minutesRemaining: number
  /** Route progress 0..1 for the expanded arc. */
  progress: number
  /** Step index out of total. */
  stepIndex: number
  stepCount: number
  /** Lane guidance hints, rendered as arrows. */
  lanes: Array<'left' | 'straight' | 'right'>
}

/** Live sports score. */
export interface SportsPayload {
  /** League tag, e.g. 'NBA'. */
  league: string
  homeTeam: string
  awayTeam: string
  homeScore: number
  awayScore: number
  /** Game clock label e.g. 'Q4 2:41' or 'FINAL'. */
  gameClock: string
  /** True once the game is decided. */
  final: boolean
  /** Possession / serve indicator drawn as a dot. */
  possession: 'home' | 'away' | 'none'
  /** Last event line, e.g. 'Curry 3PT — 2:41'. */
  lastPlay?: string
}

/** Flight tracker. */
export interface FlightPayload {
  flightNumber: string
  origin: string
  originCity?: string
  destination: string
  destinationCity?: string
  /** Gate and terminal at destination. */
  gate?: string
  terminal?: string
  /** Flight status machine. */
  status: 'scheduled' | 'boarding' | 'departed' | 'enroute' | 'landed'
    | 'delayed' | 'cancelled'
  /** Route progress 0..1. */
  progress: number
  /** Departure / arrival wall clock labels. */
  departureLabel: string
  arrivalLabel: string
  /** Labels for the expanded view. */
  altitudeLabel?: string
  speedLabel?: string
  delayMinutes?: number
}

/** Food / parcel delivery. */
export interface DeliveryPayload {
  service: string
  /** Stage machine: order → prep → pickup → transit → arriving → delivered. */
  stage: 'order' | 'prep' | 'pickup' | 'transit' | 'arriving' | 'delivered'
  courierName?: string
  /** Minutes until arrival, when known. */
  etaMinutes?: number
  /** Progress 0..1 across the stage bar. */
  progress: number
  orderTotalLabel?: string
  itemCount?: number
}

/** Ride-hailing. */
export interface RidePayload {
  service: string
  driverName: string
  carModel: string
  plate: string
  rating: number
  /** Ride stage machine. */
  stage: 'matching' | 'accepted' | 'arriving' | 'in-transit' | 'completed'
  etaMinutes: number
  fareLabel: string
}

/** Charging status. */
export interface ChargingPayload {
  /** 0..100. */
  batteryLevel: number
  /** Charger state machine. */
  state: 'charging' | 'full' | 'connected-not-charging' | 'trickle'
  /** Minutes to full, when charging. */
  minutesToFull?: number
  /** Charger descriptor, e.g. 'MagSafe'. */
  source?: string
  /** Watts currently drawn. */
  watts?: number
}

/** Face ID authentication. */
export interface FaceIdPayload {
  /** What is being unlocked, e.g. 'iPhone' or 'Password'. */
  purpose: string
  /** Scan state machine. */
  status: 'scanning' | 'authenticated' | 'failed' | 'locked-out'
  /** Progress 0..1 of the scan ring (authentic behavior). */
  scanProgress: number
}

/** AirDrop transfer. */
export interface AirDropPayload {
  /** Peer device name. */
  peer: string
  /** One or many files. */
  fileCount: number
  /** Total bytes. */
  totalBytes: number
  /** Bytes transferred so far. */
  transferredBytes: number
  /** Transfer state machine. */
  state: 'waiting' | 'transferring' | 'done' | 'failed'
}

/** Apple Pay transaction. */
export interface ApplePayPayload {
  merchant: string
  amountLabel: string
  /** Payment state machine. */
  state: 'holding' | 'reading' | 'approved' | 'declined'
  cardSuffix?: string
  /** Devices receiving the sheet (watch / phone). */
  device?: string
}

/** Privacy indicator — camera and/or microphone in use. */
export interface PrivacyPayload {
  /** Camera on. */
  camera: boolean
  /** Microphone on. */
  microphone: boolean
  /** Which app holds the sensor (shown expanded). */
  appName: string
}

/** Screen recording. */
export interface RecordingPayload {
  elapsedSeconds: number
  /** Frames captured (derived stat). */
  frames?: number
}

/** Voice memo. */
export interface VoiceMemoPayload {
  elapsedSeconds: number
  /** Waveform bars 0..1, most recent last (max 30). */
  levels: readonly number[]
}

/** Personal hotspot. */
export interface HotspotPayload {
  /** Connected client count. */
  clients: number
  /** Bytes transferred this session. */
  bytesLabel: string
  /** Tether type. */
  via: 'usb' | 'wifi' | 'bluetooth'
}

/** AirPods connection. */
export interface AirPodsPayload {
  model: string
  leftBattery: number
  rightBattery: number
  caseBattery: number
  /** True while the charging case charges the buds. */
  caseCharging: boolean
  /** Connection state machine. */
  state: 'connected' | 'connecting' | 'listening' | 'in-case'
}

/** Focus mode switch. */
export interface FocusPayload {
  mode: 'do-not-disturb' | 'personal' | 'work' | 'sleep' | 'driving'
    | 'fitness' | 'gaming' | 'reading' | 'mindfulness'
  enabled: boolean
  /** Apps allowed count, shown expanded. */
  allowedApps?: number
  untilLabel?: string
}

/** Silent switch. */
export interface SilentPayload {
  silent: boolean
  /** Vibrate-on-silent hardware state. */
  vibrate: boolean
}

/** Flashlight. */
export interface FlashlightPayload {
  on: boolean
  /** Brightness 0..1 (supported on Pro models). */
  level: number
}

/** Find My locate. */
export interface FindMyPayload {
  deviceName: string
  deviceKind: 'iphone' | 'ipad' | 'mac' | 'watch' | 'airpods'
    | 'airtag' | 'keys' | 'wallet'
  /** Ping round-trip progress 0..1. */
  locateProgress: number
  distanceLabel?: string
  batteryLabel?: string
}

/** SharePlay session. */
export interface SharePlayPayload {
  appName: string
  contentTitle: string
  participants: number
  elapsedSeconds: number
  syncState: 'in-sync' | 'buffering' | 'host-rewound'
}

/** Severe weather alert. */
export interface WeatherPayload {
  alert: string
  /** Alert severity. */
  severity: 'advisory' | 'watch' | 'warning'
  location: string
  /** Minutes until the condition hits. */
  etaMinutes: number
  temperatureLabel: string
}

/** Live translation. */
export interface TranslatePayload {
  sourcePhrase: string
  translatedPhrase: string
  sourceLanguage: string
  targetLanguage: string
  /** Translation state machine. */
  state: 'listening' | 'translated' | 'speaking'
}

/** Car key / hotel key. */
export interface WalletKeyPayload {
  kind: 'car' | 'hotel' | 'home' | 'office' | 'transit'
  device: string
  /** Key state machine. */
  state: 'express' | 'hold-near' | 'unlocked' | 'locked'
  batteryLabel?: string
}

/* --------------------------------------------- enterprise extensions -- */

/** Enterprise order pipeline. */
export interface OrderPayload {
  orderId: string
  customer: string
  stages: readonly string[]
  stageIndex: number
  valueLabel: string
  itemsCount: number
  flagged?: boolean
}

/** Agent / pipeline run. */
export interface AgentRunPayload {
  runName: string
  agentName: string
  steps: number
  stepsDone: number
  currentStep?: string
  tokensLabel?: string
  state: 'queued' | 'running' | 'awaiting-input' | 'succeeded' | 'failed'
}

/** CI build. */
export interface BuildPayload {
  pipeline: string
  buildNumber: string
  branch: string
  /** Build state machine. */
  state: 'queued' | 'running' | 'passed' | 'failed' | 'cancelled'
  progress: number
  durationSeconds: number
  commitMessage?: string
}

/** File sync job. */
export interface SyncPayload {
  jobName: string
  totalFiles: number
  doneFiles: number
  /** Sync state machine. */
  state: 'uploading' | 'downloading' | 'verifying' | 'complete' | 'error'
  speedLabel?: string
  etaLabel?: string
}

/** Print job. */
export interface PrintPayload {
  document: string
  pages: number
  pagesDone: number
  printer: string
  state: 'spooling' | 'printing' | 'done' | 'jam' | 'error'
}

/** Long-running burn job with ETA. */
export interface BurnPayload {
  jobName: string
  progress: number
  etaLabel: string
  throughputLabel: string
  state: 'running' | 'paused' | 'complete' | 'failed'
}

/** Discriminated union mapping kind → payload type. */
export interface ActivityPayloadMap {
  call: CallPayload
  audio: AudioPayload
  timer: TimerPayload
  stopwatch: StopwatchPayload
  maps: MapsPayload
  sports: SportsPayload
  flight: FlightPayload
  delivery: DeliveryPayload
  ride: RidePayload
  charging: ChargingPayload
  faceid: FaceIdPayload
  airdrop: AirDropPayload
  applepay: ApplePayPayload
  privacy: PrivacyPayload
  recording: RecordingPayload
  'voice-memo': VoiceMemoPayload
  hotspot: HotspotPayload
  airpods: AirPodsPayload
  focus: FocusPayload
  silent: SilentPayload
  flashlight: FlashlightPayload
  findmy: FindMyPayload
  shareplay: SharePlayPayload
  weather: WeatherPayload
  translate: TranslatePayload
  'wallet-key': WalletKeyPayload
  order: OrderPayload
  'agent-run': AgentRunPayload
  build: BuildPayload
  sync: SyncPayload
  print: PrintPayload
  burn: BurnPayload
}

/** Narrow a payload to its kind's shape. */
export type ActivityPayload<K extends ActivityKind = ActivityKind> = ActivityPayloadMap[K]

/** Generic payload type used by engine code that stays opaque. */
export type AnyActivityPayload = ActivityPayloadMap[keyof ActivityPayloadMap]

/* --------------------------------------------------------- geometry ---- */

/** A measured rectangle in island-local points. */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
  radius: number
}

/** The full geometry snapshot for one island state. */
export interface IslandGeometry {
  /** The pill rectangle for the requested state. */
  pill: Rect
  /** Detached bubbles (minimal / split), positioned relative to pill. */
  bubbles: readonly Rect[]
  /** Device the geometry was computed for. */
  device: IslandDeviceClass
  /** Scale applied to Apple point dimensions. */
  scale: number
}

/** Apple's per-device island spec constants (points). */
export interface DeviceSpec {
  /** Logical screen width (393 / 440 / 402). */
  screenWidth: number
  /** Idle pill width. */
  idleWidth: number
  /** Idle pill height. */
  idleHeight: number
  /** Idle corner radius. */
  idleRadius: number
  /** Camera hole diameter inside the pill (the right dot). */
  cameraDotDiameter: number
  /** Compact width (icon + label pair). */
  compactWidth: number
  /** Expanded width. */
  expandedWidth: number
  /** Expanded height (compact 132 on standard, 160-192 tall variants). */
  expandedHeight: number
  /** Expanded corner radius. */
  expandedRadius: number
  /** How many detached bubbles the device supports. */
  bubbleSlots: number
}

/* ---------------------------------------------------------- gestures --- */

/** The gesture contract the shell emits. */
export interface IslandGestureHandlers {
  /** Short press — open the app / activate. */
  onActivate?: () => void
  /** Long press (>450ms) — expand. */
  onLongPress?: () => void
  /** Swipe threshold crossed left. */
  onSwipeLeft?: () => void
  /** Swipe threshold crossed right. */
  onSwipeRight?: () => void
  /** Swipe up collapsed the expanded card. */
  onSwipeUp?: () => void
  /** Drag progress 0..1 while rubber-banding toward expanded. */
  onDragProgress?: (progress: number) => void
}

/** Gesture recognizer state exposed for tests and analytics. */
export type GesturePhase =
  | 'idle'
  | 'pressing'
  | 'long-pressing'
  | 'dragging'
  | 'swiping'
  | 'released'

/* ------------------------------------------------------------- misc ---- */

/** Haptic pulse vocabulary (rendered as a visual pulse ring). */
export type IslandHaptic =
  | 'light'
  | 'medium'
  | 'heavy'
  | 'rigid'
  | 'soft'
  | 'success'
  | 'warning'
  | 'failure'

/** The engine's public clock dependency — injectable for tests. */
export interface IslandClock {
  now(): number
}

/** System-wide island settings. */
export interface IslandSettings {
  /** Allow activities to auto-expand on arrival (default false). */
  autoExpand: boolean
  /** Haptic feedback visual pulses (default true). */
  haptics: boolean
  /** Sound effects (default false — silent like a real island). */
  sounds: boolean
  /** Keep the clock visible beside the pill on Home screen (default true). */
  sideClock: boolean
  /** Maximum simultaneous detached bubbles. */
  maxBubbles: 1 | 2
}
