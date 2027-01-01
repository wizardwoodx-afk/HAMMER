import { describe, expect, it } from 'vitest'
import type { PublicSettings, Task } from '@shared/types'
import { DEFAULT_AGENT_NAME } from '@shared/identity'
import { buildSystemPrompt } from './prompt'

const settings = {
  agentName: 'Vesta',
  defaultProviderId: 'p1',
  defaultModel: 'model-a',
  customInstructions: ''
} as unknown as PublicSettings

const task = {
  id: 't1',
  title: 'A task',
  objective: 'Do the thing',
  mode: 'chat',
  permissionMode: 'auto',
  folders: [],
  messages: []
} as unknown as Task

function prompt(): string {
  return buildSystemPrompt({ task, workspace: 'C:\\work', settings })
}

describe('sub-agent delegation in the prompt', () => {
  const forMode = (mode: 'chat' | 'cowork') =>
    buildSystemPrompt({
      task: { ...task, mode } as unknown as Task,
      workspace: 'C:\\work',
      settings
    })

  it('tells both modes the tool exists and when to use it, in plain words', () => {
    for (const mode of ['chat', 'cowork'] as const) {
      const text = forMode(mode)
      expect(text).toContain('# Sub-agents')
      expect(text).toContain('Call delegate_to_subagent')
      expect(text).toContain('researching a question')
      expect(text).toContain('verifying a result')
      expect(text).toContain('analyzing a document or dataset')
      expect(text).toContain('self-contained instruction')
      expect(text).toContain('short report back, not a full transcript')
      expect(text).not.toMatch(/\b(crew|specialist|teammate|fleet)\b/i)
    }
  })
})

/* The person picked Scout in the header, the composer and the thread author -
 * the model must be told the same thing, or it introduces itself as the
 * app-wide default. The persona is the selected teammate: name, job and its
 * standing instructions, overriding the generic identity. */
describe('selected teammate identity in the prompt', () => {
  const persona = {
    name: 'Scout',
    job: 'Research lead',
    instructions: 'Always cite the file you read.'
  }

  it('answers as the chosen teammate with its name, job and standing instructions', () => {
    const text = buildSystemPrompt({ task, workspace: 'C:\\work', settings, persona })
    expect(text).toContain('You are Scout, the teammate the person chose for this session')
    expect(text).toContain('Your job: Research lead')
    expect(text).toContain('Always cite the file you read.')
    expect(text).toContain('The user messages only you, Scout')
    expect(text).not.toContain('You are Vesta,')
  })

  it('keeps the app-wide default when no teammate resolved', () => {
    const text = prompt()
    expect(text).toContain('You are Vesta, the one agent the user talks to')
    expect(text).not.toContain('teammate the person chose')
  })
})

describe('persona text carries no retired product name', () => {
  it('never says Knight in a default prompt', () => {
    for (const mode of ['chat', 'cowork'] as const) {
      const text = buildSystemPrompt({
        task: { ...task, mode } as unknown as Task,
        workspace: 'C:\\work',
        settings
      })
      expect(text.toLowerCase()).not.toContain('knight')
    }
  })
})

describe('system prompt voice', () => {
  it('allows an emoji when the moment calls for one, never as decoration', () => {
    const text = prompt()
    expect(text).toContain('the way a colleague would')
    expect(text).toContain('At most one in a reply')
    expect(text).toContain('never on bad news')
    expect(text).not.toContain('Actively and naturally include emojis')
  })

  it('still reads the intent behind a reaction the user sends', () => {
    expect(prompt()).toContain('reaction feedback')
  })
})

/* A weak model refused a write outright and told the user it had no permission,
 * while the sandbox had never been consulted. The prompt must say, next to the
 * folder list and again in the rules, that reaching a new folder is a question
 * the user gets asked — not a wall. */
describe('reach honesty in the prompt', () => {
  const forMode = (mode: 'chat' | 'cowork') =>
    buildSystemPrompt({ task: { ...task, mode } as unknown as Task, workspace: 'C:\\work', settings })

  it('names reaching a new folder as grantable, not forbidden, where writes exist', () => {
    const text = forMode('cowork')
    expect(text).toContain('is not forbidden')
    expect(text).toContain('asked to grant that folder')
    expect(text).not.toContain('Never attempt to reach outside these directories')
  })

  it('treats the personal engine as one that reaches folders when a folder is granted', () => {
    const text = forMode('chat')
    expect(text).toContain('is not forbidden')
    expect(text).toContain('granted')
    expect(text).not.toContain('no folder is ever the reason')
  })

  it('says the workspace is alone on the list until a folder is granted', () => {
    expect(forMode('cowork')).toContain('the task workspace is the only folder on this list')
  })
})

/* The modes contract gates the tool set; the prompt must say the same thing
 * the gate enforces — no promised shell, terminal or workspace writes on the
 * personal engine, and no invented limits on the work engine. */
describe('mode honesty in the prompt', () => {
  function forMode(mode: 'chat' | 'cowork', permissionMode = 'auto'): string {
    return buildSystemPrompt({
      task: { ...task, mode, permissionMode } as unknown as Task,
      workspace: 'C:\\work',
      settings
    })
  }

  it('tells the personal engine plainly what the gate removed and never offers a shell', () => {
    const text = forMode('chat')
    expect(text).toContain('running on the Home engine')
    /* No general terminal, but the project's own checks and repo-aware edits
     * are genuinely there, and the prompt says both. */
    expect(text).toContain('There is no general terminal')
    expect(text).toContain('Run project checks')
    expect(text).toContain('Edit code')
    expect(text).not.toContain('There is no crew delegation')
    expect(text).toContain('This mode has no command line')
    expect(text).not.toContain('use run_command')
    expect(text).not.toContain('carry out tasks end to end without needing micromanagement')
  })

  it('does not describe approvals around shell commands the personal engine cannot reach', () => {
    const auto = forMode('chat', 'auto')
    expect(auto).toContain('the highest-risk actions')
    expect(auto).not.toContain('(shell commands, deletes, moves)')
  })

  it('points a blocked personal request at the working engine by its own name', () => {
    expect(forMode('chat')).toContain('it belongs to the Work engine')
  })

  it('gives the work engine the honest working promise without the personal limits', () => {
    const text = forMode('cowork')
    expect(text).toContain('running on the Work engine')
    expect(text).toContain('the terminal')
    expect(text).toContain('use run_command')
    expect(text).not.toContain('There is no shell and no terminal')
  })
})

/* The owner's screenshot: a coworker named NEW LANDS greeting as
 * "I'm SelfImpulse". The coworker's own name is the only name in its
 * self-description; the product is named only as the app containing it. */
describe('the speaker is the coworker, never the product', () => {
  const named = (agentName: string, persona?: { name: string; job?: string }) =>
    buildSystemPrompt({
      task,
      workspace: 'C:\\work',
      settings: { ...settings, agentName } as unknown as PublicSettings,
      ...(persona ? { persona } : {})
    })

  it('introduces a selected coworker by its own name', () => {
    const text = named('Vesta', { name: 'NEW LANDS' })
    expect(text).toContain('You are NEW LANDS')
    expect(text).toContain('NEW LANDS is not a tool the user operates')
    expect(text).toContain('The user messages only you, NEW LANDS')
    expect(text).not.toContain('You are SelfImpulse')
    expect(text).not.toContain('The user messages only you, SelfImpulse')
  })

  it('keeps the coworker identity on both engine modes', () => {
    for (const mode of ['chat', 'cowork'] as const) {
      const text = buildSystemPrompt({
        task: { ...task, mode } as unknown as Task,
        workspace: 'C:\\work',
        settings,
        persona: { name: 'NEW LANDS' }
      })
      expect(text).toContain('You are NEW LANDS')
      expect(text).not.toContain('You are SelfImpulse')
    }
  })

  it('falls back to the owner-chosen name when no coworker is selected', () => {
    const text = named('Vesta')
    expect(text).toContain('You are Vesta')
    expect(text).not.toContain('You are SelfImpulse')
  })

  it('uses a neutral coworker name when the owner has not chosen one', () => {
    const text = named('')
    expect(text).toContain(`You are ${DEFAULT_AGENT_NAME}`)
    expect(text).not.toContain('You are SelfImpulse')
  })

  it('never lets a stored product name become the speaker', () => {
    const text = named('SelfImpulse')
    expect(text).toContain(`You are ${DEFAULT_AGENT_NAME}`)
    expect(text).not.toContain('You are SelfImpulse')
  })
})

/* Round twelve: the two engines are two minds. Each prompt carries that
 * engine's own standing character from its definition (wired in, not dead
 * data), and the opening voice differs totally — warm desk-side for
 * Home, terse bench register for Work. */
describe('engine character in the prompt', () => {
  const forMode = (mode: 'chat' | 'cowork') =>
    buildSystemPrompt({
      task: { ...task, mode } as unknown as Task,
      workspace: 'C:\\work',
      settings
    })

  it('gives Home its grounding character and not the bench contract', () => {
    const text = forMode('chat')
    expect(text).toContain('This run is on the Home engine')
    expect(text).toContain('TRUST, CALIBRATED')
    expect(text).toContain('HOLD YOUR GROUND')
    expect(text).toContain('NO INFERRED PSYCHOLOGY')
    expect(text).not.toContain('THE RECEIPT')
    expect(text).toContain('running on the Home engine')
    expect(text).not.toContain('Ambiguity escalates')
  })

  it('gives Work the receipt contract and not the hearthside warmth rules', () => {
    const text = forMode('cowork')
    expect(text).toContain('This run is on the Work engine')
    expect(text).toContain('THE RECEIPT')
    expect(text).toContain('FAILURE DISCIPLINE')
    expect(text).not.toContain('TRUST, CALIBRATED')
    expect(text).not.toContain('Acknowledge Friction Before Solving')
    expect(text).toContain('running on the Work engine')
    expect(text).toContain('Ambiguity escalates')
  })

  it('keeps the two opening voices apart', () => {
    expect(forMode('chat')).toContain('Be direct, warm, and exceptionally competent')
    expect(forMode('cowork')).toContain('Be direct, exact, and exceptionally competent')
    expect(forMode('cowork')).toContain('person at a bench')
    expect(forMode('cowork')).not.toContain('person at a desk')
  })
})

