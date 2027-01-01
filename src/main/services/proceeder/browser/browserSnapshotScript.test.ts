// @vitest-environment happy-dom
/**
 * The injected snapshot script runs inside the page: whatever it reads lands
 * in the snapshot handed to the planner model. These tests execute the real
 * script string against a DOM and pin what it must never read.
 */
import { describe, expect, it } from 'vitest'
import { BROWSER_SNAPSHOT_SCRIPT } from './headlessElectron'

interface RawSnapshot {
  url: string
  title: string
  text: string
  elements: Array<{ ref: string; role: string; name: string; selector: string }>
}

function runSnapshot(): RawSnapshot {
  // eslint-disable-next-line no-new-func
  const snapshot = new Function(`return ${BROWSER_SNAPSHOT_SCRIPT}`)() as RawSnapshot
  return snapshot
}

describe('injected browser snapshot script', () => {
  it('never reads the value of a password field', () => {
    document.body.innerHTML = '<input type="password" value="hunter2-secret" />'
    const snapshot = runSnapshot()
    expect(snapshot.elements).toHaveLength(1)
    expect(snapshot.elements[0]?.name).toBe('password')
    expect(JSON.stringify(snapshot)).not.toContain('hunter2-secret')
  })

  it('keeps ordinary input values as names (they label the element)', () => {
    document.body.innerHTML =
      '<input type="text" value="search term" /><button>Go</button>'
    const snapshot = runSnapshot()
    expect(snapshot.elements.map((element) => element.name)).toEqual(['search term', 'Go'])
  })

  it('marks one-time-code fields as password-ish so acts on them are blocked', () => {
    document.body.innerHTML =
      '<input type="text" autocomplete="one-time-code" placeholder="Enter code" />'
    const snapshot = runSnapshot()
    expect(snapshot.elements).toHaveLength(1)
    expect(snapshot.elements[0]?.name).toMatch(/password/i)
  })
})
