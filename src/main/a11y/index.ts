/**
 * SelfImpulse — the accessibility engine barrel.
 *
 * Zero-screenshot OS control: the unified tree, the platform bridges
 * (AT-SPI / UIA / AX / DOM), the planner, the vision-grounding fallback,
 * the batch inspector and the manager that binds them.
 */
export * from './tree'
export * from './dbus'
export * from './atspi'
export * from './uia'
export * from './axapi'
export * from './dombridge'
export * from './planner'
export * from './visionground'
export * from './batch'
export * from './manager'
