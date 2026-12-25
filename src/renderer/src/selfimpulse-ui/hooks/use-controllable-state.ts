import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * SelfImpulse — controllable state.
 *
 * The single merge point for controlled and uncontrolled props across
 * the catalog (menus stay open via the parent, dialogs manage themselves).
 * Controlled `value` wins whenever it is defined; otherwise the internal
 * state (seeded by `defaultValue`) drives. Every transition is reported
 * through `onChange` so parents can mirror it in their own state.
 */

export interface UseControllableStateOptions<T> {
  /** Controlled value — takes precedence over `defaultValue` while defined. */
  value?: T
  /** Initial internal value (or lazy initializer) when uncontrolled. */
  defaultValue: T | (() => T)
  /** Invoked with every accepted transition, controlled or not. */
  onChange?: (next: T) => void
}

/** Updater accepted by the returned setter — plain value or reducer. */
export type ControllableUpdater<T> = T | ((previous: T) => T)

export type SetControllableState<T> = (next: ControllableUpdater<T>) => void

export function useControllableState<T>(
  options: UseControllableStateOptions<T>
): [T, SetControllableState<T>] {
  const { value, defaultValue, onChange } = options
  const isControlled = value !== undefined

  const [internal, setInternal] = useState<T>(() => {
    if (value !== undefined) return value
    // Generic unions cannot be narrowed by `typeof`, so a single scoped
    // cast resolves the documented lazy-initializer overload.
    if (typeof defaultValue === 'function') return (defaultValue as () => T)()
    return defaultValue
  })

  // Mirror of the last committed value so functional updaters resolve
  // against fresh state even when several setters fire in one tick.
  const stateRef = useRef<T>(internal)
  useEffect(() => {
    if (isControlled) stateRef.current = value
  }, [isControlled, value])

  const setState = useCallback<SetControllableState<T>>(
    (next) => {
      const resolved =
        typeof next === 'function' ? (next as (previous: T) => T)(stateRef.current) : next
      stateRef.current = resolved
      if (!isControlled) setInternal(resolved)
      onChange?.(resolved)
    },
    [isControlled, onChange, value]
  )

  return [isControlled ? value : internal, setState]
}
