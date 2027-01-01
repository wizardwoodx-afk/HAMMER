"use client";

/* ============================================================================
   The list a "/" or an "@" opens
   ----------------------------------------------------------------------------
   It grows out of the composer: same left edge, same right edge, sitting on
   its top. It is drawn at the document body so no panel can cut it, it is
   never taller than the space it has, and what does not fit scrolls under a
   fade. A description is allowed a second line; nothing is shortened.
   Opened from the keyboard many times a day, so it does not animate.
   ========================================================================= */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import "./composer.css";

export interface Pick {
  id: string;
  /** the option's DOM id, for aria-activedescendant */
  domId: string;
  group: string;
  lead: string;
  detail: string;
  icon?: ReactNode;
  keys?: string | undefined;
}

/** Tall enough to be useful, short enough to leave the chat in view. */
const MAX_HEIGHT = 420;

export function PickMenu({
  open,
  anchor,
  listId,
  label,
  items,
  index,
  onPick,
}: {
  open: boolean;
  /** the composer box this belongs to */
  anchor: RefObject<HTMLElement | null>;
  listId: string;
  label: string;
  items: readonly Pick[];
  /** the row Enter takes; -1 is the first */
  index: number;
  onPick: (at: number) => void;
}) {
  const [box, setBox] = useState<{ left: number; width: number; bottom: number; max: number } | null>(null);
  const [cut, setCut] = useState({ top: false, bottom: false });
  const list = useRef<HTMLDivElement>(null);
  const at = Math.max(0, index);

  /* the composer grows as you write, so the place is read again each time */
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (!rect) return;
      const next = {
        left: Math.round(rect.left),
        width: Math.round(rect.width),
        bottom: Math.round(window.innerHeight - rect.top + 8),
        max: Math.max(132, Math.min(MAX_HEIGHT, Math.round(rect.top - 8 - 56))),
      };
      setBox((now) => (now && now.left === next.left && now.width === next.width && now.bottom === next.bottom && now.max === next.max ? now : next));
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  });

  const read = () => {
    const el = list.current;
    if (!el) return;
    const top = el.scrollTop > 2;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 2;
    setCut((now) => (now.top === top && now.bottom === bottom ? now : { top, bottom }));
  };
  useLayoutEffect(read, [open, items, box]);

  /* the chosen row is always whole and in view */
  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [open, at, items]);

  /* passing messages step up while this has the space above the composer */
  useEffect(() => {
    const root = document.documentElement;
    if (!open || !list.current) return;
    root.style.setProperty("--composer-popup-clearance", `${Math.ceil(list.current.getBoundingClientRect().height) + 8}px`);
    return () => {
      root.style.removeProperty("--composer-popup-clearance");
    };
  }, [open, items, box]);

  if (!open || !box || typeof document === "undefined") return null;
  let group = "";
  return createPortal(
    <div className="si-pick" data-popup-anchor="composer" style={{ left: box.left, width: box.width, bottom: box.bottom }}>
      <div
        ref={list}
        id={listId}
        role="listbox"
        aria-label={label}
        onScroll={read}
        data-cut-top={cut.top || undefined}
        data-cut-bottom={cut.bottom || undefined}
        className="si-pick-list scrollbar-minimal"
        style={{ maxHeight: box.max }}
      >
        {items.map((item, i) => {
          const heading = item.group !== group ? (group = item.group) : null;
          return (
            <div key={item.id} role="presentation">
              {heading && (
                <p role="presentation" className="si-pick-group">
                  {heading}
                </p>
              )}
              <button
                type="button"
                id={item.domId}
                role="option"
                aria-selected={i === at}
                tabIndex={-1}
                /* the field keeps the caret */
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onPick(i)}
                className="si-pick-row"
              >
                {item.icon}
                <b>{item.lead}</b>
                <span>{item.detail}</span>
                {item.keys && <kbd>{item.keys}</kbd>}
              </button>
            </div>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}
