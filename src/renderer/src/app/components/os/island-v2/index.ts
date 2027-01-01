/**
 * SelfImpulse — the Dynamic Island barrel.
 *
 * One import surface for the island system. Three layers:
 *
 *   - engine layer (pure TS, no React): types, geometry, engine,
 *     store, gestures, morph — importable from SSR / node contexts.
 *   - component layer: the shell (<Island />), the device demo
 *     (<IslandDevice />), the playground, and the shared parts.
 *   - app layer: provider + hooks + presets — everything a consuming
 *     app needs to start activities of its own.
 */

/* ------------------------------------------------------------ engine -- */

export type {
  ActivityDescriptor,
  ActivityEndDisposition,
  ActivityEndRequest,
  ActivityEvent,
  ActivityFrame,
  ActivityKind,
  ActivityPayload,
  ActivityPayloadMap,
  ActivityPhase,
  ActivityRecord,
  ActivityPriority,
  AnyActivityPayload,
  CallPayload,
  AudioPayload,
  TimerPayload,
  StopwatchPayload,
  MapsPayload,
  SportsPayload,
  FlightPayload,
  DeliveryPayload,
  RidePayload,
  ChargingPayload,
  FaceIdPayload,
  AirDropPayload,
  ApplePayPayload,
  PrivacyPayload,
  RecordingPayload,
  VoiceMemoPayload,
  HotspotPayload,
  AirPodsPayload,
  FocusPayload,
  SilentPayload,
  FlashlightPayload,
  FindMyPayload,
  SharePlayPayload,
  WeatherPayload,
  TranslatePayload,
  WalletKeyPayload,
  OrderPayload,
  AgentRunPayload,
  BuildPayload,
  SyncPayload,
  PrintPayload,
  BurnPayload,
  DeviceSpec,
  IslandAmbient,
  IslandChrome,
  IslandDeviceClass,
  IslandGeometry,
  IslandHaptic,
  IslandSettings,
  IslandSlot,
  IslandState,
  Rect
} from './types'
export type {
  RendererActions,
  RendererSlotProps,
  TypedRenderer,
  TypedSlotProps,
  UntypedRenderer
} from './activities/registry'
export {
  DEFAULT_PRIORITY,
  ActivityEngine,
  MAX_ACTIVITY_LIFETIME_MS,
  ENDED_RETENTION_MS,
  PRIORITY_WEIGHT,
  AMBIENT_KINDS,
  compareRecords,
  defaultPriorityFor,
  describePhase,
  describeSlot,
  systemClock
} from './engine'
export {
  BUBBLE_GAP,
  DEFAULT_DEVICE,
  DEVICE_SPECS,
  EXPANDED_BODY_MAX,
  EXPANDED_BODY_MIN,
  EXPANDED_CONTROLS_ROW,
  cameraDot,
  centerX,
  clamp,
  compactInsets,
  compactPill,
  detachedBubble,
  expandedPill,
  footprintWidth,
  hitTest,
  idlePill,
  idleSilhouette,
  islandGeometry,
  lerp,
  lerpClamped,
  lerpRect,
  maximalPill,
  rectsEqual,
  renderScale,
  restingStateFor,
  scaleRect,
  sensorPositionsInState,
  sideFurniture,
  splitLayout
} from './geometry'
export {
  DRAG_RANGE,
  LONG_PRESS_MS,
  RUBBER_BAND_MAX,
  SWIPE_UP_THRESHOLD,
  SWIPE_VELOCITY,
  SWIPE_X_THRESHOLD,
  TAP_MAX_MS,
  TAP_SLOP,
  classifyGesture,
  commitsSwipe,
  createIslandGestures,
  dragProgress,
  rubberBand,
  rubberBandInvert,
  velocityBetween
} from './gestures'
export type { GesturePoint, IslandGestureRecognizer } from './gestures'
export {
  DEFAULT_ISLAND_SETTINGS,
  createIslandStore,
  needsMinimal,
  useIslandStore
} from './store'
export type { IslandStore } from './store'
export {
  ISLAND_COLORS,
  ISLAND_FONT_STACK,
  ISLAND_REDUCED,
  ISLAND_SPRINGS,
  ISLAND_TYPE,
  ambientFactor,
  bubbleArcOffset,
  bubbleArriveScale,
  contentSwapOpacity,
  faceIdPulse,
  islandSpring,
  morphRect,
  shimmerProgress,
  springForTransition,
  trackFill,
  traversalEase,
  waveformHeights
} from './morph'

/* -------------------------------------------------------- components -- */

export { Island, IslandAnnouncer } from './Island'
export type { IslandProps } from './Island'
export { IslandStatusBar, formatStatusBarClock } from './IslandStatusBar'
export type { IslandStatusBarProps } from './IslandStatusBar'
export { IslandDevice, WALLPAPERS } from './IslandDevice'
export type { IslandDeviceProps, IslandWallpaper } from './IslandDevice'
export { IslandLockScreen } from './IslandLockScreen'
export type { IslandLockScreenProps } from './IslandLockScreen'
export { IslandDocs } from './IslandDocs'
export type { IslandDocsProps } from './IslandDocs'
export { IslandMini } from './IslandMini'
export type { IslandMiniProps } from './IslandMini'
export { IslandTimeline } from './IslandTimeline'
export type { IslandTimelineProps } from './IslandTimeline'
export {
  ISLAND_SHORTCUTS,
  SHORTCUT_KEYS,
  IslandCheatSheet,
  IslandShortcutsHelp,
  useIslandShortcuts
} from './IslandShortcuts'
export type { IslandCheatSheetProps, UseIslandShortcutsOptions } from './IslandShortcuts'
export {
  TELEMETRY_BUFFER,
  IslandTelemetry,
  describeTelemetryEvent,
  useIslandTelemetry
} from './telemetry'
export type { IslandTelemetryEvent } from './telemetry'
export {
  OK,
  PAYLOAD_VALIDATORS,
  explainIslandPayload,
  isValidIslandPayload,
  validateIslandPayload
} from './validators'
export type { ValidationResult } from './validators'
export {
  AUTHENTIC_ACCENTS,
  AUTHENTIC_SURFACE,
  FIXED_CHROME,
  accentsFromTheme,
  brighten,
  deepen,
  hexToRgb,
  readThemeStatus,
  rgbToHex,
  soften,
  surfaceForTheme,
  themedAccent
} from './theme'
export type { IslandAccentMap, IslandThemeSurface } from './theme'
export {
  DEFAULT_RESIDENCE_MS,
  MAX_QUEUE,
  NotificationQueue,
  newestFirst,
  promotesToActivity
} from './notifications'
export type { IslandNotification } from './notifications'
export {
  ISLAND_STORAGE_KEY,
  browserStorage,
  clearPersisted,
  memoryStorage,
  mergeSettings,
  persistFrom,
  readPersistedIsland,
  restoreInto,
  writePersistedIsland
} from './persistence'
export type { IslandStorage, PersistedIslandState } from './persistence'
export { useIslandPersistence } from './use-persistence'
export type { UseIslandPersistenceOptions } from './use-persistence'
export {
  SIMULATORS,
  advancePayload,
  agentRunSimulator,
  airDropSimulator,
  approach,
  audioSimulator,
  buildSimulator,
  burnSimulator,
  callSimulator,
  chargingSimulator,
  deliverySimulator,
  flightSimulator,
  formatDistance,
  getSimulator,
  hotspotSimulator,
  mapsSimulator,
  orderSimulator,
  phaseAt,
  printSimulator,
  recordingSimulator,
  rideSimulator,
  secondsOf,
  seededLevel,
  sharePlaySimulator,
  simClamp,
  sportsSimulator,
  stopwatchSimulator,
  syncSimulator,
  timerSimulator,
  translateSimulator,
  voiceMemoSimulator,
  weatherSimulator
} from './simulators/core'
export type { Simulator } from './simulators/core'
export { useIslandSimulator } from './simulators/hook'
export type { UseIslandSimulatorOptions } from './simulators/hook'

/* -------------------------------------------------------------- app --- */

export { IslandProvider, hasIslandContext, useIsland, useIslandSelector, useIslandSurfaceStore } from './IslandProvider'
export type { IslandProviderProps } from './IslandProvider'
export {
  useIslandActivity,
  useIslandClock,
  useIslandCommands,
  useIslandStack,
  useIslandWallClock
} from './hooks'
export type { UseIslandActivityOptions } from './hooks'
export {
  CALL_ACTIVE,
  CALL_DIALING,
  AUDIO_PAUSED,
  AUDIO_PLAYING,
  APPLEPAY_APPROVED,
  APPLEPAY_HOLDING,
  AIRPODS_CONNECTED,
  AIRDROP_SENDING,
  AGENT_AWAITING,
  AGENT_RUNNING,
  BUILD_RUNNING,
  BURN_RUNNING,
  CHARGING_FULL,
  CHARGING_MAGSAFE,
  DELIVERY_ARRIVING,
  DELIVERY_TRANSIT,
  FACEID_DONE,
  FACEID_SCANNING,
  FINDMY_LOCATING,
  FLASHLIGHT_ON,
  FLIGHT_DELAYED,
  FLIGHT_ENROUTE,
  FOCUS_WORK,
  HOTSPOT_WIFI,
  MAPS_HIGHWAY,
  MAPS_MARKET,
  ORDER_PROCESSING,
  PRESETS,
  PRESET_KINDS,
  PRINT_RUNNING,
  PRIVACY_BOTH,
  PRIVACY_MIC,
  RECORDING_SCREEN,
  RIDE_ARRIVING,
  RIDE_TRANSIT,
  SCENARIOS,
  SHAREPLAY_WATCH,
  SILENT_ON,
  SPORTS_FINAL,
  SPORTS_LIVE,
  STOPWATCH_LAP,
  SYNC_UPLOAD,
  TIMER_PIZZA,
  TIMER_STRETCH,
  TRANSLATE_DONE,
  VOICE_MEMO,
  WALLET_KEY_CAR,
  WEATHER_WARNING,
  presetFor
} from './presets'
export { IslandPlayground } from './IslandPlayground'
export type { IslandPlaygroundProps } from './IslandPlayground'

/* ------------------------------------------------------------ parts --- */

export {
  IslandAvatar,
  IslandBar,
  IslandCompactRow,
  IslandControl,
  IslandDot,
  IslandExpandedCard,
  IslandIcon,
  IslandKeyValue,
  IslandLabel,
  IslandPulse,
  IslandRing,
  IslandRoute,
  IslandSeparator,
  IslandStages,
  IslandWaveform,
  bubbleSpring,
  formatIslandClock,
  formatIslandDuration,
  islandStyle
} from './parts'
export type {
  IslandBarProps,
  IslandCompactRowProps,
  IslandControlProps,
  IslandExpandedCardProps,
  IslandIconProps,
  IslandKeyValueProps,
  IslandLabelProps,
  IslandPulseProps,
  IslandRingProps,
  IslandRouteProps,
  IslandStagesProps,
  IslandWaveformProps
} from './parts'

/* --------------------------------------------------------- registry --- */

export {
  defineRenderer,
  getRenderer,
  isRegistered,
  registeredKinds,
  registerActivityRenderer
} from './activities/registry'
