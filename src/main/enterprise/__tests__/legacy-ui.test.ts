/**
 * SelfImpulse Enterprise Agent Platform
 * src/__tests__/legacy-ui.test.ts
 */

import { test } from 'vitest';
import * as assert from 'node:assert/strict';

import { LegacyUiExecutor } from '../observability/shadow-agents.js';

test('legacy UI executor runs scripts step by step and catches drift', async () => {
  const executor = new LegacyUiExecutor();
  executor.registerScript({
    scriptId: 'sap-invoice-approve',
    app: 'sap-gui-web',
    steps: [
      { stepId: 'open', action: 'click', target: 'menu.finance' },
      { stepId: 'read-total', action: 'read', target: 'invoice.total' },
    ],
    verifySteps: [{ stepId: 'verify', action: 'read', target: 'status' }],
  });
  executor.bindAppSignature('sap-gui-web', 'sig-v1');
  assert.equal(executor.verifyAppSignature('sap-gui-web', 'sig-v1').ok, true);
  assert.equal(executor.verifyAppSignature('sap-gui-web', 'sig-v2').ok, false);
  const result = await executor.execute('sap-invoice-approve', async (step) => {
    if (step.action === 'read') return { ok: true, stepId: step.stepId, readText: 'EUR 4.500,00' };
    return { ok: true, stepId: step.stepId };
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.reads, ['EUR 4.500,00']);
});

test('legacy UI executor stops on APP_CHANGED', async () => {
  const executor = new LegacyUiExecutor();
  executor.registerScript({
    scriptId: 'oracle-form',
    app: 'oracle-forms-web',
    steps: [
      { stepId: 's1', action: 'click', target: 'btn1' },
      { stepId: 's2', action: 'click', target: 'btn2' },
    ],
    verifySteps: [],
  });
  const result = await executor.execute('oracle-form', async (step) =>
    step.stepId === 's1' ? { ok: true, stepId: step.stepId } : { ok: false, stepId: step.stepId, code: 'APP_CHANGED', detail: 'DOM drifted' },
  );
  assert.equal(result.ok, false);
});
