/**
 * SafetyGate — deterministic capability classification for planner commands.
 *
 * Rules, applied in order for a `type` command:
 *   1. payments (pay/purchase/checkout/stripe/iban/billing/subscription/
 *      "spend money") in the TYPE text, or in the task text for effectful
 *      commands (type/click/drag/hotkey-submits) => block, kind `pay`.
 *   2. TYPE after a FOCUS whose title contains "password" => ask, kind
 *      `password` (the gate is stateful: `classifyCommand` on a focus command
 *      records the focused title; use `resetFocus()` between runs).
 *   3. credentials (password/passcode/otp/secret/api key/credit card/ssn,
 *      `sk-...` tokens, long secret-looking tokens) in TYPE text
 *      => ask, kind `credential`.
 *   4. send keywords (send/submit/post/email) in TYPE text => ask, kind `send`.
 *   5. delete keywords (delete/remove/trash/erase) in TYPE text
 *      => ask, kind `delete`.
 * Hotkeys: ctrl+enter and ctrl+s => ask `send`; shift+delete (and plain
 * Delete) => ask `delete`; Enter/Return alone => allow (send flows confirm at
 * their explicit submit TYPE/hotkey steps).
 *
 * Capability names: `payments`, `credentials`, `send`, `delete`,
 * `desktop-input`, `read`. Summaries are secret-free: TYPE commands are
 * summarized by length only (0 characters of the typed text are included),
 * and titles/questions are truncated and passed through `redactSecrets`.
 */
import type { ConfirmKind, ProceedCommand } from '@shared/proceeder/core'
import { redactSecrets } from './journal'

export interface SafetyClassification {
  action: 'allow' | 'ask' | 'block'
  kind?: ConfirmKind
  capability: string
  summary: string
}

const PAYMENT_RE =
  /\b(?:payment|payments|paying|pay|purchase|purchasing|checkout|stripe|iban|billing|subscription|subscriptions)\b|\bspend\s+money\b/i
const CREDENTIAL_RE =
  /\b(?:password|passcode|otp|secret|api[_-\s]?key|apikey|credit\s+card|ssn|social\s+security)\b/i
const SK_TOKEN_RE = /\bsk-[A-Za-z0-9_-]{8,}\b/
const SEND_RE = /\b(?:send|submit|post|email|e-mail)\b/i
const DELETE_RE = /\b(?:delete|remove|trash|erase)\b/i
const PASSWORD_WORD_RE = /password/i

function hasLongToken(text: string): boolean {
  // A >=32-char run mixing letters and digits reads as a token, not prose.
  const tokens = text.split(/\s+/)
  for (const raw of tokens) {
    const token = raw.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')
    if (token.length >= 32 && /[A-Za-z]/.test(token) && /\d/.test(token)) return true
  }
  return false
}

function typeLengthSummary(text: string, prefix: string): string {
  return `${prefix} (${text.length} chars, redacted)`
}

export class SafetyGate {
  private lastFocusTitle: string | null = null

  get focusTitle(): string | null {
    return this.lastFocusTitle
  }

  resetFocus(): void {
    this.lastFocusTitle = null
  }

  /** Convenience alias for {@link SafetyGate.classifyCommand}. */
  classify(cmd: ProceedCommand, taskText?: string): SafetyClassification {
    return this.classifyCommand(cmd, taskText)
  }

  /** Stateless one-shot classification (no FOCUS history). */
  static classifyCommand(cmd: ProceedCommand, taskText?: string): SafetyClassification {
    return new SafetyGate().classifyCommand(cmd, taskText)
  }

  classifyCommand(cmd: ProceedCommand, taskText?: string): SafetyClassification {
    const taskHasPayments = taskText !== undefined && PAYMENT_RE.test(taskText)

    switch (cmd.kind) {
      case 'focus': {
        this.lastFocusTitle = cmd.title
        return {
          action: 'allow',
          capability: 'read',
          summary: `Focus window "${redactSecrets(cmd.title).slice(0, 80)}"`,
        }
      }
      case 'screenshot':
        return { action: 'allow', capability: 'read', summary: 'Screenshot' }
      case 'ask':
        return {
          action: 'allow',
          capability: 'read',
          summary: `Ask: ${redactSecrets(cmd.question).slice(0, 120)}`,
        }
      case 'done':
        return {
          action: 'allow',
          capability: 'read',
          summary: `Done: ${redactSecrets(cmd.summary).slice(0, 120)}`,
        }
      case 'move':
        return {
          action: 'allow',
          capability: 'read',
          summary: `Move pointer to ${cmd.x},${cmd.y}`,
        }
      case 'clickRef': {
        if (taskHasPayments) {
          return {
            action: 'block',
            kind: 'pay',
            capability: 'payments',
            summary: `ClickRef ${cmd.ref} blocked (payments task)`,
          }
        }
        return {
          action: 'allow',
          capability: 'desktop-input',
          summary: `ClickRef ${cmd.ref}`,
        }
      }
      case 'type':
      case 'fillRef': {
        const text = cmd.text
        const verbLabel = cmd.kind === 'fillRef' ? `FillRef ${cmd.ref}` : 'Type'
        if (PAYMENT_RE.test(text) || taskHasPayments) {
          return {
            action: 'block',
            kind: 'pay',
            capability: 'payments',
            summary: typeLengthSummary(text, `${verbLabel} payment material blocked`),
          }
        }
        const inPasswordField =
          this.lastFocusTitle !== null && PASSWORD_WORD_RE.test(this.lastFocusTitle)
        if (inPasswordField && text.length > 0) {
          return {
            action: 'ask',
            kind: 'password',
            capability: 'credentials',
            summary: typeLengthSummary(text, `${verbLabel} into password field`),
          }
        }
        if (CREDENTIAL_RE.test(text) || SK_TOKEN_RE.test(text) || hasLongToken(text)) {
          return {
            action: 'ask',
            kind: 'credential',
            capability: 'credentials',
            summary: typeLengthSummary(text, `${verbLabel} credential material`),
          }
        }
        if (SEND_RE.test(text)) {
          return {
            action: 'ask',
            kind: 'send',
            capability: 'send',
            summary: typeLengthSummary(text, `${verbLabel} send content`),
          }
        }
        if (DELETE_RE.test(text)) {
          return {
            action: 'ask',
            kind: 'delete',
            capability: 'delete',
            summary: typeLengthSummary(text, `${verbLabel} delete content`),
          }
        }
        return {
          action: 'allow',
          capability: 'desktop-input',
          summary: cmd.kind === 'fillRef' ? `FillRef ${cmd.ref} (${text.length} chars, redacted)` : `Type ${text.length} chars`,
        }
      }
      case 'hotkey': {
        const keys = cmd.keys.map((k) => k.trim().toLowerCase())
        const joined = keys.join('+')
        const hasEnter = keys.includes('enter') || keys.includes('return')
        const isEnterAlone = keys.length === 1 && hasEnter
        if (isEnterAlone) {
          // Enter alone is allowed; explicit send flows confirm at their
          // TYPE / ctrl+enter submit steps.
          return { action: 'allow', capability: 'desktop-input', summary: `Hotkey ${joined}` }
        }
        if (taskHasPayments) {
          return {
            action: 'block',
            kind: 'pay',
            capability: 'payments',
            summary: `Hotkey ${joined} blocked (payments task)`,
          }
        }
        const hasDelete = keys.includes('delete') || keys.includes('del')
        if (hasDelete) {
          return {
            action: 'ask',
            kind: 'delete',
            capability: 'delete',
            summary: `Hotkey ${joined}`,
          }
        }
        const ctrl = keys.includes('ctrl') || keys.includes('control')
        if (ctrl && hasEnter) {
          return { action: 'ask', kind: 'send', capability: 'send', summary: `Hotkey ${joined}` }
        }
        if (ctrl && keys.includes('s')) {
          return { action: 'ask', kind: 'send', capability: 'send', summary: `Hotkey ${joined}` }
        }
        return { action: 'allow', capability: 'desktop-input', summary: `Hotkey ${joined}` }
      }
      case 'click': {
        if (taskHasPayments) {
          return {
            action: 'block',
            kind: 'pay',
            capability: 'payments',
            summary: `Click ${cmd.x},${cmd.y} blocked (payments task)`,
          }
        }
        return {
          action: 'allow',
          capability: 'desktop-input',
          summary: `Click ${cmd.x},${cmd.y} (${cmd.button}x${cmd.count})`,
        }
      }
      case 'drag': {
        if (taskHasPayments) {
          return {
            action: 'block',
            kind: 'pay',
            capability: 'payments',
            summary: `Drag ${cmd.x1},${cmd.y1}->${cmd.x2},${cmd.y2} blocked (payments task)`,
          }
        }
        return {
          action: 'allow',
          capability: 'desktop-input',
          summary: `Drag ${cmd.x1},${cmd.y1}->${cmd.x2},${cmd.y2}`,
        }
      }
      case 'scroll':
        return {
          action: 'allow',
          capability: 'desktop-input',
          summary: `Scroll ${cmd.direction} ${cmd.amount}`,
        }
      default: {
        const _exhaustive: never = cmd
        return { action: 'allow', capability: 'read', summary: `Command ${String(_exhaustive)}` }
      }
    }
  }
}

/** Stateless one-shot classification helper (fresh gate, no FOCUS history). */
export function classifyCommand(cmd: ProceedCommand, taskText?: string): SafetyClassification {
  return new SafetyGate().classifyCommand(cmd, taskText)
}
