import { describe, expect, it } from 'vitest'
import type { Task } from '@shared/types'
import { liveFolders } from './folderExpiry'

function taskWith(folders: string[], expiries?: Record<string, string>): Task {
  return { folders, folderExpiries: expiries } as Task
}

describe('liveFolders', () => {
  it('keeps unbounded grants and drops lapsed ones', () => {
    const now = new Date('2026-01-02T00:00:00.000Z')
    const task = taskWith(
      ['D:\\a', 'D:\\b', 'D:\\c'],
      { 'D:\\b': '2026-01-01T12:00:00.000Z', 'D:\\c': '2026-01-02T12:00:00.000Z' }
    )
    expect(liveFolders(task, now)).toEqual(['D:\\a', 'D:\\c'])
  })

  it('returns all folders when no expiries are set', () => {
    expect(liveFolders(taskWith(['D:\\a', 'D:\\b']))).toEqual(['D:\\a', 'D:\\b'])
  })
})
