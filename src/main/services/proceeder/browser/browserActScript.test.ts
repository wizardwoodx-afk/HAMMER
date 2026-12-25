// @vitest-environment happy-dom
/**
 * The injected act script runs inside the page. These tests execute the real
 * script string against a DOM and pin the fallbacks that must not throw.
 */
import { describe, expect, it } from 'vitest'
import { buildActScript } from './headlessElectron'

interface ActOutcome {
  ok: boolean
  error?: string
}

function runAct(input: Parameters<typeof buildActScript>[0]): ActOutcome {
  // eslint-disable-next-line no-new-func
  return new Function(`return ${buildActScript(input)}`)() as ActOutcome
}

describe('injected browser act script', () => {
  it('falls back to form.submit() when requestSubmit rejects a non-submitter', () => {
    document.body.innerHTML = '<form><input type="text" /></form>'
    const form = document.querySelector('form') as HTMLFormElement
    const calls: string[] = []
    form.requestSubmit = () => {
      calls.push('requestSubmit')
      throw new TypeError('element is not a submit button')
    }
    form.submit = () => {
      calls.push('submit')
    }
    const outcome = runAct({ action: 'submit', selector: 'input' })
    expect(outcome.ok).toBe(true)
    expect(calls).toEqual(['requestSubmit', 'submit'])
  })

  it('fills a contenteditable element instead of crashing on the input setter', () => {
    document.body.innerHTML = '<div contenteditable="true" role="textbox"></div>'
    const outcome = runAct({ action: 'fill', selector: 'div', value: 'hello' })
    expect(outcome.ok).toBe(true)
    expect(document.querySelector('div')?.textContent).toBe('hello')
  })

  it('fills a regular input and still dispatches input/change events', () => {
    document.body.innerHTML = '<input type="text" />'
    const events: string[] = []
    const input = document.querySelector('input') as HTMLInputElement
    input.addEventListener('input', () => events.push('input'))
    input.addEventListener('change', () => events.push('change'))
    const outcome = runAct({ action: 'fill', selector: 'input', value: 'world' })
    expect(outcome.ok).toBe(true)
    expect(input.value).toBe('world')
    expect(events).toEqual(['input', 'change'])
  })
})
