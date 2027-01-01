/**
 * Sensitivity-routing gate for the backend provider call path.
 *
 * `Provider.streamWith` in `provider.ts` is where a completion actually
 * leaves the machine (OpenAI-compatible fetch, the Anthropic wire format,
 * and the Google re-ask all pass through it), so the routing decision is
 * made there, immediately before the outbound call and per candidate
 * endpoint: a failover candidate is checked against its own locality
 * instead of inheriting the primary endpoint's verdict.
 *
 * Posture, mirroring the dispatch-seam check in `agent/runtime.ts`:
 * - route `block` throws before any provider call (fail closed);
 * - route `local` against a non-local endpoint also throws — sending
 *   local-only data class material to a cloud endpoint would silently
 *   defeat the routing decision;
 * - `cloud` / `redacted-cloud` proceed;
 * - if the router itself is unavailable (not loaded, or `decide` throws),
 *   the payload is assessed with the pure `assessSensitivity`: S3 fails
 *   closed, anything else logs a warning and proceeds. That one check is
 *   warn-only except for the S3 credential/financial hard edge.
 *
 * `decide()` ledgers counts and byte length only. Nothing here logs the
 * payload text; the warning below carries the router error's message,
 * which contains no request content.
 */

import {
  SENSITIVITY_BLOCK_MARKER,
} from '@shared/errorText'
import {
  assessSensitivity,
  type RoutingDecision,
  type SensitivityAssessment,
  type SensitivityTier
} from '../services/sensitivityRouter'

/**
 * Cap on the joined text handed to the router. Transcripts can run to
 * megabytes; the recognisers are regexes over the whole string, so the
 * assessed prefix is bounded to keep the per-call cost finite. Material
 * past the cap is not assessed — the cap is a cost bound, not a claim
 * that the tail is clean.
 */
export const MAX_SENSITIVITY_TEXT_CHARS = 200_000

/** Structural slice of a router with a `decide` method (the singleton qualifies). */
export interface SensitivityDecider {
  decide(
    text: string,
    opts: {
      localAvailable: boolean
      cloudAvailable?: boolean
      complexity?: 'simple' | 'hard'
    }
  ): RoutingDecision
}

/** The message fields that carry outbound text. */
export interface SensitivityMessageLike {
  content?: unknown
  tool_calls?: ReadonlyArray<{ function?: { arguments?: unknown } | null } | null> | null
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map((part) => textOf(part)).join('')
  if (value && typeof value === 'object') {
    const record = value as { text?: unknown; content?: unknown }
    if (typeof record.text === 'string') return record.text
    if (typeof record.content === 'string') return record.content
  }
  return ''
}

/**
 * Join the text a request would send — message contents plus tool-call
 * arguments — bounded to `maxChars` (see `MAX_SENSITIVITY_TEXT_CHARS`).
 */
export function joinWireMessageText(
  messages: readonly SensitivityMessageLike[],
  maxChars: number = MAX_SENSITIVITY_TEXT_CHARS
): string {
  const cap = Math.max(0, Math.floor(maxChars))
  let out = ''
  /* Returns false once the cap is reached; the separator counts against it. */
  const push = (value: unknown): boolean => {
    const text = textOf(value)
    if (!text) return true
    if (out.length >= cap) return false
    if (out) out += '\n'
    out += text.slice(0, cap - out.length)
    return out.length < cap
  }
  for (const message of messages) {
    if (!push(message.content)) break
    let capped = out.length >= cap
    for (const call of message.tool_calls ?? []) {
      if (capped || !push(call?.function?.arguments)) {
        capped = true
        break
      }
    }
    if (capped) break
  }
  return out
}

/**
 * True when `baseUrl` names a loopback endpoint — the same locality rule
 * the air-gap guard enforces (`127.0.0.1`, `localhost`, `[::1]`, any
 * port), parsed as a URL so a look-alike host such as
 * `127.0.0.1.evil.example` does not qualify. An empty base URL means the
 * provider's built-in (cloud) default, so it is not local.
 */
export function isLocalEndpoint(baseUrl: string | undefined): boolean {
  const raw = (baseUrl ?? '').trim()
  if (!raw) return false
  let hostname: string
  try {
    hostname = new URL(raw).hostname.toLowerCase()
  } catch {
    return false
  }
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true
  if (hostname === '::1' || hostname === '[::1]') return true
  if (/^127(?:\.\d{1,3}){3}$/.test(hostname)) {
    return hostname.split('.').every((octet) => Number(octet) <= 255)
  }
  return false
}

/**
 * The block message, in one place: says exactly what was found (tier and
 * categories only, never content), why it cannot leave, and what a person can
 * actually do about it. S3 never goes to the cloud; S2 needs a local endpoint
 * because the cloud-redaction path is a policy that this profile has off.
 */
function sensitivityBlockedMessage(
  tier: SensitivityTier,
  categories: readonly string[]
): string {
  const label = categories.length > 0 ? `${tier} ${categories.join(', ')}` : tier
  if (
    tier === 'S3' &&
    (categories.includes('credential') || categories.includes('financial'))
  ) {
    return (
      `${SENSITIVITY_BLOCK_MARKER} this request (${label}): credential/financial ` +
      'material must not reach a cloud model endpoint. Use a local model, or remove the material.'
    )
  }
  if (tier === 'S3') {
    return (
      `${SENSITIVITY_BLOCK_MARKER} this request (${label}): regulated material ` +
      'must not reach a cloud model endpoint. Use a local model, or remove the material.'
    )
  }
  return (
    `${SENSITIVITY_BLOCK_MARKER} this request (${label}): this data class ` +
    'requires a local endpoint, and cloud redaction is not enabled for this request. ' +
    'Use a local model, or remove the sensitive material and retry.'
  )
}

export interface AssertSensitivityRouteOptions {
  /** Whether the selected endpoint is local (see `isLocalEndpoint`). */
  isLocal: boolean
  /** The router to decide with, or `null` when it could not be loaded. */
  router: SensitivityDecider | null
  /** Why the router is null, when known; carried into the fallback warning. */
  routerError?: unknown
  /** Pure assessment used only when the router is unavailable. */
  assess?: (text: string) => SensitivityAssessment
  /** Warning sink for the router-unavailable fallback. Defaults to `console.warn`. */
  warn?: (message: string) => void
}

/**
 * Run the router over `text` for the selected endpoint and enforce the
 * decision. Availability is derived from the endpoint itself: a local
 * endpoint makes `localAvailable` true and `cloudAvailable` false, a
 * cloud endpoint the reverse — so the router's own matrix yields `local`
 * only where this call can actually stay on the device, and `block` for
 * S2/S3 material aimed at a cloud endpoint.
 *
 * Returns the routing decision, or `null` when the router was unavailable
 * and the payload assessed below S3 (warn-and-proceed fallback). Throws
 * a plain `Error` — deliberately not shaped like a transient provider
 * fault, so the caller's retry/failover logic never repeats the request
 * elsewhere — when the route blocks the request.
 */
export function assertSensitivityRoute(
  text: string,
  opts: AssertSensitivityRouteOptions
): RoutingDecision | null {
  const warn = opts.warn ?? ((message: string) => console.warn(message))
  const fallback = (error: unknown): null => {
    const assessment = (opts.assess ?? assessSensitivity)(text)
    if (assessment.tier === 'S3') {
      throw new Error(sensitivityBlockedMessage(assessment.tier, assessment.categories))
    }
    warn(
      '[backend] sensitivity routing unavailable; proceeding without a routing ' +
        `decision: ${error instanceof Error ? error.message : String(error)}`
    )
    return null
  }

  if (!opts.router) {
    return fallback(opts.routerError ?? new Error('sensitivity router unavailable'))
  }

  let decision: RoutingDecision
  try {
    decision = opts.router.decide(text, {
      localAvailable: opts.isLocal,
      cloudAvailable: !opts.isLocal
    })
  } catch (error) {
    return fallback(error)
  }

  if (decision.route === 'block') {
    throw new Error(sensitivityBlockedMessage(decision.tier, decision.categories))
  }
  if (decision.route === 'local' && !opts.isLocal) {
    throw new Error(sensitivityBlockedMessage(decision.tier, decision.categories))
  }
  return decision
}
