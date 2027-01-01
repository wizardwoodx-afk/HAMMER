/**
 * `rsirals dataset` — generate, validate and inspect the RSIRALS agent
 * training dataset (src/training framework): seeded offline generation from
 * content modules, integrity verification against the sha256 manifest, and
 * dataset statistics. Fully offline + deterministic (no model calls).
 */
import { parseArgs, flagNumber, flagString } from '../../core/utils/args.js';
import { EXIT_OK, EXIT_USAGE, EXIT_VERIFY, usageError } from '../errors.js';
import { makeIo } from '../io.js';
import { buildDataset } from '../../training/pipeline.js';
import { resolveTrainingDatasetRootDetailed } from '../../training/dataset-root.js';
import { loadDataset, verifyDatasetIntegrity } from '../../training/export/reader.js';
import { computeDatasetStats } from '../../training/stats/compute.js';
import { renderStatsText, statsToJson } from '../../training/stats/render.js';
import { DEFAULT_SPLIT_FRACTIONS, SPLIT_NAMES, type SplitFractions } from '../../training/export/splits.js';
import { DATASET_CATEGORIES, DATASET_MODES, type DatasetCategory, type DatasetMode } from '../../training/schema.js';

export const DATASET_HELP = `rsirals dataset — training dataset generate/validate/stats

Usage:
  rsirals dataset generate [--out datasets/demo] [--seed 42] [--count 200]
                           [--categories c1,c2] [--modes personal,enterprise]
                           [--splits 0.8,0.1,0.1] [--json]
  rsirals dataset validate [<dir>] [--root <dir>] [--json]
  rsirals dataset stats [<dir>] [--root <dir>] [--json]
  rsirals dataset root [--json]

Generate options:
  --out <dir>        Output directory (default datasets/run).
  --seed <s>         Deterministic seed (string or number; default 42).
  --count <n>        Cap accepted records (deterministic category-major selection).
  --categories <cs>  Comma list among: ${DATASET_CATEGORIES.join(', ')}.
  --modes <ms>       Comma list among: personal, enterprise.
  --splits <sv>      Either fractions train,val,test (e.g. 0.8,0.1,0.1) or the
                     split names to emit (default train,val,test with 0.8/0.1/0.1).
  --root <dir>       Dataset directory for validate/stats (alternative to <dir>).
  --json             Machine-readable output.

Validate verifies every manifest file (sha256, bytes, record counts) and
re-parses all records through the dataset schema; tampering exits 3.
Stats renders category/mode/difficulty histograms, token estimates, rubric
coverage, diversity metrics and quality-check pass rates.
Root prints the resolved dataset directory: explicit --root, then
RSIRALS_DATASET_ROOT, then rsirals.dataset.json, then the RSIRALS archive copy
when present. The multi-MB JSONL corpus is not vendored into this repository.
`;

/** Parse the --splits flag: fractions ("0.8,0.1,0.1") or split names. */
function parseSplitsFlag(value: string): SplitFractions {
  const parts = value.split(',').map((p) => p.trim()).filter((p) => p.length > 0);
  if (parts.length === 0) throw usageError('--splits needs at least one value');
  if (parts.every((p) => /^(\d+\.?\d*|\.\d+)$/.test(p))) {
    const [train, val, test] = parts.map(Number);
    if (parts.length !== 3 || train === undefined || val === undefined || test === undefined) {
      throw usageError('--splits fractions need exactly three values: train,val,test');
    }
    if (Math.abs(train + val + test - 1) > 1e-9) {
      throw usageError(`--splits fractions must sum to 1 (got ${train + val + test})`);
    }
    return { train, val, test };
  }
  const names = parts.map((p) => p.toLowerCase());
  for (const name of names) {
    if (!(SPLIT_NAMES as readonly string[]).includes(name)) {
      throw usageError(`unknown split '${name}' (choose from ${SPLIT_NAMES.join(', ')})`);
    }
  }
  if (!names.includes('train')) throw usageError('--splits must include the train split');
  return DEFAULT_SPLIT_FRACTIONS;
}

function parseEnumList<T extends string>(raw: string, allowed: readonly T[], flag: string): T[] {
  const values = raw.split(',').map((v) => v.trim()).filter((v) => v.length > 0);
  for (const value of values) {
    if (!(allowed as readonly string[]).includes(value)) {
      throw usageError(`unknown ${flag} '${value}' (choose from ${allowed.join(', ')})`);
    }
  }
  return values as T[];
}

async function cmdGenerate(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, {
    known: ['out', 'seed', 'count', 'categories', 'modes', 'splits', 'json', 'help'],
    valueFlags: ['out', 'seed', 'count', 'categories', 'modes', 'splits'],
    numberFlags: ['count'],
    aliases: { h: 'help' },
  });
  const io = makeIo(parsed.flags.json === true);
  if (parsed.flags.help) {
    io.write(DATASET_HELP);
    return EXIT_OK;
  }
  if (parsed.unknown.length > 0) {
    throw usageError(`unknown flags: ${parsed.unknown.join(', ')}`);
  }
  const out = flagString(parsed.flags, 'out', 'datasets/run');
  const seed = flagString(parsed.flags, 'seed', '42');
  const count = flagNumber(parsed.flags, 'count', 0);
  const categoriesRaw = flagString(parsed.flags, 'categories', '');
  const modesRaw = flagString(parsed.flags, 'modes', '');
  const splitsRaw = flagString(parsed.flags, 'splits', '');

  const categories = categoriesRaw ? parseEnumList<DatasetCategory>(categoriesRaw, DATASET_CATEGORIES, '--categories') : undefined;
  const modes = modesRaw ? parseEnumList<DatasetMode>(modesRaw, DATASET_MODES, '--modes') : undefined;
  const splits = splitsRaw ? parseSplitsFlag(splitsRaw) : DEFAULT_SPLIT_FRACTIONS;

  const result = await buildDataset({
    outDir: out,
    seed,
    categories,
    modes,
    maxRecords: count > 0 ? count : undefined,
    splits,
  });
  io.print({
    command: 'dataset generate',
    out: result.dir,
    datasetId: result.manifest.datasetId,
    seed,
    records: result.records.length,
    pairs: result.pairs.length,
    quarantined: result.quarantines.length,
    splits: {
      train: result.splitRecords.train.length,
      val: result.splitRecords.val.length,
      test: result.splitRecords.test.length,
    },
    files: result.files.length,
  });
  return EXIT_OK;
}

async function cmdValidate(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, {
    known: ['json', 'help', 'root'],
    valueFlags: ['root'],
    aliases: { h: 'help' },
  });
  const io = makeIo(parsed.flags.json === true);
  if (parsed.flags.help) {
    io.write(DATASET_HELP);
    return EXIT_OK;
  }
  const dir = parsed.positionals[0] ?? flagString(parsed.flags, 'root', '');
  if (!dir) throw usageError('rsirals dataset validate <dir> — missing directory');
  const check = await verifyDatasetIntegrity(dir);
  if (!check.ok) {
    io.print({
      command: 'dataset validate',
      dir,
      ok: false,
      issues: check.issues.map((i) => ({ kind: i.kind, file: i.file, message: i.message })),
    });
    return EXIT_VERIFY;
  }
  // Integrity is fine — re-parse records through the schema (catches
  // structurally-valid-JSON but schema-invalid content).
  const loaded = await loadDataset(dir);
  io.print({
    command: 'dataset validate',
    dir,
    ok: true,
    datasetId: loaded.manifest.datasetId,
    files: check.manifest?.files.length ?? 0,
    records: loaded.records.length,
    pairs: loaded.pairs.length,
    quarantined: loaded.quarantines.length,
  });
  return EXIT_OK;
}

async function cmdStats(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, {
    known: ['json', 'help', 'root'],
    valueFlags: ['root'],
    aliases: { h: 'help' },
  });
  const io = makeIo(parsed.flags.json === true);
  if (parsed.flags.help) {
    io.write(DATASET_HELP);
    return EXIT_OK;
  }
  const dir = parsed.positionals[0] ?? flagString(parsed.flags, 'root', '');
  if (!dir) throw usageError('rsirals dataset stats <dir> — missing directory');
  const loaded = await loadDataset(dir);
  const stats = computeDatasetStats(loaded.records, loaded.pairs);
  if (io.json) {
    io.print({ command: 'dataset stats', dir, stats: statsToJson(stats) });
  } else {
    io.write(renderStatsText(stats));
  }
  return EXIT_OK;
}

/** `rsirals dataset root` — print the resolved dataset directory. */
async function cmdRoot(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv, {
    known: ['json', 'help'],
    aliases: { h: 'help' },
  });
  const io = makeIo(parsed.flags.json === true);
  if (parsed.flags.help) {
    io.write(DATASET_HELP);
    return EXIT_OK;
  }
  const resolved = await resolveTrainingDatasetRootDetailed();
  io.print({ command: 'dataset root', root: resolved.root, source: resolved.source });
  return EXIT_OK;
}

/** `rsirals dataset <subcommand>` entrypoint. */
export async function cmdDataset(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv;
  switch (sub) {
    case 'generate':
      return cmdGenerate(rest);
    case 'validate':
      return cmdValidate(rest);
    case 'stats':
      return cmdStats(rest);
    case 'root':
      return cmdRoot(rest);
    case undefined:
    case 'help':
    case '--help':
    case '-h': {
      const io = makeIo(false);
      io.write(DATASET_HELP);
      return sub === undefined ? EXIT_USAGE : EXIT_OK;
    }
    default:
      throw usageError(`unknown dataset subcommand '${sub}' (use generate, validate, stats or root)`);
  }
}
