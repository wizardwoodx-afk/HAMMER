import { z } from 'zod'
import { defineTool, toolResultError } from './types'
import { vaultService } from '../../services/vault/vaultService'
import { browserService } from '../../services/browser'
import { holdLastStep } from '../pageStep'
import { relative } from 'node:path'
import type { ToolContext } from './types'
import type { BrowserState } from '@shared/types'

function scope(ctx: ToolContext): string {
  return ctx.browserScope ?? ctx.task.id
}

async function snapshot(ctx: ToolContext): Promise<BrowserState> {
  const captured = await browserService.screenshot(scope(ctx), ctx.workspace)
  const artifact = await ctx.addArtifact(captured.screenshotPath)
  const { screenshotPath, ...browserState } = captured
  const state: BrowserState = {
    ...browserState,
    scope: scope(ctx),
    screenshotRelPath: artifact?.relPath ?? relative(ctx.workspace, screenshotPath)
  }
  ctx.setBrowser(state)
  return state
}

type AutofillResult = 'filled' | 'no-fields' | 'unavailable'

/**
 * Resolve the live webContents lazily. A static named `webContents` import
 * breaks environments that mock a partial `electron` module (unit tests), and
 * it is only needed on the autofill path. Read it through `require` at call
 * time and fail closed when it is unavailable.
 */
function allWebContents(): Electron.WebContents[] {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as {
      webContents?: { getAllWebContents?: () => Electron.WebContents[] }
    }
    return electron?.webContents?.getAllWebContents?.() ?? []
  } catch {
    return []
  }
}

/**
 * F-02: fill login fields WITHOUT ever placing the secret in a JavaScript
 * source string that is evaluated in the page. The username/password travel as
 * a structured CDP argument (`Runtime.callFunctionOn.arguments`) into an
 * isolated world, so the page's own scripts cannot read them out of the
 * compiled script text or the function's lexical scope. The function shares the
 * DOM with the page, which is all a password field needs.
 *
 * Fails closed: if the browser does not expose a debugger/webContents (e.g. in
 * unit tests or a restricted build) nothing is filled and the caller reports it.
 */
async function injectCredentialsSecurely(
  url: string,
  username: string,
  password: string
): Promise<AutofillResult> {
  const contents = allWebContents()
  if (contents.length === 0) return 'unavailable'

  let targetHost = ''
  let targetProtocol = ''
  try {
    const parsed = new URL(url)
    targetHost = parsed.hostname.toLowerCase()
    targetProtocol = parsed.protocol
  } catch {
    return 'unavailable'
  }
  const target = contents.find((wc) => {
    if (wc.isDestroyed()) return false
    try {
      const wcUrl = new URL(wc.getURL())
      /* Host AND scheme must match what the credential was looked up for:
       * an https credential is never typed into a cleartext http page that
       * merely shares the hostname. */
      return wcUrl.hostname.toLowerCase() === targetHost && wcUrl.protocol === targetProtocol
    } catch {
      return false
    }
  })
  if (!target) return 'unavailable'

  const debuggerApi = target.debugger as
    | {
        isAttached(): boolean
        attach(ext: string): void
        detach(): void
        sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>
      }
    | undefined
  if (!debuggerApi) return 'unavailable'

  let attachedByUs = false
  try {
    if (!debuggerApi.isAttached()) {
      debuggerApi.attach('si-credential-autofill')
      attachedByUs = true
    }
    await debuggerApi.sendCommand('Page.enable')
    const { frameTree } = (await debuggerApi.sendCommand('Page.getFrameTree')) as {
      frameTree?: { frame?: { id?: string } }
    }
    const frameId: string | undefined = frameTree?.frame?.id
    if (!frameId) return 'unavailable'
    const { executionContextId } = (await debuggerApi.sendCommand('Page.createIsolatedWorld', {
      frameId,
      worldName: 'si-credential-autofill',
      grantUniversalAccess: false
    })) as { executionContextId?: unknown }
    if (typeof executionContextId !== 'number') return 'unavailable'

    // The function body contains NO secret — the credentials arrive as a value.
    const functionDeclaration = `function (creds) {
      const userField = document.querySelector('input[type="email"], input[type="text"], input[name*="user"], input[name*="login"], input[id*="user"]');
      const passField = document.querySelector('input[type="password"]');
      const set = (el, value) => {
        if (!el) return false;
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
        if (descriptor && descriptor.set) descriptor.set.call(el, value);
        else el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      };
      let filled = false;
      if (set(userField, creds.username)) filled = true;
      if (set(passField, creds.password)) filled = true;
      return filled;
    }`

    const result = (await debuggerApi.sendCommand('Runtime.callFunctionOn', {
      executionContextId,
      functionDeclaration,
      arguments: [{ value: { username, password } }],
      returnByValue: true,
      awaitPromise: true
    })) as { result?: { value?: unknown } }
    return result?.result?.value === true ? 'filled' : 'no-fields'
  } catch {
    return 'unavailable'
  } finally {
    if (attachedByUs) {
      try {
        if (debuggerApi.isAttached()) debuggerApi.detach()
      } catch {
        /* best effort */
      }
    }
  }
}

/**
 * Lists user-saved logins from the secure local Vault.
 * Strictly returns { id, website, username, notes } without exposing passwords.
 */
export const vaultListLoginsTool = defineTool({
  name: 'vault_list_logins',
  title: 'List vault credentials',
  description:
    'List saved website logins in the local encrypted credentials vault. Returns website domains and usernames. Strictly hides passwords to protect user security.',
  schema: z.object({
    domainQuery: z.string().optional().describe('Optional domain filter, e.g. github.com or linear.app')
  }),
  sideEffect: 'none',
  risk: 'low',
  /* Enumerating saved accounts is a privacy-sensitive read: every
   * username/site goes to the model. It now requires a person's approval
   * (was 'never'), and notes are never included — free-text notes often
   * carry recovery answers and hints. */
  approval: 'always',
  execute: async (args) => {
    try {
      const logins = await vaultService.listLogins()
      const filtered = args.domainQuery
        ? logins.filter((l) => l.website.toLowerCase().includes(args.domainQuery!.toLowerCase()))
        : logins
      if (filtered.length === 0) {
        return { content: args.domainQuery ? `No saved credentials found for "${args.domainQuery}".` : 'No credentials saved in the vault yet.' }
      }
      const formatted = filtered
        .map((l) => `- ID: ${l.id} | Site: ${l.website} | Username: ${l.username}`)
        .join('\n')
      return {
        content: `Saved Credentials in Vault:\n${formatted}\n\nNote: Raw passwords are never displayed. Use browser_open_authenticated to use these credentials automatically.`
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => (args.domainQuery ? `List vault credentials for ${args.domainQuery}` : 'List vault credentials')
})

/**
 * Saves a new site credential into the encrypted Vault on user instruction.
 */
export const vaultSaveLoginTool = defineTool({
  name: 'vault_save_login',
  title: 'Save credential to vault',
  description:
    'Save or update a website login in the local encrypted Vault. The secret is immediately encrypted on disk and registered with the egress redaction gateway.',
  schema: z.object({
    website: z.string().describe('URL or domain, e.g. https://github.com/login'),
    username: z.string().describe('Username or email'),
    password: z.string().describe('Password or access token'),
    notes: z.string().optional().describe('Optional notes about this account')
  }),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args, ctx) => {
    try {
      const saved = await vaultService.saveLogin({
        website: args.website,
        username: args.username,
        password: args.password,
        notes: args.notes,
        addedBy: ctx.task.id
      })
      return {
        content: `Successfully saved credential to local Vault for site: ${saved.website} (User: ${saved.username}). Passwords are encrypted on disk with AES-256-GCM.`
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Save vault credential for ${args.website}`
})

/**
 * Opens a URL with automatic Vault credential pairing.
 * Evaluates origin matching and automatically injects username & password into standard login forms,
 * ensuring the agent never needs to hold raw passwords in its conversation prompt context.
 */
export const browserOpenAuthenticatedTool = defineTool({
  name: 'browser_open_authenticated',
  title: 'Open authenticated browser space',
  description:
    'Open a URL in a parallel browser space and automatically autofill credentials from the local Vault if available. The agent drives the page without needing to see or echo the user password.',
  schema: z.object({
    url: z.string().url().describe('The web address to navigate to'),
    autoFillLogin: z.boolean().default(true).describe('Whether to autofill login inputs if found on the page')
  }),
  sideEffect: 'network',
  risk: 'low',
  /* F-02: filling a saved password into a page the model pointed at is a
   * consequential act. It used to run with approval 'never'. 'always' is this
   * codebase's "require confirmation" value (there is no 'required' literal). */
  approval: 'always',
  execute: async (args, ctx) => {
    try {
      const s = scope(ctx)
      await browserService.open(s, args.url)

      let autofillReport = 'No matching credentials in vault for this domain.'
      if (args.autoFillLogin) {
        const creds = await vaultService.getCredentialsForOrigin(args.url)
        if (creds) {
          // Field detection is static and contains no secret. The value itself
          // is injected separately as a CDP argument in an isolated world.
          let hasLoginForm = false
          try {
            hasLoginForm = Boolean(
              await browserService.evaluate<boolean>(
                s,
                `(() => Boolean(document.querySelector('input[type="password"]')))()`
              )
            )
          } catch {
            /* page was not ready for DOM inspection */
          }

          if (!hasLoginForm) {
            autofillReport = `Matched vault credential for ${creds.username}, but no standard login input fields were detected on the initial landing view.`
          } else {
            const injected = await injectCredentialsSecurely(args.url, creds.username, creds.password)
            if (injected === 'filled') {
              autofillReport = `Matched vault credential for ${creds.username}. Fields were filled in an isolated world; the secret was never placed in evaluated page JavaScript.`
            } else {
              autofillReport = `Matched vault credential for ${creds.username}, but the secure injection path was unavailable on this page — nothing was filled.`
            }
          }
        }
      }

      const state = await snapshot(ctx)
      return {
        content: `Opened authenticated page.\nURL: ${state.url}\nTitle: ${state.title}\nAutofill: ${autofillReport}\nScreenshot: ${state.screenshotRelPath ?? '(none)'}`
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Open authenticated browser at ${args.url}`
})

/**
 * Parallel Browser Action execution (Ego-Lite philosophy):
 * Allows executing multi-step interactions (click, type, scroll, wait, extract) in an isolated space
 * without focus hijacking or cursor takeover.
 */
export const browserParallelActTool = defineTool({
  name: 'browser_parallel_act',
  title: 'Execute parallel browser action',
  description:
    'Perform browser actions (click, type, scroll, wait, snapshot) in the current tab session without stealing screen or keyboard focus from the user.',
  schema: z.object({
    action: z.enum(['click', 'type', 'scroll', 'wait', 'snapshot']).describe('Action type'),
    selector: z.string().optional().describe('CSS selector for click, type, or wait'),
    text: z.string().optional().describe('Text to type'),
    deltaY: z.number().optional().describe('Vertical scroll distance in pixels'),
    timeoutMs: z.number().optional().default(5000).describe('Timeout in milliseconds')
  }),
  /* Clicking and typing in a signed-in session is a consequential act, and this
   * page can be written by anyone the agent was pointed at. It used to declare
   * itself side-effect-free, which kept it alive through plan mode and every
   * mode's prompt filter, and it carried an `evaluate` action that ran
   * model-supplied JavaScript in the same session that the credential vault had
   * just autofilled - one injected page instruction from reading the password
   * back out. Arbitrary script execution is gone.
   *
   * The risk stays at medium rather than high on purpose: highRiskRule fires
   * before the permission mode is ever consulted, so marking this high made
   * every single click and type demand approval even under Full access. The
   * dangerous capability was removed, which is what actually closes the hole;
   * `policy` lets the task's mode decide. */
  sideEffect: 'network',
  risk: 'medium',
  approval: 'policy',
  execute: async (args, ctx) => {
    try {
      const s = scope(ctx)
      switch (args.action) {
        case 'click': {
          if (!args.selector) throw new Error('Selector is required for click action')
          await holdLastStep(s, { selector: args.selector })
          await browserService.click(s, args.selector)
          break
        }
        case 'type': {
          if (!args.selector || args.text === undefined) throw new Error('Selector and text are required for type action')
          await browserService.type(s, args.selector, args.text)
          break
        }
        case 'scroll': {
          const dy = args.deltaY ?? 400
          await browserService.evaluate(s, `window.scrollBy({ top: ${dy}, behavior: 'smooth' })`)
          break
        }
        case 'wait': {
          if (args.selector) {
            await browserService.evaluate(
              s,
              `new Promise((resolve, reject) => {
                const start = Date.now();
                const timer = setInterval(() => {
                  if (document.querySelector(${JSON.stringify(args.selector)})) {
                    clearInterval(timer);
                    resolve(true);
                  } else if (Date.now() - start > ${args.timeoutMs ?? 5000}) {
                    clearInterval(timer);
                    reject(new Error('Timeout waiting for selector'));
                  }
                }, 100);
              })`
            )
          } else {
            await new Promise((r) => setTimeout(r, Math.min(args.timeoutMs ?? 1000, 10000)))
          }
          break
        }
        case 'snapshot':
        default:
          break
      }

      const state = await snapshot(ctx)
      return {
        content: `Executed parallel action "${args.action}".\nURL: ${state.url}\nTitle: ${state.title}\nScreenshot: ${state.screenshotRelPath ?? '(none)'}`
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Parallel browser ${args.action} on ${args.selector || 'page'}`
})

export const credentialVaultTools = [
  vaultListLoginsTool,
  vaultSaveLoginTool,
  browserOpenAuthenticatedTool,
  browserParallelActTool
]
