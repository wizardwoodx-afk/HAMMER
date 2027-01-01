/**
 * Feature gate for the ported SelfImpulse OS core.
 *
 * The core is a library: it is compiled and tested, but it is not wired into
 * the agent runtime until an owner turns SELFIMPULSE_OS_CORE on. Keep it off
 * by default so the shipped desktop behavior cannot change accidentally.
 */

export const OS_CORE_ENV = 'SELFIMPULSE_OS_CORE';
export const OS_CORE_VERSION = '1.0.0';

export type OsCoreEnv = '0' | '1' | 'true' | 'false' | 'on' | 'off';

export function osCoreEnabled(): boolean {
  const raw = process.env[OS_CORE_ENV]?.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'on';
}

export function osCoreStatus(): {
  enabled: boolean;
  version: string;
  wired: boolean;
  note: string;
} {
  return {
    enabled: osCoreEnabled(),
    version: OS_CORE_VERSION,
    wired: false,
    note: 'Ported OS core library; not yet wired into the agent runtime.'
  };
}

export function assertOsCoreEnabled(): void {
  if (!osCoreEnabled()) {
    throw new Error(`OS core is disabled. Set ${OS_CORE_ENV}=1 to enable it.`);
  }
}
