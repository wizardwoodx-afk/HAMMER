/**
 * Skills module public surface (Spec §5.2 U2 — self-growing skill library).
 *
 * Progressive disclosure (Spec §3.2): `match` surfaces name + description
 * only; `hydrate` loads full bodies on demand. The capture pipeline distills
 * successful runs into proposed skills; humans promote or reject them.
 */

// -- contracts ---------------------------------------------------------------
export type {
  CaptureCandidate,
  SkillChange,
  SkillChangeBus,
  SkillEvaluator,
  SkillEvents,
  SkillFile,
  SkillMatch,
  SkillProposalWriter,
  SkillStatus,
  Skills,
  SkillsDeps,
  SkillsDirs,
} from "./types";
export { createSkillChangeBus } from "./types";

// -- format ------------------------------------------------------------------
export {
  joinPath,
  MAX_BODY_CHARS,
  MAX_DESCRIPTION_LENGTH,
  MAX_NAME_LENGTH,
  MAX_SCRIPTS,
  MAX_SCRIPT_LENGTH,
  MAX_WHEN_TO_USE_LENGTH,
  NAME_PATTERN,
  parseSkillMd,
  renderSkillMd,
  isRoundTripStable,
  skillFilePath,
  SKILL_FILE_NAME,
  validateSkillFile,
} from "./parser";

// -- loader ------------------------------------------------------------------
export { candidateToSkillFile, SkillLoader } from "./loader";
export type { SkillDriftEntry, SkillLoadDirReport, SkillLoadFileFailure, SkillLoadReport } from "./loader";

// -- retrieval ---------------------------------------------------------------
export {
  BODY_EMBEDDING_CHARS,
  captureCandidateEmbedding,
  DEFAULT_MATCH_K,
  skillEmbedding,
  SkillRetriever,
} from "./retrieval";

// -- capture -----------------------------------------------------------------
export {
  BLOCKED_PHRASES,
  buildCaptureMessages,
  createStructuralEvaluator,
  createTraceReplayEvaluator,
  DUPLICATE_SIMILARITY_THRESHOLD,
  findBlockedPhrase,
  MAX_ACTIONS_IN_PROMPT,
  ACTION_CLIP_CHARS,
  MAX_CANDIDATES,
  SkillCapture,
  summarizeRunForCapture,
  TRACE_CLIP_CHARS,
} from "./capture";
export type {
  CaptureCandidateOutcome,
  CaptureEventLike,
  CaptureExtraction,
  CaptureInput,
  CaptureReport,
  MinedProcedure,
} from "./capture";

// -- prompt digest -----------------------------------------------------------
export { MAX_SKILLS_IN_PROMPT, skillBodyBlock, skillLine, skillsPromptBlock, SKILLS_BLOCK_HEADER, SKILL_BODY_HEADER } from "./digest";

// -- factory -----------------------------------------------------------------
export { createSkills } from "./createSkills";
