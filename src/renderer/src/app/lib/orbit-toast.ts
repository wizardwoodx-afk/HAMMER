"use client";

/* ============================================================================
   ORBIT — the toast surface, sonner-shaped
   ----------------------------------------------------------------------------
   Round eleven retires bottom-right sonner stacks for Orbit, the top-center
   island. Every existing call site (`toast.success(...)`, `toast.error(...)`,
   `toast.dismiss(id)`, the notice feed's `toast.custom(...)`) keeps working
   unchanged: this module is the drop-in the imports now point at. Options
   sonner carried that the island has no use for (position, unstyled,
   className) are accepted and ignored — the island owns placement.
   ========================================================================= */

import type { ReactNode } from "react";
import { useOrbitStore, type OrbitAction, type OrbitKind } from "./orbit-store";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  description?: string;
  title?: string;
  action?: ToastAction;
  duration?: number;
  id?: string | number;
  /** accepted for compatibility; Orbit owns placement and surfaces */
  position?: string;
  unstyled?: boolean;
  className?: string;
  [key: string]: unknown;
}

function fire(kind: OrbitKind, title: string, options?: ToastOptions): string {
  const action: OrbitAction | undefined = options?.action
    ? { label: options.action.label, onClick: options.action.onClick }
    : undefined;
  return useOrbitStore.getState().push(
    {
      kind,
      title,
      description: options?.description,
      action,
      duration: options?.duration,
    },
    options?.id !== undefined ? String(options.id) : undefined,
  );
}

type CustomRenderer = (id: string) => ReactNode;

export const toast = Object.assign(
  (title: string, options?: ToastOptions): string => fire("message", title, options),
  {
    success: (title: string, options?: ToastOptions): string =>
      fire("success", title, options),
    error: (title: string, options?: ToastOptions): string =>
      fire("error", title, options),
    info: (title: string, options?: ToastOptions): string => fire("info", title, options),
    warning: (title: string, options?: ToastOptions): string =>
      fire("warning", title, options),
    message: (title: string, options?: ToastOptions): string =>
      fire("message", title, options),
    dismiss: (id?: string | number): void => {
      useOrbitStore.getState().dismiss(id === undefined ? undefined : String(id));
    },
    custom: (render: CustomRenderer, options?: ToastOptions): string => {
      const id = options?.id !== undefined ? String(options.id) : undefined;
      // render against the id the store will carry, so onClose={() => toast.dismiss(id)}
      // inside the card dismisses this very note
      const store = useOrbitStore.getState();
      const realId = id ?? `orbit-custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      return store.push(
        {
          kind: "custom",
          duration: options?.duration,
          node: render(realId),
        },
        realId,
      );
    },
    promise: <T,>(
      _promise: Promise<T> | (() => Promise<T>),
      _messages: { loading: string; success: string; error: string },
      _options?: ToastOptions,
    ): Promise<T> => {
      // no call site uses this today; pass the work through untouched rather
      // than inventing a loading morph nobody asked for
      return typeof _promise === "function"
        ? (_promise as () => Promise<T>)()
        : (_promise as Promise<T>);
    },
  },
);

export type Toast = typeof toast;
