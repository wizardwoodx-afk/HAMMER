/**
 * Which channel a piece of browser work belongs in. The decision is made here,
 * once, from the address and the task's own words — not inside each tool, so a
 * new tool cannot invent a third answer.
 *
 * Default is the search channel: the owner's rule is that web searching,
 * including the stealth passes, runs in the anonymous browser. A task only
 * crosses into the credentials browser when it reaches for something that is
 * actually theirs — an account host, a login flow, or first-person wording that
 * only makes sense signed in.
 */

import type { BrowserChannel } from '@shared/browserChannels'

export interface ChannelDecision {
  channel: BrowserChannel
  /** Shown verbatim in the pane's badge tooltip and in the record file. */
  reason: string
}

/** Hosts whose whole purpose is the person's own account. A bare subdomain
 *  match is enough because these are not places anyone researches anonymously. */
export const ACCOUNT_HOSTS: readonly string[] = [
  'accounts.google.com',
  'myaccount.google.com',
  'mail.google.com',
  'calendar.google.com',
  'drive.google.com',
  'outlook.live.com',
  'outlook.office.com',
  'login.live.com',
  'login.microsoftonline.com',
  'github.com',
  'gitlab.com',
  'bitbucket.org',
  'x.com',
  'twitter.com',
  'linkedin.com',
  'facebook.com',
  'instagram.com',
  'reddit.com',
  'notion.so',
  'slack.com',
  'discord.com',
  'stripe.com',
  'dashboard.stripe.com',
  'paypal.com',
  'shopify.com',
  'admin.shopify.com',
  'quickbooks.intuit.com',
  'aws.amazon.com',
  'console.aws.amazon.com',
  'console.cloud.google.com',
  'azure.portal.com',
  'portal.azure.com',
  'vercel.com',
  'netlify.com',
  'npmjs.com',
  'pypi.org',
  'bankofamerica.com',
  'chase.com',
  'wellsfargo.com',
  'coinbase.com',
  'binance.com'
]

/** Path fragments that mean "this page wants a session". */
const AUTH_PATH =
  /(^|\/)(login|log-in|signin|sign-in|sign_in|oauth|authorize|session|account|billing|subscriptions|profile|settings\/security|password|vault|wallet|checkout|orders)(\/|$|\.)/i

/** A secret being *named* is not the same as a secret being *used*. "Compare
 *  password managers" is research; "reset my password" is not. */
const SECRET_WORD = /\b(password|passkey|two[- ]?factor|2fa|otp|session cookie|auth token|api key|vault entry)\b/i
const SECRET_VERB = /\b(reset|change|rotate|retrieve|reveal|fill in|copy|store|log ?in|sign ?in|use)\b/i

/** First-person account work. Deliberately narrow: "compare password managers"
 *  is a search, "log into my password manager" is not. */
const CREDENTIAL_INTENT: readonly { pattern: RegExp; label: string }[] = [
  { pattern: /\b(log ?in|sign ?in|authenticate)\b/i, label: 'signs in' },
  { pattern: /\b(my|our)\b[^.]{0,40}\b(inbox|mail|email|drive|calendar|account|profile|dashboard|storefront|store|billing|invoices?|orders?|checkout|cart)\b/i, label: 'names something of the person\u0027s own' },
  { pattern: /\b(post|reply|send|message|comment|upload|publish|share|dm|tweet)\b[^.]{0,40}\b(my|to me|from my)\b/i, label: 'acts as the person' },
  { pattern: /\b(place an order|buy .*for me|checkout|pay (with|from)|transfer|withdraw|refund)\b/i, label: 'moves money or completes a purchase' },
  { pattern: /\b(oauth|access token|refresh token|impersonat|act as me|my logged[- ]?in)\b/i, label: 'relies on a live session' },
  { pattern: /\b(crm|helpdesk|ticketing|payroll|hris|hr system|admin panel)\b/i, label: 'reaches a private workspace' }
]

/** Explicit research wording, used only to break a tie. */
const SEARCH_INTENT: readonly RegExp[] = [
  /\b(search|look up|google|bing|duckduckgo|find out|research|what (is|are|was|were)|news (about|on)|compare|versus|docs(mentation)? for|list of|top \d+|pricing of|review of)\b/i,
  /\b(stealth|anonymous|anti[- ]?detect|uncensored|without logging in)\b/i
]

function hostOf(value: string): string {
  try {
    return new URL(value).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return ''
  }
}

function pathOf(value: string): string {
  try {
    return new URL(value).pathname
  } catch {
    return ''
  }
}

export function isAccountHost(url: string): boolean {
  const host = hostOf(url)
  if (!host) return false
  return ACCOUNT_HOSTS.some((account) => host === account || host.endsWith(`.${account}`))
}

/**
 * Scores the address first — a host that exists to hold an account is the
 * strongest evidence there is — then the task's own words, then research
 * wording. Anything unresolved lands on the search channel, which is the
 * owner's stated default.
 */
export function classifyBrowserTask(input: { url?: string; taskText?: string }): ChannelDecision {
  const url = (input.url ?? '').trim()
  const text = (input.taskText ?? '').trim()
  const host = hostOf(url)

  if (host && isAccountHost(url)) {
    return {
      channel: 'credentials',
      reason: `${host} is an account host: the work happens inside a sign-in, so it runs with your own logins.`
    }
  }

  if (host && AUTH_PATH.test(pathOf(url))) {
    return {
      channel: 'credentials',
      reason: `${url} is a sign-in or account page, so it belongs on the credentials channel.`
    }
  }

  if (text) {
    if (SECRET_WORD.test(text) && SECRET_VERB.test(text)) {
      return {
        channel: 'credentials',
        reason: 'The task puts a secret to use, so it runs where your logins are, not in the anonymous search browser.'
      }
    }
    for (const signal of CREDENTIAL_INTENT) {
      if (signal.pattern.test(text)) {
        return {
          channel: 'credentials',
          reason: `The task ${signal.label}, so it runs where your logins are, not in the anonymous search browser.`
        }
      }
    }
    for (const pattern of SEARCH_INTENT) {
      if (pattern.test(text)) {
        return { channel: 'search', reason: 'The task asks for open web research, so it runs in the search browser.' }
      }
    }
  }

  if (host) {
    return {
      channel: 'search',
      reason: `${host} is public reading with no account signal, so the search browser carries it by default.`
    }
  }

  return { channel: 'search', reason: 'Default channel: web searching runs in the anonymous search browser.' }
}

/** A web search is never account work, whatever the query mentions. */
export function classifyWebSearch(query: string): ChannelDecision {
  return {
    channel: 'search',
    reason: `Search request routed to the anonymous search browser: "${query.slice(0, 120)}"`
  }
}
