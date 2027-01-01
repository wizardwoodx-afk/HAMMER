import { describe, expect, it } from 'vitest';
import { ok, err, engineError, ErrorCode, RiskLevel } from '@co-think/shared-contracts';
import {
  ComputerDriver,
  DEFAULT_COMPUTER_USE_OPTIONS,
  SimulatedDesktop,
  probeBackend,
  selectDesktopBackend,
} from '@co-think/computer-use';
import type { ComputerAction, DesktopBackend, ScreenState } from '@co-think/computer-use';

function screen(windowTitle: string): ScreenState {
  return {
    at: 0,
    width: 1280,
    height: 800,
    appName: 'Notes',
    windowTitle,
    visibleText: ['Shopping list', 'milk'],
    elements: [
      {
        id: 'el-save',
        role: 'button',
        label: 'Save',
        region: { x: 40, y: 700, width: 90, height: 34 },
        enabled: true,
        hint: 'save button',
      },
    ],
    pointer: { x: 640, y: 400 },
    locked: false,
  };
}

function fakeBackend(state: ScreenState): DesktopBackend {
  return {
    capabilities: ['read', 'click'],
    readScreen: async () => ok(state),
    perform: async (action: ComputerAction) => ok(`did ${action.type}`),
  };
}

describe('ComputerDriver', () => {
  it('classifies action risk levels and defaults unknown actions to High', () => {
    expect(ComputerDriver.riskFor({ type: 'move', to: { x: 1, y: 2 } })).toBe(RiskLevel.None);
    expect(ComputerDriver.riskFor({ type: 'screenshot' })).toBe(RiskLevel.Low);
    expect(ComputerDriver.riskFor({ type: 'click', target: 'Save' })).toBe(RiskLevel.Low);
    expect(ComputerDriver.riskFor({ type: 'type', text: 'hi' })).toBe(RiskLevel.Medium);
    expect(ComputerDriver.riskFor({ type: 'launch', app: 'x' })).toBe(RiskLevel.Medium);
    expect(ComputerDriver.riskFor({ type: 'mystery' } as unknown as ComputerAction)).toBe(RiskLevel.High);
    expect(DEFAULT_COMPUTER_USE_OPTIONS.forbiddenZones.length).toBe(4);
  });

  it('journals actions against a simulated backend', async () => {
    const driver = new ComputerDriver(new SimulatedDesktop());
    expect((await driver.readScreen()).ok).toBe(true);
    const clicked = await driver.execute({ type: 'click', target: 'Save' });
    expect(clicked.ok).toBe(true);
    if (clicked.ok) {
      expect(clicked.value.outcome).toBe('ok');
      expect(clicked.value.riskLevel).toBe(RiskLevel.Low);
      expect(clicked.value.undoHint).toContain('navigate back');
    }
    expect(driver.actionCount).toBe(1);
    expect(driver.actionLog()[0].action.type).toBe('click');
    expect(driver.diagnostics().ok).toBe(1);
  });

  it('hard-blocks forbidden zones and locked screens', async () => {
    const blocked = new ComputerDriver(fakeBackend(screen('Banking — login')));
    const result = await blocked.execute({ type: 'click', target: 'Save' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe(ErrorCode.PermissionDenied);
    expect(blocked.diagnostics().blocked).toBe(1);

    const lockedState = { ...screen('Notes'), locked: true };
    const locked = new ComputerDriver(fakeBackend(lockedState));
    expect((await locked.execute({ type: 'click', target: 'Save' })).ok).toBe(false);
  });

  it('fuzzy-finds elements and computes region centers', async () => {
    const driver = new ComputerDriver(fakeBackend(screen('Notes')));
    await driver.readScreen();
    expect(driver.findElement('sav')?.id).toBe('el-save');
    expect(driver.findElement('missing')).toBeNull();
    expect(ComputerDriver.centerOf({ x: 0, y: 0, width: 10, height: 20 })).toEqual({ x: 5, y: 10 });
  });
});

describe('desktop selection', () => {
  it('prefers a host backend, otherwise selects a simulator deterministically', () => {
    const host = fakeBackend(screen('Notes'));
    const hostPick = selectDesktopBackend({ hostBackend: host, localFirst: false });
    expect(hostPick.ok).toBe(true);
    if (hostPick.ok) {
      expect(hostPick.value.kind).toBe('host');
      expect(hostPick.value.backend).toBe(host);
    }

    const local = selectDesktopBackend({ localFirst: true });
    if (local.ok) expect(local.value.kind).toBe('simulated');

    const remote = selectDesktopBackend({ localFirst: false, deviceDesktopDeviceId: 'desk-7' });
    if (remote.ok) {
      expect(remote.value.kind).toBe('simulated');
      expect(remote.value.reason).toContain('desk-7');
    }
  });

  it('probes a backend capability handshake', async () => {
    const good = await probeBackend(fakeBackend(screen('Notes')));
    expect(good.ok).toBe(true);
    if (good.ok) expect(good.value).toEqual(['read', 'click']);

    const badBackend: DesktopBackend = {
      capabilities: [],
      readScreen: async () => err(engineError('test', ErrorCode.Unavailable, 'offline')),
      perform: async () => err(engineError('test', ErrorCode.Unavailable, 'offline')),
    };
    expect((await probeBackend(badBackend)).ok).toBe(false);
  });
});
