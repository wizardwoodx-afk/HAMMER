/**
 * Naming guardrail: the common sub-agent layer must never reintroduce the
 * vocabulary of the removed orchestration. Source-level, like the other
 * surface tests, so a stray name fails the suite rather than shipping.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const directory = join(process.cwd(), 'src/main/agent/subagents')
const sources = readdirSync(directory)
  // Exclude the tests themselves: this file necessarily spells the forbidden
  // words in its own assertion, and the guard is about production source.
  .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
  .map((file) => readFileSync(join(directory, file), 'utf8'))
  .join('\n')

describe('sub-agent naming', () => {
  it('uses only sub-agent / subagent / role vocabulary', () => {
    expect(sources).not.toMatch(/\b(crew|specialist|teammate|fleet)\b/i)
    expect(sources).toMatch(/sub-agent|subagent/i)
  })

  it('never gives a sub-agent a user-facing or recursive path', () => {
    expect(sources).toContain('Never address the user directly')
    expect(sources).toContain('Never delegate')
  })
})
