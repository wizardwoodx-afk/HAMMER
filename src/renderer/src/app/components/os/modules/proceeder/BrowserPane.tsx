import { useState } from 'react'
import type { FormEvent } from 'react'
import type { BrowserElementLike, BrowserSnapshotLike, ProceederBridge } from './bridge'
import { AlertIcon, GlobeIcon } from './icons'

export type BrowserBridgeLike = Pick<
  ProceederBridge,
  'browserSearch' | 'browserOpen' | 'browserAct'
>

export interface BrowserPaneProps {
  /** Bridge may carry the optional browser methods at runtime. */
  bridge?: BrowserBridgeLike | null
}

function asRecord(bridge: BrowserBridgeLike): Record<string, unknown> {
  return bridge as unknown as Record<string, unknown>
}

interface NormalizedSnapshot {
  url: string
  title: string
  text: string
  tier: string
  elements: BrowserElementLike[]
}

function elementKey(element: BrowserElementLike, index: number): string {
  return element.ref ?? element.id ?? `${element.role ?? 'element'}-${index}`
}

function elementName(element: BrowserElementLike, index: number): string {
  return element.name ?? element.text ?? element.label ?? element.ref ?? element.id ?? `Element ${index + 1}`
}

function normalizeSnapshot(result: unknown): NormalizedSnapshot | null {
  if (typeof result === 'string') {
    return { url: '', title: '', text: result, tier: '', elements: [] }
  }
  if (!result || typeof result !== 'object') return null
  const record = result as Record<string, unknown>
  const rawElements = Array.isArray(record.elements) ? record.elements : []
  const elements = rawElements
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => {
      const pick = (key: string): string | undefined =>
        typeof item[key] === 'string' && item[key] ? (item[key] as string) : undefined
      return {
        ref: pick('ref'),
        id: pick('id'),
        role: pick('role'),
        name: pick('name') ?? pick('text') ?? pick('label'),
        text: pick('text'),
        label: pick('label')
      }
    })
  const textValue = record.text ?? record.content ?? record.summary
  return {
    url: typeof record.url === 'string' ? record.url : '',
    title: typeof record.title === 'string' ? record.title : '',
    text: typeof textValue === 'string' ? textValue : '',
    tier: typeof record.tier === 'string' ? record.tier : '',
    elements
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function hasMethod(bridge: BrowserPaneProps['bridge'], name: 'browserSearch' | 'browserOpen' | 'browserAct'): boolean {
  return Boolean(bridge && typeof asRecord(bridge)[name] === 'function')
}

/**
 * Browser surface. Every control is runtime-checked against the bridge:
 * when no browser methods are present the pane says so instead of showing data.
 */
interface SearchRow {
  title: string
  url: string
  snippet: string
}

function normalizeSearchResults(result: unknown): SearchRow[] {
  if (!result || typeof result !== 'object') return []
  const raw = (result as Record<string, unknown>).results
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => ({
      title: typeof item.title === 'string' ? item.title : '',
      url: typeof item.url === 'string' ? item.url : '',
      snippet: typeof item.snippet === 'string' ? item.snippet : ''
    }))
    .filter((row) => row.title.length > 0 && row.url.length > 0)
}

export function BrowserPane({ bridge }: BrowserPaneProps) {
  const [address, setAddress] = useState('')
  const [snapshot, setSnapshot] = useState<NormalizedSnapshot | null>(null)
  const [searchResults, setSearchResults] = useState<SearchRow[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const canSearch = hasMethod(bridge, 'browserSearch')
  const canOpen = hasMethod(bridge, 'browserOpen')
  const canAct = hasMethod(bridge, 'browserAct')
  const connected = canSearch || canOpen || canAct
  const tierText = snapshot?.tier
    ? snapshot.tier === 'headed'
      ? 'Headed'
      : snapshot.tier === 'headless'
        ? 'Headless'
        : snapshot.tier
    : connected
      ? 'Connected'
      : 'Not connected'

  const applyResult = (result: unknown): void => {
    const next = normalizeSnapshot(result)
    if (next) setSnapshot(next)
  }

  const runSearch = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const query = address.trim()
    if (!query || !bridge || !canSearch) return
    setBusy(true)
    setError(null)
    try {
      // Preload contract: browserSearch({ query }) -> { query, provider?, results[] }
      const search = asRecord(bridge).browserSearch as (req: { query: string }) => Promise<unknown>
      const result = await search({ query })
      setSearchResults(normalizeSearchResults(result))
      setSnapshot(null)
    } catch (searchError) {
      setError(errorMessage(searchError))
    } finally {
      setBusy(false)
    }
  }

  const runOpen = async (urlOverride?: string): Promise<void> => {
    const url = (urlOverride ?? address).trim()
    if (!url || !bridge || !canOpen) return
    setBusy(true)
    setError(null)
    try {
      const open = asRecord(bridge).browserOpen as (u: string) => Promise<unknown>
      applyResult(await open(url))
    } catch (openError) {
      setError(errorMessage(openError))
    } finally {
      setBusy(false)
    }
  }

  const runAct = async (element: BrowserElementLike, index: number): Promise<void> => {
    if (!bridge || !canAct) return
    const target = element.ref ?? element.id ?? String(index)
    setBusy(true)
    setError(null)
    try {
      const act = asRecord(bridge).browserAct as (...args: unknown[]) => Promise<unknown>
      // Bridge builds differ: two-arg (target, action) or one object arg.
      const result = act.length >= 2 ? await act(target, 'click') : await act({ ref: target, action: 'click' })
      applyResult(result)
    } catch (actError) {
      setError(errorMessage(actError))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="pw-browser" aria-label="Browser">
      <header className="pw-browser__header">
        <span className="pw-browser__title">
          <GlobeIcon />
          Browser
        </span>
        <span className="pw-browser__tier">{tierText}</span>
      </header>

      <form className="pw-browser__address" onSubmit={(event) => void runSearch(event)}>
        <label className="pw-sr-only" htmlFor="pw-browser-address">
          Search or web address
        </label>
        <input
          id="pw-browser-address"
          className="pw-input pw-browser__input"
          type="text"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          placeholder="Search, or paste a web address"
          autoComplete="off"
          spellCheck={false}
          disabled={!connected || busy}
        />
        <button type="submit" className="pw-button" disabled={!canSearch || busy || address.trim().length === 0}>
          Search
        </button>
        <button
          type="button"
          className="pw-button"
          disabled={!canOpen || busy || address.trim().length === 0}
          onClick={() => void runOpen()}
        >
          Open
        </button>
      </form>

      {error ? (
        <p className="pw-browser__error" role="alert">
          <AlertIcon size={14} />
          {error}
        </p>
      ) : null}

      {connected && searchResults.length > 0 ? (
        <ul className="pw-browser__results" aria-label="Search results">
          {searchResults.map((row) => (
            <li key={row.url} className="pw-browser__element">
              <span className="pw-browser__element-name">{row.title}</span>
              <button
                type="button"
                className="pw-button pw-button--small"
                disabled={!canOpen || busy}
                onClick={() => void runOpen(row.url)}
              >
                Open
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {!connected ? (
        <p className="pw-browser__empty">The browser opens here when a task needs it</p>
      ) : !snapshot ? (
        <p className="pw-browser__empty">No page open yet. Search, or type an address.</p>
      ) : (
        <div className="pw-browser__snapshot">
          {snapshot.url ? <p className="pw-browser__url">{snapshot.url}</p> : null}
          {snapshot.title ? <p className="pw-browser__page-title">{snapshot.title}</p> : null}
          {snapshot.text ? (
            <pre className="pw-browser__text">{snapshot.text}</pre>
          ) : null}
          {snapshot.elements.length > 0 ? (
            <ul className="pw-browser__elements">
              {snapshot.elements.map((element, index) => (
                <li key={elementKey(element, index)} className="pw-browser__element">
                  <span className="pw-browser__element-role">{element.role ?? 'element'}</span>
                  <span className="pw-browser__element-name">{elementName(element, index)}</span>
                  <button
                    type="button"
                    className="pw-button pw-button--small"
                    disabled={!canAct || busy}
                    onClick={() => void runAct(element, index)}
                  >
                    Click
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}

      <p className="pw-browser__handoff">
        If a page asks you to sign in, do it in the browser window. Proceeder never asks for a password here
      </p>
    </section>
  )
}

export type { BrowserSnapshotLike }
