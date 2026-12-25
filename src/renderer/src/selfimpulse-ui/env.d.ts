import type { SelfImpulseBridge } from './shared/ipc'

/**
 * Si host-window typing.
 *
 * The host application already owns the global `Window.selfimpulse`
 * declaration (src/preload/index.d.ts), so the catalog does not augment
 * `Window` here — a second declaration with a different shape would fail
 * interface merging. `lib/host.ts` narrows through this shape instead,
 * which keeps the subtree self-contained without owning the global.
 */
export interface SiHostWindow {
  selfimpulse?: SelfImpulseBridge
}
