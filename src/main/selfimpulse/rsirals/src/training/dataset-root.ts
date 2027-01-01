/**
 * Dataset-root resolution for the offline training pipeline.
 *
 * The canonical `agent-training-v1` corpus (21 JSONL/JSON artifacts, tens of
 * megabytes) is deliberately NOT vendored into the SelfImpulse repository.
 * The canonical copy lives next to the RSIRALS source archive:
 *   D:\SELFIMPULSE\archive-rsirals-connectors\rsirals\datasets\agent-training-v1
 *
 * The pipeline therefore resolves the dataset root at runtime. The first
 * *configured* source wins and is authoritative (a configured-but-missing
 * root is an error, never silently skipped):
 *   1. an explicit `root` option (programmatic callers / CLI `--root`)
 *   2. `RSIRALS_DATASET_ROOT` in the environment
 *   3. `datasetRoot` in a JSON config file: explicit `configPath`, else
 *      `RSIRALS_DATASET_CONFIG`, else `rsirals.dataset.json` in the CWD when
 *      that file exists
 *   4. the archive default above, only when that directory exists on disk
 * When nothing resolves to an existing directory this throws DatasetRootError
 * naming every checked location and how to point the pipeline at a root - an
 * empty dataset is never returned.
 */
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { DatasetRootError } from './errors.js';

/** Canonical dataset location next to the RSIRALS source archive. */
export const DEFAULT_TRAINING_DATASET_ROOT =
  'D:\\SELFIMPULSE\\archive-rsirals-connectors\\rsirals\\datasets\\agent-training-v1';

/** Environment variable holding an explicit dataset root. */
export const DATASET_ROOT_ENV = 'RSIRALS_DATASET_ROOT';
/** Environment variable pointing at a JSON config file with `datasetRoot`. */
export const DATASET_CONFIG_ENV = 'RSIRALS_DATASET_CONFIG';
/** Config file looked up in the CWD when no explicit config path is given. */
export const DATASET_CONFIG_FILE = 'rsirals.dataset.json';

/** Where a resolved dataset root came from. */
export type DatasetRootSource = 'option' | 'env' | 'config' | 'default';

/** Inputs for dataset-root resolution (all injectable for tests). */
export interface TrainingDatasetRootOptions {
  /** Explicit root (highest precedence). */
  readonly root?: string;
  /** Environment map (defaults to process.env). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Explicit JSON config file path; must exist when given. */
  readonly configPath?: string;
  /** Directory used to look up the default config file (defaults to CWD). */
  readonly cwd?: string;
}

/** A resolved root plus the source that supplied it. */
export interface ResolvedTrainingDatasetRoot {
  readonly root: string;
  readonly source: DatasetRootSource;
}

/** Snapshot process.env as a plain object (mirrors core/config's helper). */
function envSnapshot(): Record<string, string | undefined> {
  if (typeof process === 'undefined' || !process.env) return {};
  return { ...process.env };
}

async function isDirectory(candidate: string): Promise<boolean> {
  try {
    return (await stat(candidate)).isDirectory();
  } catch {
    return false;
  }
}

async function exists(candidate: string): Promise<boolean> {
  try {
    await stat(candidate);
    return true;
  } catch {
    return false;
  }
}

/** Read `datasetRoot` from a JSON config file; typed errors on any problem. */
async function readConfigRoot(configPath: string): Promise<string> {
  let text: string;
  try {
    text = await readFile(configPath, 'utf8');
  } catch (err) {
    throw new DatasetRootError(`dataset config file is not readable: ${configPath}`, {
      configPath,
      cause: err instanceof Error ? err.message : String(err),
    });
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new DatasetRootError(`dataset config file is not valid JSON: ${configPath}`, {
      configPath,
      cause: err instanceof Error ? err.message : String(err),
    });
  }
  const root = typeof value === 'object' && value !== null ? (value as Record<string, unknown>).datasetRoot : undefined;
  if (typeof root !== 'string' || root.trim() === '') {
    throw new DatasetRootError(`dataset config file has no non-empty "datasetRoot" string: ${configPath}`, {
      configPath,
    });
  }
  return root;
}

/**
 * Resolve the training dataset root, reporting which source supplied it.
 * Throws DatasetRootError when a configured root is missing/not a directory,
 * or when nothing is configured and the archive default is absent.
 */
export async function resolveTrainingDatasetRootDetailed(
  options: TrainingDatasetRootOptions = {},
): Promise<ResolvedTrainingDatasetRoot> {
  const env = options.env ?? envSnapshot();
  const cwd = options.cwd ?? process.cwd();
  const check = async (source: DatasetRootSource, raw: string): Promise<ResolvedTrainingDatasetRoot> => {
    const root = path.resolve(cwd, raw);
    if (await isDirectory(root)) return { root, source };
    throw new DatasetRootError(
      `training dataset root from ${source === 'option' ? 'the root option' : source} does not exist or is not a directory: ${root}`,
      { root, source },
    );
  };

  // 1. Explicit option.
  if (options.root !== undefined && options.root.trim() !== '') {
    return check('option', options.root);
  }

  // 2. Environment.
  const envRoot = env[DATASET_ROOT_ENV];
  if (envRoot !== undefined && envRoot.trim() !== '') {
    return check('env', envRoot);
  }

  // 3. Config file: explicit path must exist; the CWD default is optional.
  const explicitConfig = options.configPath ?? env[DATASET_CONFIG_ENV];
  if (explicitConfig !== undefined && explicitConfig.trim() !== '') {
    return check('config', await readConfigRoot(path.resolve(cwd, explicitConfig)));
  }
  const defaultConfig = path.join(cwd, DATASET_CONFIG_FILE);
  if (await exists(defaultConfig)) {
    return check('config', await readConfigRoot(defaultConfig));
  }

  // 4. Archive default, only when present.
  if (await isDirectory(DEFAULT_TRAINING_DATASET_ROOT)) {
    return { root: DEFAULT_TRAINING_DATASET_ROOT, source: 'default' };
  }

  throw new DatasetRootError(
    `training dataset root not found: checked ${DATASET_ROOT_ENV}, ${DATASET_CONFIG_ENV}/${DATASET_CONFIG_FILE} and the archive default ${DEFAULT_TRAINING_DATASET_ROOT}; set ${DATASET_ROOT_ENV} or "datasetRoot" in a dataset config file`,
    { checked: ['env', 'config', 'default'], defaultRoot: DEFAULT_TRAINING_DATASET_ROOT },
  );
}

/** Resolve the training dataset root to an absolute directory path. */
export async function resolveTrainingDatasetRoot(options: TrainingDatasetRootOptions = {}): Promise<string> {
  return (await resolveTrainingDatasetRootDetailed(options)).root;
}
