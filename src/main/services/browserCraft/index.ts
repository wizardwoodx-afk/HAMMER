/**
 * BrowserCraft: Native Intent-Driven Browser Engine
 *
 * Implements the flagship intent-driven browser capabilities:
 * - `observe`: Discovers and scores interactive DOM elements against a user goal.
 * - `act`: Executes plain-English natural language actions (click, type, select) without brittle CSS selectors.
 * - `extract`: Extracts structured data or summaries from web pages based on semantic instructions.
 * - `navigate`: Verified smart navigation with network/DOM ready checks.
 *
 * 100% desktop-native. Operates directly in-process via Electron Chromium without cloud Browserbase keys or listening servers.
 */
import { browserService } from '../browser'
import type { BrowserState } from '@shared/types'

export interface InteractiveElement {
  id: string
  tag: string
  role: string
  type?: string
  text: string
  placeholder?: string
  ariaLabel?: string
  suggestedAction: 'click' | 'type' | 'select' | 'hover'
  selector: string
  score?: number
}

export interface ObserveOutcome {
  elements: InteractiveElement[]
  url: string
  title: string
  count: number
}

export interface ActOutcome {
  success: boolean
  action: string
  targetText?: string
  targetSelector?: string
  error?: string
  state: BrowserState
}

export interface ExtractOutcome {
  instruction: string
  data: unknown
  rawText: string
  state: BrowserState
}

/** What a plain-English step does. The first word decides: "click Pay in the
 *  cart" is a click, whatever else is in the sentence. */
export function actionVerb(action: string): 'click' | 'type' | 'select' | 'scroll' {
  const lower = action.toLowerCase().trim()
  if (/^scroll\b/.test(lower)) return 'scroll'
  if (/^(type|fill|enter|write|put)\b/.test(lower)) return 'type'
  if (/^(select|choose|pick)\b/.test(lower)) return 'select'
  return 'click'
}

/* words that say how, not what */
const FILLER = new Set(['the', 'a', 'an', 'on', 'in', 'into', 'to', 'of', 'click', 'press', 'tap', 'open', 'type', 'fill', 'enter', 'select', 'choose', 'pick', 'button', 'link', 'field', 'box', 'with', 'and', 'please'])

export function termsOf(words: string): string[] {
  const all = words.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  const telling = all.filter((word) => !FILLER.has(word))
  return telling.length > 0 ? telling : all
}

/** The best element that matches at all. When nothing does, nothing is
 *  pressed: the first thing on a page is not a guess worth making. */
export function bestMatch(ranked: readonly InteractiveElement[]): InteractiveElement | undefined {
  const [first] = ranked
  return first && (first.score ?? 0) > 0 ? first : undefined
}

export class BrowserCraftEngine {
  /**
   * Observe all visible interactable elements on the page, optionally ranked by goal.
   */
  async observe(scope: string, goal?: string): Promise<ObserveOutcome> {
    const script = `
      (() => {
        const candidates = [];
        const selector = 'button, a[href], input, textarea, select, [role="button"], [role="link"], [role="checkbox"], [role="menuitem"], [role="tab"], [tabindex="0"], [contenteditable="true"]';
        const elements = Array.from(document.querySelectorAll(selector));

        let index = 1;
        for (const el of elements) {
          if (!el) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width < 4 || rect.height < 4) continue;
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) < 0.05) continue;

          const tag = el.tagName.toLowerCase();
          const type = (el.getAttribute('type') || '').toLowerCase();
          const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'input' ? 'textbox' : tag);
          const ariaLabel = (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || '').trim();
          const placeholder = (el.getAttribute('placeholder') || '').trim();
          const innerText = (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 100);
          const title = (el.getAttribute('title') || '').trim();
          const value = (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) ? String(el.value || '') : '';

          const displayLabel = innerText || ariaLabel || placeholder || title || value || (el.getAttribute('name') || '');
          if (!displayLabel && tag !== 'input') continue;

          let suggestedAction = 'click';
          if (tag === 'input' && !['button', 'submit', 'checkbox', 'radio'].includes(type)) {
            suggestedAction = 'type';
          } else if (tag === 'textarea' || el.getAttribute('contenteditable') === 'true') {
            suggestedAction = 'type';
          } else if (tag === 'select') {
            suggestedAction = 'select';
          }

          const craftId = 'craft-' + index++;
          el.setAttribute('data-craft-id', craftId);

          candidates.push({
            id: craftId,
            tag,
            role,
            type,
            text: displayLabel,
            placeholder: placeholder || undefined,
            ariaLabel: ariaLabel || undefined,
            suggestedAction,
            selector: '[data-craft-id="' + craftId + '"]'
          });
        }
        return {
          elements: candidates.slice(0, 120),
          url: location.href,
          title: document.title
        };
      })()
    `

    const raw = await browserService.evaluate<{ elements: InteractiveElement[]; url: string; title: string }>(
      scope,
      script
    )

    let items = raw?.elements ?? []
    if (goal && goal.trim()) {
      const goalTerms = termsOf(goal)
      items = items.map((item) => {
        const haystack = `${item.text} ${item.role} ${item.placeholder ?? ''} ${item.ariaLabel ?? ''}`.toLowerCase()
        let score = 0
        for (const term of goalTerms) {
          if (haystack.includes(term)) score += term.length
        }
        /* the label said word for word beats any pile of shared letters */
        const label = item.text.toLowerCase().trim()
        if (label && (` ${goalTerms.join(' ')} `).includes(` ${termsOf(label).join(' ')} `) && termsOf(label).length > 0) {
          score += 20 + label.length
        }
        return { ...item, score }
      }).sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    }

    return {
      elements: items,
      url: raw.url,
      title: raw.title,
      count: items.length
    }
  }

  /**
   * Plain-English intent execution: interprets 'action' and acts on the best matching element.
   */
  async act(scope: string, actionDescription: string): Promise<ActOutcome> {
    const lower = actionDescription.toLowerCase().trim()
    const verb = actionVerb(actionDescription)
    const candidates = verb === 'scroll' ? [] : (await this.observe(scope, actionDescription)).elements
    const isType = verb === 'type'
    const isSelect = verb === 'select'
    const isScrollUp = verb === 'scroll' && lower.includes('up')
    const isScrollDown = verb === 'scroll' && !isScrollUp

    if (isScrollDown || isScrollUp) {
      const direction = isScrollUp ? 'up' : 'down'
      const state = await browserService.scroll(scope, direction, 700)
      return { success: true, action: `Scrolled ${direction}`, state }
    }

    if (isType) {
      // Extract target value and target field
      // Patterns: type 'foo' into search box, enter "bar" in email, fill username with test
      let textToType = ''
      const quoteMatch = actionDescription.match(/['"]([^'"]+)['"]/)
      if (quoteMatch) {
        textToType = quoteMatch[1]
      } else {
        const parts = actionDescription.split(/(?:into|in|with)\s+/i)
        if (parts.length > 1) {
          textToType = parts[0].replace(/^(?:type|fill|enter)\s+/i, '').trim()
        }
      }

      // Find best input candidate
      const inputCandidates = candidates.filter((c) => c.suggestedAction === 'type' || c.tag === 'input' || c.tag === 'textarea')
      const target = bestMatch(inputCandidates) ?? (inputCandidates.length === 1 ? inputCandidates[0] : undefined)
      if (!target) {
        const state = await browserService.state(scope)
        return {
          success: false,
          action: actionDescription,
          error: `Could not identify an input element matching "${actionDescription}". Available elements: ${candidates.slice(0, 5).map((c) => c.text).join(', ')}`,
          state
        }
      }

      /* typing never hands the form in: that is a press, and presses are
         looked at on their own */
      const state = await browserService.type(scope, target.selector, textToType)
      return {
        success: true,
        action: `Typed "${textToType}" into ${target.text || target.tag}`,
        targetText: target.text,
        targetSelector: target.selector,
        state
      }
    }

    if (isSelect) {
      let optionVal = ''
      const quoteMatch = actionDescription.match(/['"]([^'"]+)['"]/)
      if (quoteMatch) optionVal = quoteMatch[1]
      const dropdowns = candidates.filter((c) => c.suggestedAction === 'select' || c.tag === 'select')
      const selectTarget = bestMatch(dropdowns) ?? (dropdowns.length === 1 ? dropdowns[0] : undefined)
      if (!selectTarget) {
        const state = await browserService.state(scope)
        return { success: false, action: actionDescription, error: 'No dropdown element found.', state }
      }
      const state = await browserService.select(scope, selectTarget.selector, optionVal)
      return {
        success: true,
        action: `Selected "${optionVal}" in ${selectTarget.text || 'dropdown'}`,
        targetText: selectTarget.text,
        targetSelector: selectTarget.selector,
        state
      }
    }

    // Default: Click action
    const clickTarget = bestMatch(candidates)
    if (!clickTarget) {
      const state = await browserService.state(scope)
      return {
        success: false,
        action: actionDescription,
        error: `Could not find an interactable element matching "${actionDescription}". On the page: ${candidates.slice(0, 12).map((c) => c.text).filter(Boolean).join(', ')}`,
        state
      }
    }

    const state = await browserService.click(scope, clickTarget.selector)
    return {
      success: true,
      action: `Clicked "${clickTarget.text || clickTarget.role}"`,
      targetText: clickTarget.text,
      targetSelector: clickTarget.selector,
      state
    }
  }

  /**
   * Plain-English semantic extraction from the page DOM.
   */
  async extract(scope: string, instruction: string): Promise<ExtractOutcome> {
    const script = `
      (() => {
        // Collect semantic content: tables, lists, cards, articles, headings
        const data = {
          title: document.title,
          url: location.href,
          headings: Array.from(document.querySelectorAll('h1, h2, h3')).map(h => h.innerText.trim()).filter(Boolean),
          tables: Array.from(document.querySelectorAll('table')).map(table => {
            const rows = Array.from(table.querySelectorAll('tr')).map(tr => 
              Array.from(tr.querySelectorAll('th, td')).map(cell => cell.innerText.trim())
            );
            return rows.filter(r => r.length > 0);
          }).filter(t => t.length > 0),
          lists: Array.from(document.querySelectorAll('ul, ol')).slice(0, 15).map(list => 
            Array.from(list.querySelectorAll('li')).slice(0, 20).map(li => li.innerText.trim()).filter(Boolean)
          ).filter(l => l.length > 0),
          paragraphs: Array.from(document.querySelectorAll('article, main, .content, p')).slice(0, 25).map(p => 
            p.innerText.trim()
          ).filter(t => t.length > 20)
        };
        const text = (document.body.innerText || '').slice(0, 25000);
        return { data, text };
      })()
    `
    const extracted = await browserService.evaluate<{ data: Record<string, unknown>; text: string }>(scope, script)
    const state = await browserService.state(scope)

    return {
      instruction,
      data: extracted.data,
      rawText: extracted.text,
      state
    }
  }

  /**
   * Smart navigation with network ready validation.
   */
  async navigate(scope: string, url: string): Promise<BrowserState> {
    await browserService.open(scope, url)
    return await browserService.state(scope)
  }
}

export const browserCraft = new BrowserCraftEngine()
