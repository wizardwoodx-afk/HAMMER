/**
 * SelfImpulse OS — model/sim/wrongspace
 *
 * "Did this land on the right side of the wall?" Both lexicons score the
 * message; the higher-scoring space wins, and the hint is an OFFER only —
 * "This looks personal. Move it to Home?" — never a block, never a
 * content leak: indicators describe lexicon statistics, not words.
 *
 * Content-blind by contract: an indicator says "home-lexicon hit rate
 * 0.40", never what was said. See core/types WrongSpaceHint.
 */

import { HOME_TOKENS, DESK_TOKENS, scoreTokens } from "./lexicon";

/** Which sealed space a message probably belongs to. */
export type LikelySpace = "home" | "desk";

/** Result of guessing the space from lexicon evidence. */
export interface SpaceGuess {
  readonly likelySpace: LikelySpace;
  /** 0..1; near zero means "no signal, keep it here". */
  readonly confidence: number;
  /** Content-blind indicators (lexicon hit rates / margin). */
  readonly indicators: string[];
}

/** Word count of a text (used to normalise the hit rate). */
function wordCount(text: string): number {
  return text.split(/[^a-zA-Z0-9'-]+/).filter(Boolean).length;
}

/**
 * Guess the space a message most likely belongs to, via both lexicons.
 * A total draw or total silence keeps confidence near zero — the caller
 * then simply does nothing (the message stays where the user put it).
 */
export function classifySpace(text: string): SpaceGuess {
  const home = scoreTokens(text, HOME_TOKENS);
  const desk = scoreTokens(text, DESK_TOKENS);
  const homeHits = home.hits.length;
  const deskHits = desk.hits.length;

  if (homeHits === 0 && deskHits === 0) {
    // Neutral: no signal at all — keep it exactly where the user is.
    return { likelySpace: "home", confidence: 0, indicators: [] };
  }

  const likelySpace: LikelySpace = homeHits >= deskHits ? "home" : "desk";
  const total = homeHits + deskHits;
  const margin = Math.abs(homeHits - deskHits);
  const words = Math.max(3, wordCount(text));
  const rate = (hits: number): string => (Math.round((hits / words) * 100) / 100).toFixed(2);

  const indicators: string[] = [
    `home-lexicon hit rate ${rate(homeHits)}`,
    `desk-lexicon hit rate ${rate(deskHits)}`,
    `lexicon margin ${margin}`,
  ];

  const confidence = Math.min(
    0.9,
    (margin / Math.max(1, total)) * 0.6 + Math.min(0.3, total * 0.05)
  );
  return {
    likelySpace,
    confidence: Math.round(confidence * 100) / 100,
    indicators,
  };
}

/**
 * The redirect OFFER text for a suspected wrong-space message. Offer only —
 * the user decides; nothing moves across the wall without explicit approval.
 */
export function redirectOffer(likely: LikelySpace): string {
  return likely === "home"
    ? "This looks personal. Move it to Home?"
    : "This looks like work. Move it to Desk?";
}
