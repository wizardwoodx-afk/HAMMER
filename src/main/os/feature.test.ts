import { afterEach, describe, expect, it } from 'vitest';
import { OS_CORE_ENV, getOsCore, osCoreEnabled, osCoreStatus } from './index';

const previous = process.env[OS_CORE_ENV];

afterEach(() => {
  if (previous === undefined) delete process.env[OS_CORE_ENV];
  else process.env[OS_CORE_ENV] = previous;
});

describe('ported OS core feature flag', () => {
  it('is disabled by default', () => {
    delete process.env[OS_CORE_ENV];
    expect(osCoreEnabled()).toBe(false);
    expect(getOsCore()).toBeNull();
    expect(osCoreStatus().enabled).toBe(false);
  });

  it('turns the library on when the flag is set', () => {
    process.env[OS_CORE_ENV] = '1';
    expect(osCoreEnabled()).toBe(true);
    expect(getOsCore()).not.toBeNull();
    expect(osCoreStatus().enabled).toBe(true);
    expect(osCoreStatus().wired).toBe(false);
  });
});
