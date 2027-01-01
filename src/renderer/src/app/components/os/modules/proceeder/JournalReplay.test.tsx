import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { JournalReplay } from './JournalReplay'
import type { JournalEntryLike } from './bridge'

afterEach(cleanup)

const entries: JournalEntryLike[] = [
  { seq: 1, at: 0, kind: 'run-start', task: 'type hello', hash: 'aaa', prev: '0'.repeat(64) },
  {
    seq: 2,
    at: 1,
    kind: 'step',
    label: 'type',
    outcome: 'skipped',
    raw: 'TYPE "hello"',
    detail: 'dry-run: would execute type',
    hash: 'bbb',
    prev: 'aaa'
  }
]

describe('JournalReplay', () => {
  it('loads the journal over the bridge and inspects an entry', async () => {
    const getJournal = vi.fn(async () => entries)
    render(<JournalReplay bridge={{ getJournal }} />)
    fireEvent.click(screen.getByRole('button', { name: /Open past runs/i }))
    expect(await screen.findByText('Journal replay')).toBeTruthy()
    expect(getJournal).toHaveBeenCalledWith(200)
    expect(screen.getByText(/2 entries/)).toBeTruthy()
    // The newest entry is selected by default.
    expect(screen.getByText('TYPE "hello"')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Entry 1, run-start/i }))
    expect(screen.getByText('type hello')).toBeTruthy()
    expect(screen.getByText('No raw command stored for this entry')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Close journal replay/i }))
    expect(screen.getByRole('button', { name: /Open past runs/i })).toBeTruthy()
  })

  it('says the channel is missing instead of pretending to have data', async () => {
    render(<JournalReplay bridge={{}} />)
    fireEvent.click(screen.getByRole('button', { name: /Open past runs/i }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(/proceeder:get-journal/)
    expect(screen.queryByText('Journal replay')).toBeNull()
  })

  it('surfaces a load failure', async () => {
    const getJournal = vi.fn(async () => {
      throw new Error('journal is corrupt')
    })
    render(<JournalReplay bridge={{ getJournal }} />)
    fireEvent.click(screen.getByRole('button', { name: /Open past runs/i }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(/journal is corrupt/)
  })

  it('renders preloaded entries without a bridge', () => {
    render(<JournalReplay bridge={null} initialEntries={entries} />)
    expect(screen.getByText('Journal replay')).toBeTruthy()
    expect(screen.getByText(/2 entries/)).toBeTruthy()
  })
})
