/**
 * SelfImpulse — shared component infrastructure barrel.
 *
 * The four pillars every overlay, form and data component is built
 * on: variant composition, the layer ladder, a11y primitives, and
 * anchor positioning. Import from here; never deep-import the files.
 */

export { variant, classes } from './variant'
export type { VariantConfig, VariantPropsOf, ClassValue } from './variant'

export {
  LAYER,
  Portal,
  Presence,
  Scrim,
  useScrollLock,
  useModalAria,
  useLayerCount,
  layerStyle
} from './layer'
export type { LayerName, PortalProps, PresenceProps, ScrimProps } from './layer'

export {
  focusableIn,
  trapFocus,
  useFocusTrap,
  matchTypeahead,
  useTypeahead,
  useRovingTabIndex,
  liveRegion,
  mergeRefs
} from './a11y'
export type { RovingOptions } from './a11y'

export { computePopper, usePopper } from './popper'
export type { Placement, PopperGeometry, PopperInput, UsePopperOptions, PopperState } from './popper'

export {
  FloatingSurface,
  ModalSurface,
  SheetSurface,
  useDismiss,
  useFloatingPosition
} from './overlay'
export type {
  FloatingSurfaceProps,
  ModalSurfaceProps,
  SheetSurfaceProps,
  SheetSide,
  UseDismissOptions
} from './overlay'
