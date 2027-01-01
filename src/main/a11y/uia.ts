/**
 * SelfImpulse — the Windows UI Automation bridge.
 *
 * Windows exposes its accessibility tree through UIA
 * (`System.Windows.Automation`), which is reachable from PowerShell without
 * any third-party tooling. This bridge therefore works by GENERATING REAL
 * POWERSHELL:
 *
 * - `buildUiaSnapshotScript` renders the tree-capture script (RootElement
 *   FindAll over top-level windows, a stack walk over the matched window,
 *   Name / ClassName / AutomationId / ControlType / BoundingRectangle /
 *   IsEnabled / IsOffscreen / IsKeyboardFocusable / RuntimeId, pattern
 *   availability for Invoke, Value, SelectionItem, Toggle and Scroll) that
 *   emits strict one-JSON-per-line output delimited by `__UIA_BEGIN__` /
 *   `__UIA_END__` markers.
 * - `parseUiaLines` validates those lines into `UiaElementLine` records
 *   and `buildUiaSnapshot` normalizes them into the unified
 *   `A11yElement` / `A11ySnapshot` contract through the control-type → role
 *   mapping table (`UIA_CONTROL_TYPES`, 39 entries).
 * - `buildUiaActionScript` renders the follow-up executor script that
 *   re-locates an element by RuntimeId and applies InvokePattern /
 *   ValuePattern.SetValue / SelectionItemPattern.Select / TogglePattern /
 *   SetFocus / ScrollPattern.
 * - `spawnUiaBridge` runs the generated script through `powershell.exe`
 *   (gated to `win32`; every other platform throws before spawning).
 *
 * Script generation, escaping, JSON parsing and mapping are pure and
 * unit-tested on every platform; only the process spawn is platform-gated.
 */

import { execFile } from 'node:child_process'
import { SelfImpulseError } from '@shared/sovereign'
import { newId } from '../sovereign-support/contracts'
import type { A11yElement, A11ySnapshot } from '@shared/sovereign'
import { A11Y_ACTIONS, assignA11yRefs, type A11yElementAction, type A11yElementState, type RawA11yNode } from './tree'

/** Output markers delimiting the JSON payload from any other noise. */
export const UIA_BEGIN_MARKER = '__UIA_BEGIN__'
export const UIA_END_MARKER = '__UIA_END__'
/** Metadata line prefix carrying window/process identity. */
export const UIA_META_MARKER = '__UIA_META__'
/** Success marker the action scripts print. */
export const UIA_OK_MARKER = '__UIA_OK__'

// ---------------------------------------------------------------------------
// Control type mapping
// ---------------------------------------------------------------------------

/**
 * `ControlType.*` programmatic names to unified roles. Everything the
 * capture script emits is mapped here; unmapped types fall back to
 * `unknown` so no element is ever dropped.
 */
export const UIA_CONTROL_TYPES: Readonly<Record<string, string>> = {
  'ControlType.Button': 'button',
  'ControlType.Calendar': 'calendar',
  'ControlType.CheckBox': 'checkbox',
  'ControlType.ComboBox': 'combo_box',
  'ControlType.Custom': 'unknown',
  'ControlType.DataGrid': 'table',
  'ControlType.DataItem': 'table_cell',
  'ControlType.Document': 'document',
  'ControlType.Edit': 'text_field',
  'ControlType.Group': 'grouping',
  'ControlType.Header': 'header',
  'ControlType.HeaderItem': 'column_header',
  'ControlType.Hyperlink': 'link',
  'ControlType.Image': 'image',
  'ControlType.List': 'list',
  'ControlType.ListItem': 'list_item',
  'ControlType.Menu': 'menu',
  'ControlType.MenuBar': 'menu_bar',
  'ControlType.MenuItem': 'menu_item',
  'ControlType.Pane': 'panel',
  'ControlType.ProgressBar': 'progress_bar',
  'ControlType.RadioButton': 'radio_button',
  'ControlType.ScrollBar': 'scroll_bar',
  'ControlType.Separator': 'separator',
  'ControlType.Slider': 'slider',
  'ControlType.Spinner': 'spin_button',
  'ControlType.SplitButton': 'button',
  'ControlType.StatusBar': 'status_bar',
  'ControlType.Tab': 'page_tab_list',
  'ControlType.TabItem': 'page_tab',
  'ControlType.Table': 'table',
  'ControlType.Text': 'text',
  'ControlType.Thumb': 'slider',
  'ControlType.TitleBar': 'title_bar',
  'ControlType.ToolBar': 'tool_bar',
  'ControlType.ToolTip': 'tool_tip',
  'ControlType.Tree': 'tree',
  'ControlType.TreeItem': 'tree_item',
  'ControlType.Window': 'window',
  'ControlType.SemanticZoom': 'unknown'
}

/** Map a UIA programmatic control-type name to the unified role. */
export function uiaControlTypeToRole(programmaticName: string): string {
  const mapped = UIA_CONTROL_TYPES[programmaticName]
  return mapped === undefined ? 'unknown' : mapped
}

// ---------------------------------------------------------------------------
// Line model + parsing
// ---------------------------------------------------------------------------

/** One element as the PowerShell capture script emits it. */
export interface UiaElementLine {
  /** RuntimeId joined with `-`; the element's identity across calls. */
  rid: string
  /** Parent RuntimeId, '' when the element is the window root. */
  prid: string
  /** AutomationElement.Name */
  name: string
  /** AutomationElement.ClassName */
  cls: string
  /** AutomationElement.AutomationId */
  aid: string
  /** ControlType programmatic name (`ControlType.Button`). */
  ct: string
  /** BoundingRectangle. */
  r: { x: number; y: number; w: number; h: number }
  /** IsEnabled. */
  en: boolean
  /** IsOffscreen. */
  off: boolean
  /** IsKeyboardFocusable. */
  kf: boolean
  /** ValuePattern value ('' when absent). */
  val: string
  /** ValuePattern.IsReadOnly (false when the pattern is absent). */
  ro: boolean
  /** SelectionItemPattern.IsSelected (null when absent). */
  sel: boolean | null
  /** ToggleState ('' / 'On' / 'Off' / 'Indeterminate'). */
  tog: string
  /** InvokePattern available. */
  ip: boolean
  /** ValuePattern available. */
  vp: boolean
  /** SelectionItemPattern available. */
  sp: boolean
  /** TogglePattern available. */
  tp: boolean
  /** ScrollPattern available. */
  scp: boolean
}

/** The meta line describing the captured window. */
export interface UiaMetaLine {
  /** Window title. */
  window: string
  /** Owning process name. */
  process: string
  /** Oworing process id. */
  pid: number
}

/** Require a boolean field on a parsed JSON record. */
function boolField(record: Record<string, unknown>, key: string, what: string): boolean {
  const value = record[key]
  if (typeof value !== 'boolean') {
    throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', `uia ${what}: field '${key}' must be a boolean`)
  }
  return value
}

/** Require a string field on a parsed JSON record. */
function strField(record: Record<string, unknown>, key: string, what: string, fallback?: string): string {
  const value = record[key]
  if (typeof value === 'string') return value
  if (fallback !== undefined && (value === undefined || value === null)) return fallback
  throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', `uia ${what}: field '${key}' must be a string`)
}

/**
 * Parse the raw stdout of the capture script: the meta line, then the
 * element JSON lines between the begin/end markers. Throws
 * `PROVIDER_RESPONSE_INVALID` on any malformed line.
 */
export function parseUiaOutput(lines: readonly string[]): { meta: UiaMetaLine; elements: UiaElementLine[] } {
  let meta: UiaMetaLine | null = null
  const elements: UiaElementLine[] = []
  let inPayload = false
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    if (line === UIA_BEGIN_MARKER) {
      inPayload = true
      continue
    }
    if (line === UIA_END_MARKER) {
      inPayload = false
      continue
    }
    if (!inPayload) continue
    if (line.startsWith(UIA_META_MARKER)) {
      const payload = line.slice(UIA_META_MARKER.length).trim()
      if (payload.length === 0) continue
      const parsed = JSON.parse(payload) as Record<string, unknown>
      meta = {
        window: strField(parsed, 'window', 'meta', ''),
        process: strField(parsed, 'process', 'meta', ''),
        pid: typeof parsed['pid'] === 'number' ? parsed['pid'] : 0
      }
      continue
    }
    const parsed = JSON.parse(line) as Record<string, unknown>
    const rect = parsed['r']
    if (typeof rect !== 'object' || rect === null) {
      throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', 'uia element: missing rect object')
    }
    const rectRecord = rect as Record<string, unknown>
    for (const key of ['x', 'y', 'w', 'h'] as const) {
      if (typeof rectRecord[key] !== 'number') {
        throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', `uia element rect: '${key}' must be a number`)
      }
    }
    const sel = parsed['sel']
    elements.push({
      rid: strField(parsed, 'rid', 'element'),
      prid: strField(parsed, 'prid', 'element', ''),
      name: strField(parsed, 'name', 'element', ''),
      cls: strField(parsed, 'cls', 'element', ''),
      aid: strField(parsed, 'aid', 'element', ''),
      ct: strField(parsed, 'ct', 'element'),
      r: rectRecord as { x: number; y: number; w: number; h: number },
      en: boolField(parsed, 'en', 'element'),
      off: boolField(parsed, 'off', 'element'),
      kf: boolField(parsed, 'kf', 'element'),
      val: strField(parsed, 'val', 'element', ''),
      ro: parsed['ro'] === true,
      sel: sel === null || sel === undefined ? null : sel === true,
      tog: strField(parsed, 'tog', 'element', ''),
      ip: boolField(parsed, 'ip', 'element'),
      vp: boolField(parsed, 'vp', 'element'),
      sp: boolField(parsed, 'sp', 'element'),
      tp: boolField(parsed, 'tp', 'element'),
      scp: boolField(parsed, 'scp', 'element')
    })
  }
  if (meta === null) {
    throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', 'uia output had no meta line')
  }
  if (elements.length === 0) {
    throw new SelfImpulseError('PROVIDER_RESPONSE_INVALID', 'uia output had no elements')
  }
  return { meta, elements }
}

// ---------------------------------------------------------------------------
// Element normalization
// ---------------------------------------------------------------------------

/** Unified states for a UIA element line. */
export function uiaStatesFor(line: UiaElementLine): A11yElementState[] {
  const states = new Set<A11yElementState>()
  if (!line.en) states.add('disabled')
  if (line.kf && line.en) states.add('focusable')
  if (line.vp && !line.ro && line.en) states.add('editable')
  if (line.sel === true) states.add('selected')
  if (line.tog === 'On' || line.tog === 'Indeterminate') states.add('checked')
  return [...states]
}

/** Unified actions for a UIA element line. */
export function uiaActionsFor(line: UiaElementLine): A11yElementAction[] {
  const actions = new Set<A11yElementAction>()
  if (line.ip) {
    actions.add('activate')
    if (line.ct === 'ControlType.Button' || line.ct === 'ControlType.SplitButton') actions.add('click')
  }
  if (line.vp) actions.add('set_value')
  if (line.sp) actions.add('select')
  if (line.tp) actions.add('toggle')
  if (line.kf) actions.add('focus')
  if (line.scp) actions.add('scroll')
  return A11Y_ACTIONS.filter((action) => actions.has(action))
}

/** Bounds for a UIA element line, `null` for empty rectangles. */
export function uiaBoundsFor(line: UiaElementLine): { x: number; y: number; w: number; h: number } | null {
  if (line.r.w <= 0 || line.r.h <= 0) return null
  return line.r
}

/** The result of a UIA capture. */
export interface UiaCapture {
  /** The unified snapshot. */
  snapshot: A11ySnapshot
  /** Ref → RuntimeId, for the action port. */
  ridMap: Map<string, string>
}

/**
 * The order `assignA11yRefs` emits nodes in: depth-first pre-order from the
 * single root, children in capture order (`tree.ts` walks the same shape).
 *
 * The unified `A11yElement` carries no bridge-local key, so pairing refs with
 * RuntimeIds by array index is only correct when the capture happens to arrive
 * in DFS order. This rebuilds the walk from the parent links instead, so the
 * pairing is by element identity regardless of the order PowerShell emitted.
 */
function dfsOrderedLines(elements: readonly UiaElementLine[]): UiaElementLine[] {
  const childrenOf = new Map<string, UiaElementLine[]>()
  let root: UiaElementLine | undefined
  for (const line of elements) {
    if (line.prid === '') {
      root = line
      continue
    }
    const siblings = childrenOf.get(line.prid)
    if (siblings === undefined) childrenOf.set(line.prid, [line])
    else siblings.push(line)
  }
  if (root === undefined) return [...elements]
  const ordered: UiaElementLine[] = []
  const stack: UiaElementLine[] = [root]
  while (stack.length > 0) {
    const line = stack.pop() as UiaElementLine
    ordered.push(line)
    const children = childrenOf.get(line.rid) ?? []
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i])
  }
  return ordered
}

/**
 * Normalize parsed UIA output into the unified snapshot. `captureMs` is
 * measured by the caller (it includes the PowerShell round-trip).
 */
export function buildUiaSnapshot(
  lines: readonly string[],
  target: string,
  captureMs: number
): UiaCapture {
  const { meta, elements } = parseUiaOutput(lines)
  const byRid = new Set(elements.map((line) => line.rid))
  const raw: RawA11yNode[] = elements.map((line) => {
    if (line.prid !== '' && !byRid.has(line.prid)) {
      throw new SelfImpulseError(
        'PROVIDER_RESPONSE_INVALID',
        `uia element '${line.rid}' references unknown parent '${line.prid}'`
      )
    }
    return {
      key: line.rid,
      parentKey: line.prid === '' ? null : line.prid,
      role: uiaControlTypeToRole(line.ct),
      name: line.name,
      value: line.val.length > 0 ? line.val : null,
      states: uiaStatesFor(line),
      bounds: uiaBoundsFor(line),
      actions: uiaActionsFor(line),
      application: meta.process.length > 0 ? meta.process : meta.window
    }
  })
  const unified: A11yElement[] = assignA11yRefs(raw)
  // Pair by tree position, not capture position: `unified` is in DFS order,
  // so the RuntimeIds must be walked in the same order to stay aligned.
  const ordered = dfsOrderedLines(elements)
  const ridMap = new Map<string, string>()
  for (let i = 0; i < unified.length; i++) {
    ridMap.set(unified[i].ref, ordered[i].rid)
  }
  return {
    snapshot: {
      id: newId('a11'),
      bridge: 'uia',
      target: target.slice(0, 256),
      at: new Date().toISOString(),
      elements: unified,
      captureMs,
      visionAssisted: false
    },
    ridMap
  }
}

// ---------------------------------------------------------------------------
// Script generation
// ---------------------------------------------------------------------------

/** Escape a value for a PowerShell single-quoted literal. */
export function escapePowerShellString(value: string): string {
  return value.replace(/'/g, "''").replace(/[\r\n]+/g, ' ')
}

/** Options for the capture script. */
export interface UiaScriptOptions {
  /** Match the window by exact title first, then substring. */
  windowTitle: string
  /** Optional process name filter (e.g. `firefox`). */
  processName?: string
  /** Maximum elements to emit (default 2000). */
  maxElements?: number
  /** Maximum tree depth (default 24). */
  maxDepth?: number
}

/**
 * Render the tree-capture PowerShell script. The script:
 *
 * 1. loads `UIAutomationClient`,
 * 2. finds the target top-level window by title (exact, then substring) on
 *    `AutomationElement.RootElement`,
 * 3. stack-walks the window emitting one `ConvertTo-Json -Compress` line
 *    per element between `__UIA_BEGIN__` / `__UIA_END__` markers.
 */
export function buildUiaSnapshotScript(options: UiaScriptOptions): string {
  const title = escapePowerShellString(options.windowTitle)
  const processName = options.processName === undefined ? '' : escapePowerShellString(options.processName)
  const maxElements = Math.max(16, Math.floor(options.maxElements ?? 2000))
  const maxDepth = Math.max(1, Math.floor(options.maxDepth ?? 24))
  return [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName UIAutomationClient',
    "$root = [System.Windows.Automation.AutomationElement]::RootElement",
    '$windows = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)',
    '$targetWindow = $null',
    `foreach ($w in $windows) { if ($w.Current.Name -eq '${title}') { $targetWindow = $w; break } }`,
    `if ($null -eq $targetWindow) { foreach ($w in $windows) { if ($w.Current.Name -like '*${title}*') { $targetWindow = $w; break } } }`,
    `if ('${processName}' -ne '' -and $null -ne $targetWindow) { $pn = (Get-Process -Id $targetWindow.Current.ProcessId -ErrorAction SilentlyContinue).ProcessName; if ($pn -ne '${processName}') { $targetWindow = $null } }`,
    "if ($null -eq $targetWindow) { Write-Output 'no matching window'; exit 3 }",
    `$meta = @{ window = $targetWindow.Current.Name; process = (Get-Process -Id $targetWindow.Current.ProcessId -ErrorAction SilentlyContinue).ProcessName; pid = $targetWindow.Current.ProcessId }`,
    // The meta line is part of the framed payload: the parser only accepts
    // it between the begin/end markers, so the begin marker comes first.
    `Write-Output '${UIA_BEGIN_MARKER}'`,
    `Write-Output '${UIA_META_MARKER}' + ($meta | ConvertTo-Json -Compress -Depth 3)`,
    '$stack = New-Object System.Collections.Stack',
    "$stack.Push(@{ el = $targetWindow; depth = 0; prid = '' })",
    '$count = 0',
    'while ($stack.Count -gt 0) {',
    '  $frame = $stack.Pop()',
    `  if ($frame.depth -gt ${maxDepth} -or $count -ge ${maxElements}) { continue }`,
    '  $el = $frame.el',
    '  $rid = ($el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::RuntimeIdProperty) -join \'-\')',
    '  $val = \'\'',
    '  $ro = $false',
    '  $vpObj = $null',
    '  if ($el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsValuePatternAvailableProperty)) {',
    '    if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vpObj)) {',
    '      $val = [string]$vpObj.Current.Value',
    '      $ro = [bool]$vpObj.Current.IsReadOnly',
    '    }',
    '  }',
    '  $sel = $null',
    '  $spObj = $null',
    '  if ($el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsSelectionItemPatternAvailableProperty)) {',
    '    if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$spObj)) { $sel = $spObj.Current.IsSelected }',
    '  }',
    "  $tog = ''",
    '  $tpObj = $null',
    '  if ($el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsTogglePatternAvailableProperty)) {',
    '    if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tpObj)) { $tog = $tpObj.Current.ToggleState.ToString() }',
    '  }',
    '  $rect = $el.Current.BoundingRectangle',
    '  $obj = @{',
    "    rid = $rid; prid = $frame.prid; name = $el.Current.Name; cls = [string]$el.Current.ClassName; aid = [string]$el.Current.AutomationId;",
    '    ct = $el.Current.ControlType.ProgrammaticName;',
    '    r = @{ x = [Math]::Floor($rect.X); y = [Math]::Floor($rect.Y); w = [Math]::Floor($rect.Width); h = [Math]::Floor($rect.Height) };',
    '    en = $el.Current.IsEnabled; off = $el.Current.IsOffscreen; kf = $el.Current.IsKeyboardFocusable;',
    '    val = $val; ro = $ro; sel = $sel; tog = $tog;',
    '    ip = [bool]$el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsInvokePatternAvailableProperty);',
    '    vp = [bool]$el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsValuePatternAvailableProperty);',
    '    sp = [bool]$el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsSelectionItemPatternAvailableProperty);',
    '    tp = [bool]$el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsTogglePatternAvailableProperty);',
    '    scp = [bool]$el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsScrollPatternAvailableProperty)',
    '  }',
    '  Write-Output ($obj | ConvertTo-Json -Compress -Depth 4)',
    '  $count = $count + 1',
    '  $children = $el.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)',
    '  for ($i = $children.Count - 1; $i -ge 0; $i--) {',
    '    $stack.Push(@{ el = $children.Item($i); depth = ($frame.depth + 1); prid = $rid })',
    '  }',
    '}',
    `Write-Output '${UIA_END_MARKER}'`,
    'exit 0'
  ].join('\n')
}

/**
 * Render the action-executor PowerShell script: locate the element by
 * RuntimeId across the whole desktop tree, then apply the pattern the
 * action maps to.
 */
export function buildUiaActionScript(action: string, rid: string, text: string): string {
  const ridLit = escapePowerShellString(rid)
  const actionLit = escapePowerShellString(action)
  const valueLit = escapePowerShellString(text)
  return [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName UIAutomationClient',
    '$root = [System.Windows.Automation.AutomationElement]::RootElement',
    `\$rid = '${ridLit}'`,
    `\$action = '${actionLit}'`,
    `\$value = '${valueLit}'`,
    '$target = $null',
    '$search = New-Object System.Collections.Stack',
    '$search.Push($root)',
    'while ($search.Count -gt 0 -and $null -eq $target) {',
    '  $el = $search.Pop()',
    "  $elRid = ($el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::RuntimeIdProperty) -join '-')",
    '  if ($elRid -eq $rid) { $target = $el; break }',
    '  $kids = $el.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)',
    '  foreach ($k in $kids) { $search.Push($k) }',
    '}',
    "if ($null -eq $target) { Write-Output 'element not found'; exit 4 }",
    "switch ($action) {",
    "  'invoke' { $target.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }",
    "  'set_value' { $target.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($value) }",
    "  'select' { $target.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select() }",
    "  'toggle' { $target.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle() }",
    "  'focus' { $target.SetFocus() }",
    "  'scroll' {",
    '    $scroller = $target',
    '    $pattern = $null',
    '    while ($null -ne $scroller) {',
    '      $ok = $scroller.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern, [ref]$pattern)',
    '      if ($ok) { break }',
    '      $scroller = [System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($scroller)',
    '    }',
    "    if ($null -eq $scroller) { Write-Output 'no scroll pattern'; exit 5 }",
    '    $pattern.Scroll([System.Windows.Automation.ScrollAmount]::NoChange, [System.Windows.Automation.ScrollAmount]::LargeIncrement)',
    '  }',
    "  default { Write-Output ('unknown action ' + $action); exit 6 }",
    '}',
    `Write-Output '${UIA_OK_MARKER}'`,
    'exit 0'
  ].join('\n')
}

// ---------------------------------------------------------------------------
// Spawning
// ---------------------------------------------------------------------------

/**
 * Run a generated PowerShell script on Windows and return its stdout
 * lines. Gated to `win32`; any other platform throws `NOT_IMPLEMENTED`
 * before a process is spawned.
 */
export function spawnUiaBridge(script: string, timeoutMs = 30000): Promise<string[]> {
  if (process.platform !== 'win32') {
    throw new SelfImpulseError(
      'NOT_IMPLEMENTED',
      `the UIA bridge requires win32 (current platform: ${process.platform})`,
      { details: { required: 'win32', actual: process.platform } }
    )
  }
  return new Promise<string[]>((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error !== null) {
          reject(
            new SelfImpulseError('TOOL_EXECUTION_FAILED', `uia powershell bridge failed: ${error.message}`, {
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

/** How an action script gets executed (injected so tests script it). */
export type UiaScriptRunner = (script: string) => Promise<string[]>

/**
 * The UIA action executor: renders the follow-up PowerShell per action and
 * runs it through the injected runner (the production runner is
 * {@link spawnUiaBridge}). A `click` is refused — a real mouse click would
 * steal focus and move the user's cursor; the planner routes click intents
 * to `activate` (UIA InvokePattern) on win32 instead.
 */
export class UiaActionPort {
  /** Build the port over a runner + the ref→RuntimeId mapping of a snapshot. */
  constructor(
    private readonly run: UiaScriptRunner,
    private readonly ridMap: Map<string, string>
  ) {}

  /** The bridge this port executes for. */
  readonly bridge = 'uia' as const

  private ridFor(ref: string): string {
    const rid = this.ridMap.get(ref)
    if (rid === undefined) {
      throw new SelfImpulseError('NOT_FOUND', `no uia RuntimeId for ref '${ref}'`)
    }
    return rid
  }

  /** Invoke the element (semantic activation). */
  async activate(ref: string): Promise<void> {
    await this.run(buildUiaActionScript('invoke', this.ridFor(ref), ''))
  }

  /** A real mouse click steals focus; refused on this bridge. */
  async click(ref: string): Promise<void> {
    void ref
    throw new SelfImpulseError(
      'CU_INPUT_REJECTED',
      'uia click would steal the foreground; plan an activate step instead'
    )
  }

  /** `ValuePattern.SetValue`. */
  async set_value(ref: string, text: string): Promise<void> {
    await this.run(buildUiaActionScript('set_value', this.ridFor(ref), text))
  }

  /** `SelectionItemPattern.Select`. */
  async select(ref: string): Promise<void> {
    await this.run(buildUiaActionScript('select', this.ridFor(ref), ''))
  }

  /** `TogglePattern.Toggle`. */
  async toggle(ref: string): Promise<void> {
    await this.run(buildUiaActionScript('toggle', this.ridFor(ref), ''))
  }

  /** `SetFocus`. */
  async focus(ref: string): Promise<void> {
    await this.run(buildUiaActionScript('focus', this.ridFor(ref), ''))
  }

  /** Nearest scrollable ancestor, scrolled one page down. */
  async scroll(ref: string): Promise<void> {
    await this.run(buildUiaActionScript('scroll', this.ridFor(ref), ''))
  }
}

// ---------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------

/**
 * The Windows UIA client: spawns the capture script, parses and normalizes
 * the output, and exposes the action port bound to the captured RuntimeIds.
 */
export class UiaClient {
  private constructor(
    private readonly capture: UiaCapture,
    private readonly runner: UiaScriptRunner
  ) {}

  /**
   * Capture a window's accessibility tree through PowerShell. Gated to
   * win32 at spawn time; script generation and parsing stay testable
   * everywhere via {@link buildUiaSnapshot}.
   */
  static async capture(
    options: UiaScriptOptions,
    runner: UiaScriptRunner = spawnUiaBridge
  ): Promise<UiaClient> {
    const started = Date.now()
    const lines = await runner(buildUiaSnapshotScript(options))
    const targetText = options.windowTitle
    const capture = buildUiaSnapshot(lines, targetText, Date.now() - started)
    return new UiaClient(capture, runner)
  }

  /** The last capture's snapshot. */
  get snapshot(): A11ySnapshot {
    return this.capture.snapshot
  }

  /** The action port bound to the captured RuntimeIds. */
  get actions(): UiaActionPort {
    return new UiaActionPort(this.runner, this.capture.ridMap)
  }
}
