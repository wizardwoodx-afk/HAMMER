// Budget validation and UTC window bounds for the insights module.

import {
  dayStartUtc,
  monthStartUtc,
  type FactKind,
  type Millis,
} from './types';

export const BUDGET_SCOPES = Object.freeze(['global', 'actor', 'objective'] as const);
export type BudgetScope = (typeof BUDGET_SCOPES)[number];

export const BUDGET_WINDOWS = Object.freeze(['day', 'month', 'total'] as const);
export type BudgetWindow = (typeof BUDGET_WINDOWS)[number];

export const BUDGET_ACTIONS = Object.freeze(['warn', 'block'] as const);
export type BudgetAction = (typeof BUDGET_ACTIONS)[number];

export interface BudgetInput {
  readonly scope: BudgetScope;
  readonly scopeId?: string;
  readonly limitUsd: number;
  readonly window: BudgetWindow;
  readonly action: BudgetAction;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

/** Validate a budget input without throwing. */
export function validateBudgetInput(
  input: BudgetInput,
): ValidationResult<Required<Omit<BudgetInput, 'scopeId' | 'id'>> & { readonly scopeId: string | null }> {
  if (!BUDGET_SCOPES.includes(input.scope)) {
    return {
      ok: false,
      error: `unknown scope "${String(input.scope)}" (expected one of: ${BUDGET_SCOPES.join(', ')})`,
    };
  }
  if (!BUDGET_WINDOWS.includes(input.window)) {
    return {
      ok: false,
      error: `unknown window "${String(input.window)}" (expected one of: ${BUDGET_WINDOWS.join(', ')})`,
    };
  }
  if (!BUDGET_ACTIONS.includes(input.action)) {
    return {
      ok: false,
      error: `unknown action "${String(input.action)}" (expected one of: ${BUDGET_ACTIONS.join(', ')})`,
    };
  }
  if (typeof input.limitUsd !== 'number' || !Number.isFinite(input.limitUsd) || input.limitUsd <= 0) {
    return { ok: false, error: 'limitUsd must be a finite number > 0' };
  }
  const scopeId =
    input.scope === 'global'
      ? null
      : typeof input.scopeId === 'string' && input.scopeId.trim().length > 0
        ? input.scopeId.trim()
        : null;
  if (input.scope !== 'global' && scopeId === null) {
    return { ok: false, error: `scopeId is required for scope "${input.scope}"` };
  }
  return {
    ok: true,
    value: {
      scope: input.scope,
      scopeId,
      limitUsd: input.limitUsd,
      window: input.window,
      action: input.action,
    },
  };
}

/** Budget window bounds ending at `now`. Lifetime windows include adjustments. */
export function budgetWindowBounds(
  window: BudgetWindow,
  now: Millis,
): { readonly from: Millis; readonly to: Millis } {
  switch (window) {
    case 'day':
      return { from: dayStartUtc(now), to: now };
    case 'month':
      return { from: monthStartUtc(now), to: now };
    case 'total':
      return { from: 0, to: now };
  }
}

/** Ledger kinds counted toward a budget window. */
export function spendKindsFor(window: BudgetWindow): readonly FactKind[] {
  return window === 'total' ? ['model', 'adjustment'] : ['model'];
}
