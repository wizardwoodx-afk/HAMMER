import { describe, expect, it } from 'vitest'
import type { PublicSettings, Task } from '@shared/types'
import { buildSystemPrompt } from '../prompt'
import {
  classifyPersonalCapability,
  defaultPersonalCapabilityRoute,
  DEFAULT_PERSONAL_CONFIDENCE,
  DEFAULT_PERSONAL_FAMILY,
  personalCapabilityHint,
  PERSONAL_FAMILIES,
  PERSONAL_FAMILY_GUIDANCE,
  renderPersonalCapabilityHint,
  type PersonalCapabilityInput,
  type PersonalFamily
} from './personalCapabilities'

const personal = (text: string): PersonalCapabilityInput => ({ text, engineId: 'personal' })

/** The table is the spec: each row is one real request and where it belongs. */
const ROUTING_CASES: ReadonlyArray<{ name: string; text: string; family: PersonalFamily }> = [
  { name: 'learning a subject', text: 'learn accounting', family: 'Learn' },
  { name: 'asking to be taught', text: 'teach me the basics of photography', family: 'Learn' },
  { name: 'personal finance how-to', text: 'how do I manage my money', family: 'Manage' },
  { name: 'making a budget', text: 'make a budget for next month', family: 'Build' },
  { name: 'burnout', text: 'I feel burned out', family: 'Thrive' },
  { name: 'low energy', text: 'I slept badly and have no energy', family: 'Thrive' },
  { name: 'planning a trip', text: 'plan my trip to Japan', family: 'Manage' },
  { name: 'inbox admin', text: 'organize my inbox', family: 'Manage' },
  { name: 'working a decision', text: 'help me think about this decision', family: 'Think' },
  { name: 'weighing options', text: 'what are the pros and cons of moving cities', family: 'Think' },
  { name: 'maintaining relationships', text: 'maintain my relationships', family: 'Connect' },
  { name: 'writing to family', text: 'write a birthday message to my mom', family: 'Connect' },
  { name: 'summarizing', text: 'summarize this article for me', family: 'Understand' },
  { name: 'explaining', text: 'explain how compound interest works', family: 'Understand' },
  { name: 'building a routine', text: 'build a morning routine', family: 'Grow' },
  { name: 'sticking to goals', text: 'help me stick to my goals', family: 'Grow' },
  { name: 'drafting a resume', text: 'draft my resume', family: 'Build' },
  { name: 'investing savings', text: 'should I invest my savings', family: 'Build' },
  { name: 'booking an appointment', text: 'book a dentist appointment', family: 'Manage' },
  { name: 'anxious about an exam', text: 'I am anxious about my exam', family: 'Thrive' },
  { name: 'prepping an interview', text: 'help me prep for a job interview', family: 'Manage' },
  { name: 'a conflict with a friend', text: 'my friend and I had a fight', family: 'Connect' },
  { name: 'a cover letter', text: 'write a cover letter', family: 'Build' },
  { name: 'reading a contract', text: 'what does this contract clause mean', family: 'Understand' },
  { name: 'meditating', text: 'meditate for ten minutes', family: 'Thrive' }
]

describe('classifyPersonalCapability: routing table', () => {
  it.each(ROUTING_CASES)('$name -> $family', ({ text, family }) => {
    const route = classifyPersonalCapability(personal(text))
    expect(route.family).toBe(family)
    expect(route.matched.length).toBeGreaterThan(0)
    expect(route.confidence).toBeGreaterThan(DEFAULT_PERSONAL_CONFIDENCE)
  })

  it('has at least twenty table-driven cases', () => {
    expect(ROUTING_CASES.length).toBeGreaterThanOrEqual(20)
  })

  it('reads the same request through case and whitespace noise', () => {
    expect(classifyPersonalCapability(personal('  LEARN   accounting  '))).toEqual(
      classifyPersonalCapability(personal('learn accounting'))
    )
  })
})

describe('classifyPersonalCapability: defaults', () => {
  it.each([
    { name: 'empty', text: '' },
    { name: 'whitespace only', text: '   ' },
    { name: 'a greeting', text: 'hello there' },
    { name: 'unmatched prose', text: 'the weather is nice' }
  ])('$name falls back to the default family at low confidence', ({ text }) => {
    const route = classifyPersonalCapability(personal(text))
    expect(route.family).toBe(DEFAULT_PERSONAL_FAMILY)
    expect(route.confidence).toBe(DEFAULT_PERSONAL_CONFIDENCE)
    expect(route.confidence).toBeLessThan(0.5)
    expect(route.matched).toEqual([])
  })

  it('tolerates a non-string text at the runtime boundary', () => {
    const route = classifyPersonalCapability({ text: 123, engineId: 'personal' } as unknown as PersonalCapabilityInput)
    expect(route.family).toBe(DEFAULT_PERSONAL_FAMILY)
    expect(route.matched).toEqual([])
  })

  it('hands out a fresh default route every call (no shared mutable state)', () => {
    const first = defaultPersonalCapabilityRoute()
    first.matched.push('mutated')
    const second = defaultPersonalCapabilityRoute()
    expect(second.matched).toEqual([])
    expect(second).not.toBe(first)
  })
})

describe('classifyPersonalCapability: the engine gate', () => {
  /* Topic alone never routes: the classifier is only meaningful for the
   * personal engine, so the same personal-sounding text under the work engine
   * is out of scope by construction. */
  const personalSounding = 'plan my trip with my family and budget'

  it('routes the text when the engine is personal', () => {
    const route = classifyPersonalCapability(personal(personalSounding))
    expect(route.family).toBe('Manage')
    expect(route.confidence).toBeGreaterThan(0)
  })

  it('never routes the same text when the engine is work', () => {
    const route = classifyPersonalCapability({
      text: personalSounding,
      engineId: 'work'
    } as unknown as PersonalCapabilityInput)
    expect(route).toEqual({ family: DEFAULT_PERSONAL_FAMILY, confidence: 0, matched: [] })
  })

  it('is out of scope for work-mode company accounting too', () => {
    const route = classifyPersonalCapability({
      text: 'manage company accounting',
      engineId: 'work'
    } as unknown as PersonalCapabilityInput)
    expect(route.family).toBe(DEFAULT_PERSONAL_FAMILY)
    expect(route.confidence).toBe(0)
    expect(route.matched).toEqual([])
  })
})

describe('classifyPersonalCapability: properties', () => {
  it('is deterministic on repeated calls (no stateful regexes)', () => {
    const first = classifyPersonalCapability(personal('plan my trip'))
    const second = classifyPersonalCapability(personal('plan my trip'))
    expect(second).toEqual(first)
    for (const text of ['learn accounting', 'I feel burned out', 'hello']) {
      const once = classifyPersonalCapability(personal(text))
      for (let i = 0; i < 5; i++) {
        expect(classifyPersonalCapability(personal(text))).toEqual(once)
      }
    }
  })

  it('keeps confidence inside 0..1 for every table case', () => {
    const texts = [...ROUTING_CASES.map((c) => c.text), '', 'hello', 'manage company accounting']
    for (const text of texts) {
      const route = classifyPersonalCapability(personal(text))
      expect(route.confidence).toBeGreaterThanOrEqual(0)
      expect(route.confidence).toBeLessThanOrEqual(1)
    }
  })

  it('caps confidence below certainty however many keywords hit', () => {
    const route = classifyPersonalCapability(
      personal('plan the trip, schedule it, book it, organize the inbox, email, renew the deadline')
    )
    expect(route.family).toBe('Manage')
    expect(route.confidence).toBeLessThanOrEqual(0.95)
  })

  it('keeps matched terms to the winning family, lowercased', () => {
    const route = classifyPersonalCapability(personal('I feel burned out and want to learn accounting'))
    expect(route.family).toBe('Thrive')
    expect(route.matched).toEqual(['burned out'])
  })

  it('defines one-line guidance for every family', () => {
    expect(Object.keys(PERSONAL_FAMILY_GUIDANCE).sort()).toEqual([...PERSONAL_FAMILIES].sort())
    for (const family of PERSONAL_FAMILIES) {
      expect(PERSONAL_FAMILY_GUIDANCE[family].length).toBeGreaterThan(0)
    }
  })
})

describe('personalCapabilityHint', () => {
  it('renders family, confidence and guidance in one line', () => {
    const route = classifyPersonalCapability(personal('learn accounting'))
    const hint = personalCapabilityHint(personal('learn accounting'))
    expect(hint).toBe(renderPersonalCapabilityHint(route))
    expect(hint).toContain('Personal focus: Learn')
    expect(hint).toContain(PERSONAL_FAMILY_GUIDANCE.Learn)
  })

  it('fails open to the default family when routing throws', () => {
    const exploding = {
      engineId: 'personal',
      get text(): string {
        throw new Error('unreadable input')
      }
    } as unknown as PersonalCapabilityInput
    expect(personalCapabilityHint(exploding)).toBe(
      renderPersonalCapabilityHint(defaultPersonalCapabilityRoute())
    )
  })

  it('never throws on a null input', () => {
    expect(() => personalCapabilityHint(null as unknown as PersonalCapabilityInput)).not.toThrow()
  })
})

/* The prompt is the integration point: only the personal engine gets the
 * hint, it carries the routed family, and a failure falls back to the default
 * family rather than breaking prompt assembly. */
describe('personal capability hint in the system prompt', () => {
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
    messages: [{ id: 'm1', role: 'user', content: 'learn accounting', createdAt: '2026-01-01T00:00:00.000Z' }]
  } as unknown as Task

  const promptFor = (overrides: Partial<Task>): string =>
    buildSystemPrompt({ task: { ...task, ...overrides } as unknown as Task, workspace: 'C:\\work', settings })

  it('appends the routed family and guidance for the personal engine', () => {
    const text = promptFor({})
    expect(text).toContain('Personal focus: Learn')
    expect(text).toContain(PERSONAL_FAMILY_GUIDANCE.Learn)
  })

  it('never adds the hint to a work-engine prompt', () => {
    const text = promptFor({ mode: 'cowork' })
    expect(text).not.toContain('Personal focus:')
  })

  it('follows engineId over the legacy mode spelling', () => {
    const text = promptFor({ mode: 'chat', engineId: 'work' })
    expect(text).not.toContain('Personal focus:')
  })

  it('falls back to the default family when the message cannot be read', () => {
    const unreadable = {
      id: 'm1',
      role: 'user',
      createdAt: '2026-01-01T00:00:00.000Z',
      get content(): string {
        throw new Error('boom')
      }
    }
    const text = promptFor({ messages: [unreadable] as unknown as Task['messages'] })
    expect(text).toContain(renderPersonalCapabilityHint(defaultPersonalCapabilityRoute()))
  })

  it('uses the objective when no user message exists yet', () => {
    const text = promptFor({ messages: [], objective: 'plan my trip' })
    expect(text).toContain('Personal focus: Manage')
  })
})
