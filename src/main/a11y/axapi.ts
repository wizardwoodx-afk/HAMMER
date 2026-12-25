/**
 * SelfImpulse — the macOS Accessibility (AX) bridge.
 *
 * macOS exposes its accessibility tree through System Events' UI scripting
 * API, which JavaScript for Automation (JXA) reaches via `osascript`. This
 * bridge generates REAL JXA:
 *
 * - `buildAxSnapshotScript` renders the tree-capture script: find the
 *   process by name, pick the window (first, or by title), then walk
 *   `uiElements()` collecting role, subrole, name, value, help, position,
 *   size, actions (`AXPress`, `AXSetValue`, …), enabled / focused /
 *   selected / expanded — emitting one JSON line per element between
 *   `__AX_BEGIN__` / `__AX_END__` markers. The script returns the joined
 *   string, which `osascript` prints to stdout.
 * - `parseAxOutput` validates those lines into `AxElementLine` records and
 *   `buildAxSnapshot` normalizes them into the unified contract through
 *   the role table (`AX_ROLES`, 34 entries covering role + subrole forms).
 * - `buildAxActionScript` renders the executor: resolve an element by its
 *   snapshot path (`windows[0].uiElements[2]…`), then apply the action —
 *   `press()` for AXPress, `value = …` for AXSetValue, `focused = true`,
 *   `selected = true`.
 * - `spawnOsascript` runs a JXA script through `osascript -l JavaScript`
 *   (gated to `darwin`; every other platform throws before spawning).
 *
 * Script generation, escaping, parsing and mapping are pure and tested on
 * every platform; only the spawn is platform-gated.
 */

import { execFile } from 'node:child_process'
import { SelfImpulseError } from '@shared/sovereign'
import { newId } from '../sovereign-support/contracts'
import type { A11yElement, A11ySnapshot } from '@shared/sovereign'
import { A11Y_ACTIONS, assignA11yRefs, type A11yElementAction, type A11yElementState, type RawA11yNode } from './tree'

/** Output markers delimiting the JSON payload. */
export const AX_BEGIN_MARKER = '__AX_BEGIN__'
export const AX_END_MARKER = '__AX_END__'
/** Metadata line prefix carrying application identity. */
export const AX_META_MARKER = '__AX_META__'
/** Error prefix the script returns instead of a payload. */
export const AX_ERROR_MARKER = '__AX_ERROR__'
/** Success marker the action scripts print. */
export const AX_OK_MARKER = '__AX_OK__'

// ---------------------------------------------------------------------------
// Role mapping
// ---------------------------------------------------------------------------

/**
 * macOS AX role / subrole names to unified roles. Keys are used for both
 * role (`AXButton`) and subrole (`AXTabButton`) forms; unknown roles map
 * to `unknown` so nothing is dropped.
 */
export const AX_ROLES: Readonly<Record<string, string>> = {
  AXApplication: 'application',
  AXButton: 'button',
  AXCheckBox: 'checkbox',
  AXRadioButton: 'radio_button',
  AXTextField: 'text_field',
  AXSecureTextField: 'text_field',
  AXTextArea: 'text_area',
  AXStaticText: 'text',
  AXHeading: 'heading',
  AXLink: 'link',
  AXImage: 'image',
  AXGroup: 'grouping',
  AXWindow: 'window',
  AXSheet: 'dialog',
  AXDialog: 'dialog',
  AXDrawer: 'panel',
  AXMenu: 'menu',
  AXMenuBar: 'menu_bar',
  AXMenuItem: 'menu_item',
  AXPopUpButton: 'combo_box',
  AXComboBox: 'combo_box',
  AXList: 'list',
  AXTable: 'table',
  AXGrid: 'table',
  AXRow: 'table_row',
  AXCell: 'table_cell',
  AXOutline: 'tree',
  AXOutlineItem: 'tree_item',
  AXScrollArea: 'scroll_pane',
  AXTabGroup: 'page_tab_list',
  AXTabButton: 'page_tab',
  AXSlider: 'slider',
  AXProgressIndicator: 'progress_bar',
  AXToolbar: 'tool_bar',
  AXSplitGroup: 'split_pane',
  AXHelpTag: 'tool_tip',
  AXWebArea: 'document',
  AXGrowArea: 'panel',
  AXLayoutArea: 'panel',
  AXSplitter: 'separator',
  AXValueIndicator: 'unknown',
  AXSystemWide: 'unknown'
}

/** Map a macOS role or subrole to the unified role vocabulary. */
export function axRoleToUnified(role: string): string {
  const mapped = AX_ROLES[role]
  return mapped === undefined ? 'unknown' : mapped
}

// ---------------------------------------------------------------------------
// Line model + parsing
// ---------------------------------------------------------------------------

/** One element as the JXA capture script emits it. */
export interface AxElementLine {
  /** Element path within the process (`0`, `0.2`, `0.2.1`, …). */
  path: string
  /** Parent path ('' for the window root). */
  parent: string
  /** AX role, e.g. `AXButton`. */
  role: string
  /** AX subrole, e.g. `AXTabButton`. */
  subrole: string
  /** Accessible name. */
  name: string
  /** Current value. */
  value: string
  /** Help text. */
  help: string
  /** Position in points, or null. */
  pos: { x: number; y: number } | null
  /** Size in points, or null. */
  size: { w: number; h: number } | null
  /** Actions the element reports (`AXPress`, …). */
  actions: string[]
  /** Enabled. */
  enabled: boolean
  /** Focused. */
  focused: boolean
  /** Selected. */
  selected: boolean
  /** Expanded (disclosure state). */
  expanded: boolean
}

/** The meta line describing the captured application. */
export interface AxMetaLine {
  /** Process name. */
  application: string
  /** Process id. */
  pid: number
  /** Window title. */
  window: string
}

/** Pick a string field with a default. */
function axString(record: Record<string, unknown>, key: string, fallback = ''): string {
  const value = record[key]
  return typeof value === 'string' ? value : fallback
}

/**
 * Parse the raw stdout of the capture script: the meta line, then the
 * element JSON lines between the markers. Throws
 * `PROVIDER_RESPONSE_INVALID` on malformed payloads and surfaces the
 * script's own error marker as `CU_PAGE_GONE`.
 */
export function parseAxOutput(lines: readonly string[]): { meta: AxMetaLine; elements: AxElementLine[] } {
  let meta: AxMetaLine | null = null
  const elements: AxElementLine[] = []
  let inPayload = false
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    if (line === AX_BEGIN_MARKER) {
      inPayload = true
      continue
    }
    if (line === AX_END_MARKER) {
      inPayload = false
      continue
    }
    if (!inPayload) continue
    if (line.startsWith(AX_ERROR_MARKER)) {
      throw new SelfImpulseError('CU_PAGE_GONE', `ax capture failed: ${line.slice(AX_ERROR_MARKER.length).trim()}`)
    }
    if (line.startsWith(AX_META_MARKER)) {
      const payload = line.slice(AX_META_MARKER.length).trim()
      if (payload.length === 0) continue
      const parsed = JSON.parse(payload) as Record<string, unknown>
      meta = {
        application: axString(parsed, 'application'),
        pid: typeof parsed['pid'] === 'number' ? parsed['pid'] : 0,
        window: axString(parsed, 'window')
      }
      continue
    }
    const parsed = JSON.parse(line) as Record<string, unknown>
    const pos = parsed['pos']
    const size = parsed['size']
    const actions = parsed['actions']
    if (!Array.isArray(actions)) {
      throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', 'ax element: actions must be an array')
    }
    elements.push({
      path: axString(parsed, 'path'),
      parent: axString(parsed, 'parent', ''),
      role: axString(parsed, 'role'),
      subrole: axString(parsed, 'subrole'),
      name: axString(parsed, 'name'),
      value: axString(parsed, 'value'),
      help: axString(parsed, 'help'),
      pos:
        typeof pos === 'object' && pos !== null && typeof (pos as Record<string, unknown>)['x'] === 'number'
          ? (pos as { x: number; y: number })
          : null,
      size:
        typeof size === 'object' && size !== null && typeof (size as Record<string, unknown>)['w'] === 'number'
          ? (size as { w: number; h: number })
          : null,
      actions: actions.filter((a): a is string => typeof a === 'string'),
      enabled: parsed['enabled'] === true,
      focused: parsed['focused'] === true,
      selected: parsed['selected'] === true,
      expanded: parsed['expanded'] === true
    })
  }
  if (meta === null) {
    throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', 'ax output had no meta line')
  }
  if (elements.length === 0) {
    throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', 'ax output had no elements')
  }
  return { meta, elements }
}

// ---------------------------------------------------------------------------
// Element normalization
// ---------------------------------------------------------------------------

/** Unified states for an AX element line. */
export function axStatesFor(line: AxElementLine): A11yElementState[] {
  const states = new Set<A11yElementState>()
  if (!line.enabled) states.add('disabled')
  if (line.focused) states.add('focused')
  if (line.selected) states.add('selected')
  if (line.expanded) states.add('expanded')
  if (line.actions.includes('AXSetValue')) states.add('editable')
  if (line.enabled && (line.actions.includes('AXPress') || line.actions.includes('AXSetValue'))) {
    states.add('focusable')
  }
  return [...states]
}

/** Unified actions for an AX element line. */
export function axActionsFor(line: AxElementLine): A11yElementAction[] {
  const role = axRoleToUnified(line.subrole.length > 0 && AX_ROLES[line.subrole] !== undefined ? line.subrole : line.role)
  const actions = new Set<A11yElementAction>()
  if (line.actions.includes('AXPress')) {
    actions.add('activate')
    if (role === 'button' || role === 'menu_item' || role === 'link') actions.add('click')
  }
  if (line.actions.includes('AXSetValue')) actions.add('set_value')
  if (role === 'list' || role === 'table' || role === 'tree') actions.add('select')
  if (line.actions.includes('AXPress') && (role === 'checkbox' || role === 'page_tab' || role === 'tree_item')) {
    actions.add('toggle')
  }
  if (!line.enabled === false) actions.add('focus')
  return A11Y_ACTIONS.filter((action) => actions.has(action))
}

/** Bounds for an AX element line, `null` when position or size is missing. */
export function axBoundsFor(line: AxElementLine): { x: number; y: number; w: number; h: number } | null {
  if (line.pos === null || line.size === null) return null
  return { x: line.pos.x, y: line.pos.y, w: Math.max(0, line.size.w), h: Math.max(0, line.size.h) }
}

/** The result of an AX capture. */
export interface AxCapture {
  /** The unified snapshot. */
  snapshot: A11ySnapshot
  /** Ref → element path, for the action port. */
  pathMap: Map<string, string>
}

/**
 * Normalize parsed AX output into the unified snapshot. `captureMs` is
 * measured by the caller (it includes the osascript round-trip).
 */
export function buildAxSnapshot(lines: readonly string[], target: string, captureMs: number): AxCapture {
  const { meta, elements } = parseAxOutput(lines)
  const knownPaths = new Set(elements.map((line) => line.path))
  const raw: RawA11yNode[] = elements.map((line) => {
    if (line.path.length === 0) {
      throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', 'ax element has an empty path')
    }
    if (line.parent !== '' && !knownPaths.has(line.parent)) {
      throw new SelfImpulseError(
        'PROVIDER_RESPONSE_INVALID',
        `ax element '${line.path}' references unknown parent '${line.parent}'`
      )
    }
    const role =
      line.subrole.length > 0 && AX_ROLES[line.subrole] !== undefined
        ? AX_ROLES[line.subrole]
        : axRoleToUnified(line.role)
    return {
      key: line.path,
      parentKey: line.parent === '' ? null : line.parent,
      role,
      name: line.name.length > 0 ? line.name : line.help,
      value: line.value.length > 0 ? line.value : null,
      states: axStatesFor(line),
      bounds: axBoundsFor(line),
      actions: axActionsFor(line),
      application: meta.application.length > 0 ? meta.application : target
    }
  })
  const unified: A11yElement[] = assignA11yRefs(raw)
  const pathMap = new Map<string, string>()
  for (let i = 0; i < unified.length; i++) {
    pathMap.set(unified[i].ref, elements[i].path)
  }
  return {
    snapshot: {
      id: newId('a11'),
      bridge: 'axapi',
      target: target.slice(0, 256),
      at: new Date().toISOString(),
      elements: unified,
      captureMs,
      visionAssisted: false
    },
    pathMap
  }
}

// ---------------------------------------------------------------------------
// Script generation
// ---------------------------------------------------------------------------

/** Escape a value for a JavaScript single-quoted literal inside JXA. */
export function escapeJavaScriptString(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/[\r\n]+/g, ' ')
}

/** Options for the capture script. */
export interface AxScriptOptions {
  /** Process name to capture (`Safari`, `Terminal`, …). */
  application: string
  /** Optional window title filter. */
  windowTitle?: string
  /** Maximum elements to emit (default 2000). */
  maxElements?: number
  /** Maximum tree depth (default 24). */
  maxDepth?: number
}

/**
 * Render the tree-capture JXA script. The script locates the process by
 * name, picks the window (by title, else the frontmost), walks the UI
 * element tree and returns one JSON line per element between the
 * begin/end markers.
 */
export function buildAxSnapshotScript(options: AxScriptOptions): string {
  const app = escapeJavaScriptString(options.application)
  const title = options.windowTitle === undefined ? '' : escapeJavaScriptString(options.windowTitle)
  const maxElements = Math.max(16, Math.floor(options.maxElements ?? 2000))
  const maxDepth = Math.max(1, Math.floor(options.maxDepth ?? 24))
  return [
    'function run() {',
    "  var se = Application('System Events');",
    `  var wanted = '${app}';`,
    `  var title = '${title}';`,
    `  var maxElements = ${maxElements};`,
    `  var maxDepth = ${maxDepth};`,
    '  var processes = se.processes();',
    '  var proc = null;',
    '  for (var i = 0; i < processes.length; i++) {',
    '    if (processes[i].name() === wanted) { proc = processes[i]; break }',
    '  }',
    "  if (proc === null) { return '" + AX_ERROR_MARKER + "no process named ' + wanted; }",
    '  var windows = proc.windows();',
    '  if (windows.length === 0) { return "' + AX_ERROR_MARKER + 'the process has no windows"; }',
    '  var win = windows[0];',
    "  if (title !== '') {",
    '    for (var w = 0; w < windows.length; w++) {',
    "      var name = '';",
    '      try { name = windows[w].name() } catch (e) { name = \'\' }',
    "      if (name === title) { win = windows[w]; break }",
    '    }',
    '  }',
    '  var out = [];',
    // The meta line is part of the framed payload: the parser only accepts
    // it between the begin/end markers, so the begin marker comes first.
    `  out.push('${AX_BEGIN_MARKER}');`,
    `  out.push('${AX_META_MARKER}' + JSON.stringify({ application: proc.name(), pid: proc.unixId(), window: (function () { try { return win.name() } catch (e) { return \'\' } })() }));`,
    '  function safeText(fn) { try { var v = fn(); return v === undefined || v === null ? \'\' : String(v) } catch (e) { return \'\' } }',
    '  function safePoint(fn) { try { var v = fn(); if (v === undefined || v === null) { return null } return { x: v.x, y: v.y } } catch (e) { return null } }',
    '  function safeSize(fn) { try { var v = fn(); if (v === undefined || v === null) { return null } return { w: v.width, h: v.height } } catch (e) { return null } }',
    '  function safeBool(fn) { try { var v = fn(); return v === true } catch (e) { return false } }',
    '  function describe(el, path, parentPath) {',
    '    return {',
    '      path: path,',
    '      parent: parentPath,',
    '      role: safeText(el.role),',
    '      subrole: safeText(el.subrole),',
    '      name: safeText(el.name),',
    '      value: safeText(el.value),',
    '      help: safeText(el.help),',
    '      pos: safePoint(el.position),',
    '      size: safeSize(el.size),',
    '      actions: (function () { try { return el.actions() } catch (e) { return [] } })(),',
    '      enabled: safeBool(el.enabled),',
    '      focused: safeBool(el.focused),',
    '      selected: safeBool(el.selected),',
    '      expanded: safeBool(el.expanded)',
    '    };',
    '  }',
    '  function walk(el, path, parentPath, depth) {',
    '    if (out.length - 2 >= maxElements || depth > maxDepth) { return }',
    '    out.push(JSON.stringify(describe(el, path, parentPath)));',
    '    var kids = [];',
    '    try { kids = el.uiElements() } catch (e) { kids = [] }',
    '    for (var k = 0; k < kids.length; k++) {',
    "      walk(kids[k], path + '.' + k, path, depth + 1);",
    '    }',
    '  }',
    '  walk(win, \'0\', \'\', 0);',
    `  out.push('${AX_END_MARKER}');`,
    '  return out.join(\'\\n\');',
    '}',
    'run()'
  ].join('\n')
}

/**
 * Render the action-executor JXA script: resolve the element by its
 * snapshot path against the process, then apply the action. `click` is
 * refused at the port level (see {@link AxActionPort}); the script covers
 * the executable actions.
 */
export function buildAxActionScript(action: string, application: string, path: string, text: string): string {
  const app = escapeJavaScriptString(application)
  const pathLit = escapeJavaScriptString(path)
  const actionLit = escapeJavaScriptString(action)
  const valueLit = escapeJavaScriptString(text)
  return [
    'function run() {',
    "  var se = Application('System Events');",
    `  var appName = '${app}';`,
    `  var elPath = '${pathLit}';`,
    `  var action = '${actionLit}';`,
    `  var value = '${valueLit}';`,
    '  var proc = se.processes.byName(appName);',
    '  var parts = elPath.split(\'.\');',
    '  var el = proc.windows[parts[0]];',
    '  for (var i = 1; i < parts.length; i++) {',
    '    el = el.uiElements[parts[i]];',
    '  }',
    '  if (el === null || el === undefined) { return \'element not found\'; }',
    '  if (action === \'activate\') {',
    '    var acts = [];',
    '    try { acts = el.actions() } catch (e) { acts = [] }',
    "    if (acts.indexOf('AXPress') < 0) { return 'element does not expose AXPress'; }",
    '    el.press();',
    '  } else if (action === \'set_value\') {',
    '    el.value = value;',
    '  } else if (action === \'focus\') {',
    '    el.focused = true;',
    '  } else if (action === \'select\') {',
    '    el.selected = true;',
    '  } else if (action === \'toggle\') {',
    '    el.press();',
    '  } else {',
    "    return 'unsupported action ' + action;",
    '  }',
    `  return '${AX_OK_MARKER}';`,
    '}',
    'run()'
  ].join('\n')
}

// ---------------------------------------------------------------------------
// Spawning
// ---------------------------------------------------------------------------

/**
 * Run a JXA script via `osascript -l JavaScript` on macOS. Gated to
 * `darwin`; any other platform throws before a process is spawned.
 */
export function spawnOsascript(script: string, timeoutMs = 30000): Promise<string[]> {
  if (process.platform !== 'darwin') {
    throw new SelfImpulseError(
      'NOT_IMPLEMENTED',
      `the AX bridge requires darwin (current platform: ${process.platform})`,
      { details: { required: 'darwin', actual: process.platform } }
    )
  }
  return new Promise<string[]>((resolve, reject) => {
    execFile(
      'osascript',
      ['-l', 'JavaScript', '-e', script],
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error !== null) {
          reject(
            new SelfImpulseError('TOOL_EXECUTION_FAILED', `osascript failed: ${error.message}`, {
              details: { stderr: stderr.slice(0, 2048) }
            })
          )
          return
        }
        resolve(stdout.split(/\r?\n/))
      }
    )
  })
}

// ---------------------------------------------------------------------------
// Action port
// ---------------------------------------------------------------------------

/** How a JXA script gets executed (injected so tests script it). */
export type AxScriptRunner = (script: string) => Promise<string[]>

/**
 * The AX action executor: renders the follow-up JXA per action and runs it
 * through the injected runner (the production runner is
 * {@link spawnOsascript}). A real mouse click would steal focus and move
 * the user's cursor — refused; plan an `activate` (AXPress) instead.
 */
export class AxActionPort {
  /** Build the port over a runner + the ref→path mapping of a snapshot. */
  constructor(
    private readonly run: AxScriptRunner,
    private readonly pathMap: Map<string, string>,
    private readonly application: string
  ) {}

  /** The bridge this port executes for. */
  readonly bridge = 'axapi' as const

  private pathFor(ref: string): string {
    const path = this.pathMap.get(ref)
    if (path === undefined) {
      throw new SelfImpulseError('NOT_FOUND', `no ax element path for ref '${ref}'`)
    }
    return path
  }

  /** `press()` (AXPress). */
  async activate(ref: string): Promise<void> {
    await this.run(buildAxActionScript('activate', this.application, this.pathFor(ref), ''))
  }

  /** A real mouse click steals the foreground; refused on this bridge. */
  async click(ref: string): Promise<void> {
    void ref
    throw new SelfImpulseError(
      'CU_INPUT_REJECTED',
      'axapi click would steal the foreground; plan an activate step instead'
    )
  }

  /** `value = text` (AXSetValue). */
  async set_value(ref: string, text: string): Promise<void> {
    await this.run(buildAxActionScript('set_value', this.application, this.pathFor(ref), text))
  }

  /** `selected = true`. */
  async select(ref: string): Promise<void> {
    await this.run(buildAxActionScript('select', this.application, this.pathFor(ref), ''))
  }

  /** `press()` on a toggle-shaped element. */
  async toggle(ref: string): Promise<void> {
    await this.run(buildAxActionScript('toggle', this.application, this.pathFor(ref), ''))
  }

  /** `focused = true`. */
  async focus(ref: string): Promise<void> {
    await this.run(buildAxActionScript('focus', this.application, this.pathFor(ref), ''))
  }

  /** macOS AX has no pattern-level scroll; refused (needs wheel events). */
  async scroll(ref: string): Promise<void> {
    void ref
    throw new SelfImpulseError(
      'CU_INPUT_REJECTED',
      'axapi scroll is not reachable through System Events actions; use set_value on sliders'
    )
  }
}

// ---------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------

/**
 * The macOS AX client: spawns the capture script, parses and normalizes
 * the output, and exposes the action port bound to the captured paths.
 */
export class AxClient {
  private constructor(
    private readonly capture: AxCapture,
    private readonly runner: AxScriptRunner
  ) {}

  /**
   * Capture an application's accessibility tree through osascript. Gated
   * to darwin at spawn time; generation and parsing stay testable
   * everywhere via {@link buildAxSnapshot}.
   */
  static async capture(
    options: AxScriptOptions,
    runner: AxScriptRunner = spawnOsascript
  ): Promise<AxClient> {
    const started = Date.now()
    const lines = await runner(buildAxSnapshotScript(options))
    const targetText =
      options.windowTitle !== undefined
        ? `${options.application} — ${options.windowTitle}`
        : options.application
    const capture = buildAxSnapshot(lines, targetText, Date.now() - started)
    return new AxClient(capture, runner)
  }

  /** The last capture's snapshot. */
  get snapshot(): A11ySnapshot {
    return this.capture.snapshot
  }

  /** The action port bound to the captured element paths. */
  get actions(): AxActionPort {
    return new AxActionPort(
      this.runner,
      this.capture.pathMap,
      this.capture.snapshot.elements[0]?.application ?? this.capture.snapshot.target
    )
  }
}
