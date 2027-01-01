"use client";

import { X, FlaskConical } from '@/components/ui/icons';
import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import { useEffect, useRef } from "react";
import { useWorkspace, type LabTab } from "@/lib/stores/workspace-store";
import { useKeyboardShortcut, useReducedMotionPreference } from "@/hooks/use-foundry";
import { MorphPill, TabTransition } from "@/components/transitions";
import { LOADER_COUNT, LoadersGallery } from "@/components/loaders";
import { BoneMotionProvider, SkeletonsGallery } from "@/components/skeletons";
import { TransitionsGallery } from "@/components/transitions";
import { AnimationsGallery } from "@/components/animations";
import { cn } from "@/lib/utils";

/* ============================================================================
   SELFIMPULSE — Motion Lab
   System diagnostics overlay: every loader, skeleton, transition and
   animation in the foundry, browsable. Open with ⌘⇧L or the command palette.
   A diagnostics room must not lie about its own specimen counts — each tab's
   number mirrors the shelf it names (see TABS).
   ========================================================================= */

/* Specimen counts mirror the galleries as rendered (one per shelf cell);
   the loader count is exported by its gallery. Update a number here when a
   specimen is added to that shelf. */
const TABS: Array<{ id: LabTab; label: string; count: number }> = [
  { id: "loaders", label: "LOADERS", count: LOADER_COUNT },
  { id: "skeletons", label: "SKELETONS", count: 40 },
  { id: "transitions", label: "TRANSITIONS", count: 20 },
  { id: "animations", label: "ANIMATIONS", count: 25 },
];

/** Every moving part on every shelf — derived, so the header and the tabs
    can never disagree with each other. */
const TOTAL_PARTS = TABS.reduce((sum, t) => sum + t.count, 0);

/** Everything Tab may land on inside the dialog. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function MotionLab() {
  const galleryOpen = useWorkspace((s) => s.galleryOpen);
  const setGalleryOpen = useWorkspace((s) => s.setGalleryOpen);
  const tab = useWorkspace((s) => s.labTab);
  const setLabTab = useWorkspace((s) => s.setLabTab);
  const reducedMotion = useReducedMotionPreference();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useKeyboardShortcut(
    "escape",
    () => setGalleryOpen(false),
    { enabled: galleryOpen }
  );

  /* A modal owns focus while it is open: remember the opener, land on the
     close control, trap Tab inside the dialog, and hand focus back on the
     way out (the same contract as the tour spotlight). */
  useEffect(() => {
    if (!galleryOpen) return;
    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();

    const onTab = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
      const first = focusables[0] ?? dialog;
      const last = focusables[focusables.length - 1] ?? dialog;
      const active = document.activeElement;
      if (!dialog.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey && (active === first || active === dialog)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onTab, true);
    return () => {
      document.removeEventListener("keydown", onTab, true);
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener?.isConnected) opener.focus();
    };
  }, [galleryOpen]);

  return (
    <AnimatePresence>
      {galleryOpen && (
        <motion.div
          key="motion-lab"
          ref={dialogRef}
          tabIndex={-1}
          className="fixed inset-0 z-[70] flex items-center justify-center bg-background/80 p-4 backdrop-blur-md sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label="Motion Lab"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reducedMotion ? 0 : 0.18 }}
          onClick={() => setGalleryOpen(false)}
        >
          <motion.div
            className="panel-surface keycap-edge flex h-full max-h-[calc(100dvh-3rem)] w-full max-w-6xl flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
            initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.965, y: 12 }}
            animate={reducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.965, y: 12 }}
            transition={
              reducedMotion
                ? { duration: 0.18 }
                : { type: "spring", stiffness: 380, damping: 34 }
            }
          >
            {/* header */}
            <div className="flex h-13 shrink-0 items-center justify-between border-b border-border px-4 sm:px-5">
              <div className="flex items-center gap-2.5">
                <FlaskConical className="size-4 text-primary" />
                <span className="text-micro text-muted-foreground">
                  MOTION LAB — SYSTEM DIAGNOSTICS
                </span>
              </div>
              <div className="flex items-center gap-3">
                <span className="hidden text-micro text-muted-foreground sm:inline">
                  {TOTAL_PARTS} MOVING PARTS
                </span>
                <button
                  ref={closeRef}
                  type="button"
                  onClick={() => setGalleryOpen(false)}
                  aria-label="Close Motion Lab"
                  className="rounded-md p-1.5 text-muted-foreground transition-[background-color,color,transform] duration-200 ease-out hover:bg-accent hover:text-foreground active:scale-90"
                >
                  <X className="size-4" />
                </button>
              </div>
            </div>

            {/* tabs */}
            <LayoutGroup>
              <div className="flex shrink-0 items-center gap-1 border-b border-border px-4 pt-2 sm:px-5">
                {TABS.map((t) => {
                  const isActive = tab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setLabTab(t.id)}
                      className="relative rounded-md px-3 py-2 transition-transform duration-150 ease-out active:scale-[0.97]"
                      aria-pressed={isActive}
                    >
                      {isActive && (
                        <MorphPill
                          layoutId="lab-tab-pill"
                          className="absolute inset-0 rounded-md border border-primary/30 bg-primary/10"
                        />
                      )}
                      <span
                        className={cn(
                          "text-micro relative z-10 flex items-center gap-1.5",
                          isActive
                            ? "text-primary"
                            : "text-muted-foreground transition-colors hover:text-foreground"
                        )}
                      >
                        {t.label}
                        <span className="text-[length:var(--t-11)] opacity-60">{t.count}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </LayoutGroup>

            {/* body */}
            <div className="fade-edges-y min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
              <BoneMotionProvider>
                <TabTransition
                  index={Math.max(0, TABS.findIndex((t) => t.id === tab))}
                  total={TABS.length}
                >
                  {tab === "loaders" && <LoadersGallery />}
                  {tab === "skeletons" && <SkeletonsGallery />}
                  {tab === "transitions" && <TransitionsGallery />}
                  {tab === "animations" && <AnimationsGallery />}
                </TabTransition>
              </BoneMotionProvider>
            </div>

            {/* footer */}
            <div className="flex h-9 shrink-0 items-center justify-between border-t border-border px-4 sm:px-5">
              <span className="text-micro text-muted-foreground">
                EASING LAW — cubic-bezier(.2,.8,.2,1)
              </span>
              <span className="text-micro text-muted-foreground">
                REDUCED MOTION RESPECTED
              </span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
