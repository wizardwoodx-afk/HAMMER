/**
 * The representative measurement windows, with close and sample checks.
 */

import { quickWindow, quickClosed, quickEnough } from "./quick.js";
import { standardWindow, standardClosed, standardEnough } from "./standard.js";

import type { AssayWindow } from "../types.js";

/** Every window, in registry order. */
export const ASSAY_WINDOWS: readonly AssayWindow[] = [quickWindow, standardWindow];

/** Closed-check functions by key. */
export const WINDOW_CLOSED: Readonly<Record<string, (startedAt: number, now: number) => boolean>> = {
  quick: quickClosed,
  standard: standardClosed,
};

/** Enough-samples checks by key. */
export const WINDOW_ENOUGH: Readonly<Record<string, (samples: number) => boolean>> = {
  quick: quickEnough,
  standard: standardEnough,
};
