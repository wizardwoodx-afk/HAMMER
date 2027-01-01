/**
 * Computer-Use
 *
 * The computer-use subsystem gives the engine eyes and hands on a machine:
 * a virtual desktop abstraction with typed actions (click, type, scroll,
 * key, screenshot), per-action risk classification, and an immutable
 * action journal. Hosts bind the driver to an accessibility backend, a
 * headless browser, or a deterministic simulator.
 *
 * Safety model:
 *  - Every mutating action carries a RiskLevel; the autonomy gate decides.
 *  - Every action is journaled with a reversible description.
 *  - Forbidden zones (regex over app/window titles) are hard-blocked here.
 */

import {
  clamp,
  engineError,
  err,
  ErrorCode,
  makeId,
  ok,
  round,
  type EpochMs,
  type RiskLevelValue,
  type Result,
  RiskLevel,
} from '../../shared-contracts/src/types.js';

/** A point on the virtual screen. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** A rectangular region. */
export interface Region {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The observed screen state. */
export interface ScreenState {
  readonly at: EpochMs;
  readonly width: number;
  readonly height: number;
  readonly appName: string;
  readonly windowTitle: string;
  /** Text visible on screen (OCR or accessibility tree, host-provided). */
  readonly visibleText: readonly string[];
  /** Interactive elements the host can enumerate. */
  readonly elements: readonly UiElement[];
  /** Pointer position. */
  readonly pointer: Point;
  /** Whether the session is locked (no input possible). */
  readonly locked: boolean;
}

/** An interactive element on screen. */
export interface UiElement {
  readonly id: string;
  readonly role: 'button' | 'link' | 'input' | 'menu' | 'tab' | 'text' | 'image' | 'unknown';
  readonly label: string;
  readonly region: Region;
  readonly enabled: boolean;
  /** Stable text hint used to locate the element later. */
  readonly hint: string;
}

/** All computer-use action types. */
export type ComputerAction =
  | { readonly type: 'click'; readonly target: string; readonly point?: Point }
  | { readonly type: 'double_click'; readonly target: string; readonly point?: Point }
  | { readonly type: 'right_click'; readonly target: string; readonly point?: Point }
  | { readonly type: 'type'; readonly text: string; readonly into?: string }
  | { readonly type: 'key'; readonly combo: string }
  | { readonly type: 'scroll'; readonly direction: 'up' | 'down'; readonly amount: number }
  | { readonly type: 'move'; readonly to: Point }
  | { readonly type: 'wait'; readonly ms: number }
  | { readonly type: 'screenshot' }
  | { readonly type: 'launch'; readonly app: string }
  | { readonly type: 'quit'; readonly app: string }
  | { readonly type: 'clipboard_read' }
  | { readonly type: 'clipboard_write'; readonly text: string };

/** Journal entry for one executed action. */
export interface ActionJournalEntry {
  readonly id: string;
  readonly action: ComputerAction;
  readonly riskLevel: RiskLevelValue;
  readonly outcome: 'ok' | 'error' | 'blocked';
  readonly detail: string;
  readonly at: EpochMs;
  /** How to undo, in engine terms (informational for the review queue). */
  readonly undoHint: string | null;
}

/** The host binding: actually performs actions on a machine. */
export interface DesktopBackend {
  /** Read the current screen state. */
  readScreen(): Promise<Result<ScreenState>>;
  /** Perform a primitive action. */
  perform(action: ComputerAction): Promise<Result<string>>;
  /** Backend capabilities. */
  readonly capabilities: readonly string[];
}

/** Computer-use configuration. */
export interface ComputerUseOptions {
  /** Window title patterns the engine may never touch. */
  readonly forbiddenZones: readonly RegExp[];
  /** Max actions per minute (throttle). */
  readonly maxActionsPerMinute: number;
  /** Default wait between actions in ms. */
  readonly interActionDelayMs: number;
}

export const DEFAULT_COMPUTER_USE_OPTIONS: ComputerUseOptions = {
  forbiddenZones: [
    /password/i,
    /banking/i,
    /2fa|two-factor|authenticator/i,
    /private browsing/i,
  ],
  maxActionsPerMinute: 40,
  interActionDelayMs: 120,
};

/**
 * ComputerDriver: the typed, journaled, risk-aware hands of the engine.
 */
export class ComputerDriver {
  private readonly journal: ActionJournalEntry[] = [];
  private readonly actionTimes: EpochMs[] = [];
  private readonly options: ComputerUseOptions;
  private screen: ScreenState | null = null;

  constructor(
    private readonly backend: DesktopBackend,
    options?: Partial<ComputerUseOptions>,
  ) {
    this.options = { ...DEFAULT_COMPUTER_USE_OPTIONS, ...options };
  }

  /** Refresh and return the screen state. */
  async readScreen(): Promise<Result<ScreenState>> {
    const result = await this.backend.readScreen();
    if (!result.ok) return result;
    this.screen = result.value;
    return result;
  }

  /** Last known screen state without re-reading. */
  cachedScreen(): ScreenState | null {
    return this.screen;
  }

  /** Classify an action's risk level. */
  static riskFor(action: ComputerAction): RiskLevelValue {
    switch (action.type) {
      case 'screenshot':
        return RiskLevel.Low;
      case 'move':
      case 'scroll':
      case 'wait':
        return RiskLevel.None;
      case 'click':
      case 'double_click':
      case 'right_click':
      case 'key':
      case 'clipboard_read':
        return RiskLevel.Low;
      case 'type':
        return RiskLevel.Medium;
      case 'launch':
      case 'quit':
        return RiskLevel.Medium;
      case 'clipboard_write':
        return RiskLevel.Medium;
      default:
        return RiskLevel.High;
    }
  }

  /** Execute an action through the backend with journaling and guards. */
  async execute(action: ComputerAction): Promise<Result<ActionJournalEntry>> {
    const at = Date.now();

    if (this.throttled(at)) {
      return this.journalRejection(action, at, 'rate limit: too many actions this minute');
    }

    const screen = this.screen ?? (await this.readScreen()).ok ? this.screen : null;
    const title = screen?.windowTitle ?? '';
    if (this.inForbiddenZone(title)) {
      return this.journalRejection(
        action,
        at,
        `forbidden zone: window title "${title}" matches a protected pattern`,
      );
    }
    if (screen?.locked) {
      return this.journalRejection(action, at, 'screen is locked');
    }

    const result = await this.backend.perform(action);
    this.actionTimes.push(at);

    const entry: ActionJournalEntry = {
      id: makeId('act'),
      action,
      riskLevel: ComputerDriver.riskFor(action),
      outcome: result.ok ? 'ok' : 'error',
      detail: result.ok ? result.value : result.error.message,
      at,
      undoHint: undoHintFor(action),
    };
    this.push(entry);
    return result.ok ? ok(entry) : err(engineError('computer-use', ErrorCode.Internal, result.error.message, { action }));
  }

  /** Execute a sequence of actions, stopping on first failure. */
  async runSequence(actions: readonly ComputerAction[]): Promise<readonly ActionJournalEntry[]> {
    const entries: ActionJournalEntry[] = [];
    for (const action of actions) {
      const result = await this.execute(action);
      if (!result.ok) break;
      entries.push(result.value);
      if (this.options.interActionDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.options.interActionDelayMs));
      }
    }
    return entries;
  }

  /** Find an element by fuzzy label/hint match. */
  findElement(query: string): UiElement | null {
    if (!this.screen) return null;
    const q = query.toLowerCase();
    let best: UiElement | null = null;
    let bestScore = 0;
    for (const element of this.screen.elements) {
      const label = element.label.toLowerCase();
      const hint = element.hint.toLowerCase();
      let score = 0;
      if (label === q) score = 1;
      else if (label.includes(q)) score = 0.8;
      else if (hint.includes(q)) score = 0.6;
      if (score > bestScore) {
        bestScore = score;
        best = element;
      }
    }
    return bestScore >= 0.6 ? best : null;
  }

  /** Center point of a region. */
  static centerOf(region: Region): Point {
    return {
      x: Math.round(region.x + region.width / 2),
      y: Math.round(region.y + region.height / 2),
    };
  }

  /** Read text around a point (simple proximity join over visible text). */
  textNear(point: Point, maxDistance = 200): readonly string[] {
    if (!this.screen) return [];
    return this.screen.visibleText.filter((line) => {
      const words = line.split(/\s+/);
      return words.some((word) => {
        const found = this.screen?.elements.find((el) => el.label.includes(word));
        if (!found) return false;
        const center = ComputerDriver.centerOf(found.region);
        const distance = Math.hypot(center.x - point.x, center.y - point.y);
        return distance <= maxDistance;
      });
    });
  }

  /** The action journal, newest last. */
  actionLog(limit = 100): readonly ActionJournalEntry[] {
    return this.journal.slice(-limit);
  }

  /** Count of journaled actions. */
  get actionCount(): number {
    return this.journal.length;
  }

  /** Diagnostics for the dashboard. */
  diagnostics(): { actions: number; ok: number; errors: number; blocked: number; capabilities: readonly string[] } {
    let okCount = 0;
    let errorCount = 0;
    let blockedCount = 0;
    for (const entry of this.journal) {
      if (entry.outcome === 'ok') okCount++;
      else if (entry.outcome === 'error') errorCount++;
      else blockedCount++;
    }
    return {
      actions: this.journal.length,
      ok: okCount,
      errors: errorCount,
      blocked: blockedCount,
      capabilities: this.backend.capabilities,
    };
  }

  // -- internals ----------------------------------------------------------

  private throttled(at: EpochMs): boolean {
    const minuteAgo = at - 60_000;
    while (this.actionTimes.length > 0 && this.actionTimes[0] < minuteAgo) {
      this.actionTimes.shift();
    }
    return this.actionTimes.length >= this.options.maxActionsPerMinute;
  }

  private inForbiddenZone(windowTitle: string): boolean {
    return this.options.forbiddenZones.some((pattern) => pattern.test(windowTitle));
  }

  private journalRejection(
    action: ComputerAction,
    at: EpochMs,
    reason: string,
  ): Result<ActionJournalEntry> {
    const entry: ActionJournalEntry = {
      id: makeId('act'),
      action,
      riskLevel: ComputerDriver.riskFor(action),
      outcome: 'blocked',
      detail: reason,
      at,
      undoHint: null,
    };
    this.push(entry);
    return err(engineError('computer-use', ErrorCode.PermissionDenied, reason, { action }));
  }

  private push(entry: ActionJournalEntry): void {
    this.journal.push(entry);
    if (this.journal.length > 1000) {
      this.journal.splice(0, 250);
    }
  }
}

/** Describe how an action could be undone (informational). */
function undoHintFor(action: ComputerAction): string | null {
  switch (action.type) {
    case 'type':
      return 'select-all + backspace restores prior field content';
    case 'clipboard_write':
      return 'restore previous clipboard content (kept in session scratch)';
    case 'launch':
      return `quit app "${action.app}"`;
    case 'click':
    case 'double_click':
      return 'navigate back or re-click previous control';
    default:
      return null;
  }
}

/**
 * A deterministic simulator backend used for verification and demos. It
 * models a tiny virtual desktop: a notes app with a text field and two
 * buttons.
 */
export class SimulatedDesktop implements DesktopBackend {
  readonly capabilities = ['read', 'click', 'type', 'key', 'scroll', 'screenshot'];

  private state: ScreenState;
  private fieldText = '';
  private clickCount = 0;
  private saveCount = 0;

  constructor() {
    this.state = {
      at: Date.now(),
      width: 1280,
      height: 800,
      appName: 'Notes',
      windowTitle: 'Notes — untitled',
      visibleText: ['Shopping list', 'milk', 'eggs', 'bread'],
      elements: [
        {
          id: 'el-title',
          role: 'input',
          label: 'Title',
          region: { x: 40, y: 30, width: 400, height: 32 },
          enabled: true,
          hint: 'document title field',
        },
        {
          id: 'el-body',
          role: 'input',
          label: 'Body',
          region: { x: 40, y: 80, width: 600, height: 500 },
          enabled: true,
          hint: 'document body area',
        },
        {
          id: 'el-save',
          role: 'button',
          label: 'Save',
          region: { x: 40, y: 700, width: 90, height: 34 },
          enabled: true,
          hint: 'save button',
        },
        {
          id: 'el-clear',
          role: 'button',
          label: 'Clear',
          region: { x: 140, y: 700, width: 90, height: 34 },
          enabled: true,
          hint: 'clear button',
        },
      ],
      pointer: { x: 640, y: 400 },
      locked: false,
    };
  }

  async readScreen(): Promise<Result<ScreenState>> {
    return ok({ ...this.state, at: Date.now() });
  }

  async perform(action: ComputerAction): Promise<Result<string>> {
    switch (action.type) {
      case 'click': {
        this.clickCount++;
        const element = this.findElementInternal(action.target);
        if (!element) {
          return err(engineError('sim', ErrorCode.NotFound, `no element matches "${action.target}"`));
        }
        if (!element.enabled) {
          return err(engineError('sim', ErrorCode.InvalidInput, `element "${element.label}" is disabled`));
        }
        if (element.id === 'el-save') this.saveCount++;
        if (element.id === 'el-clear') this.fieldText = '';
        return ok(`clicked "${element.label}"`);
      }
      case 'type': {
        const target = action.into ? this.findElementInternal(action.into) : null;
        if (target && target.id === 'el-title') {
          this.state = {
            ...this.state,
            windowTitle: `Notes — ${action.text.slice(0, 40)}`,
          };
          return ok(`typed ${action.text.length} chars into Title`);
        }
        this.fieldText += action.text;
        this.state = {
          ...this.state,
          visibleText: [...this.state.visibleText, action.text],
        };
        return ok(`typed ${action.text.length} chars into Body`);
      }
      case 'key':
        return ok(`key ${action.combo}`);
      case 'scroll': {
        const amount = clamp(action.amount, 1, 20);
        return ok(`scrolled ${action.direction} by ${round(amount, 1)}`);
      }
      case 'move':
        this.state = { ...this.state, pointer: action.to };
        return ok(`moved pointer to (${action.to.x}, ${action.to.y})`);
      case 'wait':
        return ok(`waited ${action.ms}ms`);
      case 'screenshot':
        return ok(`screenshot ${this.state.width}x${this.state.height}`);
      case 'launch':
        this.state = { ...this.state, appName: action.app, windowTitle: `${action.app} — untitled` };
        return ok(`launched ${action.app}`);
      case 'quit':
        this.state = { ...this.state, windowTitle: `${this.state.appName} — closed` };
        return ok(`quit ${action.app}`);
      case 'clipboard_read':
        return ok(`clipboard: "${this.fieldText.slice(0, 120)}"`);
      case 'clipboard_write':
        this.fieldText = action.text;
        return ok(`clipboard set to ${action.text.length} chars`);
      default:
        return err(engineError('sim', ErrorCode.InvalidInput, 'unsupported action'));
    }
  }

  /** Simulator stats for demos. */
  stats(): { clicks: number; saves: number; fieldLength: number } {
    return { clicks: this.clickCount, saves: this.saveCount, fieldLength: this.fieldText.length };
  }

  private findElementInternal(query: string): UiElement | null {
    const q = query.toLowerCase();
    return this.state.elements.find((el) => el.label.toLowerCase().includes(q)) ?? null;
  }
}
