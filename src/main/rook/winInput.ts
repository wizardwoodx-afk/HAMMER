/**
 * Real host-OS pointer and keyboard input: `SetCursorPos` and `SendInput`
 * against whatever window has focus, nothing reported done unless Windows
 * accepted it. Transport is one long-lived `powershell.exe` (spawn, no shell
 * string) fed base64-encoded commands, created lazily, restarted on crash,
 * stopped after five idle minutes. Off `win32` it fails loudly - there is no
 * simulated fallback.
 */
import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export interface ScreenPoint {
  x: number;
  y: number;
}

export type MouseButton = 'left' | 'right' | 'middle';

export interface ClickOptions {
  button?: MouseButton;
  count?: number;
}

export interface DragOptions {
  button?: MouseButton;
  steps?: number;
  stepDelayMs?: number;
}

export interface InputExecutor {
  getCursorPosition(): Promise<ScreenPoint>;
  moveMouse(x: number, y: number): Promise<void>;
  movePath(points: ScreenPoint[], stepDelayMs?: number): Promise<void>;
  clickAt(x: number, y: number, options?: ClickOptions): Promise<void>;
  mouseDown(button?: MouseButton): Promise<void>;
  mouseUp(button?: MouseButton): Promise<void>;
  dragPath(points: ScreenPoint[], stepDelayMs?: number, button?: MouseButton): Promise<void>;
  typeText(text: string): Promise<void>;
  hotkey(keys: string[] | string): Promise<void>;
  scroll(deltaX: number, deltaY: number): Promise<void>;
}

const UNSUPPORTED = 'Real OS input is only implemented on Windows (win32); this platform is unsupported.'
const STARTUP_TIMEOUT_MS = 20_000
const COMMAND_TIMEOUT_MS = 30_000
const IDLE_SHUTDOWN_MS = 5 * 60_000
const WHEEL_DELTA = 120
const READY_SENTINEL = '__ROOK_READY__'
const QUIT_SENTINEL = '__ROOK_QUIT__'

export function isInputSupported(): boolean {
  return process.platform === 'win32'
}

/**
 * Vitest runs these modules in-process on the developer machine. A test that
 * forgets to inject an executor must not move the real mouse, so the default
 * executor is inert there. The app itself never sets VITEST.
 */
function testsAreRunning(): boolean {
  return Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test'
}

const POWERSHELL_PREAMBLE = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class NativeInput {
  public const uint INPUT_MOUSE = 0;
  public const uint INPUT_KEYBOARD = 1;

  [StructLayout(LayoutKind.Sequential)]
  public struct POINT {
    public int X;
    public int Y;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx;
    public int dy;
    public uint mouseData;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk;
    public ushort wScan;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Explicit)]
  public struct INPUTUNION {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT {
    public uint type;
    public INPUTUNION u;
  }

  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool SetCursorPos(int X, int Y);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool GetCursorPos(out POINT point);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

  public static void Mouse(uint flags, int data) {
    INPUT[] buffer = new INPUT[1];
    buffer[0].type = INPUT_MOUSE;
    buffer[0].u.mi.dwFlags = flags;
    buffer[0].u.mi.mouseData = (uint)data;
    if (SendInput(1, buffer, Marshal.SizeOf(typeof(INPUT))) != 1) {
      throw new InvalidOperationException("SendInput mouse failed: " + Marshal.GetLastWin32Error());
    }
  }

  public static void Key(ushort vk, ushort scan, uint flags) {
    INPUT[] buffer = new INPUT[1];
    buffer[0].type = INPUT_KEYBOARD;
    buffer[0].u.ki.wVk = vk;
    buffer[0].u.ki.wScan = scan;
    buffer[0].u.ki.dwFlags = flags;
    if (SendInput(1, buffer, Marshal.SizeOf(typeof(INPUT))) != 1) {
      throw new InvalidOperationException("SendInput key failed: " + Marshal.GetLastWin32Error());
    }
  }

  public static int[] Cursor() {
    POINT point;
    if (!GetCursorPos(out point)) {
      throw new InvalidOperationException("GetCursorPos failed: " + Marshal.GetLastWin32Error());
    }
    return new int[] { point.X, point.Y };
  }
}
'@

function Move-To([int]$x, [int]$y) {
  if (-not [NativeInput]::SetCursorPos($x, $y)) { throw "SetCursorPos($x,$y) failed" }
}

function Move-Path([string]$path, [int]$delay) {
  foreach ($pair in $path.Split(';')) {
    if ([string]::IsNullOrWhiteSpace($pair)) { continue }
    $parts = $pair.Split(',')
    if ($parts.Length -ne 2) { throw "Malformed path point: $pair" }
    $x = [int]$parts[0]
    $y = [int]$parts[1]
    if (-not [NativeInput]::SetCursorPos($x, $y)) { throw "SetCursorPos($x,$y) failed" }
    if ($delay -gt 0) { Start-Sleep -Milliseconds $delay }
  }
}

function Mouse-Flags([string]$button) {
  switch ($button) {
    'right' { return 0x0008, 0x0010 }
    'middle' { return 0x0020, 0x0040 }
    default { return 0x0002, 0x0004 }
  }
}

function Click-At([int]$x, [int]$y, [string]$button, [int]$count) {
  if (-not [NativeInput]::SetCursorPos($x, $y)) { throw "SetCursorPos($x,$y) failed" }
  $flags = Mouse-Flags $button
  for ($i = 0; $i -lt $count; $i++) {
    [NativeInput]::Mouse([uint32]$flags[0], 0)
    Start-Sleep -Milliseconds 40
    [NativeInput]::Mouse([uint32]$flags[1], 0)
    if ($i -lt ($count - 1)) { Start-Sleep -Milliseconds 90 }
  }
}

function Press-Button([string]$button, [bool]$down) {
  $flags = Mouse-Flags $button
  if ($down) { [NativeInput]::Mouse([uint32]$flags[0], 0) } else { [NativeInput]::Mouse([uint32]$flags[1], 0) }
}

function Drag-Path([string]$path, [int]$delay, [string]$button) {
  $points = New-Object System.Collections.ArrayList
  foreach ($pair in $path.Split(';')) {
    if ([string]::IsNullOrWhiteSpace($pair)) { continue }
    $parts = $pair.Split(',')
    if ($parts.Length -ne 2) { throw "Malformed drag point: $pair" }
    [void]$points.Add(@([int]$parts[0], [int]$parts[1]))
  }
  if ($points.Count -lt 2) { throw 'A drag needs at least two points' }
  $first = $points[0]
  if (-not [NativeInput]::SetCursorPos($first[0], $first[1])) { throw 'SetCursorPos failed at drag start' }
  Start-Sleep -Milliseconds 60
  # The button must come up no matter how the path fails, or it stays pressed system-wide.
  try {
    Press-Button $button $true
    Start-Sleep -Milliseconds 60
    for ($i = 1; $i -lt $points.Count; $i++) {
      $point = $points[$i]
      if (-not [NativeInput]::SetCursorPos($point[0], $point[1])) { throw 'SetCursorPos failed during drag' }
      if ($delay -gt 0) { Start-Sleep -Milliseconds $delay }
    }
    Start-Sleep -Milliseconds 40
  } finally {
    Press-Button $button $false
  }
}

function Send-Text([string]$payload) {
  $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payload))
  foreach ($ch in $text.ToCharArray()) {
    if ($ch -eq [char]13) { continue }
    if ($ch -eq [char]10) {
      [NativeInput]::Key(13, 0, 0)
      [NativeInput]::Key(13, 0, 2)
      continue
    }
    if ($ch -eq [char]9) {
      [NativeInput]::Key(9, 0, 0)
      [NativeInput]::Key(9, 0, 2)
      continue
    }
    $code = [uint16][int]$ch
    [NativeInput]::Key(0, $code, 4)
    [NativeInput]::Key(0, $code, 6)
  }
}

function Invoke-Keys([string]$codes) {
  $virtualKeys = New-Object System.Collections.ArrayList
  foreach ($code in $codes.Split(',')) {
    if (-not [string]::IsNullOrWhiteSpace($code)) { [void]$virtualKeys.Add([uint16][int]$code) }
  }
  if ($virtualKeys.Count -eq 0) { throw 'No keys to press' }
  foreach ($vk in $virtualKeys) { [NativeInput]::Key($vk, 0, 0) }
  Start-Sleep -Milliseconds 30
  for ($i = $virtualKeys.Count - 1; $i -ge 0; $i--) { [NativeInput]::Key($virtualKeys[$i], 0, 2) }
}

function Send-Wheel([int]$dx, [int]$dy) {
  if ($dy -ne 0) { [NativeInput]::Mouse(0x0800, $dy) }
  if ($dx -ne 0) { [NativeInput]::Mouse(0x1000, $dx) }
}
`

/**
 * Command pump for the long-lived process. Each `__RUN__` line carries an id
 * and a base64 UTF-8 PowerShell statement; each statement answers with zero or
 * more `__OUT__` lines (base64) and exactly one `__OK__`/`__ERR__` line.
 */
const POWERSHELL_LOOP = String.raw`
[Console]::Out.WriteLine('__ROOK_READY__')
[Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line -eq '__ROOK_QUIT__') { break }
  if (-not $line.StartsWith('__RUN__')) { continue }
  $payload = $line.Substring(7)
  $separator = $payload.IndexOf(':')
  if ($separator -lt 1) { continue }
  $id = $payload.Substring(0, $separator)
  try {
    $command = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payload.Substring($separator + 1)))
    $output = @(Invoke-Expression $command)
    foreach ($item in $output) {
      if ($null -eq $item) { continue }
      $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$item))
      [Console]::Out.WriteLine('__OUT__' + $id + ':' + $encoded)
    }
    [Console]::Out.WriteLine('__OK__' + $id)
  } catch {
    $message = $_.Exception.Message.Replace([char]13, ' ').Replace([char]10, ' ')
    [Console]::Out.WriteLine('__ERR__' + $id + ':' + $message)
  }
  [Console]::Out.Flush()
}
`

function powershellExecutable(): string {
  const root = process.env.SystemRoot ?? process.env.windir
  if (root) {
    const candidate = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    if (existsSync(candidate)) return candidate
  }
  return 'powershell.exe'
}

interface PendingCommand {
  id: number;
  output: string[];
  resolve: (output: string[]) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface BridgeHandle {
  child: ChildProcessWithoutNullStreams;
  ready: Promise<void>;
  resolveReady: () => void;
  rejectReady: (error: Error) => void;
  stdoutBuffer: string;
  stderrTail: string;
  startupTimer: ReturnType<typeof setTimeout> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  disposed: boolean;
}

let bridge: BridgeHandle | null = null
let pending: PendingCommand | null = null
let commandSequence = 0
let queueTail: Promise<unknown> = Promise.resolve()
let exitHookInstalled = false

function diagnostic(handle: BridgeHandle): string {
  const cleaned = handle.stderrTail.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  return cleaned ? ` ${cleaned.slice(-240)}` : ''
}

function rejectPending(error: Error): void {
  if (!pending) return
  const current = pending
  pending = null
  clearTimeout(current.timer)
  current.reject(error)
}

function disposeBridge(handle: BridgeHandle | null, error: Error): void {
  if (!handle || handle.disposed) return
  handle.disposed = true
  if (handle.startupTimer) clearTimeout(handle.startupTimer)
  if (handle.idleTimer) clearTimeout(handle.idleTimer)
  if (bridge === handle) bridge = null
  handle.rejectReady(error)
  rejectPending(error)
  try {
    handle.child.stdin.end()
  } catch {
    /* the process may already be gone */
  }
  try {
    handle.child.kill()
  } catch {
    /* the process may already be gone */
  }
}

function settle(handle: BridgeHandle, id: number, error: Error | null): void {
  if (!pending || pending.id !== id) return
  const current = pending
  pending = null
  clearTimeout(current.timer)
  if (error) current.reject(error)
  else current.resolve(current.output)
}

function handleStdout(handle: BridgeHandle, chunk: string): void {
  if (bridge !== handle) return
  handle.stdoutBuffer += chunk

  let index = handle.stdoutBuffer.indexOf('\n')
  while (index >= 0) {
    const line = handle.stdoutBuffer.slice(0, index).replace(/\r$/, '').trim()
    handle.stdoutBuffer = handle.stdoutBuffer.slice(index + 1)

    if (line === READY_SENTINEL) {
      if (handle.startupTimer) {
        clearTimeout(handle.startupTimer)
        handle.startupTimer = null
      }
      handle.resolveReady()
    } else if (line.startsWith('__OK__')) {
      settle(handle, Number(line.slice(6)), null)
    } else if (line.startsWith('__ERR__')) {
      const rest = line.slice(7)
      const separator = rest.indexOf(':')
      const id = Number(separator >= 0 ? rest.slice(0, separator) : rest)
      const message = separator >= 0 ? rest.slice(separator + 1) : 'PowerShell reported an error.'
      settle(handle, id, new Error(message))
    } else if (line.startsWith('__OUT__')) {
      const rest = line.slice(7)
      const separator = rest.indexOf(':')
      if (separator < 1 || !pending || pending.id !== Number(rest.slice(0, separator))) continue
      try {
        pending.output.push(Buffer.from(rest.slice(separator + 1), 'base64').toString('utf8'))
      } catch {
        /* a malformed output line is not worth failing the action over */
      }
    }

    index = handle.stdoutBuffer.indexOf('\n')
  }
}

function scheduleIdleShutdown(handle: BridgeHandle): void {
  if (handle.idleTimer) clearTimeout(handle.idleTimer)
  handle.idleTimer = setTimeout(() => {
    disposeBridge(handle, new Error('PowerShell input bridge stopped after being idle.'))
  }, IDLE_SHUTDOWN_MS)
  if (typeof handle.idleTimer.unref === 'function') handle.idleTimer.unref()
}

function installExitHook(): void {
  if (exitHookInstalled) return
  exitHookInstalled = true
  process.once('exit', () => {
    const handle = bridge
    if (!handle) return
    try {
      handle.child.stdin.write(`${QUIT_SENTINEL}\n`)
    } catch {
      /* best effort on the way out */
    }
    try {
      handle.child.kill()
    } catch {
      /* best effort on the way out */
    }
  })
}

function spawnBridge(): BridgeHandle {
  const script = `${POWERSHELL_PREAMBLE}\n${POWERSHELL_LOOP}`
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const executable = powershellExecutable()
  const child = spawn(
    executable,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { windowsHide: true }
  )

  let resolveReady!: () => void
  let rejectReady!: (error: Error) => void
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve
    rejectReady = reject
  })

  const handle: BridgeHandle = {
    child,
    ready,
    resolveReady,
    rejectReady,
    stdoutBuffer: '',
    stderrTail: '',
    startupTimer: null,
    idleTimer: null,
    disposed: false
  }

  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => handleStdout(handle, chunk))
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    handle.stderrTail = (handle.stderrTail + chunk).slice(-4000)
  })
  child.stdin.on('error', (error: Error) => {
    if (bridge === handle) {
      disposeBridge(handle, new Error(`PowerShell input bridge stdin failed: ${error.message}`))
    }
  })
  child.once('error', (error) => {
    if (bridge === handle) {
      disposeBridge(handle, new Error(`Could not start PowerShell input: ${error.message}`))
    }
  })
  child.once('close', (code) => {
    if (bridge === handle) {
      disposeBridge(handle, new Error(`PowerShell input bridge closed (code ${String(code)}).${diagnostic(handle)}`))
    }
  })

  handle.startupTimer = setTimeout(() => {
    disposeBridge(handle, new Error(`PowerShell input bridge did not start within ${STARTUP_TIMEOUT_MS}ms.`))
  }, STARTUP_TIMEOUT_MS)

  installExitHook()

  return handle
}

async function ensureBridge(): Promise<BridgeHandle> {
  if (!isInputSupported()) throw new Error(UNSUPPORTED)
  if (!bridge || bridge.disposed) bridge = spawnBridge()
  const active = bridge
  await active.ready
  scheduleIdleShutdown(active)
  return active
}

function runCommand(command: string): Promise<string[]> {
  const execute = async (): Promise<string[]> => {
    const handle = await ensureBridge()
    scheduleIdleShutdown(handle)
    const id = ++commandSequence

    return new Promise<string[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (pending?.id === id) pending = null
        reject(new Error(`PowerShell input command timed out after ${COMMAND_TIMEOUT_MS}ms.`))
        disposeBridge(handle, new Error('PowerShell input bridge stopped after a command timeout.'))
      }, COMMAND_TIMEOUT_MS)

      pending = { id, output: [], resolve, reject, timer }

      try {
        handle.child.stdin.write(`__RUN__${id}:${Buffer.from(command, 'utf8').toString('base64')}\n`)
      } catch (error) {
        rejectPending(new Error(`Could not send the input command to PowerShell: ${String(error)}`))
      }
    })
  }

  const result = queueTail.then(execute, execute)
  queueTail = result.then(
    () => undefined,
    () => undefined
  )
  return result
}

function integer(value: number, label: string): number {
  if (!Number.isFinite(value)) throw new Error(`Invalid ${label}: ${String(value)}`)
  return Math.round(value)
}

function normalizeButton(button: MouseButton | undefined): MouseButton {
  const value = button ?? 'left'
  if (value !== 'left' && value !== 'right' && value !== 'middle') {
    throw new Error(`Unsupported mouse button "${String(button)}"; use left, right or middle.`)
  }
  return value
}

function clickCount(count: number | undefined): number {
  const value = Math.round(count ?? 1)
  if (!Number.isFinite(value) || value < 1 || value > 3) {
    throw new Error(`Unsupported click count ${String(count)}; use 1, 2 or 3.`)
  }
  return value
}

function delayMs(value: number): number {
  return Math.max(0, Math.min(200, Math.round(value)))
}

function pathLiteral(points: ScreenPoint[]): string {
  if (!Array.isArray(points) || points.length === 0) {
    throw new Error('A pointer path needs at least one point.')
  }
  return points.map((point) => `${integer(point.x, 'x')},${integer(point.y, 'y')}`).join(';')
}

/** Read the real system cursor position in physical screen pixels. */
export async function getCursorPosition(): Promise<ScreenPoint> {
  const output = await runCommand(`Write-Output ([NativeInput]::Cursor() -join ',')`)
  const [x, y] = (output[0] ?? '').split(',').map((part) => Number(part))
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error(`Could not read the cursor position (PowerShell returned "${output.join(' ')}").`)
  }
  return { x, y }
}

/** Move the real cursor to a physical screen pixel. */
export async function moveMouse(x: number, y: number): Promise<void> {
  await runCommand(`Move-To ${integer(x, 'x')} ${integer(y, 'y')}`)
}

/** Move the real cursor through every point of an already-sampled path. */
export async function moveMousePath(points: ScreenPoint[], stepDelay = 8): Promise<void> {
  await runCommand(`Move-Path '${pathLiteral(points)}' ${delayMs(stepDelay)}`)
}

/** Press and release a mouse button at a physical screen pixel. */
export async function click(x: number, y: number, options: ClickOptions = {}): Promise<void> {
  const button = normalizeButton(options.button)
  const count = clickCount(options.count)
  await runCommand(`Click-At ${integer(x, 'x')} ${integer(y, 'y')} '${button}' ${count}`)
}

export async function doubleClick(x: number, y: number): Promise<void> {
  await click(x, y, { count: 2 })
}

export async function rightClick(x: number, y: number): Promise<void> {
  await click(x, y, { button: 'right' })
}

export async function mouseDown(button: MouseButton = 'left'): Promise<void> {
  await runCommand(`Press-Button '${normalizeButton(button)}' $true`)
}

export async function mouseUp(button: MouseButton = 'left'): Promise<void> {
  await runCommand(`Press-Button '${normalizeButton(button)}' $false`)
}

/** Drag the real cursor from one pixel to another along a straight sampled path. */
export async function dragMouse(from: ScreenPoint, to: ScreenPoint, options: DragOptions = {}): Promise<void> {
  const steps = Math.max(2, Math.min(120, Math.round(options.steps ?? 20)))
  const points: ScreenPoint[] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    points.push({
      x: Math.round(from.x + (to.x - from.x) * t),
      y: Math.round(from.y + (to.y - from.y) * t)
    })
  }
  await dragMousePath(points, options.stepDelayMs ?? 8, options.button)
}

/** Drag the real cursor through every point of an already-sampled path. */
export async function dragMousePath(
  points: ScreenPoint[],
  stepDelay = 8,
  button: MouseButton = 'left'
): Promise<void> {
  if (!Array.isArray(points) || points.length < 2) {
    throw new Error('A drag needs at least a start and an end point.')
  }
  await runCommand(`Drag-Path '${pathLiteral(points)}' ${delayMs(stepDelay)} '${normalizeButton(button)}'`)
}

/** Type arbitrary Unicode text into the focused window. */
export async function typeText(text: string): Promise<void> {
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error('typeText requires non-empty text.')
  }
  const payload = Buffer.from(text, 'utf8').toString('base64')
  await runCommand(`Send-Text '${payload}'`)
}

const NAMED_KEYS: Record<string, number> = {
  ctrl: 0x11,
  control: 0x11,
  shift: 0x10,
  alt: 0x12,
  win: 0x5b,
  meta: 0x5b,
  cmd: 0x5b,
  super: 0x5b,
  enter: 0x0d,
  return: 0x0d,
  tab: 0x09,
  esc: 0x1b,
  escape: 0x1b,
  space: 0x20,
  backspace: 0x08,
  delete: 0x2e,
  del: 0x2e,
  insert: 0x2d,
  ins: 0x2d,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pagedown: 0x22,
  left: 0x25,
  up: 0x26,
  right: 0x27,
  down: 0x28,
  capslock: 0x14,
  printscreen: 0x2c,
  prtsc: 0x2c,
  plus: 0xbb,
  minus: 0xbd,
  comma: 0xbc,
  period: 0xbe,
  slash: 0xbf,
  backslash: 0xdc,
  semicolon: 0xba,
  quote: 0xde,
  grave: 0xc0,
  bracketleft: 0xdb,
  bracketright: 0xdd
}

function resolveVirtualKey(token: string): number {
  const lower = token.toLowerCase()
  if (Object.hasOwn(NAMED_KEYS, lower)) return NAMED_KEYS[lower]
  if (/^[a-z]$/.test(lower)) return lower.toUpperCase().charCodeAt(0)
  if (/^[0-9]$/.test(lower)) return lower.charCodeAt(0)
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return 0x70 + Number(lower.slice(1)) - 1
  throw new Error(
    `Unsupported key "${token}". Use a letter, a digit, F1-F24 or one of: ${Object.keys(NAMED_KEYS).join(', ')}.`
  )
}

/** Press keys together as a chord, e.g. ["ctrl", "shift", "t"] or "ctrl+t". */
export async function sendHotkey(keys: string[] | string): Promise<void> {
  const tokens = (Array.isArray(keys) ? keys : [keys])
    .flatMap((key) => String(key).split('+'))
    .map((token) => token.trim())
    .filter(Boolean)

  if (tokens.length === 0) throw new Error('sendHotkey requires at least one key.')

  const codes = tokens.map(resolveVirtualKey)
  await runCommand(`Invoke-Keys '${codes.join(',')}'`)
}

/** Turn pixel deltas into wheel notches; positive pixels scroll down/right. */
function wheelNotches(delta: number): number {
  const rounded = Math.round(delta / WHEEL_DELTA)
  if (rounded !== 0) return rounded
  return delta === 0 ? 0 : Math.sign(delta)
}

/** Scroll the focused window. Positive `deltaX`/`deltaY` scroll right/down, in pixels. */
export async function scrollBy(deltaX: number, deltaY: number): Promise<void> {
  const vertical = -wheelNotches(integer(deltaY, 'deltaY'))
  const horizontal = wheelNotches(integer(deltaX, 'deltaX'))
  if (vertical === 0 && horizontal === 0) return
  await runCommand(`Send-Wheel ${horizontal} ${vertical}`)
}

/** Stop the long-lived PowerShell process (idempotent; next action restarts it). */
export function shutdownInput(): void {
  disposeBridge(bridge, new Error('PowerShell input bridge shut down.'))
}

/** The real Win32 executor used by the app. */
export const win32Input: InputExecutor = {
  getCursorPosition,
  moveMouse,
  movePath: moveMousePath,
  clickAt: click,
  mouseDown,
  mouseUp,
  dragPath: dragMousePath,
  typeText,
  hotkey: sendHotkey,
  scroll: scrollBy
}

/** No-op executor for the test run; nothing leaves the process. */
export const inertInput: InputExecutor = {
  getCursorPosition: async () => ({ x: 0, y: 0 }),
  moveMouse: async () => undefined,
  movePath: async () => undefined,
  clickAt: async () => undefined,
  mouseDown: async () => undefined,
  mouseUp: async () => undefined,
  dragPath: async () => undefined,
  typeText: async () => undefined,
  hotkey: async () => undefined,
  scroll: async () => undefined
}

/**
 * Default executor for `GuiActionSpace` and `KineticActuator`. Production gets
 * Win32 input; a Vitest run gets the inert executor unless a test injects one.
 */
export function defaultInputExecutor(): InputExecutor {
  return testsAreRunning() ? inertInput : win32Input
}
