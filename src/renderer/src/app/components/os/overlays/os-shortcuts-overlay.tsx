"use client";

import { useEffect, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { X } from '@/components/ui/icons';
import { useKeyboardShortcut } from "@/hooks/use-foundry";
import { shortcutsByGroup } from "@/lib/data/company/shortcuts";
import { useSelfImpulse } from "@/lib/stores/os-store";

/* ============================================================================
   SELFIMPULSE — Shortcuts overlay
   The operator manual: the keyboard law of the company, one row per binding.
   Opened from the rail's key icon or the "?" key. The rows come from the same
   catalog the settings Shortcuts tab lists, so the two can never disagree.
   ========================================================================= */

interface ShortcutRow {
  keys: string[];
  desc: string;
}

const GROUPS: { title: string; rows: ShortcutRow[] }[] = shortcutsByGroup().map((entry) => ({
  title: entry.label,
  rows: entry.group.map((def) => ({ keys: def.keys, desc: def.description })),
}));

/* everything Tab may land on inside the panel */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function OsShortcutsOverlay() {
  const open = useSelfImpulse((s) => s.shortcutsOpen);
  const setOpen = useSelfImpulse((s) => s.setShortcutsOpen);
  const panelRef = useRef<HTMLDivElement>(null);

  useKeyboardShortcut("?", () => setOpen(true), { ignoreInputs: true });
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open, setOpen]);

  /* Focus enters the panel when it opens, Tab is trapped inside it, and the
     opener gets focus back when it closes. */
  useEffect(() => {
    if (!open) return;
    const opener =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    panel?.focus();

    const trap = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const focusables = panel
        ? Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE))
        : [];
      const first = focusables[0] ?? panel;
      const last = focusables[focusables.length - 1] ?? panel;
      if (!first || !last) return;
      const active = document.activeElement;
      if (!panel || !panel.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", trap, true);
    return () => {
      window.removeEventListener("keydown", trap, true);
      if (opener?.isConnected) opener.focus();
    };
  }, [open]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="shortcuts"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm"
          onClick={() => setOpen(false)}
        >
          <motion.div
            ref={panelRef}
            initial={{ scale: 0.97, y: 10 }}
            animate={{ scale: 1, y: 0 }}
            exit={{ scale: 0.97, y: 10, opacity: 0 }}
            transition={{ type: "spring", stiffness: 380, damping: 32 }}
            role="dialog"
            aria-modal="true"
            aria-label="Keyboard shortcuts"
            tabIndex={-1}
            className="w-full max-w-lg overflow-hidden rounded-2xl border bg-popover text-popover-foreground shadow-2xl outline-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="flex size-6 items-center justify-center rounded-full bg-ring/12 text-ring">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
                    <rect x="2" y="6" width="20" height="12" rx="2" />
                    <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M6 14h.01M18 14h.01M8 14h8" />
                  </svg>
                </span>
                <h2 className="text-sm font-semibold tracking-tight">
                  Keyboard shortcuts
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close shortcuts"
                className="rounded-[var(--shape-control)] p-1.5 text-muted-foreground transition-[background-color,color,transform] duration-200 ease-out hover:bg-accent hover:text-foreground active:scale-90"
              >
                <X className="size-4" strokeWidth={2} />
              </button>
            </div>

            <div className="grid max-h-[70vh] grid-cols-1 gap-x-8 gap-y-5 overflow-y-auto p-4 sm:grid-cols-2">
              {GROUPS.map((group) => (
                <section key={group.title} aria-label={group.title}>
                  <p className="mb-2 text-[length:var(--t-11)] font-medium text-muted-foreground">
                    {group.title}
                  </p>
                  <ul className="space-y-1.5">
                    {group.rows.map((row) => (
                      <li
                        key={row.desc}
                        className="flex items-center justify-between gap-4 text-[length:var(--t-13)]"
                      >
                        <span className="text-muted-foreground">{row.desc}</span>
                        <span className="flex shrink-0 items-center gap-1">
                          {row.keys.map((k, i) => (
                            <span key={i} className="os-kbd">
                              {k}
                            </span>
                          ))}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>

            <div className="border-t bg-surface px-4 py-2.5 text-[length:var(--t-11)] text-muted-foreground">
              The company runs on <span className="font-medium text-foreground">G</span>{" "}
              — press G, then a module key, anywhere in the app.
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
