/* ============================================================================
   BROWSER ELEMENTS (round twenty-two) — accessibility-first element maps.
   ----------------------------------------------------------------------------
   The 2026 hands pattern: look at the page's structure, not its pixels.
   Before acting, the agent asks for an element map — a numbered list of
   the interactive elements (buttons, links, fields) with their accessible
   names — and then acts by NUMBER (`browser_click {ref: "e3"}`) instead of
   guessing a CSS selector or clicking coordinates. The map is built from
   the page's own roles and labels, so "the Save button" is e7 whether its
   class names churn daily.

   This module is the pure half: the page script that harvests facts, the
   ref/map shaping, and selector building. BrowserService runs the script
   and keeps the current map per scope; refs go stale the moment the URL
   changes, and resolving a stale ref is an error, never a guess.
   ============================================================================ */

export interface ElementRow {
  role: string
  name: string
  tag: string
  selector: string
}

export interface ElementFact extends ElementRow {
  ref: string
}

export interface ElementMap {
  url: string
  createdAt: string
  items: ElementFact[]
}

export const MAX_ELEMENTS = 120

/** The harvest script, run inside the page. Self-contained: no globals
    leak, every element gets a selector that `document.querySelector`
    resolves back to it (id shortcut, else an nth-of-type path). */
export function elementHarvestScript(): string {
  return `(() => {
  const clean = (s, n) => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, n);
  const cssEscape = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\\\]/g, '\\\\$&'));
  const selectorFor = (el) => {
    if (el.id) {
      const byId = '#' + cssEscape(el.id);
      try { if (document.querySelectorAll(byId).length === 1) return byId; } catch {}
    }
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && parts.length < 6) {
      if (node.id) { parts.unshift('#' + cssEscape(node.id)); break; }
      const tag = node.tagName.toLowerCase();
      let part = tag;
      const parent = node.parentElement;
      if (parent) {
        const siblings = [...parent.children].filter((c) => c.tagName === node.tagName);
        if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')';
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(' > ');
  };
  const implicitRole = (el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return el.hasAttribute('href') ? 'link' : 'generic';
    if (tag === 'button') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'summary') return 'button';
    if (tag === 'input') {
      const t = (el.type || '').toLowerCase();
      if (t === 'button' || t === 'submit' || t === 'image' || t === 'reset') return 'button';
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (t === 'search') return 'searchbox';
      if (t === 'range') return 'slider';
      return 'textbox';
    }
    return 'generic';
  };
  const accessibleName = (el) => {
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const text = labelledBy.split(/\\s+/).map((id) => {
        const t = document.getElementById(id);
        return t ? clean(t.innerText || t.textContent, 80) : '';
      }).filter(Boolean).join(' ');
      if (text) return text;
    }
    const aria = clean(el.getAttribute('aria-label'), 80);
    if (aria) return aria;
    if (el.tagName === 'INPUT') {
      const t = (el.type || '').toLowerCase();
      if (t === 'submit' || t === 'button' || t === 'image') return clean(el.value || el.alt || el.name, 80);
      const labels = el.labels && el.labels[0] ? clean(el.labels[0].innerText, 80) : '';
      return labels || clean(el.placeholder || el.name || el.id || el.type, 80);
    }
    return clean(el.innerText || el.value || el.placeholder || el.name || el.id, 80);
  };
  const sel = 'a[href],button,input,select,textarea,summary,[role="button"],[role="link"],[role="checkbox"],[role="radio"],[role="switch"],[role="tab"],[contenteditable="true"]';
  const rows = [];
  for (const el of document.querySelectorAll(sel)) {
    if (rows.length >= ${MAX_ELEMENTS}) break;
    if (el.disabled) continue;
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') continue;
    const role = el.getAttribute('role') || implicitRole(el);
    if (role === 'generic' || role === 'none' || role === 'presentation') continue;
    rows.push({
      role,
      name: accessibleName(el) || role,
      tag: el.tagName.toLowerCase(),
      selector: selectorFor(el),
    });
  }
  return rows;
})()`
}

/** Shape harvested rows into a numbered map for one page URL. */
export function buildElementMap(rows: ElementRow[], url: string, nowMs = Date.now()): ElementMap {
  const items: ElementFact[] = rows.slice(0, MAX_ELEMENTS).map((row, i) => ({
    ref: `e${i + 1}`,
    role: row.role,
    name: row.name,
    tag: row.tag,
    selector: row.selector,
  }))
  return { url, createdAt: new Date(nowMs).toISOString(), items }
}

/** The human/model-readable map: one line per element, ref first. */
export function formatElementMap(map: ElementMap): string {
  if (map.items.length === 0) return 'No interactive elements are visible on this page.'
  const lines = map.items.map((item) => `${item.ref} [${item.role}] ${item.name}`)
  return lines.join('\n')
}

/** Resolve a ref against a map. Stale (URL changed) and unknown refs are
    errors with the remedy spelled out — never a silent fallback. */
export function resolveRef(
  map: ElementMap | null | undefined,
  ref: string,
  currentUrl: string,
): { ok: true; item: ElementFact } | { ok: false; reason: string } {
  if (!map) {
    return { ok: false, reason: 'No element map yet — call browser_elements first, then act by ref.' }
  }
  if (map.url !== currentUrl) {
    return {
      ok: false,
      reason:
        'That element map is stale (the page moved). Call browser_elements again for a fresh map, then use its refs.',
    }
  }
  const item = map.items.find((i) => i.ref === ref)
  if (!item) {
    return {
      ok: false,
      reason: `No element ${ref} on the current map (it has ${map.items.length} entries). Call browser_elements again and pick from the fresh list.`,
    }
  }
  return { ok: true, item }
}
