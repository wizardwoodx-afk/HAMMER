/**
 * The representative provider profiles, with fit checks and route notes.
 */

import { localSmallProvider, localSmallFits, localSmallRouteNote } from "./local-small.js";
import { workhorseProvider, workhorseFits, workhorseRouteNote } from "./workhorse.js";

import type { ProviderProfile } from "../types.js";

/** Every provider, in registry order. */
export const PORTABLE_PROVIDERS: readonly ProviderProfile[] = [localSmallProvider, workhorseProvider];

/** Key to profile lookup. */
export const PROVIDER_REGISTRY: Readonly<Record<string, ProviderProfile>> = {
  "local-small": localSmallProvider,
  workhorse: workhorseProvider,
};

/** Providers that can run locally. */
export const LOCAL_PROVIDERS: readonly string[] = PORTABLE_PROVIDERS.filter((entry) => entry.locallyServable).map(
  (entry) => entry.id,
);

/** Fit checks by key. */
export const PROVIDER_FITS: Readonly<Record<string, (required: readonly string[]) => boolean>> = {
  "local-small": localSmallFits,
  workhorse: workhorseFits,
};

/** Route notes by key. */
export const PROVIDER_ROUTE_NOTES: Readonly<Record<string, (workClass: string) => string>> = {
  "local-small": localSmallRouteNote,
  workhorse: workhorseRouteNote,
};
