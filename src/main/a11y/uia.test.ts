/**
 * SelfImpulse — behavioral tests for the Windows UIA bridge
 * (`@main/a11y/uia`).
 *
 * The bridge works by generating real PowerShell, so the tests hold the
 * generated scripts to their exact markers and escaping, drive the line
 * parser with a realistic 27-element Notepad capture (34 lines including
 * markers, meta and console noise), and check the action-port scripts for
 * each executable action kind. The spawn gate is verified on every platform
 * where the bridge refuses to run.
 */

import { describe, expect, it } from 'vitest'
import {
  UIA_BEGIN_MARKER,
  UIA_END_MARKER,
  UIA_META_MARKER,
  UIA_OK_MARKER,
  buildUiaActionScript,
  buildUiaSnapshot,
  buildUiaSnapshotScript,
  escapePowerShellString,
  parseUiaOutput,
  spawnUiaBridge,
  uiaActionsFor,
  uiaBoundsFor,
  uiaControlTypeToRole,
  uiaStatesFor
} from './uia'
import { UiaActionPort, UiaClient } from './uia'
import type { UiaElementLine } from './uia'
import { SelfImpulseError } from '@shared/sovereign'

// ---------------------------------------------------------------------------
// PowerShell escaping
// ---------------------------------------------------------------------------

describe('escapePowerShellString', () => {
  it('doubles single quotes', () => {
    expect(escapePowerShellString("John's page")).toBe("John''s page")
    expect(escapePowerShellString("a'b'c")).toBe("a''b''c")
  })

  it('flattens line breaks into single spaces', () => {
    expect(escapePowerShellString('line1\nline2')).toBe('line1 line2')
    expect(escapePowerShellString('line1\r\nline2')).toBe('line1 line2')
    expect(escapePowerShellString('a\n\n\nb')).toBe('a b')
  })

  it('leaves everything else untouched', () => {
    expect(escapePowerShellString('plain text 123 -_"')).toBe('plain text 123 -_"')
    expect(escapePowerShellString('')).toBe('')
  })
})

// ---------------------------------------------------------------------------
// Snapshot script generation
// ---------------------------------------------------------------------------

describe('buildUiaSnapshotScript', () => {
  it('contains the real UIA walkthrough markers', () => {
    const script = buildUiaSnapshotScript({ windowTitle: 'Untitled - Notepad' })
    expect(script).toContain('[System.Windows.Automation.AutomationElement]::RootElement')
    expect(script).toContain('$root.FindAll(')
    expect(script).toContain('ConvertTo-Json -Compress')
    expect(script).toContain(`Write-Output '${UIA_BEGIN_MARKER}'`)
    expect(script).toContain(`Write-Output '${UIA_END_MARKER}'`)
    expect(script).toContain(`Write-Output '${UIA_META_MARKER}'`)
    expect(script).toContain('Add-Type -AssemblyName UIAutomationClient')
    expect(script).toContain('IsValuePatternAvailableProperty')
    expect(script).toContain('IsTogglePatternAvailableProperty')
    expect(script).toContain('IsSelectionItemPatternAvailableProperty')
    expect(script).toContain('RuntimeIdProperty')
  })

  it('escapes single quotes in the window title and process name', () => {
    const script = buildUiaSnapshotScript({
      windowTitle: "Acme 'Q' Page",
      processName: "note's pad"
    })
    expect(script).toContain("Name -eq 'Acme ''Q'' Page'")
    expect(script).toContain("Name -like '*Acme ''Q'' Page*'")
    expect(script).toContain("$pn -ne 'note''s pad'")
  })

  it('interpolates the element and depth limits (both clamped from below)', () => {
    const script = buildUiaSnapshotScript({ windowTitle: 'W', maxElements: 40, maxDepth: 3 })
    expect(script).toContain('if ($frame.depth -gt 3 -or $count -ge 40)')
    // The clamps: maxElements floors at 16, maxDepth at 1.
    const clamped = buildUiaSnapshotScript({ windowTitle: 'W', maxElements: 1, maxDepth: 0 })
    expect(clamped).toContain('if ($frame.depth -gt 1 -or $count -ge 16)')
    // Defaults.
    const defaults = buildUiaSnapshotScript({ windowTitle: 'W' })
    expect(defaults).toContain('if ($frame.depth -gt 24 -or $count -ge 2000)')
  })

  it('exits with a distinct code when no window matches', () => {
    const script = buildUiaSnapshotScript({ windowTitle: 'Missing' })
    expect(script).toContain("Write-Output 'no matching window'; exit 3")
  })
})

describe('buildUiaActionScript', () => {
  it('locates the element by RuntimeId and routes each action kind', () => {
    const invoke = buildUiaActionScript('invoke', '42-7', '')
    expect(invoke).toContain("$rid = '42-7'")
    expect(invoke).toContain("$action = 'invoke'")
    expect(invoke).toContain('InvokePattern]::Pattern).Invoke()')

    const set = buildUiaActionScript('set_value', '42-7', "it's")
    expect(set).toContain("$value = 'it''s'")
    expect(set).toContain('ValuePattern]::Pattern).SetValue($value)')

    const select = buildUiaActionScript('select', '9', '')
    expect(select).toContain("$action = 'select'")
    expect(select).toContain('SelectionItemPattern]::Pattern).Select()')

    const toggle = buildUiaActionScript('toggle', '9', '')
    expect(toggle).toContain('TogglePattern]::Pattern).Toggle()')

    const focus = buildUiaActionScript('focus', '9', '')
    expect(focus).toContain('$target.SetFocus()')

    const scroll = buildUiaActionScript('scroll', '9', '')
    expect(scroll).toContain('ScrollPattern]::Pattern')
    expect(scroll).toContain('LargeIncrement')

    expect(invoke).toContain(`Write-Output '${UIA_OK_MARKER}'`)
    expect(invoke).toContain("'element not found'; exit 4")
  })

  it('escapes the rid literal', () => {
    const script = buildUiaActionScript('invoke', "42'7", '')
    expect(script).toContain("$rid = '42''7'")
  })

  it('rejects unknown action kinds with a distinct exit code', () => {
    const script = buildUiaActionScript('teleport', '1', '')
    expect(script).toContain("unknown action ' + $action); exit 6")
  })
})

// ---------------------------------------------------------------------------
// Fixture: a realistic Notepad capture (27 elements)
// ---------------------------------------------------------------------------

/** One element line in the capture script's JSON shape. */
function elementLine(spec: {
  rid: string
  prid: string
  ct: string
  name?: string
  val?: string
  r?: { x: number; y: number; w: number; h: number }
  en?: boolean
  off?: boolean
  kf?: boolean
  ro?: boolean
  sel?: boolean | null
  tog?: string
  ip?: boolean
  vp?: boolean
  sp?: boolean
  tp?: boolean
  scp?: boolean
}): string {
  return JSON.stringify({
    rid: spec.rid,
    prid: spec.prid,
    name: spec.name ?? '',
    cls: '',
    aid: '',
    ct: spec.ct,
    r: spec.r ?? { x: 0, y: 0, w: 10, h: 10 },
    en: spec.en ?? true,
    off: spec.off ?? false,
    kf: spec.kf ?? false,
    val: spec.val ?? '',
    ro: spec.ro ?? false,
    sel: spec.sel === undefined ? null : spec.sel,
    tog: spec.tog ?? '',
    ip: spec.ip ?? false,
    vp: spec.vp ?? false,
    sp: spec.sp ?? false,
    tp: spec.tp ?? false,
    scp: spec.scp ?? false
  })
}

/** The full Notepad window: 27 element lines + meta + markers + noise. */
function notepadLines(): string[] {
  return [
    'Windows PowerShell',
    'Copyright (C) Microsoft Corporation. All rights reserved.', // console noise
    '',
    UIA_BEGIN_MARKER,
    `__UIA_META__{"window":"Untitled - Notepad","process":"Notepad","pid":4242}`,
    elementLine({ rid: '1', prid: '', ct: 'ControlType.Window', name: 'Untitled - Notepad', kf: true, scp: true, r: { x: 0, y: 0, w: 800, h: 600 } }),
    elementLine({ rid: '2', prid: '1', ct: 'ControlType.MenuBar' }),
    elementLine({ rid: '3', prid: '2', ct: 'ControlType.MenuItem', name: 'File', ip: true, kf: true }),
    elementLine({ rid: '4', prid: '2', ct: 'ControlType.MenuItem', name: 'Edit', ip: true, kf: true }),
    elementLine({ rid: '5', prid: '1', ct: 'ControlType.Pane' }),
    elementLine({ rid: '6', prid: '5', ct: 'ControlType.Edit', val: 'Hello, world!', vp: true, kf: true }),
    elementLine({ rid: '7', prid: '5', ct: 'ControlType.Button', name: 'Save', ip: true, kf: true }),
    elementLine({ rid: '8', prid: '5', ct: 'ControlType.CheckBox', name: 'Word wrap', tp: true, tog: 'On', kf: true }),
    elementLine({ rid: '9', prid: '5', ct: 'ControlType.RadioButton', name: 'Unix', tp: true, tog: 'Off', kf: true }),
    elementLine({ rid: '10', prid: '5', ct: 'ControlType.ComboBox', name: 'Font', vp: true, ro: true, sp: true, kf: true }),
    elementLine({ rid: '11', prid: '10', ct: 'ControlType.List', name: 'Fonts', scp: true }),
    elementLine({ rid: '12', prid: '11', ct: 'ControlType.ListItem', name: 'Arial', sp: true, sel: true, kf: true }),
    elementLine({ rid: '13', prid: '11', ct: 'ControlType.ListItem', name: 'Times', sp: true, sel: false, kf: true }),
    elementLine({ rid: '14', prid: '5', ct: 'ControlType.Tab', name: 'Pages' }),
    elementLine({ rid: '15', prid: '14', ct: 'ControlType.TabItem', name: 'Home', ip: true }),
    elementLine({ rid: '16', prid: '5', ct: 'ControlType.Slider', name: 'Zoom', kf: true }),
    elementLine({ rid: '17', prid: '5', ct: 'ControlType.ProgressBar', name: 'Saving' }),
    elementLine({ rid: '18', prid: '5', ct: 'ControlType.Hyperlink', name: 'Help', ip: true, kf: true }),
    elementLine({ rid: '19', prid: '1', ct: 'ControlType.StatusBar' }),
    elementLine({ rid: '20', prid: '5', ct: 'ControlType.Image', name: 'Logo' }),
    elementLine({ rid: '21', prid: '5', ct: 'ControlType.Table', name: 'Sheet' }),
    elementLine({ rid: '22', prid: '21', ct: 'ControlType.DataItem', name: 'A1' }),
    elementLine({ rid: '23', prid: '5', ct: 'ControlType.Thumb' }),
    elementLine({ rid: '24', prid: '5', ct: 'ControlType.ToolTip', name: 'Tip', r: { x: 0, y: 0, w: 0, h: 24 } }),
    elementLine({ rid: '25', prid: '1', ct: 'ControlType.TitleBar' }),
    elementLine({ rid: '26', prid: '5', ct: 'ControlType.Tree', name: 'Files' }),
    elementLine({ rid: '27', prid: '26', ct: 'ControlType.TreeItem', name: 'readme.txt', ip: true, kf: true }),
    UIA_END_MARKER,
    'PS C:\\Users\\me>' // noise after the payload
  ]
}

describe('parseUiaOutput', () => {
  it('parses the meta line and all 27 element lines, ignoring noise', () => {
    const { meta, elements } = parseUiaOutput(notepadLines())
    expect(meta).toEqual({ window: 'Untitled - Notepad', process: 'Notepad', pid: 4242 })
    expect(elements).toHaveLength(27)
    expect(elements[0].rid).toBe('1')
    expect(elements[0].prid).toBe('')
    expect(elements[0].ct).toBe('ControlType.Window')
    expect(elements[0].kf).toBe(true)
    expect(elements[0].scp).toBe(true)

    const save = elements.find((el) => el.rid === '7')
    expect(save?.name).toBe('Save')
    expect(save?.ip).toBe(true)
    expect(save?.sel).toBe(null) // pattern absent
    expect(save?.ro).toBe(false)

    const wrap = elements.find((el) => el.rid === '8')
    expect(wrap?.tog).toBe('On')
    expect(wrap?.tp).toBe(true)

    const arial = elements.find((el) => el.rid === '12')
    expect(arial?.sel).toBe(true)
    const times = elements.find((el) => el.rid === '13')
    expect(times?.sel).toBe(false)

    const edit = elements.find((el) => el.rid === '6')
    expect(edit?.val).toBe('Hello, world!')
    expect(edit?.vp).toBe(true)
  })

  it('defaults optional string fields and honors boolean strictness', () => {
    const { elements } = parseUiaOutput([
      UIA_BEGIN_MARKER,
      '__UIA_META__{}',
      elementLine({ rid: '1', prid: '', ct: 'ControlType.Window' }),
      UIA_END_MARKER
    ])
    expect(elements[0].name).toBe('')
    expect(elements[0].cls).toBe('')
    expect(elements[0].val).toBe('')
    expect(elements[0].tog).toBe('')
    expect(elements[0].en).toBe(true)
    expect(elements[0].off).toBe(false)
  })

  it('requires the meta line and at least one element', () => {
    expect(() =>
      parseUiaOutput([UIA_BEGIN_MARKER, elementLine({ rid: '1', prid: '', ct: 'ControlType.Window' }), UIA_END_MARKER])
    ).toThrowError(/no meta line/)
    expect(() => parseUiaOutput([UIA_BEGIN_MARKER, '__UIA_META__{}', UIA_END_MARKER])).toThrowError(
      /no elements/
    )
    // An empty meta payload is skipped entirely → still "no meta line".
    expect(() =>
      parseUiaOutput([UIA_BEGIN_MARKER, '__UIA_META__', elementLine({ rid: '1', prid: '', ct: 'ControlType.Window' }), UIA_END_MARKER])
    ).toThrowError(/no meta line/)
    // A meta line outside the marker frame is noise, not a meta line.
    expect(() =>
      parseUiaOutput([
        '__UIA_META__{"window":"W"}',
        UIA_BEGIN_MARKER,
        elementLine({ rid: '1', prid: '', ct: 'ControlType.Window' }),
        UIA_END_MARKER
      ])
    ).toThrowError(/no meta line/)
  })

  it('reports malformed JSON lines instead of skipping them', () => {
    expect(() =>
      parseUiaOutput([UIA_BEGIN_MARKER, '__UIA_META__{}', '{"rid": "1"', UIA_END_MARKER])
    ).toThrowError()
  })

  it('validates the element record shape', () => {
    const base: string[] = [UIA_BEGIN_MARKER, '__UIA_META__{}']
    const noRect = JSON.stringify({ rid: '1', prid: '', ct: 'ControlType.Window' })
    expect(() => parseUiaOutput([...base, noRect, UIA_END_MARKER])).toThrowError(/missing rect object/)

    const badRect = JSON.stringify({ rid: '1', prid: '', ct: 'ControlType.Window', r: { x: '0', y: 0, w: 1, h: 1 } })
    expect(() => parseUiaOutput([...base, badRect, UIA_END_MARKER])).toThrowError(/'x' must be a number/)

    const noEnabled = JSON.stringify({ rid: '1', prid: '', ct: 'ControlType.Window', r: { x: 0, y: 0, w: 1, h: 1 } })
    expect(() => parseUiaOutput([...base, noEnabled, UIA_END_MARKER])).toThrowError(/'en' must be a boolean/)

    const noRid = JSON.stringify({ prid: '', ct: 'ControlType.Window', r: { x: 0, y: 0, w: 1, h: 1 }, en: true })
    expect(() => parseUiaOutput([...base, noRid, UIA_END_MARKER])).toThrowError(/'rid' must be a string/)

    const noCt = JSON.stringify({ rid: '1', prid: '', r: { x: 0, y: 0, w: 1, h: 1 }, en: true })
    expect(() => parseUiaOutput([...base, noCt, UIA_END_MARKER])).toThrowError(/'ct' must be a string/)
  })
})

// ---------------------------------------------------------------------------
// Control type table
// ---------------------------------------------------------------------------

describe('uiaControlTypeToRole', () => {
  it('maps 30 control types to the unified vocabulary', () => {
    const table: ReadonlyArray<[string, string]> = [
      ['ControlType.Button', 'button'],
      ['ControlType.Calendar', 'calendar'],
      ['ControlType.CheckBox', 'checkbox'],
      ['ControlType.ComboBox', 'combo_box'],
      ['ControlType.DataGrid', 'table'],
      ['ControlType.DataItem', 'table_cell'],
      ['ControlType.Document', 'document'],
      ['ControlType.Edit', 'text_field'],
      ['ControlType.Group', 'grouping'],
      ['ControlType.Header', 'header'],
      ['ControlType.HeaderItem', 'column_header'],
      ['ControlType.Hyperlink', 'link'],
      ['ControlType.Image', 'image'],
      ['ControlType.List', 'list'],
      ['ControlType.ListItem', 'list_item'],
      ['ControlType.Menu', 'menu'],
      ['ControlType.MenuBar', 'menu_bar'],
      ['ControlType.MenuItem', 'menu_item'],
      ['ControlType.Pane', 'panel'],
      ['ControlType.ProgressBar', 'progress_bar'],
      ['ControlType.RadioButton', 'radio_button'],
      ['ControlType.ScrollBar', 'scroll_bar'],
      ['ControlType.Slider', 'slider'],
      ['ControlType.Spinner', 'spin_button'],
      ['ControlType.SplitButton', 'button'],
      ['ControlType.StatusBar', 'status_bar'],
      ['ControlType.Tab', 'page_tab_list'],
      ['ControlType.TabItem', 'page_tab'],
      ['ControlType.Thumb', 'slider'],
      ['ControlType.TitleBar', 'title_bar'],
      ['ControlType.ToolBar', 'tool_bar'],
      ['ControlType.ToolTip', 'tool_tip'],
      ['ControlType.Tree', 'tree'],
      ['ControlType.TreeItem', 'tree_item'],
      ['ControlType.Window', 'window']
    ]
    for (const [ct, role] of table) {
      expect(uiaControlTypeToRole(ct)).toBe(role)
    }
  })

  it('falls back to unknown for unmapped types', () => {
    expect(uiaControlTypeToRole('ControlType.Custom')).toBe('unknown')
    expect(uiaControlTypeToRole('ControlType.SemanticZoom')).toBe('unknown')
    expect(uiaControlTypeToRole('ControlType.DoesNotExist')).toBe('unknown')
    expect(uiaControlTypeToRole('')).toBe('unknown')
  })
})

// ---------------------------------------------------------------------------
// State / action / bounds derivation
// ---------------------------------------------------------------------------

function line(overrides: Partial<UiaElementLine>): UiaElementLine {
  return {
    rid: '1',
    prid: '',
    name: '',
    cls: '',
    aid: '',
    ct: 'ControlType.Button',
    r: { x: 0, y: 0, w: 10, h: 10 },
    en: true,
    off: false,
    kf: true,
    val: '',
    ro: false,
    sel: null,
    tog: '',
    ip: false,
    vp: false,
    sp: false,
    tp: false,
    scp: false,
    ...overrides
  }
}

describe('uiaStatesFor', () => {
  it('maps the enabled/focusable/editable/selected/checked matrix', () => {
    expect(uiaStatesFor(line({}))).toEqual(['focusable'])
    // Disabled kills focusable even when keyboard-focusable.
    expect(uiaStatesFor(line({ en: false, kf: true }))).toEqual(['disabled'])
    // Read-only or disabled value patterns are not editable.
    expect(uiaStatesFor(line({ vp: true, ro: false }))).toEqual(['focusable', 'editable'])
    expect(uiaStatesFor(line({ vp: true, ro: true }))).toEqual(['focusable'])
    expect(uiaStatesFor(line({ vp: true, en: false }))).toEqual(['disabled'])
    expect(uiaStatesFor(line({ sel: true }))).toEqual(['focusable', 'selected'])
    expect(uiaStatesFor(line({ sel: false }))).toEqual(['focusable'])
    expect(uiaStatesFor(line({ sel: null }))).toEqual(['focusable'])
    expect(uiaStatesFor(line({ tog: 'On' }))).toEqual(['focusable', 'checked'])
    expect(uiaStatesFor(line({ tog: 'Indeterminate' }))).toEqual(['focusable', 'checked'])
    expect(uiaStatesFor(line({ tog: 'Off' }))).toEqual(['focusable'])
  })

  it('accumulates every applicable state in a stable order', () => {
    expect(
      uiaStatesFor(line({ en: false, vp: true, ro: false, sel: true, tog: 'On', kf: true }))
    ).toEqual(['disabled', 'selected', 'checked'])
  })
})

describe('uiaActionsFor', () => {
  it('maps each pattern flag to its unified action', () => {
    // The line helper defaults to keyboard-focusable, so focus is always there.
    expect(uiaActionsFor(line({}))).toEqual(['focus'])
    expect(uiaActionsFor(line({ ip: true }))).toEqual(['click', 'focus', 'activate'])
    expect(uiaActionsFor(line({ ip: true, ct: 'ControlType.Text' }))).toEqual(['focus', 'activate'])
    expect(uiaActionsFor(line({ ip: true, ct: 'ControlType.SplitButton' }))).toEqual(['click', 'focus', 'activate'])
    expect(uiaActionsFor(line({ vp: true }))).toEqual(['focus', 'set_value'])
    expect(uiaActionsFor(line({ sp: true }))).toEqual(['focus', 'select'])
    expect(uiaActionsFor(line({ tp: true }))).toEqual(['focus', 'toggle'])
    expect(uiaActionsFor(line({ scp: true }))).toEqual(['focus', 'scroll'])
    // Without keyboard focusability there is no focus action.
    expect(uiaActionsFor(line({ kf: false, vp: true }))).toEqual(['set_value'])
  })

  it('orders a fully-patterned element in canonical order', () => {
    expect(
      uiaActionsFor(line({ ip: true, vp: true, sp: true, tp: true, scp: true }))
    ).toEqual(['click', 'focus', 'set_value', 'select', 'toggle', 'scroll', 'activate'])
  })
})

describe('uiaBoundsFor', () => {
  it('passes positive rectangles through and nulls empty ones', () => {
    expect(uiaBoundsFor(line({ r: { x: 5, y: 6, w: 100, h: 50 } }))).toEqual({ x: 5, y: 6, w: 100, h: 50 })
    expect(uiaBoundsFor(line({ r: { x: 0, y: 0, w: 0, h: 50 } }))).toBeNull()
    expect(uiaBoundsFor(line({ r: { x: 0, y: 0, w: 50, h: 0 } }))).toBeNull()
    expect(uiaBoundsFor(line({ r: { x: 0, y: 0, w: -1, h: 50 } }))).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Snapshot building
// ---------------------------------------------------------------------------

describe('buildUiaSnapshot', () => {
  it('normalizes the Notepad capture into a linked unified tree', () => {
    const { snapshot, ridMap } = buildUiaSnapshot(notepadLines(), 'Untitled - Notepad', 37)
    expect(snapshot.bridge).toBe('uia')
    expect(snapshot.target).toBe('Untitled - Notepad')
    expect(snapshot.captureMs).toBe(37)
    expect(snapshot.id.startsWith('a11_')).toBe(true)
    expect(snapshot.elements).toHaveLength(27)

    // Depth-coded refs in depth-first order from the window root; flat refs
    // count every element emitted so far.
    expect(snapshot.elements.slice(0, 6).map((el) => el.ref)).toEqual(['e1', 'e2', 'e2_1', 'e2_2', 'e5', 'e5_1'])
    // The window is the root; the menu bar and pane are its direct children.
    expect(snapshot.elements[0].role).toBe('window')
    expect(snapshot.elements[0].parent).toBeNull()
    const menuBar = snapshot.elements[1]
    expect(menuBar.role).toBe('menu_bar')
    expect(menuBar.parent).toBe('e1')
    const file = snapshot.elements[2]
    expect(file.role).toBe('menu_item')
    expect(file.parent).toBe('e2')
    expect(file.depth).toBe(2)

    // ridMap ties every unified ref back to its RuntimeId.
    expect(ridMap.size).toBe(27)
    expect(ridMap.get('e1')).toBe('1')
    expect(ridMap.get('e5_2')).toBe('7') // the Save button
  })

  it('derives states, values and actions from the pattern flags', () => {
    const { snapshot, ridMap } = buildUiaSnapshot(notepadLines(), 'Untitled - Notepad', 5)
    const byRid = new Map(snapshot.elements.map((el) => [el.ref, el]))
    const save = byRid.get('e5_2')
    expect(save?.role).toBe('button')
    expect(save?.states).toEqual(['focusable'])
    expect(save?.actions).toEqual(['click', 'focus', 'activate'])
    const editor = byRid.get('e5_1')
    expect(editor?.role).toBe('text_field')
    expect(editor?.states).toEqual(['focusable', 'editable'])
    expect(editor?.value).toBe('Hello, world!')
    expect(editor?.actions).toEqual(['focus', 'set_value'])
    const wrap = byRid.get('e5_3')
    expect(wrap?.role).toBe('checkbox')
    expect(wrap?.states).toEqual(['focusable', 'checked'])
    expect(wrap?.actions).toEqual(['focus', 'toggle'])
    // The font list nests window → pane → combo → list → items, producing
    // composed refs at every depth ≥ 2 level.
    const arial = byRid.get('e5_5_1_1')
    expect(arial?.role).toBe('list_item')
    expect(arial?.states).toEqual(['focusable', 'selected'])
    expect(ridMap.get('e5_5_1_1')).toBe('12')
    // The tooltip has a zero-width rectangle → no bounds.
    const tip = snapshot.elements.find((el) => el.name === 'Tip')
    expect(tip?.bounds).toBeNull()
    // The application label comes from the meta line's process.
    expect(snapshot.elements.every((el) => el.application === 'Notepad')).toBe(true)
  })

  it('falls back to the window title when the process is unknown', () => {
    const lines = [
      UIA_BEGIN_MARKER,
      '__UIA_META__{"window":"Some Window","process":"","pid":0}',
      elementLine({ rid: '1', prid: '', ct: 'ControlType.Window' }),
      UIA_END_MARKER
    ]
    const { snapshot } = buildUiaSnapshot(lines, 'Some Window', 1)
    expect(snapshot.elements[0].application).toBe('Some Window')
  })

  it('rejects elements referencing unknown parents', () => {
    const lines = [
      UIA_BEGIN_MARKER,
      '__UIA_META__{}',
      elementLine({ rid: '1', prid: '', ct: 'ControlType.Window' }),
      elementLine({ rid: '2', prid: '404', ct: 'ControlType.Button' }),
      UIA_END_MARKER
    ]
    expect(() => buildUiaSnapshot(lines, 'W', 1)).toThrowError(/unknown parent '404'/)
  })

  it('rejects multi-root captures', () => {
    const lines = [
      UIA_BEGIN_MARKER,
      '__UIA_META__{}',
      elementLine({ rid: '1', prid: '', ct: 'ControlType.Window' }),
      elementLine({ rid: '2', prid: '', ct: 'ControlType.Window' }),
      UIA_END_MARKER
    ]
    expect(() => buildUiaSnapshot(lines, 'W', 1)).toThrowError(/exactly one root/)
  })

  it('pairs refs with RuntimeIds by tree identity, not capture index', () => {
    // The capture arrives out of DFS order: the grandchild (3) and a second
    // child (4) are emitted before the middle child (2) they descend from.
    // A positional pairing would hand e2 (the first depth-1 child) rid 3.
    const lines = [
      UIA_BEGIN_MARKER,
      '__UIA_META__{"window":"W","process":"P","pid":1}',
      elementLine({ rid: '1', prid: '', ct: 'ControlType.Window' }),
      elementLine({ rid: '3', prid: '2', ct: 'ControlType.Button', name: 'deep' }),
      elementLine({ rid: '2', prid: '1', ct: 'ControlType.Pane', name: 'middle' }),
      elementLine({ rid: '4', prid: '1', ct: 'ControlType.Text', name: 'sibling' }),
      UIA_END_MARKER
    ]
    const { snapshot, ridMap } = buildUiaSnapshot(lines, 'W', 1)
    // DFS order is 1, 2, 3, 4 → refs e1, e2, e2_1, e4.
    expect(snapshot.elements.map((el) => el.name)).toEqual(['', 'middle', 'deep', 'sibling'])
    expect(ridMap.get('e1')).toBe('1')
    expect(ridMap.get('e2')).toBe('2')
    expect(ridMap.get('e2_1')).toBe('3')
    expect(ridMap.get('e4')).toBe('4')
    expect(ridMap.size).toBe(4)
  })
})

// ---------------------------------------------------------------------------
// The action port
// ---------------------------------------------------------------------------

describe('UiaActionPort', () => {
  function makePort(): { port: UiaActionPort; scripts: string[] } {
    const scripts: string[] = []
    const port = new UiaActionPort(async (script) => {
      scripts.push(script)
      return [UIA_OK_MARKER]
    }, new Map([['e1', '42-7'], ['e2', "9'3"]]))
    return { port, scripts }
  }

  it('refuses click: a real mouse click would steal the foreground', async () => {
    const { port, scripts } = makePort()
    await expect(port.click('e1')).rejects.toThrowError(/steal the foreground/)
    expect(scripts).toEqual([])
  })

  it('renders the invoke script for activate', async () => {
    const { port, scripts } = makePort()
    await port.activate('e1')
    expect(scripts).toHaveLength(1)
    expect(scripts[0]).toContain("$rid = '42-7'")
    expect(scripts[0]).toContain("$action = 'invoke'")
  })

  it('renders set_value with the escaped text', async () => {
    const { port, scripts } = makePort()
    await port.set_value('e2', "John's")
    expect(scripts[0]).toContain("$rid = '9''3'")
    expect(scripts[0]).toContain("$value = 'John''s'")
    expect(scripts[0]).toContain('SetValue($value)')
  })

  it('renders select, toggle, focus and scroll scripts', async () => {
    const { port, scripts } = makePort()
    await port.select('e1')
    await port.toggle('e1')
    await port.focus('e1')
    await port.scroll('e1')
    expect(scripts).toHaveLength(4)
    expect(scripts[0]).toContain("$action = 'select'")
    expect(scripts[1]).toContain("$action = 'toggle'")
    expect(scripts[2]).toContain("$action = 'focus'")
    expect(scripts[3]).toContain("$action = 'scroll'")
  })

  it('throws NOT_FOUND for refs outside the snapshot', async () => {
    const { port } = makePort()
    for (const attempt of [
      port.activate('eX'),
      port.set_value('eX', 't'),
      port.select('eX'),
      port.toggle('eX'),
      port.focus('eX'),
      port.scroll('eX')
    ]) {
      await expect(attempt).rejects.toThrowError(/no uia RuntimeId for ref 'eX'/)
    }
  })
})

// ---------------------------------------------------------------------------
// The client + the spawn gate
// ---------------------------------------------------------------------------

describe('UiaClient.capture', () => {
  it('runs the generated script, parses the output and binds the action port', async () => {
    const scripts: string[] = []
    const client = await UiaClient.capture({ windowTitle: 'Untitled - Notepad' }, async (script) => {
      scripts.push(script)
      return notepadLines()
    })
    expect(scripts).toHaveLength(1)
    expect(scripts[0]).toContain('RootElement')
    expect(client.snapshot.bridge).toBe('uia')
    expect(client.snapshot.elements).toHaveLength(27)
    expect(client.snapshot.captureMs).toBeGreaterThanOrEqual(0)

    await client.actions.activate('e1')
    expect(scripts).toHaveLength(2)
    expect(scripts[1]).toContain("$action = 'invoke'")
  })

  it('propagates runner failures', async () => {
    await expect(
      UiaClient.capture({ windowTitle: 'W' }, async () => {
        throw new SelfImpulseError('TOOL_EXECUTION_FAILED', 'powershell died')
      })
    ).rejects.toThrowError(/powershell died/)
  })
})

describe('spawnUiaBridge platform gate', () => {
  it('refuses to spawn on non-windows platforms before any process starts', () => {
    if (process.platform !== 'win32') {
      expect(() => spawnUiaBridge('Write-Output hi')).toThrowError(/requires win32/)
    }
  })
})
