import { describe, expect, it } from 'vitest'
import type { TaskMode } from './types'
import { SLASH_COMMANDS, matchesSlashCommand, slashCommandsForMode } from './slashCommands'

const idsFor = (mode: TaskMode): string[] => slashCommandsForMode(mode).map((spec) => spec.id)

describe('slashCommandsForMode', () => {
  it('a command the mode cannot run is not offered', () => {
    const chat = idsFor('chat')
    expect(chat).not.toContain('hands-off')
    expect(chat).not.toContain('target')
    expect(chat).not.toContain('change-request')
    expect(chat).not.toContain('review-diffs')
    expect(chat).not.toContain('review-diffs')
  })

  it('a command with nothing behind it stays out of both machines', () => {
    /* `tandem` was removed from the vocabulary: it inserted a prose prompt that
       no runner, tool or backend mode answered to. Delegation is real, but it is
       offered through the live sub-agent set, not a decorative command. */
    for (const mode of ['chat', 'cowork'] as const) {
      expect(idsFor(mode)).not.toContain('tandem')
    }
  })

  it('Cowork offers the whole vocabulary — every capability is live there', () => {
    expect(idsFor('cowork')).toEqual(SLASH_COMMANDS.map((spec) => spec.id))
  })

  it('Self keeps the commands it can genuinely run', () => {
    const chat = idsFor('chat')
    expect(chat).toContain('research')
    expect(chat).toContain('daily-brief')
    expect(chat).toContain('compact')
  })
})

describe('matchesSlashCommand', () => {
  const spec = SLASH_COMMANDS.find((item) => item.id === 'hands-off')!

  /* The row must insert the literal main parses to open the goal. Prose here
     would look right in the palette and do nothing when sent. */
  it('inserts the command main actually recognises', () => {
    expect(spec.insert).toBe('/hands-off ')
    expect(spec.run).toBeUndefined()
  })

  it('matches on the label', () => {
    expect(matchesSlashCommand(spec, 'hands')).toBe(true)
  })

  it('the target row inserts the command main actually recognises', () => {
    const target = SLASH_COMMANDS.find((item) => item.id === 'target')!
    expect(target.insert).toBe('/target ')
    expect(target.run).toBeUndefined()
    expect(matchesSlashCommand(target, 'subagents')).toBe(true)
  })

  it('matches on keywords the label does not carry', () => {
    expect(matchesSlashCommand(spec, 'auton')).toBe(true)
  })

  it('an empty query matches everything', () => {
    for (const item of SLASH_COMMANDS) expect(matchesSlashCommand(item, '  ')).toBe(true)
  })

  it('never matches on the detail line', () => {
    const research = SLASH_COMMANDS.find((item) => item.id === 'research')!
    expect(matchesSlashCommand(research, 'links')).toBe(false)
  })
})
