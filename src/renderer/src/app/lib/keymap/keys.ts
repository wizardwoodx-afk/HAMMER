/* ============================================================================
   SELFIMPULSE — Key normalization
   ----------------------------------------------------------------------------
   One canonical spelling for every key and modifier a keyboard can produce,
   shared by the chord parser (authored strings) and the event normalizer
   (live KeyboardEvents). The rules:
     - modifiers collapse onto ctrl | alt | shift | meta, always in that
       canonical order; platform aliases (cmd, command, super, win, option)
       fold onto the same four;
     - keys normalize to a lowercase single character or a named key
       ("up", "escape", "f5"); DOM spellings ("ArrowUp", "Esc", " ") are
       accepted as aliases;
     - a live event is read from `key` first and `code` second, so a layout
       or IME reporting "Unidentified" still resolves to the physical key,
       and a shifted symbol ("!") keeps its base key ("1") available;
     - shift already baked into a printable symbol is not counted as a
       modifier for the primary chord, so a binding written "?" matches the
       event that produced "?" rather than demanding "shift+/".
   Everything here is pure: it reads event fields, never the DOM itself.
   ========================================================================= */

/** Canonical modifier names. Aliases collapse onto these four. */
export type ModifierName = "ctrl" | "alt" | "shift" | "meta";

/** Platforms the keymap reasons about. `generic` is the unknown fallback. */
export type Platform = "darwin" | "win32" | "linux" | "generic";

/** Canonical modifier order: the serialization order of every chord. */
export const MODIFIER_ORDER: readonly ModifierName[] = Object.freeze([
  "ctrl",
  "alt",
  "shift",
  "meta",
]);

/** Modifier aliases (input is lowercased before lookup). */
const MODIFIER_ALIASES: Readonly<Record<string, ModifierName>> = Object.freeze({
  ctrl: "ctrl",
  control: "ctrl",
  ctl: "ctrl",
  alt: "alt",
  option: "alt",
  opt: "alt",
  shift: "shift",
  meta: "meta",
  cmd: "meta",
  command: "meta",
  super: "meta",
  win: "meta",
  windows: "meta",
});

/** Normalize one modifier alias; undefined when it is not a modifier. */
export function normalizeModifier(raw: string): ModifierName | undefined {
  return MODIFIER_ALIASES[raw.trim().toLowerCase()];
}

/** The modifier a platform treats as primary: Command on darwin, Ctrl elsewhere. */
export function primaryModifier(platform: Platform): ModifierName {
  return isMacPlatform(platform) ? "meta" : "ctrl";
}

/**
 * Key aliases: every entry normalizes to a canonical key. Single characters
 * pass through as themselves; this table covers the spelled-out and
 * DOM-flavored names.
 */
const KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  arrowup: "up",
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
  return: "enter",
  esc: "escape",
  spacebar: "space",
  space: "space",
  del: "delete",
  pgup: "pageup",
  pgdn: "pagedown",
  pagedn: "pagedown",
  plus: "+",
  minus: "-",
  comma: ",",
  period: ".",
  slash: "/",
  backslash: "\\",
  quote: "'",
  dquote: '"',
  semicolon: ";",
  equal: "=",
  backtick: "`",
  grave: "`",
  bracketleft: "[",
  bracketright: "]",
});

const FUNCTION_KEY_RE = /^f([1-9]|1[0-9]|2[0-4])$/;

/** Whether a canonical key is a function key (f1..f24). */
export function isFunctionKey(key: string): boolean {
  return FUNCTION_KEY_RE.test(key);
}

/** Canonical named keys — accepted verbatim (not aliases, not single chars). */
const NAMED_KEYS: ReadonlySet<string> = new Set([
  "up",
  "down",
  "left",
  "right",
  "enter",
  "escape",
  "tab",
  "space",
  "backspace",
  "delete",
  "insert",
  "home",
  "end",
  "pageup",
  "pagedown",
  "printscreen",
  "pause",
  "contextmenu",
  "capslock",
  "numlock",
  "scrolllock",
]);

/** Key normalization result, shared by parsing and event matching. */
export type KeyNormResult = { ok: true; key: string } | { ok: false; error: string };

/**
 * Normalize one key spelling: aliases collapse (`ArrowUp` -> `up`,
 * `Esc` -> `escape`), function keys must be `f1`..`f24`, and any other
 * single character is its own key (lowercased). A bare space character
 * normalizes to `space`.
 */
export function normalizeKey(raw: string): KeyNormResult {
  if (raw === " ") return { ok: true, key: "space" };
  const key = raw.trim().toLowerCase();
  if (key.length === 0) return { ok: false, error: "key is empty" };
  const aliased = KEY_ALIASES[key];
  if (aliased !== undefined) return { ok: true, key: aliased };
  if (FUNCTION_KEY_RE.test(key)) return { ok: true, key };
  if (NAMED_KEYS.has(key)) return { ok: true, key };
  if (key.length === 1) return { ok: true, key };
  return { ok: false, error: `unknown key "${raw.trim()}"` };
}

/** Exact KeyboardEvent.code spellings that map onto a named key. */
const CODE_NAMES: Readonly<Record<string, string>> = Object.freeze({
  Space: "space",
  Enter: "enter",
  NumpadEnter: "enter",
  Escape: "escape",
  Tab: "tab",
  Backspace: "backspace",
  Delete: "delete",
  Insert: "insert",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  IntlBackslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backquote: "`",
  NumpadAdd: "+",
  NumpadSubtract: "-",
  NumpadMultiply: "*",
  NumpadDivide: "/",
  NumpadDecimal: ".",
  PrintScreen: "printscreen",
  Pause: "pause",
  ContextMenu: "contextmenu",
  CapsLock: "capslock",
  NumLock: "numlock",
  ScrollLock: "scrolllock",
});

/**
 * Normalize a physical `KeyboardEvent.code` ("KeyK", "Digit1", "ArrowUp",
 * "NumpadAdd") onto the canonical key vocabulary. Null when the code is
 * absent or unknown.
 */
export function keyFromCode(code: string): string | null {
  const raw = code.trim();
  if (raw.length === 0) return null;
  if (/^Key[A-Z]$/.test(raw)) return raw.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(raw)) return raw.slice(5);
  if (/^Numpad[0-9]$/.test(raw)) return raw.slice(6);
  if (FUNCTION_KEY_RE.test(raw.toLowerCase())) return raw.toLowerCase();
  return CODE_NAMES[raw] ?? null;
}

/**
 * A key event, shaped like the DOM's KeyboardEvent. Every modifier boolean
 * is optional so hand-built events (and Electron's input events mapped onto
 * the same names) read missing flags as false.
 */
export interface KeyEventLike {
  readonly key: string;
  readonly code?: string;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly metaKey?: boolean;
}

/** The modifiers an event carries, in canonical order. */
export function modifiersFromEvent(event: KeyEventLike): ModifierName[] {
  const mods: ModifierName[] = [];
  if (event.ctrlKey === true) mods.push("ctrl");
  if (event.altKey === true) mods.push("alt");
  if (event.shiftKey === true) mods.push("shift");
  if (event.metaKey === true) mods.push("meta");
  return mods;
}

/** One event, normalized: the key, the physical alternate, and both modifier sets. */
export interface NormalizedKeyEvent {
  /** Canonical key read from `key` (or `code` when `key` is unusable). */
  readonly key: string;
  /** The physical key from `code` when it differs from {@link key}; else null. */
  readonly codeKey: string | null;
  /** Modifiers belonging to {@link key}. Shift baked into a symbol is removed. */
  readonly mods: readonly ModifierName[];
  /** Modifiers belonging to {@link codeKey}; shift is kept here. */
  readonly codeMods: readonly ModifierName[];
}

/**
 * Normalize a key event into the chord vocabulary. Returns null when neither
 * `key` nor `code` names a known key.
 *
 * The primary reading trusts `key` and drops shift when the character itself
 * already encodes it ("?" is shift+/ on a US layout: the chord is "?", and
 * "shift+/" stays available through {@link NormalizedKeyEvent.codeKey}).
 */
export function normalizeKeyEvent(event: KeyEventLike): NormalizedKeyEvent | null {
  const primary = normalizeKey(event.key);
  const codeKey = event.code === undefined ? null : keyFromCode(event.code);
  const key = primary.ok ? primary.key : codeKey;
  if (key === null) return null;

  const rawMods = modifiersFromEvent(event);
  const mods = [...rawMods];
  const shiftedSymbol =
    rawMods.includes("shift") &&
    codeKey !== null &&
    codeKey !== key &&
    key.length === 1 &&
    !/[\p{L}\p{N}]/u.test(key);
  if (shiftedSymbol) mods.splice(mods.indexOf("shift"), 1);

  return {
    key,
    codeKey: codeKey !== null && codeKey !== key ? codeKey : null,
    mods,
    codeMods: shiftedSymbol ? rawMods : mods,
  };
}

/** Whether a platform string is Apple's (accepts "darwin", "Darwin-x64", "mac"). */
export function isMacPlatform(platform: string): boolean {
  const value = platform.toLowerCase();
  return value.startsWith("darwin") || value.startsWith("mac");
}

/** Map a raw platform string onto the {@link Platform} union. */
export function platformFrom(value: string | undefined): Platform {
  const raw = (value ?? "").toLowerCase();
  if (raw.startsWith("darwin") || raw.startsWith("mac")) return "darwin";
  if (raw.startsWith("win")) return "win32";
  if (raw.includes("linux")) return "linux";
  return "generic";
}

/** The running platform, read from the navigator (generic when headless). */
export function currentPlatform(): Platform {
  if (typeof navigator === "undefined") return "generic";
  return platformFrom(navigator.platform || navigator.userAgent);
}

/**
 * Whether an event target is a text-editing surface. Shape-checked rather
 * than `instanceof` so cross-realm elements (iframes, tests) still count.
 */
export function isEditableElement(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const element = target as { tagName?: unknown; isContentEditable?: unknown };
  const tag = typeof element.tagName === "string" ? element.tagName.toLowerCase() : "";
  return (
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    element.isContentEditable === true
  );
}
