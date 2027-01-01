import { describe, expect, it } from 'vitest'
import {
  evaluatePermissionRules,
  matchPattern,
  subjectForArgs,
  type PermissionRule
} from './permissionRules'

function rule(partial: Partial<PermissionRule> & { id: string }): PermissionRule {
  return {
    tool: '*',
    pattern: '*',
    action: 'allow',
    createdAt: '2026-12-11T00:00:00.000Z',
    ...partial
  }
}

describe('matchPattern', () => {
  it('matches literals case-insensitively', () => {
    expect(matchPattern('git status', 'GIT STATUS')).toBe(true)
    expect(matchPattern('git status', 'git push')).toBe(false)
  })

  it('treats * as any run, including empty, and escapes regex chars', () => {
    expect(matchPattern('git *', 'git push origin main')).toBe(true)
    expect(matchPattern('*', '')).toBe(true)
    expect(matchPattern('*.env', 'config.env')).toBe(true)
    expect(matchPattern('a+b', 'a+b')).toBe(true)
    expect(matchPattern('a+b', 'aab')).toBe(false)
    expect(matchPattern('C:\\Users\\me\\*.txt', 'c:\\users\\me\\notes.txt')).toBe(true)
  })
})

describe('evaluatePermissionRules (most specific wins)', () => {
  it('lets a tool-specific rule outrank the catch-all', () => {
    const rules = [
      rule({ id: 'all', tool: '*', pattern: '*', action: 'allow' }),
      rule({ id: 'shell', tool: 'shell.exec', pattern: '*', action: 'ask' })
    ]
    expect(evaluatePermissionRules(rules, 'shell.exec', 'ls')?.id).toBe('shell')
    expect(evaluatePermissionRules(rules, 'file.read', 'x')?.id).toBe('all')
  })

  it('lets the longer pattern win within one tool', () => {
    const rules = [
      rule({ id: 'broad', tool: 'shell.exec', pattern: 'git *', action: 'allow' }),
      rule({ id: 'push', tool: 'shell.exec', pattern: 'git push *', action: 'ask' })
    ]
    expect(evaluatePermissionRules(rules, 'shell.exec', 'git push origin main')?.id).toBe('push')
    expect(evaluatePermissionRules(rules, 'shell.exec', 'git status')?.id).toBe('broad')
  })

  it('breaks equal-length ties toward the later-authored rule', () => {
    const rules = [
      rule({ id: 'first', tool: 'shell.exec', pattern: 'rm *', action: 'allow' }),
      rule({ id: 'second', tool: 'shell.exec', pattern: 'rm *', action: 'deny' })
    ]
    expect(evaluatePermissionRules(rules, 'shell.exec', 'rm -rf build')?.id).toBe('second')
  })

  it('returns null when nothing matches', () => {
    const rules = [rule({ id: 'x', tool: 'shell.exec', pattern: 'npm *', action: 'deny' })]
    expect(evaluatePermissionRules(rules, 'shell.exec', 'yarn install')).toBeNull()
    expect(evaluatePermissionRules([], 'shell.exec', 'ls')).toBeNull()
  })
})

describe('subjectForArgs', () => {
  it('prefers command, then path-like args, then the tool name', () => {
    expect(subjectForArgs('shell.exec', { command: 'git status', path: 'x' })).toBe('git status')
    expect(subjectForArgs('file.write', { path: 'src/a.ts' })).toBe('src/a.ts')
    expect(subjectForArgs('web.fetch', { url: 'https://example.com' })).toBe('https://example.com')
    expect(subjectForArgs('memory.search', { query: 'hello' })).toBe('memory.search')
  })
})
