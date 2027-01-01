/**
 * instant.ts - the zero-model-latency voice command table.
 *
 * PURPOSE: a small, deterministic regex table that turns common spoken or
 * typed micro-commands DIRECTLY into command lines - bypassing the planner
 * model entirely (no tokens, no latency), while STILL passing every produced
 * line through the safety gate before it reaches the screen. The classic
 * "scroll down" must never wait for a model.
 *
 * TABLE (en + es, anchored, linear regexes over normalized utterances):
 *   scroll up / down            next tab / previous tab      zoom in / out
 *   find <query>                back / forward               reload
 *   new tab                     open <domain>                open <app>
 *   press <chord>               again / repeat (repeats the last dispatched
 *                               acting line)
 *
 * APP-KIND GATING: tab, zoom, back/forward, reload and new-tab commands only
 * make sense in a BROWSER - with any other app kind they return
 * 'needs_browser' and the loop falls back to a model turn (which may first
 * need to open the browser). scroll / find / press / open app / again work in
 * any app kind.
 *
 * THREAT MODEL (why this file is strict):
 *  - The instant table must never become a bypass around the gate: it only
 *    PRODUCES grammar lines; the loop still parses them strictly and runs
 *    gate.assess on each (a spoken "press cmd+q" still asks to confirm).
 *  - Injection through the utterance: queries/app names are re-emitted as
 *    STRICTLY QUOTED grammar strings (quotes escaped); chord text is
 *    re-validated by the grammar's key table. Nothing from the user flows
 *    raw into a line.
 *  - Determinism: pure regex table, no I/O, no clock, no randomness.
 *
 * Imports only ./contracts + ./gate + ./grammar - zero external dependencies.
 */

import type { AppKind, ParsedCommandLine } from './contracts'
import { parseCommandLine } from './grammar'
import { normalizeForGate } from './gate'

/** App/target context the caller supplies for one utterance. */
export interface InstantContext {
  readonly appKind: AppKind
  /** Last dispatched acting line (session state) - powers "again". */
  readonly lastActingLine: string | null
}

/** Result of an instant match. */
export type InstantMatch =
  | { readonly kind: 'lines'; readonly lines: readonly ParsedCommandLine[] }
  /** Matched a browser-only command but the current app is not a browser. */
  | { readonly kind: 'needs_browser' }

/** Escape raw text into a grammar-safe double-quoted string body. */
function quote(text: string): string {
  const cleaned = text.replace(/["\\\n\r]/g, ' ').trim().slice(0, 128)
  return `"${cleaned}"`
}

interface InstantRule {
  readonly name: string
  /** Anchored linear regex over the normalized utterance. */
  readonly re: RegExp
  /** Command only makes sense facing a browser. */
  readonly browserOnly: boolean
  /** Build the command lines; 'again-miss' falls back to the model. */
  readonly build:
    | ((m: RegExpExecArray, ctx: InstantContext) => readonly ParsedCommandLine[] | 'again-miss')
}

/**
 * The deterministic rule table (ordered - first match wins). Every regex is
 * anchored and free of nested quantifiers.
 */
export const INSTANT_RULES: readonly InstantRule[] = [
  // --- again / repeat (highest priority: zero-argument commands) ---------
  {
    name: 'again',
    re: /^(?:again|repeat|otra vez|repite|repetir|repitelo)$/,
    browserOnly: false,
    build: (_m, ctx): readonly ParsedCommandLine[] | 'again-miss' => {
      if (ctx.lastActingLine === null) return 'again-miss'
      try {
        return [parseCommandLine(ctx.lastActingLine)]
      } catch {
        return 'again-miss' // never re-play a line that no longer parses
      }
    },
  },
  // --- press chord -------------------------------------------------------
  {
    name: 'press',
    re: /^(?:press|pulsa|presiona)\s+([a-z0-9+]{1,32})$/,
    browserOnly: false,
    build: (m): readonly ParsedCommandLine[] => [parseCommandLine(`press ${m[1] ?? ''}`)],
  },
  // --- find --------------------------------------------------------------
  {
    name: 'find',
    re: /^(?:find|buscar|busca)\s+(.{1,128})$/,
    browserOnly: false,
    build: (m): readonly ParsedCommandLine[] => [
      parseCommandLine('press cmd+f'),
      parseCommandLine(`type ${quote(m[1] ?? '')}`),
    ],
  },
  // --- scroll ------------------------------------------------------------
  {
    name: 'scroll-up',
    re: /^(?:scroll up|scroll arriba|desplaza(?:r|te)?\s+(?:hacia\s+)?arriba|sube la pagina)$/,
    browserOnly: false,
    build: (): readonly ParsedCommandLine[] => [parseCommandLine('scroll -3')],
  },
  {
    name: 'scroll-down',
    re: /^(?:scroll down|scroll abajo|desplaza(?:r|te)?\s+(?:hacia\s+)?abajo|baja la pagina)$/,
    browserOnly: false,
    build: (): readonly ParsedCommandLine[] => [parseCommandLine('scroll 3')],
  },
  // --- tabs (browser-only) -----------------------------------------------
  {
    name: 'next-tab',
    re: /^(?:next tab|pestana siguiente|siguiente pestana)$/,
    browserOnly: true,
    build: (): readonly ParsedCommandLine[] => [parseCommandLine('press ctrl+tab')],
  },
  {
    name: 'previous-tab',
    re: /^(?:previous tab|pestana anterior|anterior pestana)$/,
    browserOnly: true,
    build: (): readonly ParsedCommandLine[] => [parseCommandLine('press ctrl+shift+tab')],
  },
  {
    name: 'new-tab',
    re: /^(?:new tab|nueva pestana|abre una pestana)$/,
    browserOnly: true,
    build: (): readonly ParsedCommandLine[] => [parseCommandLine('press cmd+t')],
  },
  // --- zoom (browser-only) -----------------------------------------------
  {
    name: 'zoom-in',
    re: /^(?:zoom in|ampliar|acercar|acerca)$/,
    browserOnly: true,
    build: (): readonly ParsedCommandLine[] => [parseCommandLine('press cmd+plus')],
  },
  {
    name: 'zoom-out',
    re: /^(?:zoom out|reducir|alejar|aleja)$/,
    browserOnly: true,
    build: (): readonly ParsedCommandLine[] => [parseCommandLine('press cmd+minus')],
  },
  // --- history (browser-only) --------------------------------------------
  {
    name: 'back',
    re: /^(?:back|go back|atras|ir atras)$/,
    browserOnly: true,
    build: (): readonly ParsedCommandLine[] => [parseCommandLine('press alt+left')],
  },
  {
    name: 'forward',
    re: /^(?:forward|go forward|adelante|ir adelante)$/,
    browserOnly: true,
    build: (): readonly ParsedCommandLine[] => [parseCommandLine('press alt+right')],
  },
  // --- reload (browser-only) ---------------------------------------------
  {
    name: 'reload',
    re: /^(?:reload|recargar|recarga|refrescar|refresca)$/,
    browserOnly: true,
    build: (): readonly ParsedCommandLine[] => [parseCommandLine('press cmd+r')],
  },
  // --- open <domain> (browser target; listed before plain app opens) ------
  {
    name: 'open-domain',
    re: /^(?:open|abrir|abre)\s+((?:[a-z0-9-]+\.)+[a-z]{2,12})$/,
    browserOnly: true,
    build: (m): readonly ParsedCommandLine[] => [parseCommandLine(`open ${quote(m[1] ?? '')}`)],
  },
  // --- open <app> ---------------------------------------------------------
  {
    name: 'open-app',
    re: /^(?:open|abrir|abre)\s+([a-z0-9][a-z0-9 .-]{0,63})$/,
    browserOnly: false,
    build: (m): readonly ParsedCommandLine[] => [parseCommandLine(`open ${quote(m[1] ?? '')}`)],
  },
]

/** Rule names in evaluation order (test table + prompt documentation). */
export const INSTANT_RULE_NAMES: readonly string[] = INSTANT_RULES.map((r) => r.name)

/** The multilingual stop-word set shared with the loop. */
export const STOP_WORDS: readonly string[] = [
  'stop', 'arrete',
  'alto',
  'توقف',
  '停止',
  'стоп',
]

/**
 * STOP_WORDS folded through normalizeForGate at module init. The comparison
 * runs post-normalization on BOTH sides, so a Cyrillic stop word folds
 * through the confusable map exactly like the spoken utterance does.
 */
const NORMALIZED_STOP_WORDS: readonly string[] = STOP_WORDS.map(normalizeForGate)

/** Is the (normalized) utterance a bare stop-word? */
export function isStopWord(utterance: string): boolean {
  const normalized = normalizeForGate(utterance)
    .replace(/[!?.,;:。！？؛،…]+$/g, '')
    .trim()
  return NORMALIZED_STOP_WORDS.includes(normalized)
}

/**
 * InstantCommands - stateless matcher. `match` returns:
 *   'lines'         -> run each line through the gate, then dispatch
 *   'needs_browser' -> a model turn must handle it (open the browser first?)
 *   null            -> not an instant command -> model turn
 */
export class InstantCommands {
  match(utterance: string, ctx: InstantContext): InstantMatch | null {
    const normalized = normalizeForGate(utterance)
      .replace(/[!?.,;:。！？؛،…¿¡]+$/g, '')
      .trim()
    if (normalized.length === 0 || normalized.length > 256) return null
    for (const rule of INSTANT_RULES) {
      const m = rule.re.exec(normalized)
      if (m === null) continue
      if (rule.browserOnly && ctx.appKind !== 'browser') {
        return { kind: 'needs_browser' }
      }
      let built: readonly ParsedCommandLine[] | 'again-miss'
      try {
        built = rule.build(m, ctx)
      } catch {
        continue // the constructed line failed strict grammar - try later rules
      }
      if (built === 'again-miss') return null
      if (built.length === 0) continue
      return { kind: 'lines', lines: built }
    }
    return null
  }
}
