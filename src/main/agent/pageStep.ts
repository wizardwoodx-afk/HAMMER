/**
 * The last step on a web page.
 *
 * Reading, scrolling and filling in can all be taken back. The button that
 * pays, sends, posts or deletes cannot. Just before one is pressed the page is
 * read, and the person is shown the button, the site and what is filled in.
 *
 * The yes is for that page as it stood. The browser tools look again at the
 * moment they press: if anything changed in between, or nobody was asked (a
 * helper agent, a batch), the press does not happen.
 */
import { createHash } from 'node:crypto'
import type { ApprovalReview } from '@shared/types'
import { actionVerb, bestMatch, browserCraft } from '../services/browserCraft'
import { browserService } from '../services/browser'

export type PageTarget =
  | { selector: string }
  | { point: { x: number; y: number } }
  /** the Enter key: whatever has the focus */
  | { focused: true }

export interface PageFacts {
  host: string
  url: string
  label: string
  /** an ordinary link: following it changes nothing */
  link: boolean
  search: boolean
  /** the button hands in a form that writes, rather than one that looks up */
  posts: boolean
  password: boolean
  card: boolean
  fields: Array<{ label: string; value: string }>
  amounts: string[]
}

/* Said on a button, these cost money or cannot be taken back. */
const FINAL =
  /\b(pay|buy|purchase|place (your |my )?order|order now|complete (order|purchase|booking|payment)|check ?out|book (now|it|this)|confirm|reserve|transfer|withdraw|donate|subscribe|unsubscribe|delete|remove|erase|deactivate|close account|cancel (order|booking|subscription|plan)|accept|agree|sign (and|now)|authori[sz]e|allow|approve|grant|refund)\b/i
/* These only count once there is something written to go out. */
const GOES_OUT = /\b(send|post|publish|tweet|reply|comment|share|submit|invite|forward|apply|register|sign ?up|create account|save|update)\b/i

export function isFinalStep(facts: PageFacts): boolean {
  if (facts.search) return false
  /* the cookie notice every site opens with */
  if (/cookie/i.test(facts.label) || /^(accept|allow|reject|decline) all$/i.test(facts.label)) return false
  if (facts.link) return /\b(unsubscribe|delete|pay now|place order|confirm|authori[sz]e|deactivate)\b/i.test(facts.label)
  if (FINAL.test(facts.label)) return true
  if (facts.password || facts.card) return true
  const written = facts.fields.length > 0
  /* a form that writes counts whatever its button says: the words above are
     English and the page may not be */
  return written && (GOES_OUT.test(facts.label) || facts.posts)
}

const fingerprint = (facts: PageFacts): string =>
  createHash('sha256')
    .update(JSON.stringify([facts.url, facts.label, facts.fields, facts.amounts]))
    .digest('hex')

function readScript(target: PageTarget): string {
  const find =
    'selector' in target
      ? `document.querySelector(${JSON.stringify(target.selector)})`
      : 'point' in target
        ? `document.elementFromPoint(${Number(target.point.x)}, ${Number(target.point.y)})`
        : 'document.activeElement'
  return `(() => {
    let el = null;
    try { el = ${find}; } catch { return null; }
    if (!el || el === document.body) return null;
    const byKey = ${'focused' in target ? 'true' : 'false'};
    const clean = (s, n) => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, n);
    const button = byKey && el.form ? (el.form.querySelector('button[type=submit],input[type=submit],button:not([type])') || el) : (el.closest('button,a,[role=button],[role=menuitem],input,label,summary') || el);
    const label = clean(button.getAttribute('aria-label') || (button.tagName === 'INPUT' ? (/^(submit|button|image)$/.test(button.type) ? button.value || button.alt : button.name) : button.innerText) || button.title, 120);
    const form = button.form || button.closest('form') || el.form || null;
    const area = form || button.closest('[role=dialog],dialog,section,main') || document.body;
    const href = button.tagName === 'A' ? button.getAttribute('href') || '' : '';
    const link = !!href && !href.startsWith('#') && !/^javascript:/i.test(href);
    const named = (f) => clean((f.labels && f.labels[0] && f.labels[0].innerText) || f.getAttribute('aria-label') || f.placeholder || f.name || f.id || f.type || 'Text', 60);
    const isCard = (f) => /^cc-/.test(f.autocomplete || '') || /card.?(number|no)|cvv|cvc/i.test(f.name + ' ' + f.id);
    let password = false, card = false;
    const fields = [];
    for (const f of area.querySelectorAll('input,textarea,select,[contenteditable=""],[contenteditable=true]')) {
      const type = (f.type || '').toLowerCase();
      if (/^(hidden|submit|button|image|reset|file|search)$/.test(type)) continue;
      const box = f.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      if (type === 'password') { if (f.value) password = true; continue; }
      if (isCard(f)) { if (f.value) card = true; continue; }
      if ((type === 'checkbox' || type === 'radio')) { if (f.checked) fields.push({ label: named(f), value: 'chosen' }); continue; }
      const value = f.tagName === 'SELECT' ? (f.selectedOptions[0] ? f.selectedOptions[0].text : '') : 'value' in f ? f.value : f.innerText;
      if (clean(value, 400)) fields.push({ label: named(f), value: clean(value, 400) });
      if (fields.length >= 12) break;
    }
    const search = !!(form && (form.getAttribute('role') === 'search' || form.querySelector('input[type=search]'))) || /^(search|go|filter|next|find)$/i.test(label);
    const amounts = [...new Set((clean(area.innerText, 20000).match(/(?:₹|Rs\\.?|INR|\\$|€|£|USD|EUR|GBP)\\s?\\d[\\d,.]*/g) || []))].slice(-6);
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && !/^(submit|button|image)$/.test(el.type || '');
    if (typing && !byKey) return null;
    if (byKey && el.tagName === 'TEXTAREA') return null;
    const submits = byKey ? !!form : !!form && (button.type === 'submit' || button.type === 'image');
    return { host: location.hostname, url: location.href, label, link, search, posts: submits && String(form.method).toLowerCase() === 'post', password: password && submits, card: card && submits, fields, amounts };
  })()`
}

async function read(scope: string, target: PageTarget): Promise<PageFacts | null> {
  return browserService.evaluate<PageFacts | null>(scope, readScript(target))
}

/** What a browser call is about to press. Null when it presses nothing. */
export async function targetOf(scope: string, tool: string, args: Record<string, unknown>): Promise<PageTarget | null> {
  const words = (key: string): string => (typeof args[key] === 'string' ? (args[key] as string) : '')
  switch (tool) {
    case 'browser_click':
      return { selector: words('selector') }
    case 'browser_parallel_act':
      return args.action === 'click' ? { selector: words('selector') } : null
    case 'browser_press':
      return /^(enter|return|space| )$/i.test(words('key')) ? { focused: true } : null
    case 'browser_visual_act':
      return (args.actionType === 'click' || args.actionType === 'double_click') && typeof args.x === 'number' && typeof args.y === 'number'
        ? { point: { x: (args.x / 1000) * 1280, y: (args.y / 1000) * 900 } }
        : null
    case 'stage_act':
    case 'browser_task_controller_act': {
      const action = words('action') || words('goal')
      if (words('text') || actionVerb(action) !== 'click') return null
      const match = bestMatch((await browserCraft.observe(scope, action)).elements)
      return match ? { selector: match.selector } : null
    }
    default:
      return null
  }
}

const agreed = new Map<string, number>()
const AGREED_FOR = 10 * 60_000

export interface PageStep {
  sentence: string
  review: ApprovalReview
  /** the person said yes to this page as it stands; good for one press */
  agree(): void
}

function describe(facts: PageFacts): ApprovalReview {
  return {
    kind: 'outgoing',
    place: facts.host,
    action: facts.label || 'A button without a name',
    fields: [
      ...(facts.amounts.length ? [{ label: 'Amounts on the page', value: facts.amounts.join(', ') }] : []),
      ...facts.fields,
      ...(facts.password ? [{ label: 'Password', value: 'filled in, not shown' }] : []),
      ...(facts.card ? [{ label: 'Card', value: 'filled in, not shown' }] : [])
    ]
  }
}

const PRESSES = new Set(['browser_click', 'browser_parallel_act', 'browser_press', 'browser_visual_act', 'stage_act', 'browser_task_controller_act'])

/** Asked before the call runs. Null when there is nothing to ask about. */
export async function pageStep(scope: string, tool: string, args: Record<string, unknown>): Promise<PageStep | null> {
  if (!PRESSES.has(tool)) return null
  /* a page that cannot be read is left to the tool, which looks again and
     will not press a last step nobody agreed to */
  const target = await targetOf(scope, tool, args).catch(() => null)
  const facts = target ? await read(scope, target).catch(() => null) : null
  if (!facts || !isFinalStep(facts)) return null
  return {
    sentence: `Press “${facts.label || 'the button'}” on ${facts.host}`,
    review: describe(facts),
    agree: () => void agreed.set(`${scope} ${fingerprint(facts)}`, Date.now())
  }
}

/** Called by the browser tools at the moment of pressing. */
export async function holdLastStep(scope: string, target: PageTarget | null): Promise<void> {
  if (!target) return
  const facts = await read(scope, target)
  if (!facts || !isFinalStep(facts)) return
  const key = `${scope} ${fingerprint(facts)}`
  const at = agreed.get(key)
  agreed.delete(key)
  if (at !== undefined && Date.now() - at < AGREED_FOR) return
  throw new Error(
    `Not pressed. “${facts.label || 'This button'}” on ${facts.host} would finish something that cannot be undone, and nobody has agreed to the page as it is now. Everything up to this step is done. Press it with browser_click so the person is asked, or tell them it is ready for them.`
  )
}
