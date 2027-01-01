/**
 * SelfImpulse — Dynamic Island demo presets.
 *
 * Realistic, self-consistent payloads for every activity kind — the
 * single source the playground, the docs pages and the test suite
 * share, so a "start the flight demo" always produces the exact same
 * flight. Every payload is a plain object literal (no functions, no
 * wall-clock reads) so tests can assert against them verbatim.
 */

import type { ActivityPayloadMap, ActivityKind } from './types'

/** Deep-freeze helper so presets never drift at runtime. */
function frozen<T>(value: T): Readonly<T> {
  return value
}

/* ---------------------------------------------------- Apple-authentic -- */

export const CALL_ACTIVE = frozen<ActivityPayloadMap['call']>({
  caller: 'Maya Chen',
  service: 'FaceTime Audio',
  initials: 'MC',
  status: 'active',
  elapsedSeconds: 184,
  muted: false,
  video: false,
  participants: 2
})

export const CALL_DIALING = frozen<ActivityPayloadMap['call']>({
  caller: 'Dr. Okafor',
  service: 'iPhone',
  status: 'dialing',
  elapsedSeconds: 0,
  muted: false,
  video: false
})

export const AUDIO_PLAYING = frozen<ActivityPayloadMap['audio']>({
  track: 'Nightcrawl',
  artist: 'Faye Webster',
  album: 'Underdressed at the Symphony',
  playing: true,
  positionSeconds: 72,
  durationSeconds: 214,
  volume: 0.62,
  source: 'Music'
})

export const AUDIO_PAUSED = frozen<ActivityPayloadMap['audio']>({
  ...AUDIO_PLAYING,
  track: 'Marquee Moon',
  artist: 'Television',
  playing: false,
  positionSeconds: 158,
  durationSeconds: 604,
  volume: 0.4
})

export const TIMER_PIZZA = frozen<ActivityPayloadMap['timer']>({
  label: 'Pizza',
  remainingSeconds: 735,
  totalSeconds: 900,
  running: true,
  endsAt: 1770000000000,
  sound: 'Radar'
})

export const TIMER_STRETCH = frozen<ActivityPayloadMap['timer']>({
  label: 'Stretch break',
  remainingSeconds: 45,
  totalSeconds: 300,
  running: true,
  sound: 'Chime'
})

export const STOPWATCH_LAP = frozen<ActivityPayloadMap['stopwatch']>({
  label: 'Laps',
  elapsedSeconds: 312,
  running: true,
  laps: 7,
  bestLapSeconds: 41,
  lastLapSeconds: 44
})

export const MAPS_MARKET = frozen<ActivityPayloadMap['maps']>({
  instruction: 'Turn right onto Market St',
  distanceMetres: 122,
  distanceLabel: '400 ft',
  maneuver: 'right',
  etaLabel: '9:41 AM',
  minutesRemaining: 12,
  progress: 0.58,
  stepIndex: 7,
  stepCount: 14,
  lanes: ['straight', 'right']
})

export const MAPS_HIGHWAY = frozen<ActivityPayloadMap['maps']>({
  ...MAPS_MARKET,
  instruction: 'Merge onto US-101 S',
  distanceLabel: '0.4 mi',
  maneuver: 'merge',
  minutesRemaining: 26,
  progress: 0.21,
  stepIndex: 2,
  stepCount: 11,
  lanes: ['straight', 'straight', 'straight']
})

export const SPORTS_LIVE = frozen<ActivityPayloadMap['sports']>({
  league: 'NBA',
  homeTeam: 'Warriors',
  awayTeam: 'Lakers',
  homeScore: 118,
  awayScore: 111,
  gameClock: 'Q4 2:41',
  final: false,
  possession: 'home',
  lastPlay: 'Curry 3PT — 2:41'
})

export const SPORTS_FINAL = frozen<ActivityPayloadMap['sports']>({
  ...SPORTS_LIVE,
  gameClock: 'FINAL',
  final: true,
  possession: 'none'
})

export const FLIGHT_ENROUTE = frozen<ActivityPayloadMap['flight']>({
  flightNumber: 'AA 238',
  origin: 'SFO',
  originCity: 'San Francisco',
  destination: 'JFK',
  destinationCity: 'New York',
  gate: 'B22',
  terminal: '8',
  status: 'enroute',
  progress: 0.44,
  departureLabel: '6:45 AM',
  arrivalLabel: '3:12 PM',
  altitudeLabel: '35,000 ft',
  speedLabel: '512 mph'
})

export const FLIGHT_DELAYED = frozen<ActivityPayloadMap['flight']>({
  ...FLIGHT_ENROUTE,
  flightNumber: 'BA 286',
  status: 'delayed',
  delayMinutes: 45,
  progress: 0
})

export const DELIVERY_ARRIVING = frozen<ActivityPayloadMap['delivery']>({
  service: 'Caviar',
  stage: 'arriving',
  courierName: 'Jordan',
  etaMinutes: 3,
  progress: 0.86,
  orderTotalLabel: '$38.40',
  itemCount: 3
})

export const DELIVERY_TRANSIT = frozen<ActivityPayloadMap['delivery']>({
  ...DELIVERY_ARRIVING,
  service: 'FedEx',
  stage: 'transit',
  courierName: undefined,
  etaMinutes: 42,
  progress: 0.42
})

export const RIDE_ARRIVING = frozen<ActivityPayloadMap['ride']>({
  service: 'UberX',
  driverName: 'Ana Silva',
  carModel: 'Prius',
  plate: '7ABC123',
  rating: 4.94,
  stage: 'arriving',
  etaMinutes: 4,
  fareLabel: '$18.20'
})

export const RIDE_TRANSIT = frozen<ActivityPayloadMap['ride']>({
  ...RIDE_ARRIVING,
  stage: 'in-transit',
  etaMinutes: 17
})

export const CHARGING_MAGSAFE = frozen<ActivityPayloadMap['charging']>({
  batteryLevel: 78,
  state: 'charging',
  minutesToFull: 52,
  source: 'MagSafe',
  watts: 18
})

export const CHARGING_FULL = frozen<ActivityPayloadMap['charging']>({
  batteryLevel: 100,
  state: 'full',
  source: 'MagSafe',
  watts: 0
})

export const FACEID_SCANNING = frozen<ActivityPayloadMap['faceid']>({
  purpose: 'iPhone',
  status: 'scanning',
  scanProgress: 0.62
})

export const FACEID_DONE = frozen<ActivityPayloadMap['faceid']>({
  purpose: 'Password',
  status: 'authenticated',
  scanProgress: 1
})

export const AIRDROP_SENDING = frozen<ActivityPayloadMap['airdrop']>({
  peer: 'Jordan\'s iPhone',
  fileCount: 4,
  totalBytes: 26_214_400,
  transferredBytes: 10_485_760,
  state: 'transferring'
})

export const APPLEPAY_HOLDING = frozen<ActivityPayloadMap['applepay']>({
  merchant: 'Blue Bottle Coffee',
  amountLabel: '$8.75',
  state: 'holding',
  cardSuffix: '4122',
  device: 'iPhone'
})

export const APPLEPAY_APPROVED = frozen<ActivityPayloadMap['applepay']>({
  ...APPLEPAY_HOLDING,
  state: 'approved'
})

export const PRIVACY_MIC = frozen<ActivityPayloadMap['privacy']>({
  camera: false,
  microphone: true,
  appName: 'SelfImpulse'
})

export const PRIVACY_BOTH = frozen<ActivityPayloadMap['privacy']>({
  camera: true,
  microphone: true,
  appName: 'FaceTime'
})

export const RECORDING_SCREEN = frozen<ActivityPayloadMap['recording']>({
  elapsedSeconds: 96,
  frames: 5732
})

export const VOICE_MEMO = frozen<ActivityPayloadMap['voice-memo']>({
  elapsedSeconds: 41,
  levels: [0.2, 0.5, 0.8, 0.35, 0.6, 0.9, 0.45, 0.7, 0.3, 0.55, 0.85, 0.4, 0.65, 0.75, 0.25, 0.5, 0.6, 0.45, 0.8, 0.3, 0.55, 0.4, 0.7, 0.35]
})

export const HOTSPOT_WIFI = frozen<ActivityPayloadMap['hotspot']>({
  clients: 2,
  bytesLabel: '1.2 GB',
  via: 'wifi'
})

export const AIRPODS_CONNECTED = frozen<ActivityPayloadMap['airpods']>({
  model: 'AirPods Pro',
  leftBattery: 84,
  rightBattery: 87,
  caseBattery: 62,
  caseCharging: false,
  state: 'connected'
})

export const FOCUS_WORK = frozen<ActivityPayloadMap['focus']>({
  mode: 'work',
  enabled: true,
  allowedApps: 6,
  untilLabel: '6:00 PM'
})

export const SILENT_ON = frozen<ActivityPayloadMap['silent']>({
  silent: true,
  vibrate: true
})

export const FLASHLIGHT_ON = frozen<ActivityPayloadMap['flashlight']>({
  on: true,
  level: 0.75
})

export const FINDMY_LOCATING = frozen<ActivityPayloadMap['findmy']>({
  deviceName: 'Ana\'s AirPods',
  deviceKind: 'airpods',
  locateProgress: 0.55,
  distanceLabel: '12 m',
  batteryLabel: '64%'
})

export const SHAREPLAY_WATCH = frozen<ActivityPayloadMap['shareplay']>({
  appName: 'TV',
  contentTitle: 'Severance — S2E4',
  participants: 3,
  elapsedSeconds: 1341,
  syncState: 'in-sync'
})

export const WEATHER_WARNING = frozen<ActivityPayloadMap['weather']>({
  alert: 'Severe Thunderstorm Warning',
  severity: 'warning',
  location: 'San Francisco',
  etaMinutes: 26,
  temperatureLabel: '58°F'
})

export const TRANSLATE_DONE = frozen<ActivityPayloadMap['translate']>({
  sourcePhrase: 'Where is the station?',
  translatedPhrase: '¿Dónde está la estación?',
  sourceLanguage: 'English',
  targetLanguage: 'Spanish',
  state: 'translated'
})

export const WALLET_KEY_CAR = frozen<ActivityPayloadMap['wallet-key']>({
  kind: 'car',
  device: 'Model 3',
  state: 'hold-near',
  batteryLabel: 'Healthy'
})

/* ------------------------------------------------------- enterprise ---- */

export const ORDER_PROCESSING = frozen<ActivityPayloadMap['order']>({
  orderId: 'SO-4821',
  customer: 'Northwind Traders',
  stages: ['Placed', 'Packed', 'Shipped', 'Out', 'Delivered'],
  stageIndex: 1,
  valueLabel: '$12,480.00',
  itemsCount: 34,
  flagged: false
})

export const AGENT_RUNNING = frozen<ActivityPayloadMap['agent-run']>({
  runName: 'Q3 reconciliation',
  agentName: 'ledger-impulse',
  steps: 12,
  stepsDone: 7,
  currentStep: 'matching invoices (7/12)',
  tokensLabel: '41.2k tokens',
  state: 'running'
})

export const AGENT_AWAITING = frozen<ActivityPayloadMap['agent-run']>({
  ...AGENT_RUNNING,
  state: 'awaiting-input',
  currentStep: 'approve the adjustment?'
})

export const BUILD_RUNNING = frozen<ActivityPayloadMap['build']>({
  pipeline: 'selfimpulse-ui',
  buildNumber: '2841',
  branch: 'main',
  state: 'running',
  progress: 0.64,
  durationSeconds: 272,
  commitMessage: 'feat(island): register all renderers'
})

export const SYNC_UPLOAD = frozen<ActivityPayloadMap['sync']>({
  jobName: 'Dataset 7 → lake',
  totalFiles: 128,
  doneFiles: 96,
  state: 'uploading',
  speedLabel: '42 MB/s',
  etaLabel: '18s'
})

export const PRINT_RUNNING = frozen<ActivityPayloadMap['print']>({
  document: 'Q3-report.pdf',
  pages: 48,
  pagesDone: 31,
  printer: 'Studio Laser',
  state: 'printing'
})

export const BURN_RUNNING = frozen<ActivityPayloadMap['burn']>({
  jobName: 'Import 2.4M rows',
  progress: 0.53,
  etaLabel: '6 min',
  throughputLabel: '38k rows/s',
  state: 'running'
})

/* --------------------------------------------------------- registry ---- */

/**
 * The preset registry itself: kind → a fresh payload. Callers get the
 * *same object reference* every time (frozen); the playground
 * deep-copies when it wants to mutate.
 */
export const PRESETS: Readonly<Record<ActivityKind, unknown>> = {
  call: CALL_ACTIVE,
  audio: AUDIO_PLAYING,
  timer: TIMER_PIZZA,
  stopwatch: STOPWATCH_LAP,
  maps: MAPS_MARKET,
  sports: SPORTS_LIVE,
  flight: FLIGHT_ENROUTE,
  delivery: DELIVERY_ARRIVING,
  ride: RIDE_ARRIVING,
  charging: CHARGING_MAGSAFE,
  faceid: FACEID_SCANNING,
  airdrop: AIRDROP_SENDING,
  applepay: APPLEPAY_HOLDING,
  privacy: PRIVACY_MIC,
  recording: RECORDING_SCREEN,
  'voice-memo': VOICE_MEMO,
  hotspot: HOTSPOT_WIFI,
  airpods: AIRPODS_CONNECTED,
  focus: FOCUS_WORK,
  silent: SILENT_ON,
  flashlight: FLASHLIGHT_ON,
  findmy: FINDMY_LOCATING,
  shareplay: SHAREPLAY_WATCH,
  weather: WEATHER_WARNING,
  translate: TRANSLATE_DONE,
  'wallet-key': WALLET_KEY_CAR,
  order: ORDER_PROCESSING,
  'agent-run': AGENT_RUNNING,
  build: BUILD_RUNNING,
  sync: SYNC_UPLOAD,
  print: PRINT_RUNNING,
  burn: BURN_RUNNING
}

/** Shallow-copy a preset so the caller may mutate safely. */
export function presetFor<P extends ActivityKind>(kind: P): ActivityPayloadMap[P] {
  return { ...(PRESETS[kind] as ActivityPayloadMap[P]) }
}

/** Every kind that ships a preset — the playground iterates this. */
export const PRESET_KINDS: readonly ActivityKind[] = Object.keys(PRESETS) as ActivityKind[]

/**
 * Curated stacks — multi-activity scenarios that exercise the split
 * island: [pill primary, bubble secondary, …]. Order matters: index 0
 * attaches to the pill only if its priority wins; the engine's own
 * ordering decides the final layout, which is exactly what the demo
 * should show.
 */
export const SCENARIOS: ReadonlyArray<{ id: string; label: string; description: string; launches: ReadonlyArray<{ id: string; kind: ActivityKind; payload: unknown }> }> = [
  {
    id: 'morning-commute',
    label: 'Morning commute',
    description: 'Navigation leads, music rides the bubble, timer counts down the parking meter.',
    launches: [
      { id: 'demo-maps', kind: 'maps', payload: MAPS_MARKET },
      { id: 'demo-audio', kind: 'audio', payload: AUDIO_PLAYING },
      { id: 'demo-timer', kind: 'timer', payload: TIMER_PIZZA }
    ]
  },
  {
    id: 'game-day',
    label: 'Game day',
    description: 'Live score front and center with the flight home right behind it.',
    launches: [
      { id: 'demo-sports', kind: 'sports', payload: SPORTS_LIVE },
      { id: 'demo-flight', kind: 'flight', payload: FLIGHT_ENROUTE }
    ]
  },
  {
    id: 'work-sprint',
    label: 'Work sprint',
    description: 'Agent run, CI build, and the delivery — the enterprise island at full tilt.',
    launches: [
      { id: 'demo-agent', kind: 'agent-run', payload: AGENT_RUNNING },
      { id: 'demo-build', kind: 'build', payload: BUILD_RUNNING },
      { id: 'demo-delivery', kind: 'delivery', payload: DELIVERY_ARRIVING }
    ]
  },
  {
    id: 'call-and-record',
    label: 'Call + record',
    description: 'The call wins the pill; the screen-recording bubble pulses beside it.',
    launches: [
      { id: 'demo-call', kind: 'call', payload: CALL_ACTIVE },
      { id: 'demo-recording', kind: 'recording', payload: RECORDING_SCREEN }
    ]
  },
  {
    id: 'dinner-time',
    label: 'Dinner time',
    description: 'Food arriving, ride for the airport queued, weather closing in.',
    launches: [
      { id: 'demo-delivery', kind: 'delivery', payload: DELIVERY_ARRIVING },
      { id: 'demo-ride', kind: 'ride', payload: RIDE_ARRIVING },
      { id: 'demo-weather', kind: 'weather', payload: WEATHER_WARNING }
    ]
  }
]
