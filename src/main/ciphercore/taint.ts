/**
 * SelfImpulse — taint tracking and dynamic information-flow control.
 *
 * Prompt injection is a systems problem, not a model problem. The lethal
 * trifecta is: (1) the agent reads private data, (2) it processes
 * untrusted content, (3) it can communicate outward. Refusing hostile
 * instructions addresses one layer; this module implements the other
 * layer: *deterministic* flow control that holds even when the model
 * follows a hostile instruction.
 *
 * ## Model
 *
 * Every piece of context carries provenance labels:
 *
 * - `user` — typed by the human, trusted for its channel.
 * - `model` — generated text; trusted for reasoning, never as data.
 * - `web` — fetched pages, search results, browser snapshots: UNTRUSTED.
 * - `file:<root>` — workspace files, trusted per root.
 * - `tool:<id>` — tool output, trusted per tool policy.
 * - `secret:<kid>` — values exposed through a surrogate redemption.
 *
 * `TaintTracker` keeps spans: `{start, length, labels}` over every string
 * that enters context. Operations propagate taint:
 *
 * - `concat`, `template`, `extract` — union of labels over overlapping
 *   spans.
 * - `summarize` — a summary of tainted text is itself tainted (weaker
 *   label `web-inferred`) because injection survives paraphrase.
 *
 * Enforcement happens at the two boundaries that matter:
 *
 * - **Egress** (`assertNotEgressing`): tainted content may not reach an
 *   outbound network tool, an external message, a credential field, an
 *   eval'd expression or a file outside the workspace — unless the
 *   destination is on the taint allowlist for that label.
 * - **Sink classes** (`SinkClass`): `network-write`, `credential`,
 *   `shell`, `browser-submit`, `file-write`, `prompt-instruction`. Each
 *   class declares which labels it accepts. A web page's text cannot
 *   become a shell argument's source; a summary of it cannot either.
 *
 * This is coarse-grained but deterministic — the same philosophy as
 * taint-tracking in browsers and OSes, applied to agent context.
 *
 * Public surface: `TaintTracker`, `TrackedString`, `TaintLabel`,
 * `TaintSpan`, `SinkClass`, `SINK_POLICY`, `SINK_DOC`, `mergeLabels`,
 * `webInferred`, `heuristicUntrusted`, `toolOutput`, `webContentLabel`.
 */

import { SelfImpulseError } from '@shared/sovereign'

/** Provenance labels. `web` and `web-inferred` are the untrusted ones. */
export type TaintLabel =
  | 'user'
  | 'model'
  | 'web'
  | 'web-inferred'
  | `file:${string}`
  | `tool:${string}`
  | `secret:${string}`

/** Where tainted data is trying to go. */
export type SinkClass =
  | 'network-write'
  | 'credential'
  | 'shell'
  | 'browser-submit'
  | 'file-write'
  | 'prompt-instruction'
  | 'external-message'

/**
 * The default sink policy. A row lists labels a sink tolerates. Absence
 * means "not tolerated". Note `prompt-instruction` tolerates only `user`
 * and `model`: untrusted text is never allowed to become an instruction
 * the harness will treat as authoritative (e.g. a skill update).
 */
export const SINK_POLICY: Readonly<Record<SinkClass, ReadonlySet<TaintLabel | '*'>>> = {
  'network-write': new Set(['user', 'model']),
  credential: new Set(['user']),
  shell: new Set(['user', 'model', 'file:workspace']),
  'browser-submit': new Set(['user', 'model']),
  'file-write': new Set(['user', 'model', 'file:workspace']),
  'prompt-instruction': new Set(['user', 'model']),
  'external-message': new Set(['user', 'model'])
}

/** Human explanation for each sink class (error messages + posture). */
export const SINK_DOC: Readonly<Record<SinkClass, string>> = {
  'network-write': 'sending data to an external network destination',
  credential: 'filling or storing credential material',
  shell: 'constructing a shell command',
  'browser-submit': 'submitting a form or keystroke in the browser',
  'file-write': 'writing a file to disk',
  'prompt-instruction': 'changing harness instructions or skills',
  'external-message': 'sending a message to an external channel'
}

/** One tagged span inside a string. */
export interface TaintSpan {
  start: number
  length: number
  label: TaintLabel
}

/** A tracked string with its spans. */
export interface TrackedString {
  text: string
  spans: TaintSpan[]
}

/**
 * The tracker: builds tracked strings from sources, propagates spans
 * through transformations, and enforces sink policy.
 */
export class TaintTracker {
  /** Track a freshly sourced string. */
  track(text: string, label: TaintLabel): TrackedString {
    assertTrackedInput(text, label)
    return {
      text,
      spans: text.length === 0 ? [] : [{ start: 0, length: text.length, label }]
    }
  }

  /** Concatenate tracked strings; spans are offset accordingly. */
  concat(...parts: ReadonlyArray<TrackedString>): TrackedString {
    let text = ''
    const spans: TaintSpan[] = []
    for (const part of parts) {
      const base = text.length
      for (const span of part.spans) {
        spans.push({ start: base + span.start, length: span.length, label: span.label })
      }
      text += part.text
    }
    return { text, spans }
  }

  /**
   * Template substitution: `$${i}` placeholders are replaced by tracked
   * values, and the surrounding literal keeps the template's own taint.
   */
  template(literal: TrackedString, ...values: ReadonlyArray<TrackedString>): TrackedString {
    let out: TrackedString = { text: '', spans: [] }
    const chunks = literal.text.split(/\$\$\d+/)
    const placeholders = literal.text.match(/\$\$\d+/g) ?? []
    for (let i = 0; i < chunks.length; i++) {
      out = this.concat(out, this.track(chunks[i]!, literal.spans[0]?.label ?? 'model'))
      if (i < placeholders.length) {
        const index = Number(placeholders[i]!.slice(2))
        const value = values[index]
        if (value) {
          out = this.concat(out, value)
        }
      }
    }
    return out
  }

  /**
   * Extract a substring; spans are clipped to the window. Model code that
   * slices a page to isolate a "relevant section" keeps its taint.
   */
  extract(source: TrackedString, start: number, length: number): TrackedString {
    if (!Number.isInteger(start) || !Number.isInteger(length) || start < 0 || length < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'taint: extract needs non-negative integers')
    }
    const text = source.text.slice(start, start + length)
    const spans: TaintSpan[] = []
    for (const span of source.spans) {
      const s = Math.max(span.start, start)
      const e = Math.min(span.start + span.length, start + length)
      if (e > s) {
        spans.push({ start: s - start, length: e - s, label: span.label })
      }
    }
    return { text, spans }
  }

  /**
   * A summary/rephrase of a source: the whole output is tagged
   * `web-inferred` when any untrusted label contributed to the input.
   * Injections survive paraphrase, so summaries do not launder taint.
   */
  summarize(source: TrackedString, summaryText: string): TrackedString {
    assertTrackedInput(summaryText, 'model')
    if (this.isUntrusted(source)) {
      return {
        text: summaryText,
        spans: summaryText.length === 0 ? [] : [{ start: 0, length: summaryText.length, label: 'web-inferred' }]
      }
    }
    return this.track(summaryText, source.spans[0]?.label ?? 'model')
  }

  /** Union of all labels present. */
  labelsOf(source: TrackedString): Set<TaintLabel> {
    return new Set(source.spans.map((s) => s.label))
  }

  /** True when any untrusted label is present. */
  isUntrusted(source: TrackedString): boolean {
    return source.spans.some((s) => s.label === 'web' || s.label === 'web-inferred')
  }

  /**
   * Enforce sink policy. Throws `TAINT_BLOCKED` when any label on the
   * source is not tolerated by the sink's row in `SINK_POLICY`. This is
   * the deterministic backstop that holds even if the model obeys a
   * hostile instruction.
   *
   * Every label is checked against the matrix — `web`, `web-inferred`,
   * `file:<root>`, `tool:<id>`, `model` and `user` alike; a label the row
   * does not name is refused (absence means "not tolerated"). `secret:`
   * labels are the one exception the matrix cannot express: they are
   * allowed only into the `credential` sink (surrogate redemption) and
   * refused everywhere else.
   */
  assertNotEgressing(source: TrackedString, sink: SinkClass, detail: string): void {
    const allowed = SINK_POLICY[sink]
    for (const label of this.labelsOf(source)) {
      if (label.startsWith('secret:')) {
        if (sink !== 'credential') {
          throw new SelfImpulseError(
            'TAINT_BLOCKED',
            `taint: secret-derived content cannot flow into ${SINK_DOC[sink]} — ${detail}`
          )
        }
        continue
      }
      const tolerated = allowed.has('*') || allowed.has(label)
      if (!tolerated) {
        const what =
          label === 'web' || label === 'web-inferred'
            ? `untrusted content (${label})`
            : `content labelled ${label}`
        throw new SelfImpulseError(
          'TAINT_BLOCKED',
          `taint: ${what} cannot be used for ${SINK_DOC[sink]} — ${detail}`
        )
      }
    }
  }

  /**
   * Human-readable taint report for a UI chip: which spans are untrusted
   * and why. No policy enforcement, just visibility.
   */
  report(source: TrackedString): { untrustedChars: number; totalChars: number; labels: string[] } {
    let untrusted = 0
    const labels = new Set<string>()
    for (const span of source.spans) {
      if (span.label === 'web' || span.label === 'web-inferred') {
        untrusted += span.length
        labels.add(span.label)
      }
    }
    return {
      untrustedChars: untrusted,
      totalChars: source.text.length,
      labels: [...labels]
    }
  }
}

function assertTrackedInput(text: string, label: TaintLabel): void {
  if (typeof text !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'taint: text must be a string')
  }
  if (typeof label !== 'string' || label.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'taint: label required')
  }
}

/** Merge two label sets. */
export function mergeLabels(a: ReadonlySet<TaintLabel>, b: ReadonlySet<TaintLabel>): Set<TaintLabel> {
  return new Set([...a, ...b])
}

/** Convenience constructor for the `web-inferred` label. */
export function webInferred(): TaintLabel {
  return 'web-inferred'
}

/**
 * Analyze a plain (untracked) string for untrusted markers — used when
 * legacy tool paths hand the tracker raw strings and it must decide
 * conservatively. Heuristic: HTML/script fragments, iframe sources, and
 * `data:`/`javascript:` URLs mark the string untrusted.
 */
export function heuristicUntrusted(text: string): boolean {
  if (typeof text !== 'string') return false
  if (/<script[\s>]/i.test(text)) return true
  if (/<iframe[\s>]/i.test(text)) return true
  if (/javascript:/i.test(text)) return true
  if (/data:text\/html/i.test(text)) return true
  if (/<!--\s*(?:guidance|instruction|system)\s*:/i.test(text)) return true
  return false
}

/**
 * Wrap a tool-result string as tracked input with a `tool:<id>` label —
 * trusted for the tool's policy class but still inspectable downstream.
 */
export function toolOutput(toolId: string, text: string, tracker: TaintTracker): TrackedString {
  if (!/^[a-z][a-z0-9.-]{0,63}$/.test(toolId)) {
    throw new SelfImpulseError('INVALID_INPUT', `taint: bad tool id ${toolId}`)
  }
  return tracker.track(text, `tool:${toolId}`)
}

/**
 * Classify a fetched URL's output label: same-origin app pages stay
 * `web` (untrusted) — there is no trusted remote origin for content
 * purposes. Kept explicit because reviewers ask.
 */
export function webContentLabel(): TaintLabel {
  return 'web'
}
