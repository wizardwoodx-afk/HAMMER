/* ============================================================================
   AGENTS module - the layered look
   ----------------------------------------------------------------------------
   One seed grows the whole face:
     1. the silhouette   - the base creature renderer (seed-driven)
     2. the palette      - one of the twelve mineral colours, or the caller's
                           stored colour when given
     3. the expression   - which way the body leans and settles
     4. the coat and eyes - strands and lids, see plush-layer.ts
   Each layer draws from its own salted hash (see seed.ts), so two agents that
   agree on one layer still disagree on the rest.
   ========================================================================= */

import { AVATAR_COLOURS, colourAtIndex, type AvatarColourDef } from "../agent-avatar-data";
import { expressionForSeed, type AvatarExpressionDef } from "./expression-layer";
import { layerIndex } from "./seed";

export interface LayeredLook {
  readonly seed: string;
  /** The mineral colour the body is drawn in (stored colour wins). */
  readonly palette: AvatarColourDef;
  /** The hue the base renderer is pinned to. */
  readonly hue: number;
  readonly expression: AvatarExpressionDef;
}

/**
 * The whole look one seed grows. A stored colour pins the palette layer and
 * nothing else: the body, the coat and the eyes still move with the seed.
 */
export function layeredLook(seed: string, colour?: AvatarColourDef): LayeredLook {
  const palette =
    colour ?? colourAtIndex(layerIndex(seed, "palette", AVATAR_COLOURS.length));
  return { seed, palette, hue: palette.hue, expression: expressionForSeed(seed) };
}
