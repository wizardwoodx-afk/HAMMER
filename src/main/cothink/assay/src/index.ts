/**
 * @co-think/assay — structured experiments with a keep-or-roll-back cycle and
 * a log that makes each decision reviewable.
 */

export * from "./types.js";
export { AssayFramework } from "./framework.js";
export type { AssayOptions } from "./framework.js";
export { ASSAY_TEMPLATES, templatesByDomain, TEMPLATE_VERDICTS, TEMPLATE_STARTERS } from "./templates/registry.js";
export type { AssayTemplate } from "./templates/registry.js";
export { ASSAY_WINDOWS, WINDOW_CLOSED, WINDOW_ENOUGH } from "./windows/registry.js";
