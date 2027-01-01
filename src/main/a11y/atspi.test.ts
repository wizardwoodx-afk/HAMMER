/**
 * SelfImpulse — behavioral tests for the Linux AT-SPI2 bridge
 * (`@main/a11y/atspi`).
 *
 * The role/state/interface mapping tables are exercised against real
 * AT-SPI2 vocabulary (`GetRoleName` strings like "push button", the
 * `AtspiStateType` bit indices from atspi-constants.h, the full
 * org.a11y.atspi.* interface names). The snapshot builder runs against a
 * scripted `AtspiRpcPort` — the port the module itself declares — wired to
 * a realistic desktop/application/window tree, and the resulting unified
 * snapshot is checked against the shared tree invariants.
 */

import { describe, expect, it } from 'vitest'
import {
  ATSPI_BUS_NAME_REGISTRY,
  ATSPI_PATH_DESKTOP,
  ATSPI_STATE_BITS,
  ATSPI_STATE_INDETERMINATE,
  ATSPI_INTERFACES,
  atspiActionsFor,
  atspiInterfaceNames,
  atspiRoleNameToUnified,
  atspiStatesToUnified,
  buildAtspiSnapshot,
  hasAtspiStateBit,
  normalizeAtspiRoleName,
  resolveA11yBusAddress
} from './atspi'
import type { AtspiRef, AtspiRpcPort } from './atspi'
import { AtspiClient } from './atspi'
import { SelfImpulseError } from '@shared/sovereign'
import { validateA11yTree } from './tree'
import type { A11yBounds } from './tree'

// ---------------------------------------------------------------------------
// Role name normalization + mapping
// ---------------------------------------------------------------------------

describe('normalizeAtspiRoleName / atspiRoleNameToUnified', () => {
  it('normalizes spaces, dashes, case and surrounding whitespace', () => {
    expect(normalizeAtspiRoleName('push button')).toBe('push_button')
    expect(normalizeAtspiRoleName('PUSH_BUTTON')).toBe('push_button')
    expect(normalizeAtspiRoleName('push-button')).toBe('push_button')
    expect(normalizeAtspiRoleName('  push   button  ')).toBe('push_button')
    expect(normalizeAtspiRoleName('page tab list')).toBe('page_tab_list')
    expect(normalizeAtspiRoleName('')).toBe('')
  })

  it('maps 30 real AT-SPI role names to the unified vocabulary', () => {
    // The names on the left are exactly what GetRoleName reports on a real
    // Linux desktop (Gtk/GNOME applications).
    const table: ReadonlyArray<[string, string]> = [
      ['push button', 'button'],
      ['toggle button', 'toggle_button'],
      ['check box', 'checkbox'],
      ['check menu item', 'menu_item'],
      ['radio button', 'radio_button'],
      ['radio menu item', 'menu_item'],
      ['entry', 'text_field'],
      ['password text', 'text_field'],
      ['date editor', 'text_field'],
      ['editbar', 'text_field'],
      ['spin button', 'spin_button'],
      ['combo box', 'combo_box'],
      ['list box', 'list_box'],
      ['list item', 'list_item'],
      ['tree table', 'tree_table'],
      ['table column header', 'column_header'],
      ['table row header', 'row_header'],
      ['desktop frame', 'window'],
      ['frame', 'window'],
      ['filler', 'panel'],
      ['glass pane', 'panel'],
      ['root pane', 'panel'],
      ['viewport', 'panel'],
      ['directory pane', 'panel'],
      ['document web', 'document'],
      ['html container', 'document'],
      ['dial', 'slider'],
      ['level bar', 'progress_bar'],
      ['info bar', 'alert'],
      ['color chooser', 'dialog'],
      ['option pane', 'dialog'],
      ['page tab', 'page_tab'],
      ['page tab list', 'page_tab_list'],
      ['title bar', 'title_bar'],
      ['status bar', 'status_bar'],
      ['tree item', 'tree_item']
    ]
    for (const [atspi, unified] of table) {
      expect(atspiRoleNameToUnified(atspi)).toBe(unified)
    }
  })

  it('maps unknown roles to unknown instead of dropping them', () => {
    expect(atspiRoleNameToUnified('flux capacitor')).toBe('unknown')
    expect(atspiRoleNameToUnified('invalid')).toBe('unknown')
    expect(atspiRoleNameToUnified('')).toBe('unknown')
  })
})

// ---------------------------------------------------------------------------
// State bit vectors
// ---------------------------------------------------------------------------

describe('atspiStatesToUnified / hasAtspiStateBit', () => {
  it('reads a bit from the right word of the GetState payload', () => {
    // bit 32 lives in word 1 at position 0.
    expect(hasAtspiStateBit([0, 1], 32)).toBe(true)
    expect(hasAtspiStateBit([0, 1], 33)).toBe(false)
    // A missing word reads as unset.
    expect(hasAtspiStateBit([0], 32)).toBe(false)
    expect(hasAtspiStateBit([], 0)).toBe(false)
    // Bit 31 is the last bit of word 0.
    expect(hasAtspiStateBit([1 << 31], 31)).toBe(true)
    expect(hasAtspiStateBit([ATSPI_STATE_INDETERMINATE === 31 ? 1 << 31 : 0], 31)).toBe(true)
  })

  it('maps single bits to the unified states in canonical order', () => {
    // focusable(11) + focused(12) + checked(4), one word.
    expect(atspiStatesToUnified([(1 << 4) | (1 << 11) | (1 << 12)])).toEqual([
      'focusable',
      'focused',
      'checked'
    ])
    expect(atspiStatesToUnified([(1 << 7) | (1 << 10)])).toEqual(['editable', 'expanded'])
    expect(atspiStatesToUnified([1 << 6])).toEqual(['disabled'])
    expect(atspiStatesToUnified([1 << 22])).toEqual(['selected'])
  })

  it('deduplicates bits that map to the same unified state', () => {
    // ACTIVE(1) and FOCUSABLE(11) both map to focusable.
    expect(atspiStatesToUnified([1 | (1 << 11)])).toEqual(['focusable'])
    // CHECKED(4) and INDETERMINATE(31) both map to checked.
    expect(atspiStatesToUnified([(1 << 4) | (1 << 31)])).toEqual(['checked'])
    // EXPANDABLE(9) and EXPANDED(10) both map to expanded.
    expect(atspiStatesToUnified([(1 << 9) | (1 << 10)])).toEqual(['expanded'])
  })

  it('ignores bits the table does not know (e.g. bit 32 in word 1)', () => {
    expect(atspiStatesToUnified([0, 1])).toEqual([])
    expect(atspiStatesToUnified([])).toEqual([])
    // A full canonical ordering across words:
    expect(atspiStatesToUnified([(1 << 6) | (1 << 22), 1])).toEqual(['selected', 'disabled'])
  })

  it('documents every mapped bit index in ATSPI_STATE_BITS', () => {
    // The mapping table must stay aligned with the canonical state list.
    for (const unified of Object.values(ATSPI_STATE_BITS)) {
      expect(['focusable', 'focused', 'editable', 'checked', 'selected', 'disabled', 'expanded']).toContain(
        unified
      )
    }
  })
})

// ---------------------------------------------------------------------------
// Interface names + action derivation
// ---------------------------------------------------------------------------

describe('atspiInterfaceNames / ATSPI_INTERFACES', () => {
  it('reduces full D-Bus names to known short names', () => {
    expect(
      atspiInterfaceNames([
        'org.a11y.atspi.Accessible',
        'org.a11y.atspi.Component',
        'org.freedesktop.DBus.Properties',
        'org.a11y.atspi.NotARealInterface',
        'org.a11y.atspi.Selection',
        'org.a11y.Bus'
      ])
    ).toEqual(['Accessible', 'Component', 'Selection'])
    expect(atspiInterfaceNames([])).toEqual([])
    expect(ATSPI_INTERFACES).toContain('Accessible')
    expect(ATSPI_INTERFACES).toContain('EditableText')
    expect(ATSPI_INTERFACES).toContain('Value')
  })
})

describe('atspiActionsFor', () => {
  it('Action on a click-shaped role yields activate + click', () => {
    for (const role of ['button', 'link', 'menu_item', 'tree_item', 'list_item', 'option', 'tab']) {
      expect(atspiActionsFor(role, [], ['Action'])).toEqual(['click', 'activate'])
    }
    // A toggle button is click-shaped AND toggle-shaped.
    expect(atspiActionsFor('toggle_button', [], ['Action'])).toEqual(['click', 'toggle', 'activate'])
  })

  it('Action on a non-click role yields activate only', () => {
    expect(atspiActionsFor('window', [], ['Action'])).toEqual(['activate'])
    expect(atspiActionsFor('panel', [], ['Action'])).toEqual(['activate'])
  })

  it('editable state, EditableText or Value interfaces yield set_value', () => {
    expect(atspiActionsFor('text_field', ['editable'], [])).toEqual(['set_value'])
    expect(atspiActionsFor('text_field', [], ['EditableText'])).toEqual(['set_value'])
    expect(atspiActionsFor('slider', [], ['Value'])).toEqual(['set_value'])
  })

  it('Selection interface or selected state yields select', () => {
    expect(atspiActionsFor('menu_item', ['selected'], [])).toEqual(['select'])
    expect(atspiActionsFor('list_item', [], ['Selection'])).toEqual(['select'])
  })

  it('focusable state or the Component interface yields focus (+scroll for Component)', () => {
    // A focusable state alone adds focus.
    expect(atspiActionsFor('text_field', ['focusable'], [])).toEqual(['focus'])
    // The Component interface adds both focus and scroll.
    expect(atspiActionsFor('button', [], ['Component'])).toEqual(['focus', 'scroll'])
  })

  it('toggle requires Action on checkbox/toggle_button or the expanded state', () => {
    expect(atspiActionsFor('checkbox', [], ['Action'])).toEqual(['toggle', 'activate'])
    expect(atspiActionsFor('toggle_button', [], ['Action'])).toEqual(['click', 'toggle', 'activate'])
    expect(atspiActionsFor('button', ['expanded'], ['Action'])).toEqual(['click', 'toggle', 'activate'])
    // Without the Action interface there is no toggle even for a checkbox.
    expect(atspiActionsFor('checkbox', [], [])).toEqual([])
  })

  it('combines a full interface set in canonical action order', () => {
    // A focusable editable entry with EditableText + Component.
    expect(atspiActionsFor('text_field', ['focusable', 'editable'], ['EditableText', 'Component'])).toEqual([
      'focus',
      'set_value',
      'scroll'
    ])
  })
})

// ---------------------------------------------------------------------------
// Bus address resolution
// ---------------------------------------------------------------------------

describe('resolveA11yBusAddress', () => {
  it('returns $AT_SPI_BUS_ADDRESS directly after validating it', async () => {
    const address = 'unix:path=/run/user/1000/at-spi/bus'
    const got = await resolveA11yBusAddress({ AT_SPI_BUS_ADDRESS: address }, async () => {
      throw new Error('the session connector must not run')
    })
    expect(got).toBe(address)
  })

  it('trims the direct address before validating and returning it', async () => {
    const got = await resolveA11yBusAddress(
      { AT_SPI_BUS_ADDRESS: '  unix:path=/tmp/bus  ' },
      async () => 'unused'
    )
    expect(got).toBe('unix:path=/tmp/bus')
  })

  it('rejects garbage in $AT_SPI_BUS_ADDRESS', async () => {
    await expect(
      resolveA11yBusAddress({ AT_SPI_BUS_ADDRESS: 'not-an-address' }, async () => 'unused')
    ).rejects.toThrowError(/address/)
    // Whitespace-only falls through to the session-bus path instead.
    await expect(
      resolveA11yBusAddress({ AT_SPI_BUS_ADDRESS: '   ' }, async () => 'unix:path=/ok/bus')
    ).resolves.toBe('unix:path=/ok/bus')
  })

  it('passes $DBUS_SESSION_BUS_ADDRESS to the connector when present', async () => {
    const seen: string[] = []
    const got = await resolveA11yBusAddress(
      { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/session/bus' },
      async (sessionAddress) => {
        seen.push(sessionAddress)
        return 'unix:path=/a11y/bus_1'
      }
    )
    expect(seen).toEqual(['unix:path=/session/bus'])
    expect(got).toBe('unix:path=/a11y/bus_1')
  })

  it('derives the default session address from XDG_RUNTIME_DIR, then uid', async () => {
    const seen: string[] = []
    await resolveA11yBusAddress({ XDG_RUNTIME_DIR: '/run/user/1001' }, async (s) => {
      seen.push(s)
      return 'unix:path=/a11y/x'
    })
    expect(seen).toEqual(['unix:path=/run/user/1001/bus'])

    const uid = typeof process.getuid === 'function' ? process.getuid() : 0
    await resolveA11yBusAddress({}, async (s) => {
      seen.push(s)
      return 'unix:path=/a11y/y'
    })
    expect(seen[1]).toBe(`unix:path=/run/user/${uid}/bus`)
  })

  it('rejects empty or invalid connector results', async () => {
    await expect(
      resolveA11yBusAddress({ DBUS_SESSION_BUS_ADDRESS: 'unix:path=/s' }, async () => '   ')
    ).rejects.toThrowError(/empty address/)
    await expect(
      resolveA11yBusAddress({ DBUS_SESSION_BUS_ADDRESS: 'unix:path=/s' }, async () => 'garbage')
    ).rejects.toThrowError(/address/)
  })

  it('trims the connector result before validating', async () => {
    const got = await resolveA11yBusAddress(
      { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/s' },
      async () => '  unix:path=/a11y/z  '
    )
    expect(got).toBe('unix:path=/a11y/z')
  })
})

// ---------------------------------------------------------------------------
// The scripted RPC port + snapshot building
// ---------------------------------------------------------------------------

/** One scripted accessible. */
interface ScriptNode {
  ref: AtspiRef
  name: string
  roleName: string
  stateWords: number[]
  interfaces: string[]
  attributes: Record<string, string>
  extents: A11yBounds | null
  text: string | null
  value: number | null
  children: AtspiRef[]
}

/** A full AtspiRpcPort over a path-keyed tree, recording every call. */
class ScriptedAtspiRpc implements AtspiRpcPort {
  readonly calls: string[] = []
  private readonly byPath = new Map<string, ScriptNode>()
  readonly desktopChildren: AtspiRef[] = []

  add(node: ScriptNode): void {
    this.byPath.set(node.ref.path, node)
  }

  private node(ref: AtspiRef): ScriptNode {
    const n = this.byPath.get(ref.path)
    if (n === undefined) {
      throw new Error(`scripted rpc: no node at ${ref.path}`)
    }
    return n
  }

  async getName(ref: AtspiRef): Promise<string> {
    this.calls.push(`getName:${ref.path}`)
    return this.node(ref).name
  }

  async getRoleName(ref: AtspiRef): Promise<string> {
    this.calls.push(`getRoleName:${ref.path}`)
    return this.node(ref).roleName
  }

  async getRoleNumber(ref: AtspiRef): Promise<number> {
    this.calls.push(`getRoleNumber:${ref.path}`)
    return 0
  }

  async getState(ref: AtspiRef): Promise<number[]> {
    this.calls.push(`getState:${ref.path}`)
    return [...this.node(ref).stateWords]
  }

  async getChildren(ref: AtspiRef): Promise<AtspiRef[]> {
    this.calls.push(`getChildren:${ref.path}`)
    if (ref.path === ATSPI_PATH_DESKTOP) return [...this.desktopChildren]
    return [...this.node(ref).children]
  }

  async getChildCount(ref: AtspiRef): Promise<number> {
    this.calls.push(`getChildCount:${ref.path}`)
    return (await this.getChildren(ref)).length
  }

  async getChildAtIndex(ref: AtspiRef, index: number): Promise<AtspiRef> {
    this.calls.push(`getChildAtIndex:${ref.path}`)
    const children = await this.getChildren(ref)
    const child = children[index]
    if (child === undefined) throw new Error(`no child ${index}`)
    return child
  }

  async getApplication(ref: AtspiRef): Promise<AtspiRef> {
    this.calls.push(`getApplication:${ref.path}`)
    return { bus: ref.bus, path: '/fx/app' }
  }

  async getInterfaces(ref: AtspiRef): Promise<string[]> {
    this.calls.push(`getInterfaces:${ref.path}`)
    return [...this.node(ref).interfaces]
  }

  async getAttributes(ref: AtspiRef): Promise<Record<string, string>> {
    this.calls.push(`getAttributes:${ref.path}`)
    return { ...this.node(ref).attributes }
  }

  async getExtents(ref: AtspiRef): Promise<A11yBounds | null> {
    this.calls.push(`getExtents:${ref.path}`)
    return this.node(ref).extents
  }

  async getValue(ref: AtspiRef): Promise<number | null> {
    this.calls.push(`getValue:${ref.path}`)
    return this.node(ref).value
  }

  async getText(ref: AtspiRef): Promise<string | null> {
    this.calls.push(`getText:${ref.path}`)
    return this.node(ref).text
  }

  async doAction(): Promise<boolean> {
    throw new Error('doAction is not scripted')
  }

  async grabFocus(): Promise<boolean> {
    throw new Error('grabFocus is not scripted')
  }

  async setTextContents(): Promise<boolean> {
    throw new Error('setTextContents is not scripted')
  }

  async setValue(): Promise<boolean> {
    throw new Error('setValue is not scripted')
  }

  async selectChild(): Promise<boolean> {
    throw new Error('selectChild is not scripted')
  }

  async scrollToPoint(): Promise<boolean> {
    throw new Error('scrollToPoint is not scripted')
  }
}

const APP_BUS = ':1.77'
const DESKTOP: AtspiRef = { bus: ATSPI_BUS_NAME_REGISTRY, path: ATSPI_PATH_DESKTOP }

function ref(path: string): AtspiRef {
  return { bus: APP_BUS, path }
}

/** A realistic desktop: Firefox + Chrome applications; Firefox has windows. */
function firefoxDesktop(): ScriptedAtspiRpc {
  const rpc = new ScriptedAtspiRpc()
  const fxApp: ScriptNode = {
    ref: ref('/fx/app'),
    name: 'Firefox',
    roleName: 'application',
    stateWords: [],
    interfaces: ['org.a11y.atspi.Accessible', 'org.a11y.atspi.Application'],
    attributes: {},
    extents: { x: 0, y: 0, w: 0, h: 0 },
    text: null,
    value: null,
    children: [ref('/fx/win0'), ref('/fx/win1')]
  }
  const winMain: ScriptNode = {
    ref: ref('/fx/win0'),
    name: 'Main Window',
    roleName: 'frame',
    stateWords: [1 << 1], // ACTIVE → focusable
    interfaces: ['org.a11y.atspi.Accessible', 'org.a11y.atspi.Component'],
    attributes: {},
    extents: { x: 0, y: 0, w: 900, h: 600 },
    text: null,
    value: null,
    children: [ref('/fx/btn'), ref('/fx/entry'), ref('/fx/slider'), ref('/fx/link'), ref('/fx/cbx')]
  }
  const btn: ScriptNode = {
    ref: ref('/fx/btn'),
    name: 'Submit',
    roleName: 'push button',
    stateWords: [1 << 11], // FOCUSABLE
    interfaces: ['org.a11y.atspi.Accessible', 'org.a11y.atspi.Action', 'org.a11y.atspi.Component'],
    attributes: {},
    extents: { x: 10, y: 10, w: 80, h: 24 },
    text: null,
    value: null,
    children: []
  }
  const entry: ScriptNode = {
    ref: ref('/fx/entry'),
    name: 'Search',
    roleName: 'entry',
    stateWords: [(1 << 7) | (1 << 11)], // EDITABLE | FOCUSABLE
    interfaces: ['org.a11y.atspi.Accessible', 'org.a11y.atspi.EditableText'],
    attributes: {},
    extents: { x: 10, y: 40, w: 200, h: 24 },
    text: 'typed text',
    value: null,
    children: []
  }
  const slider: ScriptNode = {
    ref: ref('/fx/slider'),
    name: 'Volume',
    roleName: 'slider',
    stateWords: [1 << 11],
    interfaces: ['org.a11y.atspi.Accessible', 'org.a11y.atspi.Value'],
    attributes: {},
    extents: { x: 10, y: 70, w: 120, h: 24 },
    text: null,
    value: 42,
    children: []
  }
  const link: ScriptNode = {
    ref: ref('/fx/link'),
    name: 'Learn more',
    roleName: 'link',
    stateWords: [1 << 11],
    interfaces: ['org.a11y.atspi.Accessible', 'org.a11y.atspi.Action'],
    attributes: {},
    extents: { x: 10, y: 100, w: 90, h: 20 },
    text: null,
    value: null,
    children: []
  }
  const cbx: ScriptNode = {
    ref: ref('/fx/cbx'),
    name: 'Enable sync',
    roleName: 'check box',
    stateWords: [(1 << 4) | (1 << 11)], // CHECKED | FOCUSABLE
    interfaces: ['org.a11y.atspi.Accessible', 'org.a11y.atspi.Action'],
    attributes: {},
    extents: { x: 10, y: 130, w: 100, h: 20 },
    text: null,
    value: null,
    children: []
  }
  const winDialog: ScriptNode = {
    ref: ref('/fx/win1'),
    name: 'Confirm',
    roleName: 'dialog',
    stateWords: [],
    interfaces: ['org.a11y.atspi.Accessible'],
    attributes: {},
    extents: { x: 300, y: 200, w: 300, h: 120 },
    text: null,
    value: null,
    children: []
  }
  const chromeApp: ScriptNode = {
    ref: ref('/ch/app'),
    name: 'Chrome',
    roleName: 'application',
    stateWords: [],
    interfaces: ['org.a11y.atspi.Accessible'],
    attributes: {},
    extents: null,
    text: null,
    value: null,
    children: []
  }
  rpc.add(fxApp)
  rpc.add(winMain)
  rpc.add(btn)
  rpc.add(entry)
  rpc.add(slider)
  rpc.add(link)
  rpc.add(cbx)
  rpc.add(winDialog)
  rpc.add(chromeApp)
  rpc.desktopChildren.push(ref('/fx/app'), ref('/ch/app'))
  return rpc
}

describe('buildAtspiSnapshot', () => {
  it('walks the matched application into a valid unified tree', async () => {
    const rpc = firefoxDesktop()
    const { snapshot, refMap } = await buildAtspiSnapshot(rpc, { application: 'firefox' })

    expect(snapshot.bridge).toBe('atspi')
    expect(snapshot.target).toBe('Firefox')
    expect(snapshot.id.startsWith('a11_')).toBe(true)
    expect(snapshot.captureMs).toBeGreaterThanOrEqual(0)
    expect(snapshot.visionAssisted).toBe(false)
    expect(validateA11yTree(snapshot.elements).ok).toBe(true)

    // Tree order: app root, main window, its five children, then the dialog.
    const roles = snapshot.elements.map((el) => el.role)
    expect(roles).toEqual([
      'application',
      'window',
      'button',
      'text_field',
      'slider',
      'link',
      'checkbox',
      'dialog'
    ])
    // Depth-coded refs: depths 0/1 get flat refs from the running element
    // counter; depth-2 elements are composed after their parent's ref.
    const refs = snapshot.elements.map((el) => el.ref)
    expect(refs).toEqual(['e1', 'e2', 'e2_1', 'e2_2', 'e2_3', 'e2_4', 'e2_5', 'e8'])
    // refMap maps every element ref back to its AT-SPI object reference.
    expect(refMap.size).toBe(snapshot.elements.length)
    expect(refMap.get('e1')).toEqual({ bus: APP_BUS, path: '/fx/app' })
    expect(refMap.get('e2_1')).toEqual({ bus: APP_BUS, path: '/fx/btn' })
  })

  it('derives unified states, values and actions from the walk', async () => {
    const rpc = firefoxDesktop()
    const { snapshot } = await buildAtspiSnapshot(rpc, { application: 'Firefox' })
    const byRef = new Map(snapshot.elements.map((el) => [el.ref, el]))

    // The checked checkbox.
    expect(byRef.get('e2_5')?.states).toEqual(['focusable', 'checked'])
    // The editable entry carries its text value.
    expect(byRef.get('e2_2')?.states).toEqual(['focusable', 'editable'])
    expect(byRef.get('e2_2')?.value).toBe('typed text')
    // The slider carries its numeric value as a string.
    expect(byRef.get('e2_3')?.value).toBe('42')
    // Actions: button with Action+Component → click, focus, scroll, activate.
    expect(byRef.get('e2_1')?.actions).toEqual(['click', 'focus', 'scroll', 'activate'])
    // Entry: editable + EditableText, no Component → focus + set_value.
    expect(byRef.get('e2_2')?.actions).toEqual(['focus', 'set_value'])
    // Link: click role + focusable state → click, focus, activate (no Component → no scroll).
    expect(byRef.get('e2_4')?.actions).toEqual(['click', 'focus', 'activate'])
    // Checkbox with Action → toggle + activate (+focus from the state).
    expect(byRef.get('e2_5')?.actions).toEqual(['focus', 'toggle', 'activate'])
    // Every element carries the application label.
    expect(snapshot.elements.every((el) => el.application === 'Firefox')).toBe(true)
    // Bounds flow through for elements that report extents.
    expect(byRef.get('e2_1')?.bounds).toEqual({ x: 10, y: 10, w: 80, h: 24 })
  })

  it('prefers an exact application match and falls back to substring', async () => {
    const rpc = firefoxDesktop()
    const exact = await buildAtspiSnapshot(rpc, { application: 'CHROME' })
    expect(exact.snapshot.target).toBe('Chrome')

    const substring = await buildAtspiSnapshot(rpc, { application: 'fire' })
    expect(substring.snapshot.target).toBe('Firefox')

    // Exact beats substring: 'fox' matches Firefox only via substring.
    const fox = await buildAtspiSnapshot(rpc, { application: 'fox' })
    expect(fox.snapshot.target).toBe('Firefox')

    await expect(buildAtspiSnapshot(rpc, { application: 'gimp' })).rejects.toThrowError(
      /no AT-SPI application matching 'gimp'/
    )
  })

  it('narrows the walk to one window by title (case-insensitive exact)', async () => {
    const rpc = firefoxDesktop()
    const { snapshot, refMap } = await buildAtspiSnapshot(rpc, {
      application: 'Firefox',
      windowTitle: 'confirm'
    })
    expect(snapshot.elements).toHaveLength(1)
    expect(snapshot.elements[0].role).toBe('dialog')
    expect(snapshot.elements[0].name).toBe('Confirm')
    expect(snapshot.target).toBe('Firefox — confirm')
    expect(refMap.get(snapshot.elements[0].ref)?.path).toBe('/fx/win1')
  })

  it('an unmatched window title falls back to the whole application', async () => {
    const rpc = firefoxDesktop()
    const { snapshot } = await buildAtspiSnapshot(rpc, {
      application: 'Firefox',
      windowTitle: 'no such window'
    })
    expect(snapshot.elements).toHaveLength(8)
  })

  it('enforces the element ceiling and the depth limit', async () => {
    const capped = await buildAtspiSnapshot(firefoxDesktop(), { application: 'Firefox' }, { maxElements: 3 })
    expect(capped.snapshot.elements).toHaveLength(3)
    expect(capped.snapshot.elements.map((el) => el.role)).toEqual(['application', 'window', 'button'])

    const shallow = await buildAtspiSnapshot(firefoxDesktop(), { application: 'Firefox' }, { maxDepth: 1 })
    expect(shallow.snapshot.elements.map((el) => el.role)).toEqual([
      'application',
      'window',
      'dialog'
    ])
  })

  it('skips bounds and values when the options turn them off', async () => {
    const rpc = firefoxDesktop()
    const { snapshot } = await buildAtspiSnapshot(rpc, { application: 'Firefox' }, {
      includeBounds: false,
      includeValues: false
    })
    expect(snapshot.elements.every((el) => el.bounds === null)).toBe(true)
    expect(snapshot.elements.every((el) => el.value === null)).toBe(true)
    expect(rpc.calls.some((c) => c.startsWith('getExtents:'))).toBe(false)
    expect(rpc.calls.some((c) => c.startsWith('getText:') || c.startsWith('getValue:'))).toBe(false)
  })

  it('visits a repeated child path only once (cycle guard)', async () => {
    const rpc = new ScriptedAtspiRpc()
    rpc.add({
      ref: ref('/a/app'),
      name: 'A',
      roleName: 'application',
      stateWords: [],
      interfaces: ['org.a11y.atspi.Accessible'],
      attributes: {},
      extents: null,
      text: null,
      value: null,
      children: [ref('/a/w')]
    })
    rpc.add({
      ref: ref('/a/w'),
      name: 'W',
      roleName: 'frame',
      stateWords: [],
      interfaces: ['org.a11y.atspi.Accessible'],
      attributes: {},
      extents: null,
      text: null,
      value: null,
      // The same child listed twice — the second visit must be a no-op.
      children: [ref('/a/x'), ref('/a/x')]
    })
    rpc.add({
      ref: ref('/a/x'),
      name: 'X',
      roleName: 'push button',
      stateWords: [],
      interfaces: ['org.a11y.atspi.Accessible'],
      attributes: {},
      extents: null,
      text: null,
      value: null,
      children: []
    })
    rpc.desktopChildren.push(ref('/a/app'))
    const { snapshot } = await buildAtspiSnapshot(rpc, { application: 'A' })
    expect(snapshot.elements).toHaveLength(3)
    expect(snapshot.elements.map((el) => el.name)).toEqual(['A', 'W', 'X'])
  })

  it('labels elements with the captured application name, not the request text', async () => {
    const rpc = new ScriptedAtspiRpc()
    rpc.add({
      ref: ref('/b/app'),
      name: 'Weird App',
      roleName: 'application',
      stateWords: [],
      interfaces: ['org.a11y.atspi.Accessible'],
      attributes: {},
      extents: null,
      text: null,
      value: null,
      children: []
    })
    rpc.desktopChildren.push(ref('/b/app'))
    const { snapshot } = await buildAtspiSnapshot(rpc, { application: 'weird app' })
    expect(snapshot.elements[0].application).toBe('Weird App')
  })
})

describe('AtspiClient.connect platform gating', () => {
  it('refuses to connect on non-linux platforms before opening any socket', async () => {
    for (const platform of ['darwin', 'win32', 'freebsd'] as const) {
      try {
        await AtspiClient.connect({ platform })
        throw new Error('expected a refusal')
      } catch (e) {
        expect(e).toBeInstanceOf(SelfImpulseError)
        const err = e as SelfImpulseError
        expect(err.code).toBe('NOT_IMPLEMENTED')
        expect(err.message).toContain('requires linux')
        expect(err.details).toEqual({ required: 'linux', actual: platform })
      }
    }
  })
})
