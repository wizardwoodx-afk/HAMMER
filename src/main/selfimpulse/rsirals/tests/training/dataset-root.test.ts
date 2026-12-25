// Spec: dataset-root resolution for the offline training pipeline - explicit
// option wins over env and config, a configured-but-missing root is an honest
// typed error (never a silent fallback), the canonical archive copy is used as
// the default only when it exists, and the multi-MB corpus stays out of repo.
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DATASET_CONFIG_FILE,
  DATASET_ROOT_ENV,
  DEFAULT_TRAINING_DATASET_ROOT,
  resolveTrainingDatasetRoot,
  resolveTrainingDatasetRootDetailed,
} from '../../src/training/dataset-root.js';
import { DatasetRootError } from '../../src/training/errors.js';

describe('training dataset root resolution', () => {
  let dir: string;
  let rootA: string;
  let rootB: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'rsirals-dataset-root-'));
    rootA = join(dir, 'root-a');
    rootB = join(dir, 'root-b');
    await mkdir(rootA, { recursive: true });
    await mkdir(rootB, { recursive: true });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('prefers an explicit root over env and config', async () => {
    const configPath = join(dir, 'cfg.json');
    await writeFile(configPath, JSON.stringify({ datasetRoot: rootB }));
    const resolved = await resolveTrainingDatasetRootDetailed({
      root: rootA,
      env: { [DATASET_ROOT_ENV]: rootB },
      configPath,
      cwd: dir,
    });
    expect(resolved).toEqual({ root: rootA, source: 'option' });
  });

  it('uses the env var when no explicit root is given', async () => {
    const resolved = await resolveTrainingDatasetRootDetailed({
      env: { [DATASET_ROOT_ENV]: rootB },
      cwd: dir,
    });
    expect(resolved).toEqual({ root: rootB, source: 'env' });
  });

  it('reads datasetRoot from an explicit config file', async () => {
    const configPath = join(dir, 'cfg.json');
    await writeFile(configPath, JSON.stringify({ datasetRoot: rootA }));
    expect(await resolveTrainingDatasetRoot({ env: {}, configPath, cwd: dir })).toBe(rootA);
  });

  it('reads datasetRoot from rsirals.dataset.json in the CWD', async () => {
    await writeFile(join(dir, DATASET_CONFIG_FILE), JSON.stringify({ datasetRoot: rootB }));
    const resolved = await resolveTrainingDatasetRootDetailed({ env: {}, cwd: dir });
    expect(resolved).toEqual({ root: rootB, source: 'config' });
  });

  it('fails honestly when a configured root is missing (no silent fallback)', async () => {
    const missing = join(dir, 'does-not-exist');
    const error = await resolveTrainingDatasetRoot({ root: missing, env: {}, cwd: dir }).then(
      () => null,
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(DatasetRootError);
    expect((error as DatasetRootError).code).toBe('DATASET_ROOT_UNAVAILABLE');
    expect((error as DatasetRootError).message).toContain(missing);
  });

  it('rejects a config file that is not valid JSON', async () => {
    const configPath = join(dir, 'broken.json');
    await writeFile(configPath, '{not json');
    await expect(resolveTrainingDatasetRoot({ env: {}, configPath, cwd: dir })).rejects.toBeInstanceOf(DatasetRootError);
  });

  it('rejects a config file without a datasetRoot string', async () => {
    const configPath = join(dir, 'empty.json');
    await writeFile(configPath, JSON.stringify({ somethingElse: true }));
    await expect(resolveTrainingDatasetRoot({ env: {}, configPath, cwd: dir })).rejects.toThrow(/datasetRoot/);
  });

  it('defaults to the archive copy when present, otherwise reports what was checked', async () => {
    if (existsSync(DEFAULT_TRAINING_DATASET_ROOT)) {
      expect(await resolveTrainingDatasetRoot({ env: {}, cwd: dir })).toBe(DEFAULT_TRAINING_DATASET_ROOT);
    } else {
      await expect(resolveTrainingDatasetRoot({ env: {}, cwd: dir })).rejects.toThrow(/DEFAULT|not found/);
    }
  });
});
