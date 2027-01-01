/**
 * Form field resolution, fill validation, and declared submit outcomes.
 */

import type { BrowserPageModel } from '../shared/apiContracts'
import type { BrowserTier } from '../shared/domainConstants'
import { domainError } from '../shared/wireErrors'
import { buildStoredPageModel } from './page-model'
import {
  findConsequentialAction,
  type ConsequentialActionSpec,
  type FormActionSpec,
  type PageFieldSpec,
  type SyntheticPage,
} from './sites'
import { err, ok, type Result } from './types'

// ---------------------------------------------------------------------------
// Bounded per-session state
// ---------------------------------------------------------------------------

interface CartLine {
  readonly sku: string
  readonly name: string
  qty: number
  readonly unitPrice: number
}

interface DispatchRecord {
  readonly ts: string
  readonly pageId: string
  readonly kind: string
  readonly summary: string
}

interface FormStores {
  values: Map<string, Map<string, string>>
  carts: Map<string, CartLine[]>
  dispatches: Map<string, DispatchRecord[]>
}

const stores: FormStores = { values: new Map(), carts: new Map(), dispatches: new Map() }
const STORED_SESSIONS_CAP = 256
const CART_LINES_CAP = 20
const DISPATCHES_CAP = 50
const TEXTBOX_CAP = 200
const TEXTAREA_CAP = 4000

function touchMap<V>(map: Map<string, V>, sessionId: string): void {
  const entry = map.get(sessionId)
  if (entry !== undefined) {
    map.delete(sessionId)
    map.set(sessionId, entry)
  }
}

function touchSession(sessionId: string): void {
  touchMap(stores.values, sessionId)
  touchMap(stores.carts, sessionId)
  touchMap(stores.dispatches, sessionId)
  if (stores.values.size > STORED_SESSIONS_CAP) {
    const oldest = stores.values.keys().next().value
    if (oldest !== undefined) {
      stores.values.delete(oldest)
      stores.carts.delete(oldest)
      stores.dispatches.delete(oldest)
    }
  }
}

function valuesFor(sessionId: string): Map<string, string> {
  const existing = stores.values.get(sessionId)
  if (existing !== undefined) return existing
  const created = new Map<string, string>()
  stores.values.set(sessionId, created)
  touchSession(sessionId)
  return created
}

function cartFor(sessionId: string): CartLine[] {
  const existing = stores.carts.get(sessionId)
  if (existing !== undefined) return existing
  const created: CartLine[] = []
  stores.carts.set(sessionId, created)
  touchSession(sessionId)
  return created
}

function dispatchesFor(sessionId: string): DispatchRecord[] {
  const existing = stores.dispatches.get(sessionId)
  if (existing !== undefined) return existing
  const created: DispatchRecord[] = []
  stores.dispatches.set(sessionId, created)
  touchSession(sessionId)
  return created
}

/** Drop every in-memory form artifact for a session. */
export function clearFormState(sessionId: string): void {
  stores.values.delete(sessionId)
  stores.carts.delete(sessionId)
  stores.dispatches.delete(sessionId)
}

// ---------------------------------------------------------------------------
// Field and action resolution
// ---------------------------------------------------------------------------

/** Resolve a field by selector, exact name, name containment, or selector suffix. */
export function formFieldForPage(page: SyntheticPage, query: string): PageFieldSpec | null {
  const fields = page.fields ?? []
  if (fields.length === 0) return null
  const trimmed = query.trim().replace(/^["']|["']$/g, '')
  if (trimmed.length === 0) return null
  const lowered = trimmed.toLowerCase()
  const bySelector = fields.find((field) => field.selector.toLowerCase() === lowered)
  if (bySelector) return bySelector
  const byName = fields.find((field) => field.name.toLowerCase() === lowered)
  if (byName) return byName
  const byNameContains = fields.find(
    (field) => field.name.toLowerCase().includes(lowered) || lowered.includes(field.name.toLowerCase()),
  )
  if (byNameContains) return byNameContains
  return (
    fields.find(
      (field) => field.selector.toLowerCase().endsWith(lowered) || lowered.endsWith(field.selector.toLowerCase()),
    ) ?? null
  )
}

/** Find the form action registered under a selector. */
export function formActionForSelector(page: SyntheticPage, selector: string): FormActionSpec | null {
  return (page.formActions ?? []).find((action) => action.selector === selector) ?? null
}

function matchActionByLabel(actions: readonly FormActionSpec[], instruction: string): FormActionSpec | null {
  const lowered = instruction.toLowerCase()
  const sorted = [...actions].sort((a, b) => b.label.length - a.label.length)
  for (const action of sorted) {
    const label = action.label.toLowerCase()
    if (label.length >= 3 && lowered.includes(label)) return action
  }
  return null
}

/** A parsed fill or submit instruction. */
export type FormVerb =
  | { readonly kind: 'fill'; readonly fieldQuery: string; readonly value: string }
  | { readonly kind: 'submit'; readonly action: FormActionSpec }

/**
 * Parse a fill or submit instruction against a page's declared form. Returns
 * null when the instruction has no form shape so the caller can keep resolving.
 */
export function parseFormVerb(instruction: string, page: SyntheticPage): FormVerb | null {
  const trimmed = instruction.trim()
  const actions = page.formActions ?? []
  if (actions.length > 0) {
    if (/^(?:submit|send|confirm|checkout|place\s+order)\b/i.test(trimmed)) {
      const byLabel = matchActionByLabel(actions, trimmed)
      const first = byLabel ?? actions[0]
      if (first) return { kind: 'submit', action: first }
    }
    const byLabel = matchActionByLabel(actions, trimmed)
    if (byLabel) return { kind: 'submit', action: byLabel }
  }
  const withValue = /^(?:fill|set|enter)\s+(?:the\s+|a\s+)?(.+?)\s+(?:with|to|as)\s+(.+)$/i.exec(trimmed)
  if (withValue) return { kind: 'fill', fieldQuery: withValue[1], value: withValue[2] }
  const typeInto = /^type\s+(.+?)\s+into\s+(?:the\s+)?(.+)$/i.exec(trimmed)
  if (typeInto) return { kind: 'fill', fieldQuery: typeInto[2], value: typeInto[1] }
  return null
}

// ---------------------------------------------------------------------------
// Fill
// ---------------------------------------------------------------------------

/** Details of a validated field fill. */
export interface FillOutcome {
  readonly field: PageFieldSpec
  readonly value: string
  readonly message: string
}

function truncateValue(value: string): string {
  return value.length <= 60 ? value : `${value.slice(0, 57)}...`
}

/** Validate and store one field value against a page definition. */
export function fillFieldOnPage(
  sessionId: string,
  page: SyntheticPage,
  fieldQuery: string,
  rawValue: string,
): Result<FillOutcome> {
  const field = formFieldForPage(page, fieldQuery)
  if (!field) {
    return err(
      domainError('INVALID_INPUT', `No form field matching "${truncateValue(fieldQuery)}" on "${page.title}".`, {
        details: { field: fieldQuery.slice(0, 80), page: page.id },
      }),
    )
  }
  const value = rawValue.trim()
  if (value.length === 0) {
    return err(domainError('INVALID_INPUT', `Value for "${field.name}" must not be empty.`, { details: { field: field.name } }))
  }
  if (field.type === 'select') {
    const options = field.options ?? []
    const match = options.find((option) => option.toLowerCase() === value.toLowerCase())
    if (!match) {
      return err(
        domainError(
          'INVALID_INPUT',
          `"${truncateValue(value)}" is not a valid option for "${field.name}". Valid options: ${options.join(', ')}.`,
          { details: { field: field.name, value: value.slice(0, 80), options: options.join('|') } },
        ),
      )
    }
    valuesFor(sessionId).set(field.selector, match)
    return ok({ field, value: match, message: `selected "${match}" for select "${field.name}" (${field.selector})` })
  }
  const cap = field.type === 'textarea' ? TEXTAREA_CAP : TEXTBOX_CAP
  if (value.length > cap) {
    return err(
      domainError('INVALID_INPUT', `Value for "${field.name}" exceeds the ${cap}-character cap (${value.length} chars).`, {
        details: { field: field.name, length: value.length },
      }),
    )
  }
  valuesFor(sessionId).set(field.selector, value)
  return ok({
    field,
    value,
    message: `filled ${field.type} "${field.name}" with "${truncateValue(value)}" (${field.selector})`,
  })
}

/** Fill a field when the session is not in human-takeover state. */
export function fillField(
  sessionId: string,
  page: SyntheticPage,
  selector: string,
  value: string,
  takeOverActive = false,
): Result<FillOutcome> {
  if (takeOverActive) {
    return err(domainError('TAKEOVER_LOCKED', 'Human takeover is active; form fields cannot be filled.', { details: { sessionId } }))
  }
  return fillFieldOnPage(sessionId, page, selector, value)
}

// ---------------------------------------------------------------------------
// Submit
// ---------------------------------------------------------------------------

/** A cart line with its computed total. */
export interface CartLineView {
  readonly sku: string
  readonly name: string
  readonly qty: number
  readonly unitPrice: number
  readonly lineTotal: number
}

/** A recorded dispatch outcome. */
export interface DispatchRecordView {
  readonly ts: string
  readonly pageId: string
  readonly kind: string
  readonly summary: string
}

/** Outcome of a declared form submit. */
export interface FormSubmitOutcome {
  readonly status: 'submitted' | 'human_takeover' | 'incomplete'
  readonly selector: string
  readonly label: string
  readonly message: string
  readonly missing: readonly string[]
  readonly navigateTo: string | null
  readonly pageModel: BrowserPageModel | null
  readonly tier: BrowserTier
  readonly cartLine: CartLineView | null
  readonly dispatch: DispatchRecordView | null
}

/** Minimal session data needed by the form engine. */
export interface FormSession {
  readonly id: string
  readonly takeOverActive?: boolean
}

/** Resolution hooks for navigation outcomes and tier selection. */
export interface FormResolution {
  /** Resolve an absolute URL to a page model; null when the URL is unknown. */
  resolvePage?(url: string): SyntheticPage | null
  /** Select the tier for a resolved page. */
  tierFor?(page: SyntheticPage): BrowserTier
  /** Consequential-action rules consulted for submit controls. */
  consequentialActions?: readonly ConsequentialActionSpec[]
}

function formatUsd(amount: number): string {
  return `$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function cartSubtotal(lines: readonly CartLine[]): number {
  return lines.reduce((sum, line) => sum + line.qty * line.unitPrice, 0)
}

/** Substitute `{token}` placeholders with encoded values from the filled form. */
function interpolateTarget(target: string, page: SyntheticPage, values: ReadonlyMap<string, string>): string {
  return target.replace(/\{([^}]+)\}/g, (_whole, token: string) => {
    const direct = values.get(token)
    if (direct !== undefined) return encodeURIComponent(direct)
    const field = (page.fields ?? []).find((entry) => entry.name.toLowerCase() === token.toLowerCase())
    const viaField = field ? values.get(field.selector) : undefined
    return viaField !== undefined ? encodeURIComponent(viaField) : ''
  })
}

/** Build a deterministic confirmation from the filled values. */
function buildConfirmation(page: SyntheticPage, action: FormActionSpec, values: ReadonlyMap<string, string>): string {
  const filled = (page.fields ?? [])
    .map((field) => {
      const value = values.get(field.selector)
      return value !== undefined ? `${field.name}="${truncateValue(value)}"` : null
    })
    .filter((entry): entry is string => entry !== null)
  return `${action.label} confirmed — ${filled.length > 0 ? filled.join(', ') : 'no field values were set'}.`
}

function pickAction(page: SyntheticPage, selector: string | null): FormActionSpec | null {
  const actions = page.formActions ?? []
  if (actions.length === 0) return null
  if (selector === null || selector.trim().length === 0) return actions[0] ?? null
  const trimmed = selector.trim()
  const bySelector = actions.find((action) => action.selector === trimmed)
  if (bySelector) return bySelector
  return actions.find((action) => action.label.toLowerCase() === trimmed.toLowerCase()) ?? null
}

function outcomePage(
  absolute: string,
  resolution: FormResolution,
): { pageModel: BrowserPageModel | null; tier: BrowserTier } {
  const page = resolution.resolvePage?.(absolute) ?? null
  if (!page) return { pageModel: null, tier: 'tier2_semantic' }
  const tier = resolution.tierFor?.(page) ?? (page.ssoInterstitial ? 'human_takeover' : 'tier2_semantic')
  return { pageModel: buildStoredPageModel(page, tier).model, tier }
}

/** Execute a declared submit against a page definition and session state. */
export async function submitFormOnPage(
  session: FormSession,
  page: SyntheticPage,
  selector: string | null,
  resolution: FormResolution = {},
): Promise<Result<FormSubmitOutcome>> {
  if (session.takeOverActive === true) {
    return err(
      domainError('TAKEOVER_LOCKED', 'Human takeover is active; forms cannot be submitted in this session.', {
        details: { sessionId: session.id },
      }),
    )
  }
  const action = pickAction(page, selector)
  if (!action) {
    return err(
      domainError('INVALID_INPUT', `"${page.title}" declares no submit action${selector ? ` matching "${selector}"` : ''}.`, {
        details: { page: page.id, selector: (selector ?? '').slice(0, 80) },
      }),
    )
  }
  const values = valuesFor(session.id)

  const missing: string[] = []
  for (const field of page.fields ?? []) {
    if (field.required === false) continue
    const filled = values.get(field.selector) ?? field.value ?? ''
    if (filled.trim().length === 0) missing.push(field.name)
  }
  if (missing.length > 0) {
    return ok({
      status: 'incomplete',
      selector: action.selector,
      label: action.label,
      message: `form incomplete — fill ${missing.join(', ')} before ${action.label.toLowerCase()}`,
      missing,
      navigateTo: null,
      pageModel: null,
      tier: 'tier2_semantic',
      cartLine: null,
      dispatch: null,
    })
  }

  const consequential = action.consequential === true
    ? { reason: 'the form action is registered as consequential' }
    : findConsequentialAction(resolution.consequentialActions ?? [], page.id, action.selector)
  if (consequential !== null) {
    return ok({
      status: 'human_takeover',
      selector: action.selector,
      label: action.label,
      message: `${action.label} is a consequential action — ${consequential.reason} Execution stopped and control was handed to a human.`,
      missing: [],
      navigateTo: null,
      pageModel: null,
      tier: 'human_takeover',
      cartLine: null,
      dispatch: null,
    })
  }

  const clearValues = (): void => {
    for (const field of page.fields ?? []) values.delete(field.selector)
  }

  switch (action.outcome.kind) {
    case 'navigate': {
      const target = interpolateTarget(action.outcome.target, page, values)
      let absolute: URL
      try {
        absolute = new URL(target, page.url)
      } catch {
        return err(
          domainError('INVALID_INPUT', `The form's navigate target "${target}" is not a valid URL.`, {
            details: { page: page.id, target: target.slice(0, 120) },
          }),
        )
      }
      const resolved = outcomePage(absolute.toString(), resolution)
      clearValues()
      return ok({
        status: 'submitted',
        selector: action.selector,
        label: action.label,
        message: `${action.label} submitted — navigated to ${absolute.toString()}`,
        missing: [],
        navigateTo: absolute.toString(),
        pageModel: resolved.pageModel,
        tier: resolved.tier,
        cartLine: null,
        dispatch: null,
      })
    }
    case 'cart': {
      const cartOutcome = action.outcome
      const rawQty = values.get(cartOutcome.qtyField ?? '#qty') ?? '1'
      const parsedQty = Number.parseInt(rawQty, 10)
      const qty = Number.isFinite(parsedQty) ? Math.min(99, Math.max(1, parsedQty)) : 1
      const cart = cartFor(session.id)
      const existing = cart.find((line) => line.sku === cartOutcome.sku)
      if (existing) {
        existing.qty = Math.min(99, existing.qty + qty)
      } else if (cart.length < CART_LINES_CAP) {
        cart.push({ sku: cartOutcome.sku, name: cartOutcome.productName, qty, unitPrice: cartOutcome.unitPrice })
      }
      const line = cart.find((entry) => entry.sku === cartOutcome.sku)
      const subtotal = cartSubtotal(cart)
      clearValues()
      return ok({
        status: 'submitted',
        selector: action.selector,
        label: action.label,
        message: line
          ? `Added ${qty} x ${cartOutcome.productName} (${cartOutcome.sku}) at ${formatUsd(cartOutcome.unitPrice)} — ${cart.length} line${cart.length === 1 ? '' : 's'}, ${formatUsd(subtotal)} subtotal`
          : `${action.label} accepted`,
        missing: [],
        navigateTo: null,
        pageModel: null,
        tier: 'tier2_semantic',
        cartLine: line
          ? { sku: line.sku, name: line.name, qty: line.qty, unitPrice: line.unitPrice, lineTotal: line.qty * line.unitPrice }
          : null,
        dispatch: null,
      })
    }
    case 'dispatch': {
      const dispatchOutcome = action.outcome
      const dispatches = dispatchesFor(session.id)
      const priorCount = dispatches.filter((entry) => entry.kind === dispatchOutcome.recordKind).length
      let summary = `${action.label} completed on ${page.id}`
      if (dispatchOutcome.recordKind === 'ticket_created') {
        const subject = values.get('#subject') ?? 'Support request'
        const priority = values.get('#priority') ?? 'normal'
        summary = `Ticket TCK-${1009 + priorCount} created — "${truncateValue(subject)}" routed to the ${priority} queue`
      } else if (dispatchOutcome.recordKind === 'email_sent') {
        summary = `Email dispatched to ${values.get('#to') ?? 'unspecified recipient'}`
      }
      const record: DispatchRecord = { ts: new Date().toISOString(), pageId: page.id, kind: dispatchOutcome.recordKind, summary }
      if (dispatches.length >= DISPATCHES_CAP) dispatches.shift()
      dispatches.push(record)

      let pageModel: BrowserPageModel | null = null
      let navigateTo: string | null = null
      let tier: BrowserTier = 'tier2_semantic'
      if (dispatchOutcome.target) {
        const absolute = new URL(dispatchOutcome.target, page.url).toString()
        const resolved = outcomePage(absolute, resolution)
        pageModel = resolved.pageModel
        navigateTo = absolute
        tier = resolved.tier
      }
      clearValues()
      return ok({
        status: 'submitted',
        selector: action.selector,
        label: action.label,
        message: navigateTo !== null ? `${summary}; navigated to ${navigateTo}` : summary,
        missing: [],
        navigateTo,
        pageModel,
        tier,
        cartLine: null,
        dispatch: { ts: record.ts, pageId: record.pageId, kind: record.kind, summary: record.summary },
      })
    }
    case 'confirm':
    default:
      return ok({
        status: 'submitted',
        selector: action.selector,
        label: action.label,
        message: buildConfirmation(page, action, values),
        missing: [],
        navigateTo: null,
        pageModel: null,
        tier: 'tier2_semantic',
        cartLine: null,
        dispatch: null,
      })
  }
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

/** A form field as shown in a state snapshot. */
export interface FormFieldView {
  readonly name: string
  readonly type: 'textbox' | 'select' | 'textarea'
  readonly selector: string
  readonly options: readonly string[]
  readonly required: boolean
  readonly defaultValue: string
  readonly filledValue: string | null
}

/** A submit action as shown in a state snapshot. */
export interface FormActionView {
  readonly selector: string
  readonly label: string
  readonly outcomeKind: 'navigate' | 'cart' | 'dispatch' | 'confirm'
  readonly consequential: boolean
}

/** Snapshot of a session's form, cart, and dispatch state. */
export interface FormStateView {
  readonly sessionId: string
  readonly pageId: string
  readonly url: string
  readonly title: string
  readonly hasForm: boolean
  readonly fields: readonly FormFieldView[]
  readonly actions: readonly FormActionView[]
  readonly filledCount: number
  readonly missingRequired: readonly string[]
  readonly cart: { readonly lines: readonly CartLineView[]; readonly subtotalUsd: number; readonly itemCount: number }
  readonly dispatches: readonly DispatchRecordView[]
}

function actionViews(page: SyntheticPage, resolution: FormResolution = {}): FormActionView[] {
  return (page.formActions ?? []).map((action) => ({
    selector: action.selector,
    label: action.label,
    outcomeKind: action.outcome.kind,
    consequential:
      action.consequential === true ||
      findConsequentialAction(resolution.consequentialActions ?? [], page.id, action.selector) !== null,
  }))
}

/** Build a form-state snapshot for a page without touching storage. */
export function getFormState(
  sessionId: string,
  page: SyntheticPage,
  url: string = page.url,
  resolution: FormResolution = {},
): Result<FormStateView> {
  try {
    const values = stores.values.get(sessionId)
    const fields: FormFieldView[] = (page.fields ?? []).map((field) => ({
      name: field.name,
      type: field.type,
      selector: field.selector,
      options: field.options ?? [],
      required: field.required !== false,
      defaultValue: field.value ?? '',
      filledValue: values?.get(field.selector) ?? null,
    }))
    const cart = cartFor(sessionId)
    const lines = cart.map((line) => ({
      sku: line.sku,
      name: line.name,
      qty: line.qty,
      unitPrice: line.unitPrice,
      lineTotal: line.qty * line.unitPrice,
    }))
    const missingRequired = (page.fields ?? [])
      .filter((field) => field.required !== false)
      .filter((field) => {
        const filled = values?.get(field.selector) ?? field.value ?? ''
        return filled.trim().length === 0
      })
      .map((field) => field.name)
    return ok({
      sessionId,
      pageId: page.id,
      url,
      title: page.title,
      hasForm: (page.fields?.length ?? 0) > 0 || (page.formActions?.length ?? 0) > 0,
      fields,
      actions: actionViews(page, resolution),
      filledCount: fields.filter((field) => field.filledValue !== null).length,
      missingRequired,
      cart: { lines, subtotalUsd: cartSubtotal(cart), itemCount: lines.reduce((sum, line) => sum + line.qty, 0) },
      dispatches: dispatchesFor(sessionId).map((record) => ({ ...record })),
    })
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown)
    return err(domainError('INTERNAL', `Form state snapshot failed: ${message}`, { retryable: true }))
  }
}

/** A pure description of the form declared by a page. */
export interface FormDescriptor {
  readonly pageId: string
  readonly url: string
  readonly title: string
  readonly fields: readonly FormFieldView[]
  readonly actions: readonly FormActionView[]
}

/** Describe the form declared by a page, or null when the page declares none. */
export function describeForm(page: SyntheticPage, resolution: FormResolution = {}): FormDescriptor | null {
  const fields: FormFieldView[] = (page.fields ?? []).map((field) => ({
    name: field.name,
    type: field.type,
    selector: field.selector,
    options: field.options ?? [],
    required: field.required !== false,
    defaultValue: field.value ?? '',
    filledValue: null,
  }))
  const actions = actionViews(page, resolution)
  if (fields.length === 0 && actions.length === 0) return null
  return { pageId: page.id, url: page.url, title: page.title, fields, actions }
}
