/**
 * The two main-process pieces the Home question surface depends on:
 * the ask carries its option buttons, and closing the app settles every
 * question that would otherwise wait forever.
 */
import { describe, expect, it } from 'vitest'
import { createTestEngine, type TestEngineHandle } from '@co-think/testkit'
import { nowIso, parseEventPayload } from '@co-think/contracts'
import { cancelPendingCoThinkQuestions } from './service'

describe('assistant.message question payload', () => {
  it('carries the option buttons a question was asked with', () => {
    const payload = parseEventPayload('assistant.message', {
      text: 'Keep the old folder, or delete it after the move?',
      referencesEventIds: [],
      options: ['Keep it', 'Delete it']
    })
    expect(payload.options).toEqual(['Keep it', 'Delete it'])
  })

  it('replays an event written before options existed', () => {
    const payload = parseEventPayload('assistant.message', {
      text: 'Which path should the exports land in?',
      referencesEventIds: []
    })
    expect(payload.options).toEqual([])
  })
})

describe('cancelPendingCoThinkQuestions', () => {
  it('settles every run parked on an unanswered question', () => {
    const handle: TestEngineHandle = createTestEngine()
    try {
      const parked = handle.engine.coordinator.createRun('Move the exports')
      const untouched = handle.engine.coordinator.createRun('Summarize notes.md')
      handle.engine.runs.updateStatus(parked.id, 'awaiting-user-input', nowIso())

      expect(handle.engine.runs.get(parked.id)?.status).toBe('awaiting-user-input')
      expect(cancelPendingCoThinkQuestions(handle.engine)).toBe(1)
      expect(handle.engine.runs.get(parked.id)?.status).toBe('cancelled')
      expect(handle.engine.runs.get(untouched.id)?.status).toBe('created')
    } finally {
      handle.close()
    }
  })

  it('does nothing when no question is open, and nothing without an engine', () => {
    const handle = createTestEngine()
    try {
      expect(cancelPendingCoThinkQuestions(handle.engine)).toBe(0)
    } finally {
      handle.close()
    }
    expect(cancelPendingCoThinkQuestions(null)).toBe(0)
  })
})
