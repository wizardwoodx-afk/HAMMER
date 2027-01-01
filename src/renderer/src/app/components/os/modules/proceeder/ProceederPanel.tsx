import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import type { ProceederBridge } from './bridge'
import { PROCEED_MODES } from '@shared/proceeder/core'
import type {
  ProceedMode,
  ProceedRunRequest,
  ProceedRunResult,
  ProceedRunState
} from '@shared/proceeder/core'
import { AlertIcon, MicIcon, PlayIcon, StopIcon } from './icons'
import './proceeder.css'

const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)

/** The ⌃Space keycap pair — the one signature shown wherever push-to-talk is offered. */
export function PwKeycaps() {
  return (
    <span className="pw-keycaps" role="img" aria-label="Control Space" title="Hold Control and Space to talk">
      <kbd className="pw-keycap" aria-hidden="true">
        {isMac ? '⌃' : 'Ctrl'}
      </kbd>
      <span className="pw-keycap-plus" aria-hidden="true">
        +
      </span>
      <kbd className="pw-keycap pw-keycap--space" aria-hidden="true">
        Space
      </kbd>
    </span>
  )
}

/** What each mode is called on screen; the stored value stays as it is. */
export const MODE_NAMES: Record<ProceedMode, string> = {
  'dry-run': 'Practice',
  background: 'In the background',
  drive: 'Take control',
  guide: 'Show me'
}

export const MODE_DESCRIPTIONS: Record<ProceedMode, string> = {
  'dry-run': 'Lists the steps it would take. Never moves the pointer or types.',
  background:
    'Works inside apps without taking your pointer. If it has to borrow it, it puts it back.',
  drive: 'Moves the pointer, clicks and types on this computer.',
  guide: 'Points at the next step and tells you what to do. You click.'
}

const RUNNING_STATES: ReadonlySet<ProceedRunState> = new Set(['listening', 'thinking', 'working', 'paused'])

export interface ProceederPanelProps {
  bridge: ProceederBridge | null
  state?: ProceedRunState
  initialTask?: string
  initialMode?: ProceedMode
  initialPlannerRef?: string
  /** Overrides `bridge.run` when supplied (shell App / tests). */
  onRun?: (req: ProceedRunRequest) => Promise<ProceedRunResult | void> | ProceedRunResult | void
  /** Overrides `bridge.stop` when supplied (shell App / tests). */
  onStop?: () => Promise<void> | void
  /** Starts microphone capture. Defaults to a built-in MediaRecorder recorder. */
  startRecording?: () => Promise<void>
  /** Stops capture and returns the transcript text. Defaults to built-in recorder + bridge.transcribe. */
  stopRecording?: () => Promise<string>
  onTranscript?: (text: string) => void
  /** Controlled mode. When supplied, `onModeChange` reports changes and the internal select can be hidden. */
  mode?: ProceedMode
  onModeChange?: (mode: ProceedMode) => void
  /** Set false when the host renders its own mode list (shell left rail). Defaults to true. */
  showModeControl?: boolean
}

interface InternalRecording {
  recorder: MediaRecorder
  stream: MediaStream
  chunks: Blob[]
  mimeType: string
  stopped: Promise<Blob>
}

function pickMimeType(): string {
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
  for (const candidate of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(candidate)) return candidate
  }
  return ''
}

function blobToBase64(blob: Blob): Promise<string> {
  return blob.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer)
    let binary = ''
    const chunkSize = 0x8000
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
    }
    return btoa(binary)
  })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function ProceederPanel({
  bridge,
  state = 'idle',
  initialTask = '',
  initialMode = 'dry-run',
  initialPlannerRef = 'demo:scripted',
  onRun,
  onStop,
  startRecording,
  stopRecording,
  onTranscript,
  mode: controlledMode,
  onModeChange,
  showModeControl = true
}: ProceederPanelProps) {
  const [task, setTask] = useState(initialTask)
  const [internalMode, setInternalMode] = useState<ProceedMode>(
    PROCEED_MODES.includes(initialMode) ? initialMode : 'dry-run'
  )
  const mode = controlledMode ?? internalMode
  const setMode = (next: ProceedMode): void => {
    setInternalMode(next)
    onModeChange?.(next)
  }
  const [plannerRef, setPlannerRef] = useState(initialPlannerRef)
  const [recording, setRecording] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const recordingRef = useRef(false)
  const transcribingRef = useRef(false)
  const internalRecordingRef = useRef<InternalRecording | null>(null)
  const lastPointerEndRef = useRef(0)
  const keyboardHoldRef = useRef(false)

  const running = RUNNING_STATES.has(state)

  const startInternalRecording = async (): Promise<void> => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone capture is unavailable in this browser context.')
    }
    if (typeof MediaRecorder === 'undefined') {
      throw new Error('MediaRecorder is unavailable in this browser.')
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    const mimeType = pickMimeType()
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
    const chunks: Blob[] = []
    let resolveStopped: (blob: Blob) => void = () => undefined
    const stopped = new Promise<Blob>((resolve) => {
      resolveStopped = resolve
    })
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunks.push(event.data)
    }
    recorder.onstop = () => {
      resolveStopped(new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' }))
    }
    internalRecordingRef.current = { recorder, stream, chunks, mimeType: recorder.mimeType || mimeType, stopped }
    recorder.start()
  }

  const stopInternalRecording = async (): Promise<string> => {
    const active = internalRecordingRef.current
    internalRecordingRef.current = null
    if (!active) throw new Error('No active microphone recording to transcribe.')
    if (!bridge) {
      for (const track of active.stream.getTracks()) track.stop()
      throw new Error('Voice bridge unavailable — open Proceeder in the Electron shell to transcribe speech.')
    }
    if (active.recorder.state !== 'inactive') active.recorder.stop()
    const blob = await active.stopped
    for (const track of active.stream.getTracks()) track.stop()
    const base64 = await blobToBase64(blob)
    return bridge.transcribe(base64, active.mimeType || blob.type || 'audio/webm')
  }

  const startTalk = async (): Promise<void> => {
    if (recordingRef.current || transcribingRef.current) return
    recordingRef.current = true
    setRecording(true)
    setError(null)
    try {
      if (startRecording) {
        await startRecording()
      } else {
        await startInternalRecording()
      }
    } catch (startError) {
      recordingRef.current = false
      setRecording(false)
      setError(errorMessage(startError))
    }
  }

  const stopTalk = async (): Promise<void> => {
    if (!recordingRef.current || transcribingRef.current) return
    recordingRef.current = false
    setRecording(false)
    transcribingRef.current = true
    setTranscribing(true)
    setError(null)
    try {
      const text = stopRecording ? await stopRecording() : await stopInternalRecording()
      const trimmed = text.trim()
      if (trimmed) {
        setTask((previous) => (previous.trim() ? `${previous.trim()} ${trimmed}` : trimmed))
        onTranscript?.(trimmed)
      }
    } catch (stopError) {
      setError(errorMessage(stopError))
      // If custom capture was used and failed to stop cleanly, drop any internal tracks.
      const active = internalRecordingRef.current
      if (active) {
        internalRecordingRef.current = null
        for (const track of active.stream.getTracks()) track.stop()
      }
    } finally {
      transcribingRef.current = false
      setTranscribing(false)
    }
  }

  // Clean up microphone tracks if the panel unmounts mid-recording.
  useEffect(() => {
    return () => {
      const active = internalRecordingRef.current
      internalRecordingRef.current = null
      recordingRef.current = false
      if (active) {
        for (const track of active.stream.getTracks()) track.stop()
        if (active.recorder.state !== 'inactive') {
          try {
            active.recorder.stop()
          } catch {
            // Recorder already stopped; tracks are released above.
          }
        }
      }
    }
  }, [])

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    event.preventDefault()
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Pointer capture is a nicety; pointer-up on the button still stops.
    }
    void startTalk()
  }

  const handlePointerEnd = (): void => {
    lastPointerEndRef.current = Date.now()
    void stopTalk()
  }

  const handleMicClick = (): void => {
    // Pointer and keyboard hold handlers already drove this cycle.
    if (Date.now() - lastPointerEndRef.current < 700 || keyboardHoldRef.current) return
    if (recordingRef.current) {
      lastPointerEndRef.current = Date.now()
      void stopTalk()
    } else {
      void startTalk()
    }
  }

  const handleMicKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== ' ' && event.key !== 'Enter') return
    if (event.ctrlKey || event.metaKey || event.altKey) return
    event.preventDefault()
    keyboardHoldRef.current = true
    if (!event.repeat) void startTalk()
  }

  const handleMicKeyUp = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== ' ' && event.key !== 'Enter') return
    event.preventDefault()
    keyboardHoldRef.current = false
    lastPointerEndRef.current = Date.now()
    void stopTalk()
  }

  // Ctrl+Space push-to-talk while the panel has focus.
  const handlePanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.ctrlKey && event.code === 'Space') {
      event.preventDefault()
      if (!event.repeat) void startTalk()
    }
  }

  const handlePanelKeyUp = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.ctrlKey && event.code === 'Space') {
      event.preventDefault()
      lastPointerEndRef.current = Date.now()
      void stopTalk()
    }
  }

  const handleRun = async (): Promise<void> => {
    setError(null)
    const trimmedTask = task.trim()
    if (!trimmedTask) {
      setError('Describe the task first — or hold the microphone button and speak it.')
      return
    }
    const planner = plannerRef.trim() || 'demo:scripted'
    const req: ProceedRunRequest = { task: trimmedTask, mode, planner }
    try {
      if (onRun) {
        const result = await onRun(req)
        if (result && !result.ok) setError(result.error || result.summary || 'Run failed')
      } else if (bridge) {
        const result = await bridge.run(req)
        if (!result.ok) setError(result.error || result.summary || 'Run failed')
      } else {
        throw new Error('Proceeder bridge unavailable — open Proceeder in the Electron shell to run a task.')
      }
    } catch (runError) {
      setError(errorMessage(runError))
    }
  }

  const handleStop = async (): Promise<void> => {
    setError(null)
    try {
      if (onStop) {
        await onStop()
      } else if (bridge) {
        await bridge.stop()
      } else {
        throw new Error('Proceeder bridge unavailable — cannot stop a run from here.')
      }
    } catch (stopError) {
      setError(errorMessage(stopError))
    }
  }

  const statusText = transcribing
    ? 'Transcribing…'
    : recording
      ? 'Listening — release to transcribe'
      : running
        ? `Run in progress (${state})`
        : ''

  return (
    <div className="pw-panel" onKeyDown={handlePanelKeyDown} onKeyUp={handlePanelKeyUp}>
      <label className="pw-panel__label" htmlFor="pw-panel-task">
        Task
        <textarea
          id="pw-panel-task"
          className="pw-textarea pw-panel__task"
          value={task}
          onChange={(event) => setTask(event.target.value)}
          placeholder="Ask it to click through your apps — describe the result, not the clicks"
          rows={3}
        />
      </label>

      <div className="pw-panel__talk-row">
        <div className="pw-panel__actions">
          <button
            type="button"
            className={`pw-button pw-panel__mic${recording ? ' pw-button--recording' : ''}`}
            aria-pressed={recording}
            disabled={transcribing || running}
            onPointerDown={handlePointerDown}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
            onKeyDown={handleMicKeyDown}
            onKeyUp={handleMicKeyUp}
            onClick={handleMicClick}
            title="Hold to talk, or hold Control and Space while this panel is focused"
          >
            <MicIcon />
            {recording ? 'Listening — release' : transcribing ? 'Transcribing…' : 'Hold to talk'}
          </button>
          <span className="pw-panel__status" role="status" aria-live="polite">
            {statusText}
          </span>
        </div>
        <span className="pw-panel__shortcut">
          <PwKeycaps />
        </span>
      </div>

      <div className="pw-panel__row">
        {showModeControl ? (
          <label className="pw-panel__label" htmlFor="pw-panel-mode">
            Mode
            <select
              id="pw-panel-mode"
              className="pw-select"
              value={mode}
              onChange={(event) => {
                const next = event.target.value as ProceedMode
                if (PROCEED_MODES.includes(next)) setMode(next)
              }}
            >
              {PROCEED_MODES.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {MODE_NAMES[candidate]}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        <label className="pw-panel__label" htmlFor="pw-panel-model">
          Model
          <input
            id="pw-panel-model"
            className="pw-input pw-panel__model"
            type="text"
            value={plannerRef}
            onChange={(event) => setPlannerRef(event.target.value)}
            placeholder="demo:scripted"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
      </div>
      {showModeControl ? <p className="pw-panel__mode-description">{MODE_DESCRIPTIONS[mode]}</p> : null}

      <div className="pw-panel__run-row">
        <div className="pw-panel__actions">
          <button
            type="button"
            className="pw-button pw-button--primary"
            disabled={running || transcribing || recording || task.trim().length === 0}
            onClick={() => void handleRun()}
          >
            <PlayIcon />
            Run
          </button>
          <button
            type="button"
            className="pw-button"
            disabled={!running}
            onClick={() => void handleStop()}
          >
            <StopIcon />
            Stop
          </button>
        </div>
      </div>

      {error ? (
        <p className="pw-panel__error" role="alert">
          <AlertIcon size={14} />
          {error}
        </p>
      ) : null}
    </div>
  )
}
