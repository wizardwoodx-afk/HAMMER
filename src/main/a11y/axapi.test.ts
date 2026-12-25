/**
 * SelfImpulse — behavioral tests for the macOS Accessibility bridge
 * (`@main/a11y/axapi`).
 *
 * The bridge generates real JXA (osascript JavaScript), so the generated
 * scripts are held to their exact markers and escaping rules; the line
 * parser is driven with a realistic Safari capture (window → toolbar /
 * web area → article → controls) including subrole-based role resolution;
 * and the action port is checked per action kind, including the two
 * refusals (click, scroll) that would steal the user's foreground.
 */

import { describe, expect, it } from 'vitest'
import {
  AX_BEGIN_MARKER,
  AX_END_MARKER,
  AX_ERROR_MARKER,
  AX_OK_MARKER,
  axActionsFor,
  axBoundsFor,
  axRoleToUnified,
  axStatesFor,
  buildAxActionScript,
  buildAxSnapshot,
  buildAxSnapshotScript,
  escapeJavaScriptString,
  parseAxOutput,
  spawnOsascript
} from './axapi'
import { AxActionPort, AxClient } from './axapi'
import type { AxElementLine } from './axapi'

// ---------------------------------------------------------------------------
// JXA string escaping
// ---------------------------------------------------------------------------

describe('escapeJavaScriptString', () => {
  it('escapes single quotes and backslashes', () => {
    expect(escapeJavaScriptString("John's app")).toBe("John\\'s app")
    expect(escapeJavaScriptString('a\\b')).toBe('a\\\\b')
    expect(escapeJavaScriptString("it\\'s")).toBe("it\\\\\\'s")
  })

  it('flattens line breaks into single spaces', () => {
    expect(escapeJavaScriptString('line1\nline2')).toBe('line1 line2')
    expect(escapeJavaScriptString('line1\r\nline2')).toBe('line1 line2')
    expect(escapeJavaScriptString('a\n\nb')).toBe('a b')
  })

  it('leaves everything else untouched', () => {
    expect(escapeJavaScriptString('plain "double" quotes')).toBe('plain "double" quotes')
    expect(escapeJavaScriptString('')).toBe('')
  })
})

// ---------------------------------------------------------------------------
// Script generation
// ---------------------------------------------------------------------------

describe('buildAxSnapshotScript', () => {
  it('targets System Events and walks uiElements()', () => {
    const script = buildAxSnapshotScript({ application: 'Safari' })
    expect(script).toContain("Application('System Events')")
    expect(script).toContain('se.processes()')
    expect(script).toContain('el.uiElements()')
    expect(script).toContain('JSON.stringify(describe(el, path, parentPath))')
    expect(script).toContain(`out.push('${AX_BEGIN_MARKER}');`)
    expect(script).toContain(`out.push('${AX_END_MARKER}');`)
    expect(script).toContain(AX_ERROR_MARKER + 'no process named')
    expect(script).toContain("walk(win, '0', '', 0);")
    expect(script.trimEnd().endsWith('run()')).toBe(true)
  })

  it('escapes the application name and window title into the literals', () => {
    const script = buildAxSnapshotScript({
      application: "John's App",
      windowTitle: "Main \"Page\"\nTwo"
    })
    expect(script).toContain("var wanted = 'John\\'s App';")
    expect(script).toContain("var title = 'Main \"Page\" Two';")
  })

  it('interpolates clamped element and depth limits', () => {
    expect(buildAxSnapshotScript({ application: 'A', maxElements: 40, maxDepth: 3 })).toContain(
      'var maxElements = 40;'
    )
    expect(buildAxSnapshotScript({ application: 'A', maxElements: 40, maxDepth: 3 })).toContain(
      'var maxDepth = 3;'
    )
    // Clamped from below: elements at 16, depth at 1; defaults 2000/24.
    expect(buildAxSnapshotScript({ application: 'A', maxElements: 1, maxDepth: 0 })).toContain(
      'var maxElements = 16;'
    )
    expect(buildAxSnapshotScript({ application: 'A', maxElements: 1, maxDepth: 0 })).toContain(
      'var maxDepth = 1;'
    )
    expect(buildAxSnapshotScript({ application: 'A' })).toContain('var maxElements = 2000;')
    expect(buildAxSnapshotScript({ application: 'A' })).toContain('var maxDepth = 24;')
  })
})

describe('buildAxActionScript', () => {
  it('resolves the element by path and applies each action kind', () => {
    const activate = buildAxActionScript('activate', 'Safari', '0.0.1', '')
    expect(activate).toContain("var appName = 'Safari';")
    expect(activate).toContain("var elPath = '0.0.1';")
    expect(activate).toContain("var action = 'activate';")
    expect(activate).toContain("acts.indexOf('AXPress') < 0")
    expect(activate).toContain('el.press();')

    const set = buildAxActionScript('set_value', 'Safari', '0.2', 'typed text')
    expect(set).toContain("var value = 'typed text';")
    expect(set).toContain('el.value = value;')

    const select = buildAxActionScript('select', 'Safari', '0.9', '')
    expect(select).toContain('el.selected = true;')

    const toggle = buildAxActionScript('toggle', 'Safari', '0.3', '')
    expect(toggle).toContain("var action = 'toggle';")
    expect(toggle).toContain('el.press();')

    const focus = buildAxActionScript('focus', 'Safari', '0.2', '')
    expect(focus).toContain('el.focused = true;')

    expect(activate).toContain(`return '${AX_OK_MARKER}';`)
    expect(buildAxActionScript('teleport', 'Safari', '0', '')).toContain(
      "'unsupported action ' + action"
    )
  })

  it('escapes the application name and element path', () => {
    const script = buildAxActionScript('activate', "John's App", "0.1'2", '')
    expect(script).toContain("var appName = 'John\\'s App';")
    expect(script).toContain("var elPath = '0.1\\'2';")
  })
})

// ---------------------------------------------------------------------------
// Fixture: a realistic Safari capture
// ---------------------------------------------------------------------------

function axLine(spec: {
  path: string
  parent: string
  role: string
  subrole?: string
  name?: string
  value?: string
  help?: string
  pos?: { x: number; y: number } | null
  size?: { w: number; h: number } | null
  actions?: string[]
  enabled?: boolean
  focused?: boolean
  selected?: boolean
  expanded?: boolean
}): string {
  return JSON.stringify({
    path: spec.path,
    parent: spec.parent,
    role: spec.role,
    subrole: spec.subrole ?? '',
    name: spec.name ?? '',
    value: spec.value ?? '',
    help: spec.help ?? '',
    pos: spec.pos ?? null,
    size: spec.size ?? null,
    actions: spec.actions ?? [],
    enabled: spec.enabled ?? true,
    focused: spec.focused ?? false,
    selected: spec.selected ?? false,
    expanded: spec.expanded ?? false
  })
}

function safariLines(): string[] {
  return [
    'osascript: loading…', // noise before the payload
    '',
    AX_BEGIN_MARKER,
    '__AX_META__{"application":"Safari","pid":501,"window":"Safari — Start"}',
    axLine({ path: '0', parent: '', role: 'AXWindow', name: 'Safari — Start', pos: { x: 0, y: 0 }, size: { w: 1024, h: 700 } }),
    axLine({ path: '0.0', parent: '0', role: 'AXGroup', pos: { x: 0, y: 0 }, size: { w: 1024, h: 40 } }),
    axLine({ path: '0.0.0', parent: '0.0', role: 'AXButton', name: 'Back', actions: ['AXPress'], pos: { x: 4, y: 4 }, size: { w: 28, h: 28 } }),
    axLine({ path: '0.0.1', parent: '0.0', role: 'AXButton', name: 'Forward', actions: ['AXPress'], enabled: false, pos: { x: 36, y: 4 }, size: { w: 28, h: 28 } }),
    axLine({ path: '0.1', parent: '0', role: 'AXWebArea', pos: { x: 0, y: 40 }, size: { w: 1024, h: 620 } }),
    axLine({ path: '0.1.0', parent: '0.1', role: 'AXGroup', name: 'Article' }),
    axLine({ path: '0.1.0.0', parent: '0.1.0', role: 'AXHeading', name: 'Welcome' }),
    axLine({ path: '0.1.0.1', parent: '0.1.0', role: 'AXLink', name: 'Read more', actions: ['AXPress'] }),
    axLine({ path: '0.2', parent: '0', role: 'AXTextField', name: 'Search', value: 'query', actions: ['AXSetValue'], focused: true, pos: { x: 800, y: 4 }, size: { w: 200, h: 28 } }),
    axLine({ path: '0.3', parent: '0', role: 'AXCheckBox', name: 'Sync bookmarks', actions: ['AXPress'], selected: true }),
    axLine({ path: '0.4', parent: '0', role: 'AXSlider', name: 'Volume', actions: ['AXSetValue'], value: '0.5' }),
    axLine({ path: '0.5', parent: '0', role: 'AXStaticText', name: '', value: 'Status: ok' }),
    axLine({ path: '0.6', parent: '0', role: 'AXButton', subrole: 'AXTabButton', name: 'Home tab', actions: ['AXPress'] }),
    axLine({ path: '0.7', parent: '0', role: 'AXRadioButton', name: 'Dark mode', actions: ['AXPress'] }),
    axLine({ path: '0.8', parent: '0', role: 'AXList', name: 'Bookmarks' }),
    axLine({ path: '0.9', parent: '0', role: 'AXPopUpButton', name: 'Font' }),
    axLine({ path: '0.10', parent: '0', role: 'AXMenuBar' }),
    axLine({ path: '0.11', parent: '0.10', role: 'AXMenuItem', name: 'File', actions: ['AXPress'] }),
    axLine({ path: '0.12', parent: '0', role: 'AXImage', name: 'Logo' }),
    axLine({ path: '0.13', parent: '0', role: 'AXTextArea', name: 'Notes', value: 'hello', actions: ['AXSetValue'] }),
    axLine({ path: '0.14', parent: '0', role: 'AXProgressIndicator', name: 'Loading' }),
    axLine({ path: '0.15', parent: '0', role: 'AXScrollArea' }),
    axLine({ path: '0.16', parent: '0', role: 'AXOutline', name: 'Sources' }),
    axLine({ path: '0.16.0', parent: '0.16', role: 'AXOutlineItem', name: 'Bookmarks bar', actions: ['AXPress'], expanded: true }),
    axLine({ path: '0.17', parent: '0', role: 'AXHelpTag', name: 'A tooltip' }),
    axLine({ path: '0.18', parent: '0', role: 'AXSplitter' }),
    AX_END_MARKER,
    '' // noise after the payload
  ]
}

describe('parseAxOutput', () => {
  it('parses the meta line and every element, ignoring noise', () => {
    const { meta, elements } = parseAxOutput(safariLines())
    expect(meta).toEqual({ application: 'Safari', pid: 501, window: 'Safari — Start' })
    expect(elements).toHaveLength(26)

    const win = elements[0]
    expect(win.path).toBe('0')
    expect(win.parent).toBe('')
    expect(win.role).toBe('AXWindow')
    expect(win.pos).toEqual({ x: 0, y: 0 })
    expect(win.size).toEqual({ w: 1024, h: 700 })

    const back = elements.find((el) => el.name === 'Back')
    expect(back?.actions).toEqual(['AXPress'])
    expect(back?.enabled).toBe(true)
    const forward = elements.find((el) => el.name === 'Forward')
    expect(forward?.enabled).toBe(false)

    const tab = elements.find((el) => el.path === '0.6')
    expect(tab?.subrole).toBe('AXTabButton')
    const treeItem = elements.find((el) => el.path === '0.16.0')
    expect(treeItem?.expanded).toBe(true)
  })

  it('defaults absent fields instead of rejecting (actions are required)', () => {
    const { elements } = parseAxOutput([
      AX_BEGIN_MARKER,
      '__AX_META__{}',
      JSON.stringify({ path: '0', parent: '', role: 'AXButton', actions: [] }),
      AX_END_MARKER
    ])
    expect(elements).toHaveLength(1)
    expect(elements[0].name).toBe('')
    expect(elements[0].value).toBe('')
    expect(elements[0].help).toBe('')
    expect(elements[0].subrole).toBe('')
    expect(elements[0].pos).toBeNull()
    expect(elements[0].size).toBeNull()
    expect(elements[0].actions).toEqual([])
    expect(elements[0].enabled).toBe(false)
    expect(elements[0].focused).toBe(false)
    expect(elements[0].selected).toBe(false)
    expect(elements[0].expanded).toBe(false)
    // The actions field itself is mandatory.
    const noActions = JSON.stringify({ path: '0', parent: '', role: 'AXButton' })
    expect(() =>
      parseAxOutput([AX_BEGIN_MARKER, '__AX_META__{}', noActions, AX_END_MARKER])
    ).toThrowError(/actions must be an array/)
  })

  it('filters non-string action entries but requires an array', () => {
    const { elements } = parseAxOutput([
      AX_BEGIN_MARKER,
      '__AX_META__{}',
      JSON.stringify({ path: '0', parent: '', role: 'AXButton', actions: ['AXPress', 7, null] }),
      AX_END_MARKER
    ])
    expect(elements[0].actions).toEqual(['AXPress'])

    const badActions = JSON.stringify({ path: '0', parent: '', role: 'AXButton', actions: 'AXPress' })
    expect(() =>
      parseAxOutput([AX_BEGIN_MARKER, '__AX_META__{}', badActions, AX_END_MARKER])
    ).toThrowError(/actions must be an array/)
  })

  it('surfaces the script error marker as CU_PAGE_GONE', () => {
    expect(() =>
      parseAxOutput([AX_BEGIN_MARKER, `${AX_ERROR_MARKER}no process named Foo`, AX_END_MARKER])
    ).toThrowError(/ax capture failed: no process named Foo/)
  })

  it('requires a meta line and at least one element', () => {
    expect(() =>
      parseAxOutput([AX_BEGIN_MARKER, axLine({ path: '0', parent: '', role: 'AXWindow' }), AX_END_MARKER])
    ).toThrowError(/no meta line/)
    expect(() => parseAxOutput([AX_BEGIN_MARKER, '__AX_META__{}', AX_END_MARKER])).toThrowError(
      /no elements/
    )
    // A meta line outside the marker frame is noise.
    expect(() =>
      parseAxOutput([
        '__AX_META__{"application":"A"}',
        AX_BEGIN_MARKER,
        axLine({ path: '0', parent: '', role: 'AXWindow' }),
        AX_END_MARKER
      ])
    ).toThrowError(/no meta line/)
  })

  it('reports malformed JSON lines', () => {
    expect(() =>
      parseAxOutput([AX_BEGIN_MARKER, '__AX_META__{}', '{"path": "0"', AX_END_MARKER])
    ).toThrowError()
  })
})

// ---------------------------------------------------------------------------
// Role mapping
// ---------------------------------------------------------------------------

describe('axRoleToUnified', () => {
  it('maps 28 AX roles and subroles to the unified vocabulary', () => {
    const table: ReadonlyArray<[string, string]> = [
      ['AXApplication', 'application'],
      ['AXButton', 'button'],
      ['AXCheckBox', 'checkbox'],
      ['AXRadioButton', 'radio_button'],
      ['AXTextField', 'text_field'],
      ['AXSecureTextField', 'text_field'],
      ['AXTextArea', 'text_area'],
      ['AXStaticText', 'text'],
      ['AXHeading', 'heading'],
      ['AXLink', 'link'],
      ['AXImage', 'image'],
      ['AXGroup', 'grouping'],
      ['AXWindow', 'window'],
      ['AXSheet', 'dialog'],
      ['AXDialog', 'dialog'],
      ['AXDrawer', 'panel'],
      ['AXMenu', 'menu'],
      ['AXMenuBar', 'menu_bar'],
      ['AXMenuItem', 'menu_item'],
      ['AXPopUpButton', 'combo_box'],
      ['AXComboBox', 'combo_box'],
      ['AXList', 'list'],
      ['AXTable', 'table'],
      ['AXRow', 'table_row'],
      ['AXCell', 'table_cell'],
      ['AXOutline', 'tree'],
      ['AXOutlineItem', 'tree_item'],
      ['AXScrollArea', 'scroll_pane'],
      ['AXTabGroup', 'page_tab_list'],
      ['AXTabButton', 'page_tab'],
      ['AXSlider', 'slider'],
      ['AXProgressIndicator', 'progress_bar'],
      ['AXToolbar', 'tool_bar'],
      ['AXSplitGroup', 'split_pane'],
      ['AXHelpTag', 'tool_tip'],
      ['AXWebArea', 'document'],
      ['AXSplitter', 'separator']
    ]
    for (const [ax, unified] of table) {
      expect(axRoleToUnified(ax)).toBe(unified)
    }
  })

  it('maps unknown roles to unknown', () => {
    expect(axRoleToUnified('AXMagicWand')).toBe('unknown')
    expect(axRoleToUnified('')).toBe('unknown')
  })
})

// ---------------------------------------------------------------------------
// State / action / bounds derivation
// ---------------------------------------------------------------------------

function axFixture(overrides: Partial<AxElementLine>): AxElementLine {
  return {
    path: '0',
    parent: '',
    role: 'AXButton',
    subrole: '',
    name: '',
    value: '',
    help: '',
    pos: { x: 0, y: 0 },
    size: { w: 10, h: 10 },
    actions: [],
    enabled: true,
    focused: false,
    selected: false,
    expanded: false,
    ...overrides
  }
}

describe('axStatesFor', () => {
  it('maps the enabled/focused/selected/expanded/editable/focusable matrix', () => {
    expect(axStatesFor(axFixture({}))).toEqual([])
    expect(axStatesFor(axFixture({ enabled: false }))).toEqual(['disabled'])
    expect(axStatesFor(axFixture({ focused: true }))).toEqual(['focused'])
    expect(axStatesFor(axFixture({ selected: true }))).toEqual(['selected'])
    expect(axStatesFor(axFixture({ expanded: true }))).toEqual(['expanded'])
    expect(axStatesFor(axFixture({ actions: ['AXSetValue'] }))).toEqual(['editable', 'focusable'])
    // AXPress also makes an enabled element focusable.
    expect(axStatesFor(axFixture({ actions: ['AXPress'] }))).toEqual(['focusable'])
    // A disabled element is never focusable even when it presses.
    expect(axStatesFor(axFixture({ actions: ['AXPress'], enabled: false }))).toEqual(['disabled'])
    // Everything at once, in insertion order (focusable dies when disabled).
    expect(
      axStatesFor(
        axFixture({ enabled: false, focused: true, selected: true, expanded: true, actions: ['AXSetValue'] })
      )
    ).toEqual(['disabled', 'focused', 'selected', 'expanded', 'editable'])
  })
})

describe('axActionsFor', () => {
  it('derives actions from the AX action list and the unified role', () => {
    expect(axActionsFor(axFixture({ actions: ['AXPress'] }))).toEqual(['click', 'focus', 'activate'])
    expect(axActionsFor(axFixture({ role: 'AXStaticText', actions: ['AXPress'] }))).toEqual([
      'focus',
      'activate'
    ])
    expect(axActionsFor(axFixture({ role: 'AXMenuItem', actions: ['AXPress'] }))).toEqual([
      'click',
      'focus',
      'activate'
    ])
    expect(axActionsFor(axFixture({ role: 'AXLink', actions: ['AXPress'] }))).toEqual([
      'click',
      'focus',
      'activate'
    ])
    expect(axActionsFor(axFixture({ actions: ['AXSetValue'] }))).toEqual(['focus', 'set_value'])
  })

  it('containers expose select; toggle shapes expose toggle', () => {
    expect(axActionsFor(axFixture({ role: 'AXList' }))).toEqual(['focus', 'select'])
    expect(axActionsFor(axFixture({ role: 'AXTable' }))).toEqual(['focus', 'select'])
    expect(axActionsFor(axFixture({ role: 'AXOutline' }))).toEqual(['focus', 'select'])
    expect(
      axActionsFor(axFixture({ role: 'AXCheckBox', actions: ['AXPress'] }))
    ).toEqual(['focus', 'toggle', 'activate'])
    expect(
      axActionsFor(axFixture({ role: 'AXButton', subrole: 'AXTabButton', actions: ['AXPress'] }))
    ).toEqual(['focus', 'toggle', 'activate'])
    expect(
      axActionsFor(axFixture({ role: 'AXOutlineItem', actions: ['AXPress'] }))
    ).toEqual(['focus', 'toggle', 'activate'])
  })

  it('drops focus for disabled elements and keeps everything else', () => {
    expect(axActionsFor(axFixture({ actions: ['AXPress'], enabled: false }))).toEqual([
      'click',
      'activate'
    ])
  })
})

describe('axBoundsFor', () => {
  it('requires both position and size, and clamps negative sizes', () => {
    expect(axBoundsFor(axFixture({}))).toEqual({ x: 0, y: 0, w: 10, h: 10 })
    expect(axBoundsFor(axFixture({ pos: null }))).toBeNull()
    expect(axBoundsFor(axFixture({ size: null }))).toBeNull()
    expect(axBoundsFor(axFixture({ size: { w: -5, h: 3 } }))).toEqual({ x: 0, y: 0, w: 0, h: 3 })
  })
})

// ---------------------------------------------------------------------------
// Snapshot building
// ---------------------------------------------------------------------------

describe('buildAxSnapshot', () => {
  it('normalizes the Safari capture into a linked unified tree', () => {
    const { snapshot, pathMap } = buildAxSnapshot(safariLines(), 'Safari', 42)
    expect(snapshot.bridge).toBe('axapi')
    expect(snapshot.target).toBe('Safari')
    expect(snapshot.captureMs).toBe(42)
    expect(snapshot.elements).toHaveLength(26)

    const byPath = new Map(snapshot.elements.map((el) => [pathMap.get(el.ref) ?? '', el]))
    expect(byPath.get('0')?.role).toBe('window')
    expect(byPath.get('0.0.0')?.role).toBe('button')
    expect(byPath.get('0.1')?.role).toBe('document')
    expect(byPath.get('0.1.0.0')?.role).toBe('heading')
    expect(byPath.get('0.9')?.role).toBe('combo_box')
    expect(byPath.get('0.16')?.role).toBe('tree')
    expect(byPath.get('0.16.0')?.role).toBe('tree_item')
    // The subrole wins over the role: AXButton + AXTabButton → page_tab.
    expect(byPath.get('0.6')?.role).toBe('page_tab')
    // Unknown roles degrade to unknown rather than disappearing.
    expect(byPath.get('0.5')?.role).toBe('text')

    // Depth and parents: the toolbar button sits at depth 2 under the group.
    const back = byPath.get('0.0.0')
    expect(back?.depth).toBe(2)
    expect(back?.parent).toBe(byPath.get('0.0')?.ref)
    // Bounds flow through when position and size exist.
    expect(back?.bounds).toEqual({ x: 4, y: 4, w: 28, h: 28 })
    expect(byPath.get('0.1.0')?.bounds).toBeNull()
    expect(pathMap.size).toBe(26)
    expect(pathMap.get(snapshot.elements[0].ref)).toBe('0')
  })

  it('falls back to the help text when the name is empty', () => {
    const lines = [
      AX_BEGIN_MARKER,
      '__AX_META__{}',
      axLine({ path: '0', parent: '', role: 'AXWindow' }),
      axLine({ path: '0.0', parent: '0', role: 'AXImage', name: '', help: 'Company logo' }),
      AX_END_MARKER
    ]
    const { snapshot } = buildAxSnapshot(lines, 'W', 1)
    expect(snapshot.elements[1].name).toBe('Company logo')
  })

  it('keeps non-empty values and nulls empty ones', () => {
    const { snapshot } = buildAxSnapshot(safariLines(), 'Safari', 1)
    const pathMap = new Map(snapshot.elements.map((el) => [el.ref, el]))
    void pathMap
    const search = snapshot.elements.find((el) => el.name === 'Search')
    expect(search?.value).toBe('query')
    const back = snapshot.elements.find((el) => el.name === 'Back')
    expect(back?.value).toBeNull()
  })

  it('labels elements with the meta application (target as fallback)', () => {
    const { snapshot } = buildAxSnapshot(safariLines(), 'Safari', 1)
    expect(snapshot.elements.every((el) => el.application === 'Safari')).toBe(true)

    const noAppMeta = [
      AX_BEGIN_MARKER,
      '__AX_META__{}',
      axLine({ path: '0', parent: '', role: 'AXWindow' }),
      AX_END_MARKER
    ]
    const fallback = buildAxSnapshot(noAppMeta, 'Fallback Target', 1)
    expect(fallback.snapshot.elements[0].application).toBe('Fallback Target')
  })

  it('rejects unknown parents and empty paths', () => {
    const unknownParent = [
      AX_BEGIN_MARKER,
      '__AX_META__{}',
      axLine({ path: '0', parent: '', role: 'AXWindow' }),
      axLine({ path: '0.9', parent: '9', role: 'AXButton' }),
      AX_END_MARKER
    ]
    expect(() => buildAxSnapshot(unknownParent, 'W', 1)).toThrowError(/unknown parent '9'/)

    const emptyPath = [
      AX_BEGIN_MARKER,
      '__AX_META__{}',
      axLine({ path: '', parent: '', role: 'AXWindow' }),
      AX_END_MARKER
    ]
    expect(() => buildAxSnapshot(emptyPath, 'W', 1)).toThrowError(/empty path/)
  })
})

// ---------------------------------------------------------------------------
// The action port
// ---------------------------------------------------------------------------

describe('AxActionPort', () => {
  function makePort(): { port: AxActionPort; scripts: string[] } {
    const scripts: string[] = []
    const port = new AxActionPort(
      async (script) => {
        scripts.push(script)
        return [AX_OK_MARKER]
      },
      new Map([['e1', '0.0.0'], ['e2', "0.1'2"]]),
      'Safari'
    )
    return { port, scripts }
  }

  it('refuses click and scroll: both would steal the foreground', async () => {
    const { port, scripts } = makePort()
    await expect(port.click('e1')).rejects.toThrowError(/steal the foreground/)
    await expect(port.scroll('e1')).rejects.toThrowError(/not reachable through System Events/)
    expect(scripts).toEqual([])
  })

  it('renders the press script for activate', async () => {
    const { port, scripts } = makePort()
    await port.activate('e1')
    expect(scripts).toHaveLength(1)
    expect(scripts[0]).toContain("var action = 'activate';")
    expect(scripts[0]).toContain('el.press();')
  })

  it('renders set_value with the escaped text', async () => {
    const { port, scripts } = makePort()
    await port.set_value('e2', "John's")
    expect(scripts[0]).toContain("var elPath = '0.1\\'2';")
    expect(scripts[0]).toContain("var value = 'John\\'s';")
    expect(scripts[0]).toContain('el.value = value;')
  })

  it('renders select, toggle and focus scripts', async () => {
    const { port, scripts } = makePort()
    await port.select('e1')
    await port.toggle('e1')
    await port.focus('e1')
    expect(scripts).toHaveLength(3)
    expect(scripts[0]).toContain("var action = 'select';")
    expect(scripts[1]).toContain("var action = 'toggle';")
    expect(scripts[2]).toContain("var action = 'focus';")
  })

  it('throws NOT_FOUND for refs outside the snapshot', async () => {
    const { port } = makePort()
    for (const attempt of [
      port.activate('eX'),
      port.set_value('eX', 't'),
      port.select('eX'),
      port.toggle('eX'),
      port.focus('eX')
    ]) {
      await expect(attempt).rejects.toThrowError(/no ax element path for ref 'eX'/)
    }
  })
})

// ---------------------------------------------------------------------------
// The client + the spawn gate
// ---------------------------------------------------------------------------

describe('AxClient.capture', () => {
  it('runs the generated script, parses the output and binds the action port', async () => {
    const scripts: string[] = []
    const client = await AxClient.capture({ application: 'Safari', windowTitle: 'Safari — Start' }, async (script) => {
      scripts.push(script)
      return safariLines()
    })
    expect(scripts).toHaveLength(1)
    expect(scripts[0]).toContain("Application('System Events')")
    expect(client.snapshot.bridge).toBe('axapi')
    expect(client.snapshot.target).toBe('Safari — Safari — Start')
    expect(client.snapshot.elements).toHaveLength(26)
    expect(client.snapshot.captureMs).toBeGreaterThanOrEqual(0)

    await client.actions.activate('e1')
    expect(scripts).toHaveLength(2)
    expect(scripts[1]).toContain("var action = 'activate';")
  })

  it('composes the target from the application alone when no title is given', async () => {
    const client = await AxClient.capture({ application: 'Safari' }, async () => safariLines())
    expect(client.snapshot.target).toBe('Safari')
  })
})

describe('spawnOsascript platform gate', () => {
  it('refuses to spawn on non-macOS platforms before any process starts', () => {
    if (process.platform !== 'darwin') {
      expect(() => spawnOsascript('run()')).toThrowError(/requires darwin/)
    }
  })
})
