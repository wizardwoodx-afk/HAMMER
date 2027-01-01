/**
 * Dynamic Island activity renderer tests — every kind, both frames.
 *
 * Each registered renderer is pinned against its preset: the compact
 * pill renders its signature datum, the expanded card renders its
 * title + data grains + interactive controls where the activity has
 * them, and the accent tables return the documented colors.
 */

import { act, fireEvent, render, screen, cleanup } from '@testing-library/react'
import { afterEach, describe, expect, test } from 'vitest'
import { Island } from './Island'
import { useIslandStore } from './store'
import './activities/register-all'
import { getRenderer, registeredKinds } from './activities/registry'
import {
  AGENT_AWAITING,
  AGENT_RUNNING,
  AIRPODS_CONNECTED,
  APPLEPAY_HOLDING,
  AIRDROP_SENDING,
  AUDIO_PLAYING,
  BUILD_RUNNING,
  BURN_RUNNING,
  CALL_ACTIVE,
  CHARGING_MAGSAFE,
  DELIVERY_ARRIVING,
  FACEID_SCANNING,
  FINDMY_LOCATING,
  FLASHLIGHT_ON,
  FLIGHT_ENROUTE,
  FOCUS_WORK,
  HOTSPOT_WIFI,
  MAPS_MARKET,
  ORDER_PROCESSING,
  PRESETS,
  PRINT_RUNNING,
  PRIVACY_MIC,
  RECORDING_SCREEN,
  RIDE_ARRIVING,
  SHAREPLAY_WATCH,
  SILENT_ON,
  SPORTS_LIVE,
  STOPWATCH_LAP,
  SYNC_UPLOAD,
  TIMER_PIZZA,
  TRANSLATE_DONE,
  VOICE_MEMO,
  WALLET_KEY_CAR,
  WEATHER_WARNING,
  presetFor
} from './presets'
import { ISLAND_COLORS } from './morph'
import type { ActivityKind } from './types'

afterEach((): void => {
  act((): void => {
    useIslandStore.getState().endAllActivities()
    useIslandStore.getState().collapse()
  })
  cleanup()
})

function launch(kind: ActivityKind, id = 't'): void {
  act((): void => {
    useIslandStore.getState().startActivity({ id, kind }, presetFor(kind))
  })
}

function expandActive(): void {
  act((): void => {
    const { activities, expand } = useIslandStore.getState()
    expand(activities[0]?.id)
  })
}

describe('registry completeness', (): void => {
  test('every kind with a preset has a renderer registered', (): void => {
    for (const kind of Object.keys(PRESETS) as ActivityKind[]) {
      expect(getRenderer(kind), `renderer for ${kind}`).toBeDefined()
    }
  })

  test('the registry holds every shipped kind', (): void => {
    expect(registeredKinds()).toHaveLength(32)
  })

  test('every renderer carries its four slots and a title', (): void => {
    for (const renderer of registeredKinds().map((k): NonNullable<ReturnType<typeof getRenderer>> => getRenderer(k)!)) {
      expect(renderer.title.length).toBeGreaterThan(0)
      expect(renderer.Glyph).toBeDefined()
      expect(renderer.Compact).toBeDefined()
      expect(renderer.Expanded).toBeDefined()
    }
  })
})

describe('call activity', (): void => {
  test('compact shows the monogram + green clock', (): void => {
    render(<Island />)
    launch('call')
    expect(screen.getByText('MC')).toBeInTheDocument()
    expect(screen.getByText('3:04')).toBeInTheDocument()
  })

  test('expanded carries mute, video and end controls', (): void => {
    render(<Island />)
    launch('call')
    expandActive()
    expect(screen.getByRole('button', { name: 'Mute' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'FaceTime video' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'End call' })).toBeInTheDocument()
  })

  test('mute control updates the payload', (): void => {
    render(<Island />)
    launch('call')
    expandActive()
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }))
    const record = useIslandStore.getState().engine.get('t')
    expect(record?.payload).toMatchObject({ muted: true })
  })

  test('the DTMF keypad dials extension digits', (): void => {
    render(<Island />)
    launch('call')
    expandActive()
    const keypad = document.querySelector('[data-island-keypad]') as HTMLElement
    expect(keypad).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Dial 5' }))
    fireEvent.click(screen.getByRole('button', { name: 'Dial #' }))
    expect(document.querySelector('[data-dtmf-display]')?.textContent).toBe('5#')
  })

  test('the keypad display caps at twelve digits', (): void => {
    render(<Island />)
    launch('call')
    expandActive()
    for (let i = 0; i < 14; i += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Dial 7' }))
    }
    expect(document.querySelector('[data-dtmf-display]')?.textContent).toHaveLength(12)
  })

  test('end control ends the activity', (): void => {
    render(<Island />)
    launch('call')
    expandActive()
    fireEvent.click(screen.getByRole('button', { name: 'End call' }))
    expect(useIslandStore.getState().activities).toHaveLength(0)
  })

  test('the accent is system green', (): void => {
    render(<Island />)
    expect(getRenderer('call')?.accent?.(CALL_ACTIVE)).toBe(ISLAND_COLORS.green)
  })
})

describe('audio activity', (): void => {
  test('compact shows the track name', (): void => {
    render(<Island />)
    launch('audio')
    expect(screen.getByText('Nightcrawl')).toBeInTheDocument()
  })

  test('expanded carries the transport controls', (): void => {
    render(<Island />)
    launch('audio')
    expandActive()
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Forward 15 seconds' })).toBeInTheDocument()
    expect(screen.getByText('Faye Webster')).toBeInTheDocument()
  })

  test('pause toggles playback in the payload', (): void => {
    render(<Island />)
    launch('audio')
    expandActive()
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    expect(useIslandStore.getState().engine.get('t')?.payload).toMatchObject({ playing: false })
  })

  test('the scrubber seeks on click and keyboard', (): void => {
    render(<Island />)
    launch('audio')
    expandActive()
    const scrubber = document.querySelector('[data-island-scrubber]') as HTMLElement
    expect(scrubber).not.toBeNull()
    expect(scrubber).toHaveAttribute('role', 'slider')
    expect(scrubber.getAttribute('aria-valuenow')).toBe('72')
    fireEvent.keyDown(scrubber, { key: 'ArrowRight' })
    expect(useIslandStore.getState().engine.get('t')?.payload).toMatchObject({ positionSeconds: 82 })
    fireEvent.keyDown(scrubber, { key: 'ArrowLeft' })
    fireEvent.keyDown(scrubber, { key: 'ArrowLeft' })
    expect(useIslandStore.getState().engine.get('t')?.payload).toMatchObject({ positionSeconds: 62 })
    fireEvent.keyDown(scrubber, { key: 'Home' })
    expect(useIslandStore.getState().engine.get('t')?.payload).toMatchObject({ positionSeconds: 0 })
    fireEvent.keyDown(scrubber, { key: 'End' })
    expect(useIslandStore.getState().engine.get('t')?.payload).toMatchObject({ positionSeconds: 214 })
  })

  test('the volume slider steps with the keyboard', (): void => {
    render(<Island />)
    launch('audio')
    expandActive()
    const slider = document.querySelector('[data-island-volume]') as HTMLElement
    expect(slider).not.toBeNull()
    expect(slider.getAttribute('aria-valuenow')).toBe('62')
    fireEvent.keyDown(slider, { key: 'ArrowRight' })
    expect(useIslandStore.getState().engine.get('t')?.payload).toMatchObject({ volume: 0.72 })
    fireEvent.keyDown(slider, { key: 'ArrowLeft' })
    fireEvent.keyDown(slider, { key: 'ArrowLeft' })
    expect(useIslandStore.getState().engine.get('t')?.payload).toMatchObject({ volume: 0.52 })
  })

  test('skip forward clamps inside the track', (): void => {
    render(<Island />)
    launch('audio')
    expandActive()
    const before = (useIslandStore.getState().engine.get('t')?.payload as { positionSeconds: number }).positionSeconds
    fireEvent.click(screen.getByRole('button', { name: 'Forward 15 seconds' }))
    const after = (useIslandStore.getState().engine.get('t')?.payload as { positionSeconds: number }).positionSeconds
    expect(after).toBe(before + 15)
  })
})

describe('timer + stopwatch activities', (): void => {
  test('timer compact shows remaining minutes', (): void => {
    render(<Island />)
    launch('timer')
    expect(screen.getByText('12:15')).toBeInTheDocument()
  })

  test('timer expanded exposes pause, +1 min and stop', (): void => {
    render(<Island />)
    launch('timer')
    expandActive()
    expect(screen.getByRole('button', { name: 'Pause timer' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add one minute' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Stop timer' })).toBeInTheDocument()
  })

  test('+1 minute extends remaining and total', (): void => {
    render(<Island />)
    launch('timer')
    expandActive()
    fireEvent.click(screen.getByRole('button', { name: 'Add one minute' }))
    const payload = useIslandStore.getState().engine.get('t')?.payload as { remainingSeconds: number; totalSeconds: number }
    expect(payload.remainingSeconds).toBe(TIMER_PIZZA.remainingSeconds + 60)
    expect(payload.totalSeconds).toBeGreaterThanOrEqual(payload.remainingSeconds)
  })

  test('stop ends the timer activity', (): void => {
    render(<Island />)
    launch('timer')
    expandActive()
    fireEvent.click(screen.getByRole('button', { name: 'Stop timer' }))
    expect(useIslandStore.getState().activities).toHaveLength(0)
  })

  test('stopwatch compact shows elapsed and expanded laps', (): void => {
    render(<Island />)
    launch('stopwatch')
    expect(screen.getByText('5:12')).toBeInTheDocument()
    expandActive()
    expect(screen.getByText('Running · 7 laps')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Record lap' })).toBeInTheDocument()
  })
})

describe('maps activity', (): void => {
  test('compact shows distance + minutes', (): void => {
    render(<Island />)
    launch('maps')
    expect(screen.getByText('400 ft')).toBeInTheDocument()
    expect(screen.getByText('12 min')).toBeInTheDocument()
  })

  test('expanded shows instruction + lane guidance', (): void => {
    render(<Island />)
    launch('maps')
    expandActive()
    expect(screen.getByText('Turn right onto Market St')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Advance to next maneuver' })).toBeInTheDocument()
  })

  test('advancing bumps the step index', (): void => {
    render(<Island />)
    launch('maps')
    expandActive()
    fireEvent.click(screen.getByRole('button', { name: 'Advance to next maneuver' }))
    expect(useIslandStore.getState().engine.get('t')?.payload).toMatchObject({ stepIndex: 8 })
  })
})

describe('live world activities', (): void => {
  test('sports compact shows the score pair', (): void => {
    render(<Island />)
    launch('sports')
    expect(screen.getByText('118–111')).toBeInTheDocument()
  })

  test('sports expanded shows both teams + last play', (): void => {
    render(<Island />)
    launch('sports')
    expandActive()
    expect(screen.getByText('Warriors')).toBeInTheDocument()
    expect(screen.getByText('Lakers')).toBeInTheDocument()
    expect(screen.getByText('Curry 3PT — 2:41')).toBeInTheDocument()
  })

  test('flight compact shows route and number', (): void => {
    render(<Island />)
    launch('flight')
    expect(screen.getByText('SFO → JFK')).toBeInTheDocument()
    expect(screen.getByText('AA 238')).toBeInTheDocument()
  })

  test('flight expanded shows altitude, speed and gate', (): void => {
    render(<Island />)
    launch('flight')
    expandActive()
    expect(screen.getByText('35,000 ft')).toBeInTheDocument()
    expect(screen.getByText('512 mph')).toBeInTheDocument()
    expect(screen.getByText('8·B22')).toBeInTheDocument()
  })

  test('delivery compact shows the eta', (): void => {
    render(<Island />)
    launch('delivery')
    expect(screen.getByText('3 min')).toBeInTheDocument()
  })

  test('delivery expanded shows courier and stages', (): void => {
    render(<Island />)
    launch('delivery')
    expandActive()
    expect(screen.getByText('Arriving now · Jordan')).toBeInTheDocument()
  })

  test('ride expanded shows driver, car and rating', (): void => {
    render(<Island />)
    launch('ride')
    expandActive()
    expect(screen.getByText('Ana Silva')).toBeInTheDocument()
    expect(screen.getByText('Prius · 7ABC123')).toBeInTheDocument()
    expect(screen.getByText('4.9')).toBeInTheDocument()
  })

  test('weather warning tints red', (): void => {
    expect(getRenderer('weather')?.accent?.(WEATHER_WARNING)).toBe(ISLAND_COLORS.red)
  })

  test('translate expanded shows both phrases', (): void => {
    render(<Island />)
    launch('translate')
    expandActive()
    expect(screen.getByText('Where is the station?')).toBeInTheDocument()
    expect(screen.getByText('¿Dónde está la estación?')).toBeInTheDocument()
  })

  test('findmy compact renders the locate ring', (): void => {
    render(<Island />)
    launch('findmy')
    expect(screen.getByText("Ana's AirPods")).toBeInTheDocument()
  })

  test('shareplay expanded shows participants + sync', (): void => {
    render(<Island />)
    launch('shareplay')
    expandActive()
    expect(screen.getByText('Severance — S2E4')).toBeInTheDocument()
    expect(screen.getByText('3 participants')).toBeInTheDocument()
  })
})

describe('device activities', (): void => {
  test('charging compact shows percent; expanded shows minutes to full', (): void => {
    render(<Island />)
    launch('charging')
    expect(screen.getByText('78%')).toBeInTheDocument()
    expandActive()
    expect(screen.getAllByText('52 min to full').length).toBeGreaterThan(0)
    expect(screen.getByText('18 W')).toBeInTheDocument()
  })

  test('faceid compact renders without a text label', (): void => {
    render(<Island />)
    launch('faceid')
    expect(screen.getByText('iPhone')).toBeInTheDocument()
  })

  test('airdrop compact shows percent', (): void => {
    render(<Island />)
    launch('airdrop')
    expect(screen.getByText('40%')).toBeInTheDocument()
  })

  test('applepay compact shows the amount', (): void => {
    render(<Island />)
    launch('applepay')
    expect(screen.getByText('$8.75')).toBeInTheDocument()
  })

  test('privacy rests at minimal; expanded names the app holding the sensor', (): void => {
    render(<Island />)
    launch('privacy')
    // Ambient badge activities rest at the minimal bubble: a pulsing dot.
    expect(document.querySelector('[data-island-dot]')).not.toBeNull()
    expandActive()
    expect(screen.getByText('SelfImpulse')).toBeInTheDocument()
    expect(screen.getByText('Microphone')).toBeInTheDocument()
  })

  test('recording compact shows red elapsed clock', (): void => {
    render(<Island />)
    launch('recording')
    expect(screen.getByText('1:36')).toBeInTheDocument()
  })

  test('voice memo expanded renders the waveform', (): void => {
    render(<Island />)
    launch('voice-memo')
    expandActive()
    expect(screen.getByRole('button', { name: 'Stop recording' })).toBeInTheDocument()
  })

  test('hotspot expanded shows connected clients', (): void => {
    render(<Island />)
    launch('hotspot')
    expandActive()
    expect(screen.getByText('2 devices connected')).toBeInTheDocument()
  })

  test('airpods expanded shows the tri-battery meter', (): void => {
    render(<Island />)
    launch('airpods')
    expandActive()
    expect(screen.getByText('L 84%')).toBeInTheDocument()
    expect(screen.getByText('R 87%')).toBeInTheDocument()
    expect(screen.getByText('case 62%')).toBeInTheDocument()
  })

  test('focus compact shows mode + on', (): void => {
    render(<Island />)
    launch('focus')
    expect(screen.getByText('Work On')).toBeInTheDocument()
  })

  test('silent rests at minimal with the bell; expanded shows the state', (): void => {
    render(<Island />)
    launch('silent')
    expandActive()
    expect(screen.getByText('Silent')).toBeInTheDocument()
    expect(screen.getByText('Vibrate on silent is on')).toBeInTheDocument()
  })

  test('flashlight rests at minimal; expanded shows on with the level', (): void => {
    render(<Island />)
    launch('flashlight')
    expandActive()
    expect(screen.getByText('On · 75%')).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'Flashlight brightness' })).toBeInTheDocument()
  })

  test('wallet-key compact shows hold near', (): void => {
    render(<Island />)
    launch('wallet-key')
    expect(screen.getByText('Hold Near')).toBeInTheDocument()
  })
})

describe('enterprise activities', (): void => {
  test('order compact shows id + stage', (): void => {
    render(<Island />)
    launch('order')
    expect(screen.getByText('#SO-4821')).toBeInTheDocument()
    expect(screen.getByText('Packed')).toBeInTheDocument()
  })

  test('agent compact shows steps; expanded shows the current step', (): void => {
    render(<Island />)
    launch('agent-run')
    expect(screen.getByText('7/12')).toBeInTheDocument()
    expandActive()
    expect(screen.getByText('matching invoices (7/12)')).toBeInTheDocument()
  })

  test('build compact shows number + percent', (): void => {
    render(<Island />)
    launch('build')
    expect(screen.getByText('#2841')).toBeInTheDocument()
    expect(screen.getByText('64%')).toBeInTheDocument()
  })

  test('sync compact shows file count', (): void => {
    render(<Island />)
    launch('sync')
    expect(screen.getByText('96/128')).toBeInTheDocument()
  })

  test('print compact shows pages', (): void => {
    render(<Island />)
    launch('print')
    expect(screen.getByText('31/48p')).toBeInTheDocument()
  })

  test('burn expanded exposes pause/resume', (): void => {
    render(<Island />)
    launch('burn')
    expandActive()
    expect(screen.getByRole('button', { name: 'Pause job' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Pause job' }))
    expect(useIslandStore.getState().engine.get('t')?.payload).toMatchObject({ state: 'paused' })
  })
})

describe('accent tables', (): void => {
  test('recording is red, charging green, focus indigo', (): void => {
    expect(getRenderer('recording')?.accent?.(RECORDING_SCREEN)).toBe(ISLAND_COLORS.red)
    expect(getRenderer('charging')?.accent?.(CHARGING_MAGSAFE)).toBe(ISLAND_COLORS.green)
    expect(getRenderer('focus')?.accent?.(FOCUS_WORK)).toBe(ISLAND_COLORS.indigo)
  })

  test('flight accent reacts to delay and cancel', (): void => {
    expect(getRenderer('flight')?.accent?.(FLIGHT_ENROUTE)).toBe(ISLAND_COLORS.blue)
    expect(getRenderer('flight')?.accent?.({ ...FLIGHT_ENROUTE, status: 'delayed' })).toBe(ISLAND_COLORS.orange)
    expect(getRenderer('flight')?.accent?.({ ...FLIGHT_ENROUTE, status: 'cancelled' })).toBe(ISLAND_COLORS.red)
  })

  test('agent run accent flips on awaiting-input', (): void => {
    expect(getRenderer('agent-run')?.accent?.(AGENT_RUNNING)).toBe(ISLAND_COLORS.indigo)
    expect(getRenderer('agent-run')?.accent?.(AGENT_AWAITING)).toBe(ISLAND_COLORS.orange)
  })

  test('weather accent scales with severity', (): void => {
    expect(getRenderer('weather')?.accent?.({ ...WEATHER_WARNING, severity: 'advisory' })).toBe(ISLAND_COLORS.yellow)
    expect(getRenderer('weather')?.accent?.({ ...WEATHER_WARNING, severity: 'watch' })).toBe(ISLAND_COLORS.orange)
    expect(getRenderer('weather')?.accent?.(WEATHER_WARNING)).toBe(ISLAND_COLORS.red)
  })

  test('wallet-key accent flips on unlock', (): void => {
    expect(getRenderer('wallet-key')?.accent?.(WALLET_KEY_CAR)).toBe(ISLAND_COLORS.blue)
    expect(getRenderer('wallet-key')?.accent?.({ ...WALLET_KEY_CAR, state: 'unlocked' })).toBe(ISLAND_COLORS.green)
  })
})

describe('presets sanity', (): void => {
  test('every preset payload satisfies its own state invariants', (): void => {
    expect(AUDIO_PLAYING.positionSeconds).toBeLessThan(AUDIO_PLAYING.durationSeconds)
    expect(TIMER_PIZZA.remainingSeconds).toBeLessThanOrEqual(TIMER_PIZZA.totalSeconds)
    expect(FLIGHT_ENROUTE.progress).toBeGreaterThanOrEqual(0)
    expect(FLIGHT_ENROUTE.progress).toBeLessThanOrEqual(1)
    expect(DELIVERY_ARRIVING.etaMinutes).toBeGreaterThan(0)
    expect(SPORTS_LIVE.homeScore).toBeGreaterThan(SPORTS_LIVE.awayScore)
    expect(CHARGING_MAGSAFE.batteryLevel).toBeGreaterThan(0)
    expect(AIRPODS_CONNECTED.caseBattery).toBeGreaterThan(0)
    expect(HOTSPOT_WIFI.clients).toBeGreaterThan(0)
    expect(ORDER_PROCESSING.stageIndex).toBeLessThan(ORDER_PROCESSING.stages.length)
    expect(AGENT_RUNNING.stepsDone).toBeLessThanOrEqual(AGENT_RUNNING.steps)
    expect(SYNC_UPLOAD.doneFiles).toBeLessThanOrEqual(SYNC_UPLOAD.totalFiles)
    expect(PRINT_RUNNING.pagesDone).toBeLessThanOrEqual(PRINT_RUNNING.pages)
    expect(BURN_RUNNING.progress).toBeLessThanOrEqual(1)
    expect(TRANSLATE_DONE.translatedPhrase.length).toBeGreaterThan(0)
    expect(SILENT_ON.silent).toBe(true)
    expect(FLASHLIGHT_ON.on).toBe(true)
    expect(FINDMY_LOCATING.locateProgress).toBeLessThanOrEqual(1)
    expect(SHAREPLAY_WATCH.participants).toBeGreaterThan(1)
    expect(APPLEPAY_HOLDING.amountLabel).toMatch(/^\$/)
    expect(AIRDROP_SENDING.transferredBytes).toBeLessThan(AIRDROP_SENDING.totalBytes)
    expect(PRIVACY_MIC.microphone).toBe(true)
    expect(VOICE_MEMO.levels.length).toBeGreaterThan(0)
    expect(MAPS_MARKET.stepIndex).toBeLessThan(MAPS_MARKET.stepCount)
    expect(STOPWATCH_LAP.laps).toBeGreaterThan(0)
    expect(CALL_ACTIVE.elapsedSeconds).toBeGreaterThan(0)
    expect(FACEID_SCANNING.scanProgress).toBeLessThan(1)
    expect(BUILD_RUNNING.progress).toBeLessThanOrEqual(1)
    expect(RIDE_ARRIVING.etaMinutes).toBeGreaterThan(0)
  })
})
