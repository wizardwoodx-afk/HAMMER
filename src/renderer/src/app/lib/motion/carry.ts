/* ============================================================================
   CARRY: things keep their identity between two screens
   ----------------------------------------------------------------------------
   Press an agent and its face travels to where the next screen draws it; its
   card opens out into the page. Nothing here knows about routes or modules. An
   element says who it is and this file joins the old place to the new one:

     data-carry="face:<id>"        travels
     data-carry-card="<id>"        the surface a page opens out of
     data-carry-page="<id>"        the page that opens
     [data-glide][aria-current]    the open place in the sidebar, glides
     aria-pressed / aria-selected  the lit thumb of a group of keys, glides

   The browser's View Transitions are not used on purpose: they swallow clicks
   while they play and cannot be interrupted. A traveller here is a copy above
   the page, the page itself is live from the first frame, and a new press ends
   every flight at once.
   ========================================================================= */
import { useSelfImpulse } from "@/lib/stores/os-store";
import { motionIsReduced, spring } from "./reduced";

const FLIGHT_MS = 520;
const GLIDE_MS = 420;
/** How long after a press the next screen may take to arrive. */
const WAIT_MS = 900;
/** Overlays keep their own entrance; nothing flies into them. */
const OVERLAY = '[role="menu"],[role="listbox"],[role="dialog"],[data-radix-popper-content-wrapper]';

/** The open place at the foot of the sidebar. */
const PLACE = "[data-glide][aria-current]";

interface Seen {
  el: Element;
  key: string;
  rect: DOMRect;
}

interface Snapshot {
  at: number;
  pressed: Element | null;
  faces: Seen[];
  cards: Seen[];
  places: { el: Element; rect: DOMRect }[];
  landed: Set<string>;
}

let before: Snapshot | null = null;
const flights = new Set<() => void>();

const onScreen = (r: DOMRect) =>
  r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;

function collect(attribute: "carry" | "carry-card"): Seen[] {
  const found: Seen[] = [];
  for (const el of document.querySelectorAll(`[data-${attribute}]`)) {
    const rect = el.getBoundingClientRect();
    if (onScreen(rect)) found.push({ el, key: el.getAttribute(`data-${attribute}`)!, rect });
  }
  return found;
}

function snapshot(pressed: Element | null): void {
  for (const end of [...flights]) end();
  before = {
    at: performance.now(),
    pressed,
    faces: collect("carry"),
    cards: collect("carry-card"),
    places: [...document.querySelectorAll(PLACE)].map((el) => ({ el, rect: el.getBoundingClientRect() })),
    landed: new Set(),
  };
}

/** Where an element will rest, ignoring the page's own entrance offset. */
function restingRect(el: Element): DOMRect {
  const rect = el.getBoundingClientRect();
  const page = el.closest("[data-module-route]");
  if (!page) return rect;
  /* the page arrives by `translate`, see shell.css */
  const [x = 0, y = 0] = getComputedStyle(page).translate.split(" ").map((n) => Number.parseFloat(n) || 0);
  return new DOMRect(rect.x - x, rect.y - y, rect.width, rect.height);
}

function track(end: () => void): () => void {
  const once = () => {
    clearTimeout(limit);
    if (flights.delete(once)) end();
  };
  /* a paused clock never reports an end; nothing may stay hidden for it */
  const limit = setTimeout(once, FLIGHT_MS + 300);
  flights.add(once);
  return once;
}

function fly(target: HTMLElement, from: DOMRect): void {
  const to = restingRect(target);
  if (Math.hypot(to.x - from.x, to.y - from.y) < 6 && Math.abs(to.width - from.width) < 2) return;
  const copy = target.cloneNode(true) as HTMLElement;
  copy.removeAttribute("data-carry");
  copy.setAttribute("aria-hidden", "true");
  copy.removeAttribute("role");
  Object.assign(copy.style, {
    position: "fixed",
    left: `${to.x}px`,
    top: `${to.y}px`,
    width: `${to.width}px`,
    height: `${to.height}px`,
    margin: "0",
    zIndex: "60",
    pointerEvents: "none",
    transformOrigin: "0 0",
  });
  document.body.append(copy);
  target.style.opacity = "0";
  const flight = copy.animate(
    [
      { transform: `translate(${from.x - to.x}px, ${from.y - to.y}px) scale(${from.width / to.width})` },
      { transform: "none" },
    ],
    { duration: FLIGHT_MS, easing: spring("settle"), fill: "both" },
  );
  const end = track(() => {
    flight.cancel();
    copy.remove();
    target.style.removeProperty("opacity");
  });
  flight.finished.then(end, end);
}

function openFrom(page: HTMLElement, card: DOMRect): void {
  const to = restingRect(page);
  const inset = [card.top - to.top, to.right - card.right, to.bottom - card.bottom, card.left - to.left].map(
    (n) => `${Math.max(0, n)}px`,
  );
  const opening = page.animate(
    [
      { clipPath: `inset(${inset.join(" ")} round 14px)`, opacity: 0.4 },
      { opacity: 1, offset: 0.35 },
      { clipPath: "inset(0px 0px 0px 0px round 0px)", opacity: 1 },
    ],
    { duration: FLIGHT_MS, easing: spring("settle") },
  );
  const end = track(() => opening.cancel());
  opening.finished.then(end, end);
}

function glidePlace(place: HTMLElement, from: DOMRect): void {
  const to = place.getBoundingClientRect();
  const look = getComputedStyle(place);
  if (Math.hypot(from.x - to.x, from.y - to.y) < 2) return;
  /* the filled shape travels; the label it leaves and the one it reaches stay */
  const thumb = document.createElement("span");
  thumb.setAttribute("aria-hidden", "true");
  Object.assign(thumb.style, {
    position: "absolute",
    inset: "0",
    zIndex: "-1",
    pointerEvents: "none",
    background: look.background,
    borderRadius: look.borderRadius,
    transformOrigin: "0 0",
  });
  const bare = { position: "relative", isolation: "isolate", background: "none", transition: "none" };
  for (const [name, value] of Object.entries(bare)) place.style.setProperty(name, value);
  place.append(thumb);
  const glide = thumb.animate(
    [
      { transform: `translate(${from.x - to.x}px, ${from.y - to.y}px) scaleX(${from.width / to.width})` },
      { transform: "none" },
    ],
    { duration: GLIDE_MS, easing: spring("settle") },
  );
  const end = track(() => {
    glide.cancel();
    thumb.remove();
    for (const name of Object.keys(bare)) place.style.removeProperty(name);
  });
  glide.finished.then(end, end);
}

/** Join everything new on screen to where it was a moment ago. */
function settle(): void {
  const snap = before;
  if (!snap) return;
  if (performance.now() - snap.at > WAIT_MS) {
    before = null;
    return;
  }

  const old = new Set(snap.faces.map((f) => f.el));
  const arrived = new Map<string, HTMLElement>();
  for (const el of document.querySelectorAll<HTMLElement>("[data-carry]")) {
    const key = el.dataset.carry!;
    if (old.has(el) || snap.landed.has(key) || el.closest(OVERLAY)) continue;
    const rect = el.getBoundingClientRect();
    if (!onScreen(rect)) continue;
    const best = arrived.get(key);
    if (!best || rect.width > best.getBoundingClientRect().width) arrived.set(key, el);
  }
  for (const [key, target] of arrived) {
    const same = snap.faces.filter((f) => f.key === key);
    /* from the thing that was pressed, or from a place that is now gone */
    const from =
      same.find((f) => snap.pressed?.contains(f.el)) ??
      same.filter((f) => !f.el.isConnected).sort((a, b) => b.rect.width - a.rect.width)[0];
    if (!from) continue;
    snap.landed.add(key);
    fly(target, from.rect);
  }

  for (const page of document.querySelectorAll<HTMLElement>("[data-carry-page]")) {
    const id = `page:${page.dataset.carryPage}`;
    const card = snap.cards.find((c) => c.key === page.dataset.carryPage);
    if (!card || card.el.isConnected || snap.landed.has(id)) continue;
    snap.landed.add(id);
    openFrom(page, card.rect);
  }

  for (const place of document.querySelectorAll<HTMLElement>(PLACE)) {
    if (snap.landed.has("place") || snap.places.some((p) => p.el === place)) continue;
    /* only between the places of one bar */
    const from = snap.places.find((p) => p.el.parentElement === place.parentElement && !p.el.matches(PLACE));
    if (!from) continue;
    snap.landed.add("place");
    glidePlace(place, from.rect);
  }
}

/* ---- the lit thumb of a key group ---- */

const CHOSEN = '[aria-pressed="true"],[aria-selected="true"]';

function thumbFrom(pressed: Element): (() => void) | null {
  const key = pressed.closest<HTMLElement>("button[aria-pressed],[role=tab]");
  const group = key?.parentElement;
  const was = group && [...group.children].find((el) => el !== key && el.matches(CHOSEN));
  if (!key || !group || !was) return null;
  const from = was.getBoundingClientRect();
  return () => {
    if (!key.isConnected || !key.matches(CHOSEN) || was.matches(CHOSEN)) return;
    const look = getComputedStyle(key);
    if (look.backgroundColor === "rgba(0, 0, 0, 0)" && look.backgroundImage === "none") return;
    const to = key.getBoundingClientRect();
    if (Math.abs(from.top - to.top) > 4) return;
    const others = [...group.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el !== key);
    const thumb = document.createElement("span");
    thumb.setAttribute("aria-hidden", "true");
    Object.assign(thumb.style, {
      position: "absolute",
      inset: `-${look.borderTopWidth}`,
      zIndex: "-1",
      pointerEvents: "none",
      background: look.background,
      border: look.border,
      borderRadius: look.borderRadius,
      boxShadow: look.boxShadow,
      transformOrigin: "0 50%",
    });
    const bare = { background: "none", "border-color": "transparent", "box-shadow": "none", transition: "none" };
    for (const [name, value] of Object.entries({ position: "relative", isolation: "isolate", ...bare })) {
      key.style.setProperty(name, value);
    }
    for (const el of others) {
      el.style.position ||= "relative";
      el.style.zIndex = "1";
    }
    key.append(thumb);
    const glide = thumb.animate(
      [
        { transform: `translateX(${from.left - to.left}px) scaleX(${from.width / to.width})` },
        { transform: "none" },
      ],
      { duration: GLIDE_MS, easing: spring("settle") },
    );
    const end = track(() => {
      glide.cancel();
      thumb.remove();
      for (const name of ["position", "isolation", ...Object.keys(bare)]) key.style.removeProperty(name);
      for (const el of others) {
        el.style.removeProperty("z-index");
        el.style.removeProperty("position");
      }
    });
    glide.finished.then(end, end);
  };
}

/** Start joining screens. Returns the way to stop. */
export function installCarry(): () => void {
  let thumb: (() => void) | null = null;

  const onPress = (event: MouseEvent) => {
    if (motionIsReduced() || !(event.target instanceof Element)) return;
    const pressed = event.target.closest('button,a,[role="button"],[role="tab"]');
    if (!pressed) return;
    snapshot(pressed);
    thumb = thumbFrom(pressed);
  };
  const observer = new MutationObserver(() => {
    if (thumb) {
      const run = thumb;
      thumb = null;
      queueMicrotask(run);
    }
    if (before) settle();
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["aria-pressed", "aria-selected", "aria-current"],
  });
  /* shortcuts and the palette move screens without a press */
  const unsubscribe = useSelfImpulse.subscribe((now, was) => {
    if (motionIsReduced()) return;
    if (
      now.activeModule === was.activeModule &&
      now.activeAgentId === was.activeAgentId &&
      now.activeSessionId === was.activeSessionId
    )
      return;
    if (!before || performance.now() - before.at > 120) snapshot(null);
  });
  document.addEventListener("click", onPress, true);
  return () => {
    observer.disconnect();
    unsubscribe();
    document.removeEventListener("click", onPress, true);
    for (const end of [...flights]) end();
    before = null;
  };
}
