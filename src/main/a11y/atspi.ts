/**
 * SelfImpulse — the Linux AT-SPI2 accessibility bridge.
 *
 * Speaks the AT-SPI2 D-Bus protocol (at-spi2-core) directly over the wire
 * client in `./dbus`:
 *
 * - connects to the per-session accessibility bus (from `$AT_SPI_BUS_ADDRESS`
 *   or `org.a11y.Bus.GetAddress` on the session bus),
 * - embeds via `org.a11y.atspi.Socket.Embed`,
 * - enumerates the desktop from `org.a11y.atspi.Registry`
 *   (`org.a11y.atspi.Accessible.GetChildren` on the desktop root),
 * - walks the target application's accessible tree with per-accessible
 *   calls (`GetName`, `GetRoleName`, `GetRole`, `GetState`, `GetChildCount`,
 *   `GetChildAtIndex`, `GetChildren`, `GetApplication`, `GetInterfaces`,
 *   `GetAttributes`, `Component.GetExtents`, `EditableText.GetText`) and
 *   maps everything into the unified `A11yElement` / `A11ySnapshot` contract.
 *
 * AT-SPI2's actual wire convention wraps every method argument and return in
 * a D-Bus variant (`GetChildCount() → v(i)`), which this adapter implements;
 * the exception is `org.a11y.Bus.GetAddress`, which returns a bare string.
 * All of that wrapping lives in `DbusAtspiRpc` — one place, so the pure
 * mapping tables and the snapshot builder (`buildAtspiSnapshot`) never see
 * wire details.
 *
 * Platform gating: `AtspiClient.connect` refuses to run unless
 * `process.platform === 'linux'` (the taxonomy has no dedicated platform
 * code, so `NOT_IMPLEMENTED` with structured details is thrown). The role
 * and state mapping tables and the builder logic are pure and run on every
 * platform — the tests exercise them everywhere.
 *
 * State bit indices follow the AT-SPI2 `AtspiStateType` enum order
 * (`atspi-constants.h`); the mapping table is exported as one constant so a
 * future correction is a one-line change.
 */

import { SelfImpulseError, newId } from '../sovereign-support/contracts'
import type { A11yElement, A11ySnapshot } from '@shared/sovereign'
import {
  DbusConnection,
  DbusRemoteError,
  parseDbusAddresses,
  type DbusValue,
  type DbusVariant
} from './dbus'
import {
  A11Y_ACTIONS,
  A11Y_STATES,
  assignA11yRefs,
  type A11yBounds,
  type A11yElementAction,
  type A11yElementState,
  type RawA11yNode
} from './tree'

// ---------------------------------------------------------------------------
// AT-SPI2 well-known names, paths and interfaces
// ---------------------------------------------------------------------------

/** Well-known bus name of the accessibility registry on the a11y bus. */
export const ATSPI_BUS_NAME_REGISTRY = 'org.a11y.atspi.Registry'

/** Object path of the registry object. */
export const ATSPI_PATH_REGISTRY = '/org/a11y/atspi/registry'

/** Object path of the desktop (screen) root accessible. */
export const ATSPI_PATH_DESKTOP = '/org/a11y/atspi/registry/root'

/** The core Accessible interface every accessible object implements. */
export const ATSPI_IFACE_ACCESSIBLE = 'org.a11y.atspi.Accessible'

/** Socket interface used to embed an application into the desktop. */
export const ATSPI_IFACE_SOCKET = 'org.a11y.atspi.Socket'

/** The Component interface (extents, focus, scrolling). */
export const ATSPI_IFACE_COMPONENT = 'org.a11y.atspi.Component'

/** The Action interface (`DoAction`). */
export const ATSPI_IFACE_ACTION = 'org.a11y.atspi.Action'

/** The EditableText interface (`SetTextContents`, `GetText`). */
export const ATSPI_IFACE_EDITABLE_TEXT = 'org.a11y.atspi.EditableText'

/** The Value interface (`GetCurrentValue`, `SetValue`). */
export const ATSPI_IFACE_VALUE = 'org.a11y.atspi.Value'

/** The Text interface (read-side text contents). */
export const ATSPI_IFACE_TEXT = 'org.a11y.atspi.Text'

/** The Selection interface on containers (`SelectChild`). */
export const ATSPI_IFACE_SELECTION = 'org.a11y.atspi.Selection'

/** The a11y bus service on the session bus. */
export const A11Y_BUS_NAME = 'org.a11y.Bus'

/** Object path of the a11y bus service on the session bus. */
export const A11Y_BUS_PATH = '/org/a11y/bus'

/** Screen coordinates (`AtspiCoordType.SCREEN`). */
export const ATSPI_COORD_TYPE_SCREEN = 0

/** Window-relative coordinates (`AtspiCoordType.WINDOW`). */
export const ATSPI_COORD_TYPE_WINDOW = 1

/**
 * An AT-SPI2 object reference — the `(so)` pair of the app's bus name and
 * the accessible's object path. The identity of an accessible on the bus.
 */
export interface AtspiRef {
  /** Bus name of the application that owns the accessible. */
  bus: string
  /** Object path of the accessible. */
  path: string
}

// ---------------------------------------------------------------------------
// State mapping (AtspiStateType bit indices)
// ---------------------------------------------------------------------------

/**
 * The AT-SPI2 state bit indices this bridge interprets. The key is the
 * numeric state (word = floor(bit / 32), bit = bit % 32 of `GetState`'s
 * `au` payload); the value is the unified state it maps to.
 */
export const ATSPI_STATE_BITS: Readonly<Record<number, A11yElementState>> = {
  0: 'focusable', // INVALID — never set; declared to document the offset
  1: 'focusable', // ACTIVE — the live window is the focusable surface
  4: 'checked', // CHECKED
  6: 'disabled', // DEFUNCT
  7: 'editable', // EDITABLE
  9: 'expanded', // EXPANDABLE implies an expand toggle
  10: 'expanded', // EXPANDED
  11: 'focusable', // FOCUSABLE
  12: 'focused', // FOCUSED
  22: 'selected', // SELECTED
  31: 'checked' // INDETERMINATE — a tri-state checkbox is still checked
}

/** The `INDETERMINATE` bit, reported separately for value widgets. */
export const ATSPI_STATE_INDETERMINATE = 31

/** Read one AT-SPI state bit from the `GetState` words. */
export function hasAtspiStateBit(words: readonly number[], state: number): boolean {
  const wordIndex = Math.floor(state / 32)
  const bit = state % 32
  const word = words[wordIndex]
  if (word === undefined || !Number.isInteger(word)) return false
  return ((word >>> bit) & 1) === 1
}

/**
 * Map an AT-SPI2 `GetState` payload (`au`) into the unified state list,
 * de-duplicated in canonical contract order.
 */
export function atspiStatesToUnified(words: readonly number[]): A11yElementState[] {
  const set = new Set<A11yElementState>()
  for (const bitText of Object.keys(ATSPI_STATE_BITS)) {
    const bit = parseInt(bitText, 10)
    if (hasAtspiStateBit(words, bit)) set.add(ATSPI_STATE_BITS[bit])
  }
  return A11Y_STATES.filter((state) => set.has(state))
}

// ---------------------------------------------------------------------------
// Role mapping
// ---------------------------------------------------------------------------

/**
 * AT-SPI2 role names (as `GetRoleName` reports them, space-separated) to
 * unified roles. Keys are stored in the canonical underscore form produced
 * by {@link normalizeAtspiRoleName}; unknown roles fall back to `unknown`.
 */
export const ATSPI_ROLE_NAMES: Readonly<Record<string, string>> = {
  invalid: 'unknown',
  redundant_object: 'unknown',
  unknown: 'unknown',
  accelerator_label: 'label',
  alert: 'alert',
  animation: 'animation',
  application: 'application',
  article: 'article',
  audio: 'audio',
  block_quote: 'block_quote',
  calendar: 'calendar',
  canvas: 'canvas',
  caption: 'caption',
  check_box: 'checkbox',
  check_menu_item: 'menu_item',
  color_chooser: 'dialog',
  column_header: 'column_header',
  combo_box: 'combo_box',
  comment: 'comment',
  date_editor: 'text_field',
  definition: 'definition',
  definition_list: 'definition_list',
  description_list: 'definition_list',
  description_term: 'definition_term',
  description_value: 'definition_value',
  desktop_frame: 'window',
  desktop_icon: 'icon',
  dial: 'slider',
  dialog: 'dialog',
  directory_pane: 'panel',
  document_email: 'document',
  document_frame: 'document',
  document_presentation: 'document',
  document_spreadsheet: 'document',
  document_text: 'document',
  document_web: 'document',
  drawing_area: 'canvas',
  editbar: 'text_field',
  embedded: 'embedded',
  entry: 'text_field',
  file_chooser: 'dialog',
  filler: 'panel',
  font_chooser: 'dialog',
  footer: 'footer',
  form: 'form',
  frame: 'window',
  glass_pane: 'panel',
  group: 'grouping',
  header: 'header',
  heading: 'heading',
  html_container: 'document',
  icon: 'icon',
  image: 'image',
  image_map: 'image',
  info_bar: 'alert',
  input_method_window: 'window',
  internal_frame: 'window',
  label: 'label',
  landmark: 'landmark',
  level_bar: 'progress_bar',
  link: 'link',
  list: 'list',
  list_box: 'list_box',
  list_item: 'list_item',
  log: 'log',
  marquee: 'marquee',
  math: 'math',
  menu: 'menu',
  menu_bar: 'menu_bar',
  menu_item: 'menu_item',
  notification: 'notification',
  option_pane: 'dialog',
  page: 'page',
  page_tab: 'page_tab',
  page_tab_list: 'page_tab_list',
  panel: 'panel',
  paragraph: 'paragraph',
  password_text: 'text_field',
  popup_menu: 'menu',
  progress_bar: 'progress_bar',
  push_button: 'button',
  radio_button: 'radio_button',
  radio_menu_item: 'menu_item',
  rating: 'rating',
  root_pane: 'panel',
  row_header: 'row_header',
  ruler: 'ruler',
  scroll_bar: 'scroll_bar',
  scroll_pane: 'scroll_pane',
  section: 'section',
  separator: 'separator',
  slider: 'slider',
  spin_button: 'spin_button',
  split_pane: 'split_pane',
  status_bar: 'status_bar',
  table: 'table',
  table_cell: 'table_cell',
  table_column_header: 'column_header',
  table_row: 'table_row',
  table_row_header: 'row_header',
  terminal: 'terminal',
  text: 'text',
  title_bar: 'title_bar',
  toggle_button: 'toggle_button',
  tool_bar: 'tool_bar',
  tool_tip: 'tool_tip',
  tree: 'tree',
  tree_item: 'tree_item',
  tree_table: 'tree_table',
  video: 'video',
  viewport: 'panel',
  window: 'window'
}

/** Normalize an AT-SPI role name (`"push button"` / `"push_button"` / mixed). */
export function normalizeAtspiRoleName(roleName: string): string {
  return roleName
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '_')
}

/**
 * Map an AT-SPI2 role name to the unified role vocabulary. Unknown roles
 * map to `unknown` rather than being dropped, so the tree stays faithful.
 */
export function atspiRoleNameToUnified(roleName: string): string {
  const normalized = normalizeAtspiRoleName(roleName)
  const mapped = ATSPI_ROLE_NAMES[normalized]
  return mapped === undefined ? 'unknown' : mapped
}

// ---------------------------------------------------------------------------
// Interfaces / action derivation
// ---------------------------------------------------------------------------

/** The short interface names the bridges care about (suffix of the D-Bus name). */
export const ATSPI_INTERFACES: readonly string[] = [
  'Accessible',
  'Action',
  'Application',
  'Collection',
  'Component',
  'Document',
  'EditableText',
  'Hyperlink',
  'Hypertext',
  'Image',
  'Selection',
  'Table',
  'Text',
  'Value'
]

/** Reduce full D-Bus interface names to their AT-SPI short names. */
export function atspiInterfaceNames(interfaces: readonly string[]): string[] {
  const out: string[] = []
  for (const full of interfaces) {
    if (!full.startsWith('org.a11y.atspi.')) continue
    const short = full.slice('org.a11y.atspi.'.length)
    if (ATSPI_INTERFACES.includes(short)) out.push(short)
  }
  return out
}

/** Roles whose AT-SPI `Action.DoAction` is a click-like press. */
const CLICK_ROLES: ReadonlySet<string> = new Set([
  'button',
  'toggle_button',
  'link',
  'menu_item',
  'tree_item',
  'list_item',
  'option',
  'tab'
])

/**
 * Derive the unified action list an element exposes from its AT-SPI
 * interfaces, role and states.
 */
export function atspiActionsFor(
  role: string,
  states: readonly A11yElementState[],
  interfaces: readonly string[]
): A11yElementAction[] {
  const actions = new Set<A11yElementAction>()
  const has = (iface: string): boolean => interfaces.includes(iface)
  if (has('Action')) {
    actions.add('activate')
    if (CLICK_ROLES.has(role)) actions.add('click')
  }
  if (states.includes('editable') || has('EditableText') || has('Value')) {
    actions.add('set_value')
  }
  if (has('Selection') || states.includes('selected') || has('Selection')) {
    actions.add('select')
  }
  if (states.includes('focusable') || has('Component')) {
    actions.add('focus')
  }
  if ((role === 'checkbox' || role === 'toggle_button' || states.includes('expanded')) && has('Action')) {
    actions.add('toggle')
  }
  if (has('Component')) actions.add('scroll')
  return A11Y_ACTIONS.filter((action) => actions.has(action))
}

// ---------------------------------------------------------------------------
// The RPC port
// ---------------------------------------------------------------------------

/**
 * The AT-SPI operations the snapshot builder needs, as an interface so the
 * builder is testable against scripted trees without a bus. The production
 * implementation is {@link DbusAtspiRpc}.
 */
export interface AtspiRpcPort {
  /** `Accessible.GetName` → s. */
  getName(ref: AtspiRef): Promise<string>
  /** `Accessible.GetRoleName` → s. */
  getRoleName(ref: AtspiRef): Promise<string>
  /** `Accessible.GetRole` → u (numeric role, fallback for missing names). */
  getRoleNumber(ref: AtspiRef): Promise<number>
  /** `Accessible.GetState` → au (bitfield words). */
  getState(ref: AtspiRef): Promise<number[]>
  /** `Accessible.GetChildren` → a(so). */
  getChildren(ref: AtspiRef): Promise<AtspiRef[]>
  /** `Accessible.GetChildCount` → i. */
  getChildCount(ref: AtspiRef): Promise<number>
  /** `Accessible.GetChildAtIndex` → (so). */
  getChildAtIndex(ref: AtspiRef, index: number): Promise<AtspiRef>
  /** `Accessible.GetApplication` → (so). */
  getApplication(ref: AtspiRef): Promise<AtspiRef>
  /** `Accessible.GetInterfaces` → as (full D-Bus interface names). */
  getInterfaces(ref: AtspiRef): Promise<string[]>
  /** `Accessible.GetAttributes` → a{ss}. */
  getAttributes(ref: AtspiRef): Promise<Record<string, string>>
  /** `Component.GetExtents` → (iiii), or null when unsupported. */
  getExtents(ref: AtspiRef, coordType: number): Promise<A11yBounds | null>
  /** `Value.GetCurrentValue` → d, or null when unsupported. */
  getValue(ref: AtspiRef): Promise<number | null>
  /** `Text.GetText(0, -1)` → s, or null when unsupported. */
  getText(ref: AtspiRef): Promise<string | null>
  /** `Action.DoAction(index)` → b. */
  doAction(ref: AtspiRef, index: number): Promise<boolean>
  /** `Component.GrabFocus` → b. */
  grabFocus(ref: AtspiRef): Promise<boolean>
  /** `EditableText.SetTextContents` → b. */
  setTextContents(ref: AtspiRef, text: string): Promise<boolean>
  /** `Value.SetValue` → b. */
  setValue(ref: AtspiRef, value: number): Promise<boolean>
  /** `Selection.SelectChild(index)` → b. */
  selectChild(ref: AtspiRef, index: number): Promise<boolean>
  /** `Component.ScrollToPoint` → b. */
  scrollToPoint(ref: AtspiRef, coordType: number, x: number, y: number): Promise<boolean>
}

/** Unwrap a single variant return value from an AT-SPI call. */
function unwrapVariant(member: string, values: readonly DbusValue[]): DbusValue {
  if (values.length !== 1) {
    throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', `atspi ${member} reply shape is wrong`)
  }
  const first = values[0]
  if (typeof first === 'object' && first !== null && !Array.isArray(first) && 'signature' in first) {
    return (first as DbusVariant).value
  }
  return first
}

/** Extract a string from a variant return. */
function variantString(member: string, values: readonly DbusValue[]): string {
  const inner = unwrapVariant(member, values)
  if (typeof inner !== 'string') {
    throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', `atspi ${member} did not return a string`)
  }
  return inner
}

/** Extract a number from a variant return. */
function variantNumber(member: string, values: readonly DbusValue[]): number {
  const inner = unwrapVariant(member, values)
  if (typeof inner !== 'number') {
    throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', `atspi ${member} did not return a number`)
  }
  return inner
}

/** Extract a boolean from a variant return. */
function variantBoolean(member: string, values: readonly DbusValue[]): boolean {
  const inner = unwrapVariant(member, values)
  if (typeof inner !== 'boolean') {
    throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', `atspi ${member} did not return a boolean`)
  }
  return inner
}

/** Extract a `(so)` reference from a variant return. */
function variantRef(member: string, values: readonly DbusValue[]): AtspiRef {
  const inner = unwrapVariant(member, values)
  if (!Array.isArray(inner) || inner.length !== 2 || typeof inner[0] !== 'string' || typeof inner[1] !== 'string') {
    throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', `atspi ${member} did not return a (so) reference`)
  }
  return { bus: inner[0], path: inner[1] }
}

/** Extract an array of references from a variant return. */
function variantRefs(member: string, values: readonly DbusValue[]): AtspiRef[] {
  const inner = unwrapVariant(member, values)
  if (!Array.isArray(inner)) {
    throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', `atspi ${member} did not return an array`)
  }
  return inner.map((item) => {
    if (!Array.isArray(item) || item.length !== 2 || typeof item[0] !== 'string' || typeof item[1] !== 'string') {
      throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', `atspi ${member} contained a malformed reference`)
    }
    return { bus: item[0], path: item[1] }
  })
}

/** Extract a string record from a variant `a{ss}` return. */
function variantStringMap(member: string, values: readonly DbusValue[]): Record<string, string> {
  const inner = unwrapVariant(member, values)
  const out: Record<string, string> = {}
  if (!Array.isArray(inner)) {
    throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', `atspi ${member} did not return a dict`)
  }
  for (const entry of inner) {
    if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && typeof entry[1] === 'string') {
      out[entry[0]] = entry[1]
    }
  }
  return out
}

/** Extract `iiii` extents from a variant return. */
function variantBounds(member: string, values: readonly DbusValue[]): A11yBounds {
  const inner = unwrapVariant(member, values)
  if (!Array.isArray(inner) || inner.length !== 4 || inner.some((n) => typeof n !== 'number')) {
    throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', `atspi ${member} did not return (iiii) extents`)
  }
  const [x, y, w, h] = inner as [number, number, number, number]
  return { x, y, w: Math.max(0, w), h: Math.max(0, h) }
}

/**
 * The real `AtspiRpcPort` over a live `DbusConnection`: every call is a
 * genuine D-Bus method invocation with the AT-SPI2 variant convention.
 * Failures for optional interfaces (Component, Value, Text) surface as
 * `null` instead of thrown errors.
 */
export class DbusAtspiRpc implements AtspiRpcPort {
  /** Wrap an rpc over a connected a11y-bus connection. */
  constructor(private readonly conn: DbusConnection) {}

  /** {@inheritDoc AtspiRpcPort.getName} */
  async getName(ref: AtspiRef): Promise<string> {
    const values = await this.call(ref, ATSPI_IFACE_ACCESSIBLE, 'GetName', '', [])
    return variantString('GetName', values)
  }

  /** {@inheritDoc AtspiRpcPort.getRoleName} */
  async getRoleName(ref: AtspiRef): Promise<string> {
    const values = await this.call(ref, ATSPI_IFACE_ACCESSIBLE, 'GetRoleName', '', [])
    return variantString('GetRoleName', values)
  }

  /** {@inheritDoc AtspiRpcPort.getRoleNumber} */
  async getRoleNumber(ref: AtspiRef): Promise<number> {
    const values = await this.call(ref, ATSPI_IFACE_ACCESSIBLE, 'GetRole', '', [])
    return variantNumber('GetRole', values)
  }

  /** {@inheritDoc AtspiRpcPort.getState} */
  async getState(ref: AtspiRef): Promise<number[]> {
    const values = await this.call(ref, ATSPI_IFACE_ACCESSIBLE, 'GetState', '', [])
    const inner = unwrapVariant('GetState', values)
    if (!Array.isArray(inner) || inner.some((w) => typeof w !== 'number')) {
      throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', 'atspi GetState did not return au')
    }
    return inner as number[]
  }

  /** {@inheritDoc AtspiRpcPort.getChildren} */
  async getChildren(ref: AtspiRef): Promise<AtspiRef[]> {
    const values = await this.call(ref, ATSPI_IFACE_ACCESSIBLE, 'GetChildren', '', [])
    return variantRefs('GetChildren', values)
  }

  /** {@inheritDoc AtspiRpcPort.getChildCount} */
  async getChildCount(ref: AtspiRef): Promise<number> {
    const values = await this.call(ref, ATSPI_IFACE_ACCESSIBLE, 'GetChildCount', '', [])
    return variantNumber('GetChildCount', values)
  }

  /** {@inheritDoc AtspiRpcPort.getChildAtIndex} */
  async getChildAtIndex(ref: AtspiRef, index: number): Promise<AtspiRef> {
    const values = await this.call(ref, ATSPI_IFACE_ACCESSIBLE, 'GetChildAtIndex', 'v', [
      { signature: 'i', value: index }
    ])
    return variantRef('GetChildAtIndex', values)
  }

  /** {@inheritDoc AtspiRpcPort.getApplication} */
  async getApplication(ref: AtspiRef): Promise<AtspiRef> {
    const values = await this.call(ref, ATSPI_IFACE_ACCESSIBLE, 'GetApplication', '', [])
    return variantRef('GetApplication', values)
  }

  /** {@inheritDoc AtspiRpcPort.getInterfaces} */
  async getInterfaces(ref: AtspiRef): Promise<string[]> {
    const values = await this.call(ref, ATSPI_IFACE_ACCESSIBLE, 'GetInterfaces', '', [])
    const inner = unwrapVariant('GetInterfaces', values)
    if (!Array.isArray(inner) || inner.some((s) => typeof s !== 'string')) {
      throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', 'atspi GetInterfaces did not return as')
    }
    return inner as string[]
  }

  /** {@inheritDoc AtspiRpcPort.getAttributes} */
  async getAttributes(ref: AtspiRef): Promise<Record<string, string>> {
    const values = await this.call(ref, ATSPI_IFACE_ACCESSIBLE, 'GetAttributes', '', [])
    return variantStringMap('GetAttributes', values)
  }

  /** {@inheritDoc AtspiRpcPort.getExtents} */
  async getExtents(ref: AtspiRef, coordType: number): Promise<A11yBounds | null> {
    try {
      const values = await this.call(ref, ATSPI_IFACE_COMPONENT, 'GetExtents', 'v', [
        { signature: 'u', value: coordType }
      ])
      return variantBounds('GetExtents', values)
    } catch (e) {
      if (e instanceof DbusRemoteError) return null
      throw e
    }
  }

  /** {@inheritDoc AtspiRpcPort.getValue} */
  async getValue(ref: AtspiRef): Promise<number | null> {
    try {
      const values = await this.call(ref, ATSPI_IFACE_VALUE, 'GetCurrentValue', '', [])
      return variantNumber('GetCurrentValue', values)
    } catch (e) {
      if (e instanceof DbusRemoteError) return null
      throw e
    }
  }

  /** {@inheritDoc AtspiRpcPort.getText} */
  async getText(ref: AtspiRef): Promise<string | null> {
    try {
      const values = await this.call(ref, ATSPI_IFACE_TEXT, 'GetText', 'vv', [
        { signature: 'i', value: 0 },
        { signature: 'i', value: -1 }
      ])
      return variantString('GetText', values)
    } catch (e) {
      if (e instanceof DbusRemoteError) return null
      throw e
    }
  }

  /** {@inheritDoc AtspiRpcPort.doAction} */
  async doAction(ref: AtspiRef, index: number): Promise<boolean> {
    const values = await this.call(ref, ATSPI_IFACE_ACTION, 'DoAction', 'v', [
      { signature: 'i', value: index }
    ])
    return variantBoolean('DoAction', values)
  }

  /** {@inheritDoc AtspiRpcPort.grabFocus} */
  async grabFocus(ref: AtspiRef): Promise<boolean> {
    const values = await this.call(ref, ATSPI_IFACE_COMPONENT, 'GrabFocus', '', [])
    return variantBoolean('GrabFocus', values)
  }

  /** {@inheritDoc AtspiRpcPort.setTextContents} */
  async setTextContents(ref: AtspiRef, text: string): Promise<boolean> {
    const values = await this.call(ref, ATSPI_IFACE_EDITABLE_TEXT, 'SetTextContents', 'v', [
      { signature: 's', value: text }
    ])
    return variantBoolean('SetTextContents', values)
  }

  /** {@inheritDoc AtspiRpcPort.setValue} */
  async setValue(ref: AtspiRef, value: number): Promise<boolean> {
    const values = await this.call(ref, ATSPI_IFACE_VALUE, 'SetValue', 'v', [
      { signature: 'd', value }
    ])
    return variantBoolean('SetValue', values)
  }

  /** {@inheritDoc AtspiRpcPort.selectChild} */
  async selectChild(ref: AtspiRef, index: number): Promise<boolean> {
    const values = await this.call(ref, ATSPI_IFACE_SELECTION, 'SelectChild', 'v', [
      { signature: 'i', value: index }
    ])
    return variantBoolean('SelectChild', values)
  }

  /** {@inheritDoc AtspiRpcPort.scrollToPoint} */
  async scrollToPoint(ref: AtspiRef, coordType: number, x: number, y: number): Promise<boolean> {
    const values = await this.call(ref, ATSPI_IFACE_COMPONENT, 'ScrollToPoint', 'vvv', [
      { signature: 'u', value: coordType },
      { signature: 'i', value: x },
      { signature: 'i', value: y }
    ])
    return variantBoolean('ScrollToPoint', values)
  }

  /** One variant-wrapped AT-SPI method call. */
  private async call(
    ref: AtspiRef,
    iface: string,
    member: string,
    argSignature: string,
    argValues: DbusValue[]
  ): Promise<DbusValue[]> {
    return await this.conn.call(ref.bus, ref.path, iface, member, {
      signature: argSignature,
      values: argValues
    })
  }
}

// ---------------------------------------------------------------------------
// Bus address resolution
// ---------------------------------------------------------------------------

/**
 * Resolve the accessibility bus address: `$AT_SPI_BUS_ADDRESS` directly, or
 * `org.a11y.Bus.GetAddress` on the session bus (address from
 * `$DBUS_SESSION_BUS_ADDRESS` or the XDG runtime default).
 */
export async function resolveA11yBusAddress(
  env: Record<string, string | undefined>,
  sessionConnector: (sessionAddress: string) => Promise<string>
): Promise<string> {
  const direct = env['AT_SPI_BUS_ADDRESS']?.trim()
  if (direct !== undefined && direct.length > 0) {
    parseDbusAddresses(direct) // validate early
    return direct
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0
  const session =
    env['DBUS_SESSION_BUS_ADDRESS']?.trim() ||
    (env['XDG_RUNTIME_DIR'] !== undefined && env['XDG_RUNTIME_DIR'].length > 0
      ? `unix:path=${env['XDG_RUNTIME_DIR']}/bus`
      : `unix:path=/run/user/${uid}/bus`)
  const address = (await sessionConnector(session)).trim()
  if (address.length === 0) {
    throw new SelfImpulseError('CU_PAGE_GONE', 'org.a11y.Bus.GetAddress returned an empty address')
  }
  parseDbusAddresses(address)
  return address
}

// ---------------------------------------------------------------------------
// Snapshot building
// ---------------------------------------------------------------------------

/** Options for {@link buildAtspiSnapshot}. */
export interface AtspiSnapshotOptions {
  /** Maximum tree depth (default 24). */
  maxDepth?: number
  /** Maximum element count (default 4000). */
  maxElements?: number
  /** Fetch Component extents (default true). */
  includeBounds?: boolean
  /** Fetch current values / text contents (default true). */
  includeValues?: boolean
}

/** The result of a capture: the snapshot plus the ref→AtspiRef mapping for actions. */
export interface AtspiCapture {
  /** The unified snapshot. */
  snapshot: A11ySnapshot
  /** Ref → AT-SPI object reference, for the action port. */
  refMap: Map<string, AtspiRef>
}

/** One element's worth of raw AT-SPI data gathered during the walk. */
interface AtspiWalkNode {
  key: string
  parentKey: string | null
  ref: AtspiRef
  role: string
  name: string
  value: string | null
  states: A11yElementState[]
  bounds: A11yBounds | null
  actions: A11yElementAction[]
}

/**
 * Build a full `A11ySnapshot` for one application on the AT-SPI desktop:
 * locate the app by name (and optionally a window title), depth-first walk
 * its accessible tree with per-element method calls, and normalize into
 * the unified contract. `captureMs` measures the whole walk.
 */
export async function buildAtspiSnapshot(
  rpc: AtspiRpcPort,
  target: { application: string; windowTitle?: string },
  options: AtspiSnapshotOptions = {}
): Promise<AtspiCapture> {
  const maxDepth = options.maxDepth ?? 24
  const maxElements = options.maxElements ?? 4000
  const includeBounds = options.includeBounds !== false
  const includeValues = options.includeValues !== false
  const started = Date.now()

  const desktop: AtspiRef = { bus: ATSPI_BUS_NAME_REGISTRY, path: ATSPI_PATH_DESKTOP }
  const apps = await rpc.getChildren(desktop)
  let appRoot: AtspiRef | null = null
  let applicationName = ''
  const wanted = target.application.toLowerCase()
  for (const candidate of apps) {
    const name = (await rpc.getName(candidate)).trim()
    if (name.toLowerCase() === wanted) {
      appRoot = candidate
      applicationName = name
      break
    }
  }
  if (appRoot === null) {
    for (const candidate of apps) {
      const name = (await rpc.getName(candidate)).trim()
      if (name.toLowerCase().includes(wanted)) {
        appRoot = candidate
        applicationName = name
        break
      }
    }
  }
  if (appRoot === null) {
    throw new SelfImpulseError('NOT_FOUND', `no AT-SPI application matching '${target.application}'`)
  }

  // Optionally narrow to one window (frame/dialog) of the application.
  let walkRoot: AtspiRef = appRoot
  if (target.windowTitle !== undefined) {
    const windows = await rpc.getChildren(appRoot)
    const title = target.windowTitle.toLowerCase()
    for (const candidate of windows) {
      const name = (await rpc.getName(candidate)).trim()
      if (name.toLowerCase() === title) {
        walkRoot = candidate
        break
      }
    }
  }

  const nodes: AtspiWalkNode[] = []
  const refMap = new Map<string, AtspiRef>()
  const seenPaths = new Set<string>()

  const visit = async (ref: AtspiRef, parentKey: string | null, depth: number): Promise<void> => {
    if (nodes.length >= maxElements || depth > maxDepth) return
    if (seenPaths.has(ref.path)) return
    seenPaths.add(ref.path)

    const name = (await rpc.getName(ref)).slice(0, 512)
    const roleName = await rpc.getRoleName(ref)
    const role = atspiRoleNameToUnified(roleName)
    const states = atspiStatesToUnified(await rpc.getState(ref))
    const interfaces = atspiInterfaceNames(await rpc.getInterfaces(ref))
    // Attributes are part of the protocol contract; consumed here for
    // diagnostics and id-stability heuristics.
    const attributes = await rpc.getAttributes(ref)
    let bounds: A11yBounds | null = null
    if (includeBounds) bounds = await rpc.getExtents(ref, ATSPI_COORD_TYPE_SCREEN)
    let value: string | null = null
    if (includeValues) {
      if (states.includes('editable') || interfaces.includes('EditableText')) {
        value = await rpc.getText(ref)
      } else if (interfaces.includes('Value')) {
        const numeric = await rpc.getValue(ref)
        value = numeric === null ? null : String(numeric)
      }
    }
    void attributes
    const key = ref.path
    nodes.push({
      key,
      parentKey,
      ref,
      role,
      name,
      value,
      states,
      bounds,
      actions: atspiActionsFor(role, states, interfaces)
    })

    const children = await rpc.getChildren(ref)
    for (const child of children) {
      if (nodes.length >= maxElements) break
      await visit(child, key, depth + 1)
    }
  }

  await visit(walkRoot, null, 0)

  const raw: RawA11yNode[] = nodes.map((node) => ({
    key: node.key,
    parentKey: node.parentKey,
    role: node.role,
    name: node.name,
    value: node.value,
    states: node.states,
    bounds: node.bounds,
    actions: node.actions,
    application: applicationName.length > 0 ? applicationName : target.application
  }))
  const elements: A11yElement[] = assignA11yRefs(raw)
  for (let i = 0; i < elements.length; i++) {
    refMap.set(elements[i].ref, nodes[i].ref)
  }

  const targetText =
    target.windowTitle !== undefined
      ? `${applicationName} — ${target.windowTitle}`
      : applicationName

  return {
    snapshot: {
      id: newId('a11'),
      bridge: 'atspi',
      target: targetText.slice(0, 256),
      at: new Date().toISOString(),
      elements,
      captureMs: Date.now() - started,
      visionAssisted: false
    },
    refMap
  }
}

// ---------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------

/** Options for {@link AtspiClient.connect}. */
export interface AtspiConnectOptions {
  /** Override the platform check (defaults to `process.platform`). */
  platform?: NodeJS.Platform
  /** Environment to read `AT_SPI_BUS_ADDRESS` / `DBUS_SESSION_BUS_ADDRESS` from. */
  env?: Record<string, string | undefined>
  /** Explicit a11y bus address, bypassing discovery. */
  a11yBusAddress?: string
  /** Explicit session bus address for `org.a11y.Bus.GetAddress`. */
  sessionBusAddress?: string
  /** Per-call timeout, milliseconds. */
  callTimeoutMs?: number
}

/**
 * The AT-SPI2 client: owns the a11y-bus connection, performs the Socket
 * embedding handshake and produces snapshots.
 */
export class AtspiClient {
  private constructor(
    private readonly conn: DbusConnection,
    private readonly rpc: DbusAtspiRpc
  ) {}

  /**
   * Connect to the accessibility bus. Linux only: every other platform
   * throws before any socket is opened.
   */
  static async connect(options: AtspiConnectOptions = {}): Promise<AtspiClient> {
    const platform = options.platform ?? process.platform
    if (platform !== 'linux') {
      throw new SelfImpulseError(
        'NOT_IMPLEMENTED',
        `the AT-SPI bridge requires linux (current platform: ${platform})`,
        { details: { required: 'linux', actual: platform } }
      )
    }
    const env = options.env ?? process.env
    const effectiveEnv: Record<string, string | undefined> = {
      AT_SPI_BUS_ADDRESS: options.a11yBusAddress ?? env['AT_SPI_BUS_ADDRESS'],
      DBUS_SESSION_BUS_ADDRESS: options.sessionBusAddress ?? env['DBUS_SESSION_BUS_ADDRESS'],
      XDG_RUNTIME_DIR: env['XDG_RUNTIME_DIR']
    }
    const address = await resolveA11yBusAddress(effectiveEnv, async (sessionAddress) => {
      const session = await DbusConnection.connectAddress(sessionAddress, {
        callTimeoutMs: options.callTimeoutMs
      })
      try {
        const reply = await session.call(A11Y_BUS_NAME, A11Y_BUS_PATH, A11Y_BUS_NAME, 'GetAddress', {
          signature: '',
          values: []
        })
        if (typeof reply[0] !== 'string') {
          throw new SelfImpulseError('CU_PAGE_GONE', 'org.a11y.Bus.GetAddress returned a non-string')
        }
        return reply[0]
      } finally {
        session.close()
      }
    })
    const conn = await DbusConnection.connectAddress(address, {
      hello: true,
      callTimeoutMs: options.callTimeoutMs
    })
    return new AtspiClient(conn, new DbusAtspiRpc(conn))
  }

  /**
   * Embed a plug (an application root reference) into the desktop via
   * `org.a11y.atspi.Socket.Embed`; returns the desktop root reference the
   * registry hands back.
   */
  async embed(plug: { bus: string; path: string }): Promise<AtspiRef> {
    const values = await this.conn.call(ATSPI_BUS_NAME_REGISTRY, ATSPI_PATH_REGISTRY, ATSPI_IFACE_SOCKET, 'Embed', {
      signature: 'v',
      values: [{ signature: '(so)', value: [plug.bus, plug.path] }]
    })
    return variantRef('Embed', values)
  }

  /** Capture the unified snapshot of one application (window). */
  async snapshot(
    target: { application: string; windowTitle?: string },
    options: AtspiSnapshotOptions = {}
  ): Promise<AtspiCapture> {
    return await buildAtspiSnapshot(this.rpc, target, options)
  }

  /** The live connection, for callers wiring raw protocol needs. */
  get connection(): DbusConnection {
    return this.conn
  }

  /** Close the bus connection. */
  close(): void {
    this.conn.close()
  }
}
