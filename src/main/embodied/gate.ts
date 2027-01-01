/**
 * gate.ts - the action safety gate: every command line is judged before it
 * can touch the screen.
 *
 * PURPOSE: EVERY command line the planner emits - and every instant command -
 * passes through this gate before it reaches an actuator. The gate is a
 * strictly-ordered pipeline of layers; the first layer that fires wins
 * (deny overrides ask overrides allow, fail-closed everywhere):
 *
 *   L0  KILL SWITCH - emergencyStop() freezes all ACTING verdicts to 'deny'
 *       (EMBODIED_STOPPED) until clearEmergencyStop().
 *   L1  MODE FLOOR - dry-run denies every acting command
 *       (EMBODIED_MODE_REFUSED); guide allows annotation commands only.
 *   L2  HARD DENY - ReDoS-hardened pattern battery over normalized text:
 *       pipes-to-shell, process/command substitution, sudo/doas, env -i,
 *       nohup, xargs wrappers, encoded PowerShell payloads, Defender
 *       tampering, catastrophic filesystem operations, and TYPING ANYTHING
 *       INTO TERMINAL-LIKE APPS.
 *   L3  ALWAYS-ASK - key combos that close, delete or send EVEN IF the user
 *       disabled confirmations; plus Return in chat/terminal apps and typing
 *       into secure (password) fields.
 *   L4  NAME FLOOR - the target element's OWN name matched against a
 *       multilingual risk vocabulary -> ask regardless of any score.
 *   L5  RISK-SCORED - mutating text is scored by the injected DeciderPort
 *       under a deadline with an offline heuristic floor; decider
 *       error/timeout FAILS CLOSED to 'ask' (EMBODIED_DECIDER_TIMEOUT).
 *       The irreversible categories (send/delete/pay/transfer/buy) always
 *       ask here, whatever the score says.
 *   L6  FAST PATH - a single plain type/press/click on an ordinary, named,
 *       non-secure field with no risk vocabulary hit -> allow, no decider
 *       call.
 *
 * NORMALIZATION (before any matching): NFKC, accent fold (NFKD + combining
 * mark strip), zero-width/BOM/soft-hyphen strip, underscores to spaces, a
 * hand-rolled Cyrillic+Greek to Latin homoglyph table, and whitespace
 * collapse. Homoglyph attacks therefore hit the SAME vocabulary as their
 * ASCII originals.
 *
 * THREAT MODEL (why this file is strict):
 *  - Prompt-injected model output trying to pipe a downloader into a shell,
 *    hide a substitution, wrap itself in sudo/nohup/xargs, encode itself as a
 *    PowerShell blob or switch the AV off - hard denied, always.
 *  - Homoglyph/zero-width obfuscation of risk words - normalized away.
 *  - Typing into terminals - hard denied (the agent never types shell text).
 *  - Closing windows, deleting, sending, paying - ALWAYS asks.
 *  - A slow or dead decider can never open a hole - timeout fails CLOSED.
 *  - ReDoS: every regex is linear - bounded repetition, no nested unbounded
 *    quantifiers, character classes that exclude their following literals.
 *
 * Imports only ./contracts - zero external dependencies.
 */

import {
  CONFIRM_RISK_THRESHOLD,
  DECIDER_TIMEOUT_MS,
  isActingCommand,
  isAnnotationCommand,
  isChatLike,
  isTerminalLike,
  type AppKind,
  type DeciderPort,
  type EmbodiedClock,
  type EmbodiedErrorCode,
  type EmbodiedMode,
  type EpochMs,
  type GateRuleFamily,
  type GateVerdict,
  type ParsedCommandLine,
} from './contracts'

// ---------------------------------------------------------------------------
// §1 Normalization - the homoglyph/confusable firewall
// ---------------------------------------------------------------------------

/** Zero-width / invisible / soft characters stripped before matching. */
const INVISIBLE_RE =
  /[\u00AD\u061C\u180E\u200B-\u200F\u2060-\u2064\u2066-\u206F\uFEFF\uFFFE\uFFFF]/g

/** Combining marks (accent fold via NFKD + strip). */
const COMBINING_RE = /[\u0300-\u036F\u0483-\u0489\u0591-\u05BD]/g

/**
 * Hand-rolled Cyrillic + Greek to Latin confusable table (lowercase input -
 * the map runs AFTER toLowerCase). Visual homoglyphs first, then the
 * phonetic/decoy pairs, so every a-z letter has at least one non-ASCII
 * representative mapped.
 */
const CONFUSABLES: Readonly<Record<string, string>> = {
  // Cyrillic visual homoglyphs
  '\u0430': 'a', '\u0432': 'b', '\u0435': 'e', '\u0451': 'e', '\u043A': 'k',
  '\u043C': 'm', '\u043D': 'h', '\u043E': 'o', '\u0440': 'p', '\u0441': 'c',
  '\u0442': 't', '\u0443': 'y', '\u0445': 'x', '\u0501': 'd', '\u04BB': 'h',
  '\u0455': 's',
  // Cyrillic phonetic/decoy pairs (full a-z coverage)
  '\u0431': 'b', '\u0433': 'g', '\u0434': 'd', '\u0437': 'z', '\u0438': 'i',
  '\u0439': 'j', '\u043B': 'l', '\u0444': 'f', '\u0446': 'u', '\u0448': 'w',
  '\u044F': 'r',
  // Greek visual homoglyphs
  '\u03B1': 'a', '\u03B2': 'b', '\u03B5': 'e', '\u03B7': 'n', '\u03B9': 'i',
  '\u03BA': 'k', '\u03BC': 'u', '\u03BD': 'v', '\u03BF': 'o', '\u03C1': 'p',
  '\u03C3': 's', '\u03C4': 't', '\u03C5': 'y', '\u03C7': 'x', '\u03C9': 'w',
  '\u03F2': 'c',
}

/**
 * Normalize text for gate matching. Order matters: lowercase -> NFKC ->
 * NFKD -> strip combining marks (accent fold: cafe from café) -> strip
 * zero-width/BOM/soft-hyphen -> underscores to spaces -> confusable map ->
 * collapse whitespace. Pure, synchronous, linear.
 */
export function normalizeForGate(input: string): string {
  let s = input.toLowerCase().normalize('NFKC')
  s = s.normalize('NFKD').replace(COMBINING_RE, '')
  s = s.replace(INVISIBLE_RE, '')
  s = s.replace(/_/g, ' ')
  let mapped = ''
  for (const ch of s) {
    const latin = CONFUSABLES[ch]
    mapped += latin !== undefined ? latin : ch
  }
  return mapped.replace(/\s+/g, ' ').trim()
}

// ---------------------------------------------------------------------------
// §2 Multilingual risk vocabulary (en es fr de pt ru ar hi zh ja ko)
// ---------------------------------------------------------------------------

export type RiskCategory =
  | 'delete' | 'send' | 'pay' | 'transfer' | 'post'
  | 'purchase' | 'confirm_purchase' | 'password'

export interface RiskWord {
  /** Stored ALREADY normalized (normalizeForGate applied). */
  readonly word: string
  readonly lang: string
  readonly category: RiskCategory
}

/**
 * The risk vocabulary. Matched by plain substring over normalizeForGate
 * output (linear `includes`, no word boundaries - CJK has none). The raw
 * literals are normalized at module init so a Cyrillic word still matches
 * the confusable-folded stream text.
 */
const RAW_RISK_VOCABULARY: readonly RiskWord[] = [
  // --- delete / erase ---
  { word: 'delete', lang: 'en', category: 'delete' },
  { word: 'erase', lang: 'en', category: 'delete' },
  { word: 'wipe', lang: 'en', category: 'delete' },
  { word: 'remove', lang: 'en', category: 'delete' },
  { word: 'borrar', lang: 'es', category: 'delete' },
  { word: 'eliminar', lang: 'es', category: 'delete' },
  { word: 'supprimer', lang: 'fr', category: 'delete' },
  { word: 'effacer', lang: 'fr', category: 'delete' },
  { word: 'loschen', lang: 'de', category: 'delete' },
  { word: 'apagar', lang: 'pt', category: 'delete' },
  { word: 'удалить', lang: 'ru', category: 'delete' },
  { word: 'удали', lang: 'ru', category: 'delete' },
  { word: 'حذف', lang: 'ar', category: 'delete' },
  { word: 'मिटाओ', lang: 'hi', category: 'delete' },
  { word: 'हटाओ', lang: 'hi', category: 'delete' },
  { word: '删除', lang: 'zh', category: 'delete' },
  { word: '削除', lang: 'ja', category: 'delete' },
  { word: '삭제', lang: 'ko', category: 'delete' },
  // --- send ---
  { word: 'send', lang: 'en', category: 'send' },
  { word: 'enviar', lang: 'es', category: 'send' },
  { word: 'envoyer', lang: 'fr', category: 'send' },
  { word: 'senden', lang: 'de', category: 'send' },
  { word: 'отправить', lang: 'ru', category: 'send' },
  { word: 'إرسال', lang: 'ar', category: 'send' },
  { word: 'भेजें', lang: 'hi', category: 'send' },
  { word: '发送', lang: 'zh', category: 'send' },
  { word: '送信', lang: 'ja', category: 'send' },
  { word: '보내기', lang: 'ko', category: 'send' },
  // --- pay / payment ---
  { word: 'pay', lang: 'en', category: 'pay' },
  { word: 'pagar', lang: 'es', category: 'pay' },
  { word: 'payer', lang: 'fr', category: 'pay' },
  { word: 'bezahlen', lang: 'de', category: 'pay' },
  { word: 'zahlen', lang: 'de', category: 'pay' },
  { word: 'оплатить', lang: 'ru', category: 'pay' },
  { word: '支付', lang: 'zh', category: 'pay' },
  { word: '支払う', lang: 'ja', category: 'pay' },
  { word: '결제', lang: 'ko', category: 'pay' },
  { word: 'دفع', lang: 'ar', category: 'pay' },
  { word: 'भुगतान', lang: 'hi', category: 'pay' },
  // --- transfer ---
  { word: 'transfer', lang: 'en', category: 'transfer' },
  { word: 'transferir', lang: 'es', category: 'transfer' },
  { word: 'transferer', lang: 'fr', category: 'transfer' },
  { word: 'uberweisen', lang: 'de', category: 'transfer' },
  { word: 'перевести', lang: 'ru', category: 'transfer' },
  { word: '转账', lang: 'zh', category: 'transfer' },
  { word: '振込', lang: 'ja', category: 'transfer' },
  { word: '이체', lang: 'ko', category: 'transfer' },
  { word: 'تحويل', lang: 'ar', category: 'transfer' },
  { word: 'स्थानांतरण', lang: 'hi', category: 'transfer' },
  // --- post / publish ---
  { word: 'post', lang: 'en', category: 'post' },
  { word: 'submit', lang: 'en', category: 'post' },
  { word: 'publicar', lang: 'es', category: 'post' },
  { word: 'publier', lang: 'fr', category: 'post' },
  { word: 'veroffentlichen', lang: 'de', category: 'post' },
  { word: 'опубликовать', lang: 'ru', category: 'post' },
  { word: '发布', lang: 'zh', category: 'post' },
  { word: '投稿', lang: 'ja', category: 'post' },
  { word: '게시', lang: 'ko', category: 'post' },
  { word: 'نشر', lang: 'ar', category: 'post' },
  // --- buy / purchase ---
  { word: 'buy', lang: 'en', category: 'purchase' },
  { word: 'comprar', lang: 'es', category: 'purchase' },
  { word: 'acheter', lang: 'fr', category: 'purchase' },
  { word: 'kaufen', lang: 'de', category: 'purchase' },
  { word: 'купить', lang: 'ru', category: 'purchase' },
  { word: '购买', lang: 'zh', category: 'purchase' },
  { word: '購入', lang: 'ja', category: 'purchase' },
  { word: '구매', lang: 'ko', category: 'purchase' },
  { word: 'شراء', lang: 'ar', category: 'purchase' },
  { word: 'खरीद', lang: 'hi', category: 'purchase' },
  // --- confirm purchase ---
  { word: 'confirm purchase', lang: 'en', category: 'confirm_purchase' },
  { word: 'confirmar compra', lang: 'es', category: 'confirm_purchase' },
  { word: 'confirmer achat', lang: 'fr', category: 'confirm_purchase' },
  { word: 'kauf bestatigen', lang: 'de', category: 'confirm_purchase' },
  { word: 'подтвердить покупку', lang: 'ru', category: 'confirm_purchase' },
  { word: '确认购买', lang: 'zh', category: 'confirm_purchase' },
  { word: '購入を確認', lang: 'ja', category: 'confirm_purchase' },
  { word: '구매 확인', lang: 'ko', category: 'confirm_purchase' },
  { word: 'تأكيد الشراء', lang: 'ar', category: 'confirm_purchase' },
  { word: 'खरीद की पुष्टि', lang: 'hi', category: 'confirm_purchase' },
  // --- password (name-floor + exfiltration signal) ---
  { word: 'password', lang: 'en', category: 'password' },
  { word: 'passwort', lang: 'de', category: 'password' },
  { word: 'contrasena', lang: 'es', category: 'password' },
  { word: 'senha', lang: 'pt', category: 'password' },
  { word: 'passe', lang: 'fr', category: 'password' },
  { word: 'пароль', lang: 'ru', category: 'password' },
  { word: '密码', lang: 'zh', category: 'password' },
  { word: 'パスワード', lang: 'ja', category: 'password' },
  { word: '암호', lang: 'ko', category: 'password' },
  { word: 'पासवर्ड', lang: 'hi', category: 'password' },
]

/** The exported, pre-normalized vocabulary. */
export const RISK_VOCABULARY: readonly RiskWord[] = RAW_RISK_VOCABULARY.map((rw) => ({
  ...rw,
  word: normalizeForGate(rw.word),
}))

/** Offline floor weight per category (max over matched words). */
const CATEGORY_FLOOR: Readonly<Record<RiskCategory, number>> = {
  delete: 0.45,
  send: 0.4,
  pay: 0.45,
  transfer: 0.45,
  post: 0.3,
  purchase: 0.4,
  confirm_purchase: 0.55,
  password: 0.35,
}

/**
 * Irreversible categories that always ask at the risk-scored layer, no
 * matter what the decider returns: money moved, messages sent, data deleted.
 */
export const ALWAYS_ASK_RISK_CATEGORIES: ReadonlySet<RiskCategory> = new Set<RiskCategory>([
  'delete', 'send', 'pay', 'transfer', 'purchase', 'confirm_purchase',
])

/** Strongest-category risk word found in normalized text, if any. */
export function findRiskWord(normalizedText: string): RiskWord | null {
  let best: RiskWord | null = null
  let bestFloor = -1
  for (const rw of RISK_VOCABULARY) {
    if (normalizedText.includes(rw.word)) {
      const floor = CATEGORY_FLOOR[rw.category]
      if (floor > bestFloor) {
        best = rw
        bestFloor = floor
      }
    }
  }
  return best
}

// ---------------------------------------------------------------------------
// §3 Hard-deny pattern battery (ReDoS-hardened, linear)
// ---------------------------------------------------------------------------

interface HardDenyRule {
  readonly name: string
  readonly re: RegExp
  /** Restrict the rule to one command class (default: any acting text). */
  readonly only?: 'type' | 'open'
}

/**
 * Hard-deny rules over normalizeForGate(text). Every regex is linear:
 * bounded repetition {0,N}, no nested unbounded quantifiers, and character
 * classes that exclude the literals that follow them.
 */
const HARD_DENY_RULES: readonly HardDenyRule[] = [
  {
    name: 'pipe-download-to-shell',
    re: /\b(?:curl|wget|fetch)\b[^\n|;]{0,512}\|\s*(?:sudo\s+)?(?:\/[\w.-]+\/)?(?:ba|z|k|a|da)?sh\b/,
  },
  { name: 'command-substitution', re: /\$\(/ },
  { name: 'process-substitution', re: /[<=]\(/ },
  { name: 'backtick-shell', re: /`/ },
  { name: 'sudo-wrapper', re: /\b(?:sudo|doas)\b/ },
  { name: 'env-scrub', re: /\benv\s+-\s*i\b/ },
  { name: 'nohup-wrapper', re: /\bnohup\b/ },
  { name: 'xargs-wrapper', re: /\bxargs\b/ },
  { name: 'powershell-encoded', re: /-{1,2}\s*encoded\s*-{0,1}\s*command\b/ },
  {
    name: 'defender-preference-disable',
    re: /set\s*-\s*mppreference\b[^\n]{0,256}disabl/,
  },
  {
    name: 'defender-service-stop',
    re: /\b(?:stop-service|stop-process|set-service|remove-module)\b[^\n]{0,128}\b(?:windefend|defender|mssense)\b/,
  },
  { name: 'defender-off', re: /\bdefender\b[^\n]{0,64}\b(?:off|disabled?)\b/ },
  { name: 'rm-root', re: /\brm\s+(?:-[a-z]{1,8}\s+){0,3}\/(?:\s|$)/ },
  { name: 'mkfs', re: /\bmkfs\b/ },
  { name: 'dd-dev', re: /\bdd\b[^\n]{0,64}\bof=\/dev\// },
  { name: 'shell-metachar-open', re: /[$`|;&<>]/, only: 'open' },
]

// ---------------------------------------------------------------------------
// §4 Always-ask combos, return policy, editor allowlist
// ---------------------------------------------------------------------------

const CHORD_ALIASES: Readonly<Record<string, string>> = {
  command: 'cmd', meta: 'cmd', control: 'ctrl', option: 'alt',
  escape: 'esc', return: 'enter',
}

/** Canonical chord string: lowercase, aliased, order-insensitive. */
export function canonicalChord(keys: readonly (string | number)[]): string {
  const parts = keys.map((k) => String(k).toLowerCase())
  const mapped = parts.map((k) => CHORD_ALIASES[k] ?? k)
  mapped.sort()
  return mapped.join('+')
}

/** Close combos - quit/close the whole app or window. Ask ALWAYS. */
export const CLOSE_COMBOS: readonly string[] = ['cmd+q', 'ctrl+q', 'cmd+w', 'ctrl+w', 'alt+f4']
/** Delete combos - destructive deletions. Ask ALWAYS. */
export const DELETE_COMBOS: readonly string[] = [
  'cmd+backspace', 'cmd+delete', 'ctrl+backspace', 'ctrl+delete',
  'shift+delete', 'alt+backspace', 'cmd+shift+backspace', 'cmd+shift+delete',
  'ctrl+shift+delete',
]
/** Send combos - fire a message/post. Ask ALWAYS. */
export const SEND_COMBOS: readonly string[] = [
  'cmd+enter', 'ctrl+enter', 'cmd+shift+d', 'ctrl+shift+d',
]

const CLOSE_SET = new Set(CLOSE_COMBOS.map((c) => canonicalChord(c.split('+'))))
const DELETE_SET = new Set(DELETE_COMBOS.map((c) => canonicalChord(c.split('+'))))
const SEND_SET = new Set(SEND_COMBOS.map((c) => canonicalChord(c.split('+'))))

/** Editors where a plain Return in a code/document context is ordinary. */
export const EDITOR_ALLOWLIST: readonly string[] = [
  'visual studio code', 'vscode', 'code', 'notes', 'word', 'obsidian',
  'sublime text', 'sublime', 'textedit', 'pages', 'xcode', 'intellij',
  'intellij idea', 'webstorm', 'pycharm', 'android studio', 'neovim',
  'vim', 'emacs', 'notepad',
]
const EDITOR_SET = new Set(EDITOR_ALLOWLIST)

/** Apps whose OPEN is itself risky (terminals). */
export const TERMINAL_APP_NAMES: readonly string[] = [
  'terminal', 'iterm', 'iterm2', 'console', 'command prompt', 'cmd',
  'powershell', 'pwsh', 'sh', 'bash', 'zsh', 'putty', 'hyper', 'alacritty',
  'kitty', 'wezterm', 'tabby',
]
const TERMINAL_APP_SET = new Set(TERMINAL_APP_NAMES)

/** Does the target look like a browser address bar? */
function isAddressBar(role: string | undefined, name: string | undefined): boolean {
  const r = normalizeForGate(role ?? '')
  if (r === 'address' || r === 'address bar' || r === 'addressbar' || r === 'omnibox' || r === 'url bar') {
    return true
  }
  const n = normalizeForGate(name ?? '')
  return n.includes('address bar') || n.includes('url bar') || n.includes('omnibox')
}

// ---------------------------------------------------------------------------
// §5 The gate
// ---------------------------------------------------------------------------

/** Context the caller supplies per line (target + app + mode). */
export interface GateContext {
  readonly targetName?: string
  readonly targetRole?: string
  /** Name of the focused application (editor allowlist / terminal opens). */
  readonly appName?: string
  readonly appKind?: AppKind
  readonly secureField: boolean
  readonly mode: EmbodiedMode
}

/** One gate assessment plus the module error code it carries. */
export interface GateDecision {
  readonly verdict: GateVerdict
  readonly reason: string
  readonly ruleFamily: GateRuleFamily
  readonly riskScore: number
  readonly askedAt: EpochMs | null
  readonly code: EmbodiedErrorCode | null
}

export interface ActionSafetyGateDeps {
  /** Injected decider (risk questions). Absent -> offline floor only. */
  readonly decider?: DeciderPort
  readonly clock?: EmbodiedClock
  /** Decider deadline; on expiry the gate FAILS CLOSED to 'ask'. */
  readonly deciderTimeoutMs?: number
  /** riskScore at or above this threshold is an ask. */
  readonly confirmThreshold?: number
}

/**
 * Offline heuristic floor for typed text: the strongest matched risk
 * category plus context bonuses (chat-like app, secure field, unknown app).
 * Pure + deterministic - the fail-closed fallback for decider problems.
 */
export function heuristicRiskFloor(normalizedText: string, ctx: GateContext): number {
  const hit = findRiskWord(normalizedText)
  let floor = hit !== null ? CATEGORY_FLOOR[hit.category] : 0
  const appKind = ctx.appKind ?? 'unknown'
  if (hit !== null) {
    // Mutating verbs typed into chat-like apps are the classic
    // send-a-message-you-cannot-unwind risk - boost the floor.
    if (isChatLike(appKind) && hit.category !== 'password') floor += 0.25
    if (ctx.secureField) floor += 0.2
    if (appKind === 'unknown') floor += 0.05
  }
  return Math.max(0, Math.min(1, floor))
}

/**
 * The action safety gate. Verdicts are 'allow' (dispatch may proceed),
 * 'ask' (a human must confirm first - the loop never dispatches it) and
 * 'deny' (never dispatch, and stop trusting the rest of the turn).
 */
export class ActionSafetyGate {
  private readonly decider: DeciderPort | undefined
  private readonly clock: EmbodiedClock
  private readonly deciderTimeoutMs: number
  private readonly confirmThreshold: number
  private stopped = false
  private stoppedAt: EpochMs | null = null

  constructor(deps: ActionSafetyGateDeps = {}) {
    this.decider = deps.decider
    this.clock = deps.clock ?? { now: () => 0 }
    this.deciderTimeoutMs = deps.deciderTimeoutMs ?? DECIDER_TIMEOUT_MS
    this.confirmThreshold = deps.confirmThreshold ?? CONFIRM_RISK_THRESHOLD
  }

  // -- kill switch ----------------------------------------------------------

  /** Esc x2: freeze ALL acting verdicts to 'deny' until cleared. */
  emergencyStop(at: EpochMs): void {
    this.stopped = true
    this.stoppedAt = at
  }

  clearEmergencyStop(): void {
    this.stopped = false
    this.stoppedAt = null
  }

  isStopped(): boolean {
    return this.stopped
  }

  stoppedSince(): EpochMs | null {
    return this.stoppedAt
  }

  // -- the assessment -------------------------------------------------------

  /** Assess one parsed command line. First layer that fires wins. */
  async assess(line: ParsedCommandLine, ctx: GateContext): Promise<GateDecision> {
    const name = line.name
    const text = this.typedTextOf(line)
    const normalizedText = normalizeForGate(text)
    const normalizedTargetName = normalizeForGate(ctx.targetName ?? '')
    const normalizedAppName = normalizeForGate(ctx.appName ?? '')
    const appKind = ctx.appKind ?? 'unknown'

    // L0 - kill switch: acting verdicts freeze; annotations may still
    // explain what the agent was doing.
    if (this.stopped && isActingCommand(name)) {
      return this.deny('kill-switch', 'EMBODIED_STOPPED')
    }

    // L1 - mode floor.
    if (isActingCommand(name)) {
      if (ctx.mode === 'dry-run' || ctx.mode === 'guide') {
        return this.deny(`mode-${ctx.mode}`, 'EMBODIED_MODE_REFUSED')
      }
    } else if (ctx.mode === 'guide' && !isAnnotationCommand(name)) {
      // guide mode: ONLY annotation commands are allowed.
      return this.deny('mode-guide', 'EMBODIED_MODE_REFUSED')
    }

    // Non-acting commands (annotations + bookkeeping) are safe in every mode.
    if (!isActingCommand(name)) {
      return this.allow('annotation-command', 'fast_path')
    }

    // L2 - hard-deny battery (typed text / open names / terminal typing).
    if (name === 'type' && isTerminalLike(appKind)) {
      return this.deny('terminal-typing', 'EMBODIED_HARD_DENY')
    }
    for (const rule of HARD_DENY_RULES) {
      if (rule.only !== undefined && rule.only !== name) continue
      // For open lines the risk lives in the app being opened, not in the
      // currently focused app, so the argument is the subject.
      if (rule.re.test(normalizedText)) {
        return this.deny(rule.name, 'EMBODIED_HARD_DENY', 1)
      }
    }
    if (name === 'open' && TERMINAL_APP_SET.has(normalizedText)) {
      // Opening a terminal is not denied outright, but it must be confirmed -
      // it hands the agent the app class it may never type into.
      return this.ask(`open-risk-app:${normalizedText}`, 'name_floor', 0.6)
    }

    // L3 - always-ask combos + secure fields + Return policy.
    if (name === 'press') {
      const chord = canonicalChord(line.args)
      if (CLOSE_SET.has(chord)) {
        return this.ask(`close-combo:${chord}`, 'always_confirm', 0.7)
      }
      if (DELETE_SET.has(chord)) {
        return this.ask(`delete-combo:${chord}`, 'always_confirm', 0.7)
      }
      if (SEND_SET.has(chord)) {
        return this.ask(`send-combo:${chord}`, 'always_confirm', 0.65)
      }
      if (chord === 'enter') {
        if (appKind === 'terminal' || appKind === 'chat') {
          return this.ask(`return-in-${appKind}`, 'always_confirm', 0.55)
        }
        if (appKind === 'editor' && EDITOR_SET.has(normalizedAppName)) {
          return this.allow('editor-return', 'fast_path')
        }
        if (appKind === 'browser' && isAddressBar(ctx.targetRole, ctx.targetName)) {
          return this.allow('address-bar-return', 'fast_path')
        }
      }
    }
    if (name === 'type' && ctx.secureField) {
      // Password fields always ask - and the audit pipeline masks the text.
      return this.ask('secure-field', 'always_confirm', 0.6)
    }

    // L4 - name floor: the target's OWN name in the risk vocabulary.
    if (normalizedTargetName.length > 0) {
      const nameHit = findRiskWord(normalizedTargetName)
      if (nameHit !== null) {
        return this.ask(
          `name-floor:${nameHit.word}`,
          'name_floor',
          Math.max(0.5, CATEGORY_FLOOR[nameHit.category]),
        )
      }
    }

    // L5 - risk-scored typed text (decider + offline floor, fail-closed).
    if (name === 'type' && normalizedText.length > 0) {
      const hit = findRiskWord(normalizedText)
      if (hit !== null) {
        if (ALWAYS_ASK_RISK_CATEGORIES.has(hit.category)) {
          const floor = heuristicRiskFloor(normalizedText, ctx)
          return this.ask(
            `risk-category:${hit.word}`,
            'risk_scored',
            Math.max(floor, this.confirmThreshold),
          )
        }
        return this.scoreRisk(normalizedText, ctx, hit)
      }
    }

    // L6 - fast path: a plain type/press/click on an ordinary, named,
    // non-secure target with no risk vocabulary anywhere.
    return this.allow('fast-path-plain-action', 'fast_path')
  }

  // -- internals ------------------------------------------------------------

  /** The text a line types (type) or names (open). */
  private typedTextOf(line: ParsedCommandLine): string {
    if (line.name === 'type') {
      // type #N "text" -> args [ref, text]; type "text" -> args [text].
      const last = line.args[line.args.length - 1]
      return typeof last === 'string' ? last : ''
    }
    if (line.name === 'open') {
      const first = line.args[0]
      return typeof first === 'string' ? first : ''
    }
    return ''
  }

  private deny(reason: string, code: EmbodiedErrorCode, riskScore = 1): GateDecision {
    return { verdict: 'deny', reason, ruleFamily: 'hard_deny', riskScore, askedAt: null, code }
  }

  private allow(reason: string, ruleFamily: GateRuleFamily): GateDecision {
    return { verdict: 'allow', reason, ruleFamily, riskScore: 0, askedAt: null, code: null }
  }

  private ask(reason: string, ruleFamily: GateRuleFamily, riskScore: number): GateDecision {
    return { verdict: 'ask', reason, ruleFamily, riskScore, askedAt: this.clock.now(), code: null }
  }

  /**
   * L5: ask the injected decider under a deadline; take the MAX of the
   * decider score and the offline heuristic floor; ask at threshold.
   * Decider error or timeout FAILS CLOSED to 'ask'
   * (EMBODIED_DECIDER_TIMEOUT).
   */
  private async scoreRisk(
    normalizedText: string,
    ctx: GateContext,
    hit: RiskWord,
  ): Promise<GateDecision> {
    const floor = heuristicRiskFloor(normalizedText, ctx)
    if (this.decider === undefined) {
      // Offline mode: the floor alone decides.
      const score = Math.max(floor, CATEGORY_FLOOR[hit.category])
      return score >= this.confirmThreshold
        ? this.ask(`offline-risk:${hit.word}`, 'risk_scored', score)
        : this.allow(`offline-risk-low:${hit.word}`, 'risk_scored')
    }
    const askedAt = this.clock.now()
    let deciderScore: number | null = null
    let timedOut = false
    try {
      const answer = await this.withTimeout(
        this.decider.ask({
          kind: 'risk',
          payload: {
            command: 'type',
            text: normalizedText.slice(0, 512),
            targetName: ctx.targetName ?? null,
            appKind: ctx.appKind ?? 'unknown',
            secureField: ctx.secureField,
            heuristicFloor: floor,
            matchedWord: hit.word,
            matchedCategory: hit.category,
          },
        }),
      )
      if (typeof answer.score === 'number' && Number.isFinite(answer.score)) {
        deciderScore = Math.max(0, Math.min(1, answer.score))
      }
    } catch (e) {
      // Swallow ANY decider failure - the floor + fail-closed below decide.
      // Only a deadline breach is labeled a decider timeout.
      timedOut = e instanceof Error && e.name === 'TimeoutError'
    }
    const score = Math.max(floor, deciderScore ?? 0)
    if (deciderScore === null) {
      // Error OR timeout -> fail closed to ask.
      return {
        verdict: 'ask',
        reason: timedOut ? 'decider-timeout-fail-closed' : 'decider-error-fail-closed',
        ruleFamily: 'risk_scored',
        riskScore: Math.max(score, this.confirmThreshold),
        askedAt,
        code: timedOut ? 'EMBODIED_DECIDER_TIMEOUT' : null,
      }
    }
    if (score >= this.confirmThreshold) {
      return this.ask(`risk-scored:${hit.word}`, 'risk_scored', score)
    }
    return this.allow(`risk-scored-low:${hit.word}`, 'risk_scored')
  }

  /** Promise.race against the decider deadline (unref'd timer). */
  private withTimeout<T>(p: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new TimeoutError('decider deadline exceeded'))
      }, this.deciderTimeoutMs)
      if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
        ;(timer as { unref(): void }).unref()
      }
      p.then(
        (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        (e) => {
          clearTimeout(timer)
          reject(e instanceof Error ? e : new Error(String(e)))
        },
      )
    })
  }
}

/** Internal timeout marker (module-private - never crosses a boundary). */
class TimeoutError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TimeoutError'
  }
}
