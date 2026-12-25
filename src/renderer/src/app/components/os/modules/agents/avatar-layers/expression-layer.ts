/* ============================================================================
   AGENTS module - the expression layer
   ----------------------------------------------------------------------------
   The face's second layer: which pose the base creature holds. The reference
   vocabulary for this layer was a twenty-emotion avatar roster (each emotion an
   eye-glyph pair with its own mood tint); the base renderer can hold fourteen
   distinct poses, so each mood below names one of them. The roster is the
   mapping table - the seed picks a mood, the mood carries the pose - so a later
   pose can be added without the seed arithmetic moving.
   ========================================================================= */

import {
  happy,
  idle,
  love,
  mad,
  sad,
  scared,
  shy,
  sick,
  sleepy,
  smug,
  surprised,
  thinking,
  unsure,
  wink,
  type Expression,
} from "../../../../blobatar/expression";
import { layerIndex } from "./seed";

export interface AvatarExpressionDef {
  readonly id: string;
  readonly label: string;
  readonly expression: Expression;
}

/** The fourteen moods, each holding one distinct base pose. */
export const AVATAR_EXPRESSIONS: readonly AvatarExpressionDef[] = [
  { id: "steady", label: "Steady", expression: idle },
  { id: "bright", label: "Bright", expression: happy },
  { id: "hushed", label: "Hushed", expression: sad },
  { id: "fierce", label: "Fierce", expression: mad },
  { id: "alert", label: "Alert", expression: surprised },
  { id: "droll", label: "Droll", expression: wink },
  { id: "dozing", label: "Dozing", expression: sleepy },
  { id: "sly", label: "Sly", expression: smug },
  { id: "puzzled", label: "Puzzled", expression: unsure },
  { id: "wary", label: "Wary", expression: scared },
  { id: "tender", label: "Tender", expression: love },
  { id: "bashful", label: "Bashful", expression: shy },
  { id: "queasy", label: "Queasy", expression: sick },
  { id: "pondering", label: "Pondering", expression: thinking },
];

/** The mood one seed holds. */
export function expressionForSeed(seed: string): AvatarExpressionDef {
  return (
    AVATAR_EXPRESSIONS[layerIndex(seed, "expression", AVATAR_EXPRESSIONS.length)] ??
    AVATAR_EXPRESSIONS[0]
  );
}
