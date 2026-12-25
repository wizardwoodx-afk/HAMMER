import { describe, expect, it } from 'vitest'
import { isWithin, normalizePath } from './zipPaths'

describe('activated merged path utilities', () => {
  it('normalizes Windows drive letters and backslashes', () => {
    expect(normalizePath('C:\\Work\\Sub\\..\\file.txt')).toBe('C:/Work/file.txt')
  })

  it('keeps POSIX paths unchanged', () => {
    expect(normalizePath('/work/sub/file.txt')).toBe('/work/sub/file.txt')
  })

  it('accepts descendants and rejects siblings on Windows paths', () => {
    expect(isWithin('C:\\Work', 'C:\\Work\\file.txt')).toBe(true)
    expect(isWithin('C:\\Work', 'C:\\Work-other\\file.txt')).toBe(false)
  })

  it('rejects traversal outside the granted root', () => {
    expect(isWithin('/work', '/work/../escape.txt')).toBe(false)
  })
})
