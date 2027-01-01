/**
 * Build identity for the engine release line.
 *
 *   ENGINE release — the engine's own version line; carried by engine
 *     manifests, receipts and the verify bundles.
 *
 * The product release version is not here: it is `package.json` / `version`
 * and `APP_VERSION` in `src/shared/constants.ts`, and `scripts/release.mjs
 * status` enforces that every version site agrees.
 */
export const ENGINE_VERSION = "19.7.16";
export const ENGINE_SHORT = "19.7";
export const ENGINE_CODENAME = "SelfImpulse";
export const PRODUCT_TITLE = `SelfImpulse (engine MJ ${ENGINE_SHORT} "${ENGINE_CODENAME}")`;
export const TAGLINE = "Intelligence Meets Collaboration";
