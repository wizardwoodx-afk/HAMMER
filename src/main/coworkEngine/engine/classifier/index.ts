/**
 * Classifier module barrel — deterministic file classification.
 *
 * Public surface, grouped (explicit named exports only, CONVENTIONS §8):
 * - **Pipeline**: {@link classifyFile}, {@link scanSensitivity}.
 * - **Tree scan**: {@link classifyTree} (+ defaults, ignored-dir set).
 * - **Sensitivity**: {@link scanText}, {@link scanFilename},
 *   {@link sensitivityLevel}, {@link sortFindingsBySeverity}, registry and
 *   scan limits.
 * - **Detectors & helpers**: entropy, Luhn, IBAN mod-97, masking, the
 *   {@link Detector} contract, detector lists.
 * - **Magic bytes / shebang / language**: {@link detectMagicBytes},
 *   {@link parseShebang}, {@link detectLanguageFromContent}.
 * - **Catalog**: {@link lookupCatalog}, size helpers, merged catalog.
 * - **Types**: every contract type from `./types`.
 *
 * Pure module: no Node/Bun imports, no environment access (CONVENTIONS §1);
 * the ONLY world-touching entry point is {@link classifyTree}, which goes
 * through the injected `HostFs` port.
 */

// -- pipeline -------------------------------------------------------------------

export { classifyFile, scanSensitivity } from "./classify";

// -- tree scan --------------------------------------------------------------------

export { classifyTree, IGNORED_DIRECTORIES, DEFAULT_MAX_ENTRIES, DEFAULT_MAX_DEPTH, DEFAULT_MAX_FILE_BYTES } from "./treeScan";

// -- sensitivity pipeline ------------------------------------------------------------

export { scanText, scanFilename, sensitivityLevel, sortFindingsBySeverity, DETECTORS, MAX_TEXT_SCAN_BYTES, DEFAULT_MAX_MATCHES_PER_DETECTOR } from "./sensitivity";
export type { ScanTextOptions } from "./sensitivity";

// -- detector contracts & validators ---------------------------------------------------

export type { Detector, ScanContext } from "./sensitivityCore";
export { shannonEntropy, luhnValid, ibanMod97Valid, creditCardBrand, maskSecret, isPlaceholderValue, severityRank, maxSeverity } from "./sensitivityCore";
export { SECRET_DETECTORS } from "./sensitivitySecrets";
export { PII_DETECTORS } from "./sensitivityPii";

// -- magic bytes / shebang / language ------------------------------------------------------

export { detectMagicBytes } from "./magicBytes";
export type { MagicMatch } from "./magicBytes";
export { parseShebang } from "./shebang";
export type { ShebangInfo } from "./shebang";
export { detectLanguageFromContent } from "./languageDetect";
export type { LanguageGuess } from "./languageDetect";

// -- catalog ---------------------------------------------------------------------------------

export { lookupCatalog, catalogSize, EXTENSION_CATALOG, EXTENSION_CATALOG_SIZE, normalizeName, baseName, extensionOf, matchSpecialName, matchCompoundSuffix, COMPOUND_SUFFIX_RULES } from "./extensions";
export type { CompoundSuffixRule, CompoundOverride } from "./extensions";
export { SPECIAL_NAME_RULES } from "./specialNames";
export type { SpecialNameRule } from "./specialNames";
export { TEXT_EXTENSIONS } from "./extensionsCatalog";
export { BINARY_EXTENSIONS } from "./extensionsCatalogBinary";
export { BIP39_WORDS, BIP39_WORD_COUNT, allBip39Words } from "./bip39Words";

// -- byte utilities ------------------------------------------------------------------------------

export { utf8Encode, utf8Decode, byteStats } from "./bytes";
export type { ByteStats } from "./bytes";

// -- contract types --------------------------------------------------------------------------------

export type {
  FileCategory,
  FileRole,
  TextBinary,
  SensitivityLevel,
  Severity,
  SensitivityKind,
  SensitivityMatch,
  SensitivityFinding,
  SensitivityReport,
  FileClassification,
  ClassifyInput,
  CatalogEntry,
  CatalogMatch,
  CatalogMatchKind,
  CategoryCount,
  TreeTotals,
  TreeFinding,
  ClassifyTreeOptions,
  TreeReport,
} from "./types";
