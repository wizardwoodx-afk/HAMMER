/**
 * SelfImpulse — behavioral tests for the DOM accessibility bridge
 * (`@main/a11y/dombridge`).
 *
 * The conversion is exercised against realistic CDP-style captures (flat
 * node lists with childIds, flat attribute arrays): the name-precedence
 * table, the tag→role and input-type tables, the state and action
 * derivation, transparent-tag collapsing, aria-hidden subtree dropping,
 * bounds validation and the element ceiling — and every produced tree is
 * checked against the shared structural invariants.
 */

import { describe, expect, it } from 'vitest'
import {
  buildDomSnapshot,
  domAccessibleName,
  domActionsFor,
  domAttributes,
  domRoleFor,
  domStatesFor,
  domToA11yElements
} from './dombridge'
import type { DomCapture, DomNode } from './dombridge'
import { validateA11yTree } from './tree'

// ---------------------------------------------------------------------------
// Attribute helpers
// ---------------------------------------------------------------------------

function node(attrs: string[] = [], nodeName = 'DIV'): DomNode {
  return { nodeId: 1, nodeName, attributes: attrs, childIds: [] }
}

describe('domAttributes', () => {
  it('lowercases names and keeps the first occurrence on duplicates', () => {
    const attrs = domAttributes(node(['ID', 'first', 'id', 'second', 'Data-X', 'one', 'data-x', 'two']))
    expect(attrs.get('id')).toBe('first')
    expect(attrs.get('data-x')).toBe('one')
    expect(attrs.size).toBe(2)
  })

  it('ignores a dangling trailing name', () => {
    const attrs = domAttributes(node(['id', 'x', 'orphan']))
    expect(attrs.size).toBe(1)
    expect(attrs.get('id')).toBe('x')
  })

  it('treats missing attributes as an empty map', () => {
    expect(domAttributes({ nodeId: 1, nodeName: 'DIV' }).size).toBe(0)
  })
})

describe('domAccessibleName precedence', () => {
  it('aria-label wins over everything', () => {
    expect(
      domAccessibleName(
        node(['aria-label', 'Search site', 'alt', 'an alt', 'title', 'a title', 'placeholder', 'ph', 'value', 'v']),
        domAttributes(node(['aria-label', 'Search site']))
      )
    ).toBe('Search site')
  })

  it('aria-labelledby degrades to a synthetic reference marker', () => {
    const attrs = domAttributes(node(['aria-labelledby', 'lbl1  lbl2', 'alt', 'an alt']))
    expect(domAccessibleName(node(['aria-labelledby', 'lbl1  lbl2']), attrs)).toBe('@label:lbl1 lbl2')
  })

  it('alt wins after the aria labels', () => {
    const attrs = domAttributes(node(['alt', 'A cat sleeping', 'title', 'a title']))
    expect(domAccessibleName(node(['alt', 'A cat sleeping']), attrs)).toBe('A cat sleeping')
  })

  it('title wins over placeholder and value', () => {
    const attrs = domAttributes(node(['title', 'Click me', 'placeholder', 'ph', 'value', 'v']))
    expect(domAccessibleName(node(['title', 'Click me']), attrs)).toBe('Click me')
  })

  it('placeholder wins over value', () => {
    const attrs = domAttributes(node(['placeholder', 'you@example.com', 'value', 'preset']))
    expect(domAccessibleName(node(['placeholder', 'you@example.com']), attrs)).toBe('you@example.com')
  })

  it('value is the last resort; blank fields are skipped', () => {
    const attrs = domAttributes(node(['value', 'preset']))
    expect(domAccessibleName(node(['value', 'preset']), attrs)).toBe('preset')

    const blanks = domAttributes(node(['aria-label', '   ', 'alt', '', 'title', '  ', 'placeholder', '', 'value', ' ']))
    expect(domAccessibleName(node(), blanks)).toBe('')
  })
})

// ---------------------------------------------------------------------------
// Role inference
// ---------------------------------------------------------------------------

describe('domRoleFor', () => {
  it('maps every TAG_RULES entry', () => {
    const table: ReadonlyArray<[string, string]> = [
      ['A', 'link'],
      ['BUTTON', 'button'],
      ['INPUT', 'text_field'],
      ['TEXTAREA', 'text_field'],
      ['SELECT', 'combo_box'],
      ['OPTION', 'list_item'],
      ['CHECKBOX', 'checkbox'],
      ['RADIO', 'radio_button'],
      ['LABEL', 'label'],
      ['H1', 'heading'],
      ['H2', 'heading'],
      ['H3', 'heading'],
      ['H4', 'heading'],
      ['H5', 'heading'],
      ['H6', 'heading'],
      ['P', 'paragraph'],
      ['IMG', 'image'],
      ['NAV', 'navigation'],
      ['MAIN', 'main'],
      ['ASIDE', 'complementary'],
      ['HEADER', 'banner'],
      ['FOOTER', 'content_info'],
      ['UL', 'list'],
      ['OL', 'list'],
      ['LI', 'list_item'],
      ['TABLE', 'table'],
      ['TR', 'table_row'],
      ['TH', 'column_header'],
      ['TD', 'table_cell'],
      ['FORM', 'form'],
      ['DIALOG', 'dialog'],
      ['TAB', 'tab'],
      ['TABLIST', 'tab_list'],
      ['TABPANEL', 'tab_panel'],
      ['PROGRESS', 'progress_bar'],
      ['VIDEO', 'video'],
      ['AUDIO', 'audio'],
      ['CANVAS', 'canvas'],
      ['SVG', 'graphic']
    ]
    for (const [tag, role] of table) {
      expect(domRoleFor(node([], tag), new Map())).toBe(role)
    }
  })

  it('refines INPUT by its type attribute (20 cases)', () => {
    const inputRoles: ReadonlyArray<[string, string]> = [
      ['text', 'text_field'],
      ['search', 'search_box'],
      ['email', 'text_field'],
      ['password', 'password_field'],
      ['number', 'spin_button'],
      ['tel', 'text_field'],
      ['url', 'text_field'],
      ['date', 'date_field'],
      ['datetime-local', 'date_field'],
      ['month', 'date_field'],
      ['week', 'date_field'],
      ['time', 'time_field'],
      ['range', 'slider'],
      ['color', 'color_chooser'],
      ['file', 'file_chooser'],
      ['checkbox', 'checkbox'],
      ['radio', 'radio_button'],
      ['submit', 'push_button'],
      ['button', 'push_button'],
      ['reset', 'push_button'],
      ['hidden', 'unknown']
    ]
    for (const [type, role] of inputRoles) {
      const attrs = domAttributes(node(['type', type]))
      expect(domRoleFor(node(['type', type], 'INPUT'), attrs)).toBe(role)
    }
    // A missing or unknown type degrades to text_field.
    expect(domRoleFor(node([], 'INPUT'), new Map())).toBe('text_field')
    expect(domRoleFor(node(['type', 'teleport'], 'INPUT'), domAttributes(node(['type', 'teleport'])))).toBe(
      'text_field'
    )
  })

  it('an explicit aria role overrides the tag', () => {
    const attrs = domAttributes(node(['role', 'Alert Dialog']))
    expect(domRoleFor(node(['role', 'Alert Dialog'], 'DIV'), attrs)).toBe('alert_dialog')
    // Even over an INPUT's type.
    const switchInput = domAttributes(node(['type', 'text', 'role', 'switch']))
    expect(domRoleFor(node(['type', 'text', 'role', 'switch'], 'INPUT'), switchInput)).toBe('switch')
    // A blank role falls through to the tag rules.
    expect(domRoleFor(node(['role', '  '], 'BUTTON'), domAttributes(node(['role', '  '])))).toBe('button')
  })

  it('unknown tags map to unknown', () => {
    expect(domRoleFor(node([], 'CUSTOM-ELEMENT'), new Map())).toBe('unknown')
    expect(domRoleFor({ nodeId: 1 }, new Map())).toBe('unknown')
  })
})

// ---------------------------------------------------------------------------
// State derivation
// ---------------------------------------------------------------------------

describe('domStatesFor', () => {
  it('marks interactive tags focusable unless disabled', () => {
    expect(domStatesFor(node([], 'BUTTON'), new Map())).toEqual(['focusable'])
    expect(domStatesFor(node(['disabled', ''], 'BUTTON'), domAttributes(node(['disabled', ''])))).toEqual([
      'disabled'
    ])
    expect(domStatesFor(node(['aria-disabled', 'true'], 'BUTTON'), domAttributes(node(['aria-disabled', 'true'])))).toEqual([
      'disabled'
    ])
    expect(domStatesFor(node(['aria-readonly', 'true'], 'INPUT'), domAttributes(node(['aria-readonly', 'true'])))).toEqual(
      ['disabled', 'editable']
    )
  })

  it('non-interactive tags need an explicit aria role to be focusable', () => {
    expect(domStatesFor(node([], 'P'), new Map())).toEqual([])
    // An aria role makes an otherwise unknown tag interactive…
    const withRole = domAttributes(node(['role', 'button']))
    expect(domStatesFor(node(['role', 'button'], 'DIV'), withRole)).toEqual(['focusable'])
    // …but a tag that already has a (non-interactive) rule keeps its rule.
    expect(domStatesFor(node(['role', 'button'], 'P'), withRole)).toEqual([])
  })

  it('derives focused, editable, checked, selected and expanded', () => {
    expect(
      domStatesFor(node(['autofocus', ''], 'INPUT'), domAttributes(node(['autofocus', ''])))
    ).toEqual(['focusable', 'focused', 'editable'])
    expect(domStatesFor(node([], 'TEXTAREA'), new Map())).toEqual(['focusable', 'editable'])
    expect(domStatesFor(node([], 'P'), new Map())).toEqual([])

    expect(domStatesFor(node(['checked', ''], 'INPUT'), domAttributes(node(['checked', ''])))).toEqual([
      'focusable',
      'editable',
      'checked'
    ])
    // aria-checked applies regardless of the role.
    expect(
      domStatesFor(node(['aria-checked', 'true'], 'DIV'), domAttributes(node(['aria-checked', 'true'])))
    ).toEqual(['checked'])
    const ariaChecked = domAttributes(node(['aria-checked', 'true', 'role', 'checkbox']))
    expect(domStatesFor(node(['aria-checked', 'true', 'role', 'checkbox'], 'DIV'), ariaChecked)).toEqual([
      'focusable',
      'checked'
    ])

    const selected = domAttributes(node(['selected', '']))
    expect(domStatesFor(node(['selected', ''], 'OPTION'), selected)).toEqual(['focusable', 'selected'])
    const ariaSelected = domAttributes(node(['aria-selected', 'true', 'role', 'option']))
    expect(domStatesFor(node(['aria-selected', 'true', 'role', 'option'], 'DIV'), ariaSelected)).toEqual([
      'focusable',
      'selected'
    ])

    const expanded = domAttributes(node(['aria-expanded', 'true', 'role', 'button']))
    expect(domStatesFor(node(['aria-expanded', 'true', 'role', 'button'], 'DIV'), expanded)).toEqual([
      'focusable',
      'expanded'
    ])
    expect(
      domStatesFor(node(['aria-expanded', 'false'], 'DIV'), domAttributes(node(['aria-expanded', 'false'])))
    ).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Action derivation
// ---------------------------------------------------------------------------

describe('domActionsFor', () => {
  it('activators: button, link, push_button and tab', () => {
    expect(domActionsFor('button', ['focusable'])).toEqual(['activate', 'focus'])
    expect(domActionsFor('link', ['focusable'])).toEqual(['activate', 'focus'])
    expect(domActionsFor('push_button', ['focusable'])).toEqual(['activate', 'focus'])
    expect(domActionsFor('tab', ['focusable'])).toEqual(['activate', 'focus'])
  })

  it('editables get set_value', () => {
    expect(domActionsFor('text_field', ['editable', 'focusable'])).toEqual(['focus', 'set_value'])
    expect(domActionsFor('search_box', ['editable'])).toEqual(['focus', 'set_value'])
    // Without the editable state a field only offers focus.
    expect(domActionsFor('text_field', ['focusable'])).toEqual(['focus'])
    expect(domActionsFor('text_field', [])).toEqual([])
  })

  it('toggle shapes', () => {
    expect(domActionsFor('checkbox', ['focusable'])).toEqual(['toggle', 'focus'])
    expect(domActionsFor('radio_button', ['focusable'])).toEqual(['toggle', 'focus'])
    expect(domActionsFor('switch', ['focusable'])).toEqual(['toggle', 'focus'])
  })

  it('selection shapes', () => {
    expect(domActionsFor('combo_box', ['focusable'])).toEqual(['select', 'focus'])
    expect(domActionsFor('list_item', ['focusable'])).toEqual(['select', 'focus'])
    expect(domActionsFor('option', ['focusable'])).toEqual(['select', 'focus'])
  })

  it('anything merely focusable offers focus; statics offer nothing', () => {
    expect(domActionsFor('heading', ['focusable'])).toEqual(['focus'])
    expect(domActionsFor('paragraph', [])).toEqual([])
    expect(domActionsFor('image', [])).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Fixture capture
// ---------------------------------------------------------------------------

let nextId = 100

function el(
  nodeName: string,
  attrs: Record<string, string>,
  childIds: number[] = [],
  bounds?: DomNode['bounds']
): DomNode {
  const flat: string[] = []
  for (const [k, v] of Object.entries(attrs)) {
    flat.push(k, v)
  }
  const id = ++nextId
  return { nodeId: id, nodeName, attributes: flat, childIds, bounds }
}

/** A realistic login page: html → head/style → body → heading, form, link… */
function loginPage(): DomCapture {
  const nodes: DomNode[] = []
  const nameByIndex: string[] = []
  const ids = new Map<string, number>()
  const childNames = new Map<string, string[]>()

  function add(
    name: string,
    nodeName: string,
    attrs: Record<string, string> = {},
    kids: string[] = [],
    bounds?: DomNode['bounds']
  ): void {
    ids.set(name, nodes.length + 1)
    nameByIndex.push(name)
    childNames.set(name, kids)
    const flat: string[] = []
    for (const [k, v] of Object.entries(attrs)) flat.push(k, v)
    nodes.push({ nodeId: nodes.length + 1, nodeName, attributes: flat, childIds: [], bounds })
  }

  function addText(name: string, value: string): void {
    ids.set(name, nodes.length + 1)
    nameByIndex.push(name)
    childNames.set(name, [])
    nodes.push({
      nodeId: nodes.length + 1,
      nodeType: 3,
      nodeName: '#text',
      nodeValue: value,
      attributes: [],
      childIds: []
    })
  }

  add('html', 'HTML', {}, ['head', 'body'])
  add('head', 'HEAD', {}, ['style'])
  add('style', 'STYLE')
  add('body', 'BODY', {}, ['h1', 'form', 'link', 'button', 'img', 'hidden', 'span'])
  add('h1', 'H1', { 'aria-label': 'Sign in' }, ['h1Text'])
  addText('h1Text', 'Sign in')
  add('form', 'FORM', { 'aria-label': 'Login form' }, ['label', 'email', 'checkbox'])
  add('label', 'LABEL', { for: 'email' }, ['labelText'])
  addText('labelText', 'Email address')
  add('email', 'INPUT', { type: 'email', placeholder: 'you@example.com', value: 'preset' })
  add('checkbox', 'INPUT', { type: 'checkbox', checked: '' })
  add('link', 'A', { href: '/signup' }, ['linkText'])
  addText('linkText', 'Create one')
  add('button', 'BUTTON', { 'aria-label': 'Continue' }, [], { x: 1, y: 2, w: 10, h: 20 })
  add('img', 'IMG', { alt: 'A cat sleeping' })
  add('hidden', 'DIV', { 'aria-hidden': 'true' }, ['hiddenButton'])
  add('hiddenButton', 'BUTTON', { 'aria-label': 'Hidden' })
  add('span', 'SPAN', {}, ['spanText'], { x: 0, y: Number.NaN, w: 5, h: 5 })
  addText('spanText', 'plain')

  for (let i = 0; i < nodes.length; i++) {
    const kids = childNames.get(nameByIndex[i]) ?? []
    nodes[i].childIds = kids.map((kid) => {
      const id = ids.get(kid)
      if (id === undefined) throw new Error(`fixture bug: unknown child ${kid}`)
      return id
    })
  }
  return { target: 'Example — Sign in', captureMs: 12.6, nodes }
}

// ---------------------------------------------------------------------------
// Tree conversion
// ---------------------------------------------------------------------------

describe('domToA11yElements', () => {
  it('converts the hierarchy, collapsing transparent tags and text nodes', () => {
    const elements = domToA11yElements(loginPage())
    // Document order (depth-first pre-order): html, body, h1, form, label,
    // email, checkbox, link, button, img, span.
    expect(elements.map((e) => e.role)).toEqual([
      'unknown', // html
      'unknown', // body
      'heading',
      'form',
      'label',
      'text_field',
      'checkbox',
      'link',
      'button',
      'image',
      'unknown' // span
    ])
    // The head/style wrappers are collapsed: only html and body remain above.
    expect(elements[0].parent).toBeNull()
    expect(elements[0].depth).toBe(0)
    expect(elements[1].role).toBe('unknown') // body
    expect(elements[1].parent).toBe(elements[0].ref)
    expect(elements[1].depth).toBe(1)
    // The heading and the form hang off the body.
    expect(elements[2].parent).toBe(elements[1].ref)
    expect(elements[2].depth).toBe(2)
    expect(elements[2].name).toBe('Sign in')
    // The label and inputs hang off the form (depth 3).
    const formEl = elements[3]
    expect(formEl.name).toBe('Login form')
    expect(elements[4].parent).toBe(formEl.ref)
    expect(elements[4].depth).toBe(3)
    // Refs compose at depth ≥ 2.
    expect(elements[2].ref.startsWith(elements[1].ref + '_')).toBe(true)
    expect(elements[4].ref.startsWith(formEl.ref + '_')).toBe(true)
    // Every produced list satisfies the structural invariants.
    expect(validateA11yTree(elements).ok).toBe(true)
  })

  it('drops aria-hidden subtrees entirely', () => {
    const elements = domToA11yElements(loginPage())
    expect(elements.some((e) => e.name === 'Hidden')).toBe(false)
    expect(elements.some((e) => e.parent === null && e.role === 'button')).toBe(false)
  })

  it('derives names, values and states through the tables', () => {
    const elements = domToA11yElements(loginPage())
    const byName = new Map(elements.map((e) => [e.name, e]))
    expect(byName.get('you@example.com')?.role).toBe('text_field')
    expect(byName.get('you@example.com')?.value).toBe('preset')
    expect(byName.get('you@example.com')?.states).toEqual(['focusable', 'editable'])
    expect(byName.get('you@example.com')?.actions).toEqual(['focus', 'set_value'])

    const unnamedCheckbox = elements.find((e) => e.role === 'checkbox')
    // A checkbox is a toggle, never editable text — the state table
    // excludes it from the editable family.
    expect(unnamedCheckbox?.states).toEqual(['focusable', 'checked'])
    expect(unnamedCheckbox?.actions).toEqual(['toggle', 'focus'])
    expect(byName.get('A cat sleeping')?.role).toBe('image')
    expect(byName.get('Continue')?.actions).toEqual(['activate', 'focus'])
    expect(byName.get('Create one')?.actions).toEqual(['activate', 'focus'])
  })

  it('passes valid bounds through and rejects non-finite ones', () => {
    const elements = domToA11yElements(loginPage())
    const byName = new Map(elements.map((e) => [e.name, e]))
    expect(byName.get('Continue')?.bounds).toEqual({ x: 1, y: 2, w: 10, h: 20 })
    // The span carries bounds with a NaN y → dropped to null.
    const span = elements.find((e) => e.role === 'unknown' && e.parent !== null)
    expect(span?.bounds).toBeNull()

    const negative = el('BUTTON', { 'aria-label': 'B' }, [], { x: 0, y: 0, w: -1, h: 5 })
    const truncated = domToA11yElements({ target: 't', captureMs: 0, nodes: [negative] })
    expect(truncated[0].bounds).toBeNull()
  })

  it('truncates at the element ceiling in breadth-first order', () => {
    const elements = domToA11yElements(loginPage(), { maxElements: 4 })
    expect(elements).toHaveLength(4)
    expect(elements.map((e) => e.role)).toEqual(['unknown', 'unknown', 'heading', 'form'])
  })

  it('seeds from the first element node when no document-ish root exists', () => {
    const capture: DomCapture = {
      target: 'Fragment',
      captureMs: 1,
      nodes: [el('BUTTON', { 'aria-label': 'Solo' }), el('P', {}, [])]
    }
    const elements = domToA11yElements(capture)
    expect(elements).toHaveLength(1)
    expect(elements[0].role).toBe('button')
    expect(elements[0].name).toBe('Solo')
  })

  it('labels elements with the application option over the capture target', () => {
    const defaultLabel = domToA11yElements(loginPage())
    expect(defaultLabel.every((e) => e.application === 'Example — Sign in')).toBe(true)
    const custom = domToA11yElements(loginPage(), { application: 'Chromium' })
    expect(custom.every((e) => e.application === 'Chromium')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Snapshot building
// ---------------------------------------------------------------------------

describe('buildDomSnapshot', () => {
  it('builds a valid snapshot with the dom bridge identity', () => {
    const snapshot = buildDomSnapshot(loginPage())
    expect(snapshot.bridge).toBe('dom')
    expect(snapshot.target).toBe('Example — Sign in')
    expect(snapshot.id.startsWith('a11_')).toBe(true)
    expect(snapshot.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)
    expect(snapshot.captureMs).toBe(13) // Math.round(12.6)
    expect(snapshot.visionAssisted).toBe(false)
    expect(validateA11yTree(snapshot.elements).ok).toBe(true)
    expect(snapshot.elements).toHaveLength(11)
  })

  it('clamps negative capture timings to zero', () => {
    const snapshot = buildDomSnapshot({ ...loginPage(), captureMs: -5 })
    expect(snapshot.captureMs).toBe(0)
  })

  it('refuses captures where everything is hidden', () => {
    const hidden = el('DIV', { 'aria-hidden': 'true' }, [])
    expect(() => buildDomSnapshot({ target: 'Empty', captureMs: 1, nodes: [hidden] })).toThrowError(
      /at least one node/
    )
  })
})

// ---------------------------------------------------------------------------
// Hostile capture shapes
// ---------------------------------------------------------------------------

describe('cyclic captures', () => {
  it('terminates on a transparent-node cycle instead of looping forever', () => {
    // SCRIPT is transparent: its only child is itself. Before the visited
    // guard this loop never produced a raw node and never ended.
    const capture: DomCapture = {
      target: 'Cycle',
      captureMs: 1,
      nodes: [{ nodeId: 1, nodeName: 'SCRIPT', childIds: [1] }]
    }
    expect(() => domToA11yElements(capture)).toThrowError(/at least one node/)
  })

  it('emits a shared subtree once instead of failing on a duplicate key', () => {
    const capture: DomCapture = {
      target: 'Dag',
      captureMs: 1,
      nodes: [
        { nodeId: 1, nodeName: 'HTML', childIds: [2, 3] },
        { nodeId: 2, nodeName: 'DIV', childIds: [4] },
        { nodeId: 3, nodeName: 'DIV', childIds: [4] },
        { nodeId: 4, nodeName: 'BUTTON', childIds: [] }
      ]
    }
    const elements = domToA11yElements(capture)
    expect(elements.filter((el) => el.role === 'button')).toHaveLength(1)
    expect(validateA11yTree(elements).ok).toBe(true)
  })
})
