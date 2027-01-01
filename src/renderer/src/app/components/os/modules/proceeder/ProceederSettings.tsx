import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { ProceedSettingsLike, ProceederBridge } from './bridge'
import {
  DEFAULT_PROCEED_COUNTDOWN_SECONDS,
  normalizeProceederSettings,
  toProceederSettingsPatch
} from './bridge'
import { parseModelRef, PROCEED_MODES } from '@shared/proceeder/core'
import type { ProceedMode } from '@shared/proceeder/core'
import { MODE_DESCRIPTIONS, MODE_NAMES } from './ProceederPanel'
import { AlertIcon, CheckIcon, GearIcon, XIcon } from './icons'

export interface ProceederSettingsProps {
  bridge: ProceederBridge | null
  initial?: Partial<ProceedSettingsLike>
  /** Overrides `bridge.setSettings` when supplied (standalone/tests). */
  onSave?: (patch: ProceedSettingsLike) => Promise<ProceedSettingsLike | void> | ProceedSettingsLike | void
  onClose?: () => void
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function ProceederSettings({ bridge, initial, onSave, onClose }: ProceederSettingsProps) {
  const [plannerRef, setPlannerRef] = useState(initial?.plannerRef ?? 'demo:scripted')
  const [deciderRef, setDeciderRef] = useState(initial?.deciderRef ?? '')
  const [mode, setMode] = useState<ProceedMode>(initial?.mode ?? 'dry-run')
  const [countdownSeconds, setCountdownSeconds] = useState(
    String(initial?.confirmCountdownSeconds ?? initial?.countdownSeconds ?? DEFAULT_PROCEED_COUNTDOWN_SECONDS)
  )
  const [sttRef, setSttRef] = useState(initial?.sttRef ?? '')
  const [keyRefName, setKeyRefName] = useState('')
  const [savedKeyRefName, setSavedKeyRefName] = useState(initial?.keyRefName ?? '')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  // Load persisted settings from main when no explicit initial values were given.
  useEffect(() => {
    const getSettings = bridge?.getSettings
    if (!bridge || !getSettings || initial?.plannerRef) return
    let cancelled = false
    getSettings()
      .then((loaded) => {
        if (cancelled) return
        const settings = normalizeProceederSettings(loaded)
        setPlannerRef(settings.plannerRef)
        setDeciderRef(settings.deciderRef ?? '')
        setMode(settings.mode)
        setCountdownSeconds(String(settings.countdownSeconds))
        setSttRef(settings.sttRef ?? '')
        setSavedKeyRefName(settings.keyRefName ?? '')
      })
      .catch((loadError: unknown) => {
        if (!cancelled) setError(errorMessage(loadError))
      })
    return () => {
      cancelled = true
    }
    // Load once on mount / when the bridge appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge])

  const handleSave = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    setError(null)
    setSaved(false)

    const planner = plannerRef.trim()
    const decider = deciderRef.trim()
    const countdown = Number(countdownSeconds)
    const keyName = keyRefName.trim()

    try {
      parseModelRef(planner)
      if (decider) parseModelRef(decider)
      if (sttRef.trim()) parseModelRef(sttRef.trim())
    } catch (parseError) {
      setError(errorMessage(parseError))
      return
    }
    if (!Number.isFinite(countdown) || countdown < 0) {
      setError('Confirm countdown must be 0 or more seconds')
      return
    }
    if (keyName && /\s/.test(keyName)) {
      setError('The key reference must be a single name, with no spaces — for example OPENAI_API_KEY.')
      return
    }

    const countdownValue = Math.floor(countdown)
    const patch: ProceedSettingsLike = {
      plannerRef: planner,
      mode,
      countdownSeconds: countdownValue,
      countdown: countdownValue,
      ...(decider ? { deciderRef: decider } : {}),
      ...(sttRef.trim() ? { sttRef: sttRef.trim() } : {}),
      ...(keyName ? { keyRefName: keyName } : {})
    }

    setSaving(true)
    try {
      let result: ProceedSettingsLike | void
      if (onSave) {
        result = await onSave(patch)
      } else if (bridge?.setSettings) {
        result = await bridge.setSettings(toProceederSettingsPatch(patch))
      } else {
        throw new Error('Settings bridge unavailable — open Proceeder in the Electron shell to save settings.')
      }
      if (result) {
        const saved = normalizeProceederSettings(result)
        setPlannerRef(saved.plannerRef)
        setDeciderRef(saved.deciderRef ?? '')
        setMode(saved.mode)
        setCountdownSeconds(String(saved.countdownSeconds ?? countdownValue))
        setSttRef(saved.sttRef ?? '')
        if (saved.keyRefName) setSavedKeyRefName(saved.keyRefName)
      } else if (keyName) {
        setSavedKeyRefName(keyName)
      }
      // Never keep a typed key-reference name in the field after saving.
      setKeyRefName('')
      setSaved(true)
    } catch (saveError) {
      setError(errorMessage(saveError))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="pw-settings" onSubmit={(event) => void handleSave(event)}>
      <h3 className="pw-settings__title">
        <GearIcon />
        Settings
      </h3>

      <label className="pw-settings__label" htmlFor="pw-settings-planner">
        Model that plans the work
        <input
          id="pw-settings-planner"
          className="pw-input"
          type="text"
          value={plannerRef}
          onChange={(event) => setPlannerRef(event.target.value)}
          placeholder="demo:scripted"
          autoComplete="off"
          spellCheck={false}
        />
        <span className="pw-settings__hint">Format provider:model, for example openai:gpt-5 or local:llama3.1</span>
      </label>

      <label className="pw-settings__label" htmlFor="pw-settings-decider">
        Model that picks each click (optional)
        <input
          id="pw-settings-decider"
          className="pw-input"
          type="text"
          value={deciderRef}
          onChange={(event) => setDeciderRef(event.target.value)}
          placeholder="Leave blank to use the same one"
          autoComplete="off"
          spellCheck={false}
        />
      </label>

      <label className="pw-settings__label" htmlFor="pw-settings-mode">
        Mode
        <select
          id="pw-settings-mode"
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
        <span className="pw-settings__hint">{MODE_DESCRIPTIONS[mode]}</span>
      </label>

      <label className="pw-settings__label" htmlFor="pw-settings-countdown">
        Confirm countdown (seconds)
        <input
          id="pw-settings-countdown"
          className="pw-input"
          type="number"
          min={0}
          step={1}
          value={countdownSeconds}
          onChange={(event) => setCountdownSeconds(event.target.value)}
        />
        <span className="pw-settings__hint">
          Seconds before a gated action is denied by default — 0 waits for an answer indefinitely
        </span>
      </label>

      <label className="pw-settings__label" htmlFor="pw-settings-stt">
        Speech-to-text model (optional)
        <input
          id="pw-settings-stt"
          className="pw-input"
          type="text"
          value={sttRef}
          onChange={(event) => setSttRef(event.target.value)}
          placeholder="demo:scripted or openai:whisper-1"
          autoComplete="off"
          spellCheck={false}
        />
      </label>

      <label className="pw-settings__label" htmlFor="pw-settings-key-ref">
        API key reference name
        <input
          id="pw-settings-key-ref"
          className="pw-input"
          type="password"
          value={keyRefName}
          onChange={(event) => setKeyRefName(event.target.value)}
          placeholder="OPENAI_API_KEY"
          autoComplete="new-password"
          spellCheck={false}
        />
        <span className="pw-settings__hint">
          Type the name of the environment variable that holds your key — never the key itself
          {savedKeyRefName ? ` · saved reference ${savedKeyRefName}` : ''}
        </span>
      </label>

      <p className="pw-settings__note">
        Keys are resolved in the main process and never shown here, sent to the renderer, or written to the journal.
        This form stores only a key reference name.
      </p>

      {error ? (
        <p className="pw-settings__error" role="alert">
          <AlertIcon size={14} />
          {error}
        </p>
      ) : null}
      {saved ? (
        <p className="pw-settings__saved" role="status">
          <CheckIcon size={14} />
          Settings saved
        </p>
      ) : null}

      <div className="pw-settings__actions">
        {onClose ? (
          <button type="button" className="pw-button" onClick={onClose}>
            <XIcon />
            Close
          </button>
        ) : null}
        <button type="submit" className="pw-button pw-button--primary" disabled={saving}>
          {saving ? 'Saving…' : 'Save settings'}
        </button>
      </div>
    </form>
  )
}
