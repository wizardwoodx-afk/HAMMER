/**
 * SelfImpulse - the shared selfimpulse-ui layer root.
 *
 * Every floating selfimpulse-ui surface (combobox listbox, hover card, popover, modal,
 * toast, command palette) portals into `#si-layer-root`, the element selfimpulse-ui's
 * `_shared` layer appends to `document.body`. That root lives outside the
 * inline tree, so the catalog's `.si-ui-scope` belongs on the root itself:
 * portaled content then inherits the token mapping, focus ring, selection and
 * scrollbar treatment without each surface re-applying the class.
 *
 * `ensureSiLayerRoot()` is idempotent. The renderer entry calls it once
 * before mount; test files that portal call it in setup so they exercise the
 * same element the app ships. Si's own `getLayerRoot()` reuses the element
 * by id, so pre-creating it never yields a second root.
 */
const LAYER_ROOT_ID = "si-layer-root";
const LAYER_ROOT_ATTR = "data-si-layer-root";
const SCOPE_CLASS = "si-ui-scope";

/** Creates the shared layer root when missing and always ensures the scope. */
export function ensureSiLayerRoot(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  let root = document.getElementById(LAYER_ROOT_ID);
  if (root === null) {
    root = document.createElement("div");
    root.id = LAYER_ROOT_ID;
    root.setAttribute(LAYER_ROOT_ATTR, "");
    document.body.appendChild(root);
  }
  root.classList.add(SCOPE_CLASS);
  return root;
}
