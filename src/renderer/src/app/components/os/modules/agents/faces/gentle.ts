/* ============================================================================
   FACES · GENTLE SETS (round twenty-five)
   ----------------------------------------------------------------------------
   Two curated casts for the two modes, drawn only from gentle parts:

     - Home companions: soft, petty, parble-like little faces for the
       personal agent — plush coats, button eyes, small smiles.
     - Work specialists: professional faces for work agents — clay and
       glaze coats, calm eyes, ties, specs and lanyards.

   They arrive in the picker as the first two rooms ("Home companions" and
   "Work specialists") and back faceForMode(), which deals a mode fitting
   face deterministically from a name.
   ========================================================================= */

import { layerHash } from "../avatar-layers/seed";

export interface GentleFace {
  name: string;
  role: string;
  face: string;
}

/** For the personal agent at home: cute first, petty second, helpful last. */
export const HOME_COMPANIONS: readonly GentleFace[] = [
  { name: "Mochiko", role: "Chief companion", face: "round.plush.bead.smile.bear.none.rose" },
  { name: "Pudina", role: "Comfort lead", face: "squircle.fleece.happy.cat.none.bow.butter" },
  { name: "Tofu", role: "Nap supervisor", face: "bean.plush.sleepy.none.none.none.bone" },
  { name: "Wickett", role: "Cheer captain", face: "pebble.fleece.googly.tongue.antenna.none.sky" },
  { name: "Sorcha", role: "Morning sunshine", face: "cloud.fleece.closed.smile.sprout.none.jade" },
  { name: "Boba", role: "Snack scout", face: "drop.glaze.wink.smile.none.blossom.coral" },
  { name: "Misuni", role: "Story keeper", face: "egg.knit.drowsy.cat.floppy.none.clay" },
  { name: "Pico", role: "Mood lifter", face: "heart.plush.spark.smile.none.none.orchid" },
  { name: "Wafers", role: "Hug dispenser", face: "bell.fleece.happy.oh.bunny.none.saffron" },
  { name: "Norina", role: "Garden buddy", face: "round.velvet.sleepy.smile.cat.none.moss" },
  { name: "Momie", role: "Pebble pal", face: "gumdrop.fleece.bead.cat.tuft.none.persimmon" },
  { name: "Suki", role: "Tea companion", face: "loaf.plush.wink.tongue.none.scarf.teal" },
  { name: "Piko", role: "Blanket fort engineer", face: "clover.knit.closed.smile.none.beanie.fern" },
  { name: "Yuki", role: "Stargazing buddy", face: "star.frost.twinkle.none.none.none.iris" },
];

/** For work agents: calm, competent, dressed for the room they walk into. */
export const WORK_SPECIALISTS: readonly GentleFace[] = [
  { name: "Vance", role: "Chief of staff", face: "arch.clay.slit.none.none.tie.slate" },
  { name: "Priya", role: "Research lead", face: "round.glaze.dot.line.none.specs.cobalt" },
  { name: "Marcus", role: "Ops manager", face: "hex.glossy.square.none.none.lanyard.teal" },
  { name: "Elena", role: "Design reviewer", face: "egg.glaze.closed.smile.none.square.rose" },
  { name: "Tomas", role: "Data analyst", face: "pebble.clay.diamond.line.none.specs.ink" },
  { name: "Nadia", role: "Support lead", face: "bell.glaze.sleepy.line.none.headset.wine" },
  { name: "Rohan", role: "Inbox wrangler", face: "squircle.frost.shine.none.none.collar.jade" },
  { name: "Grace", role: "Calendar keeper", face: "pill.clay.half.smirk.none.headset.ash" },
  { name: "Felix", role: "QA scout", face: "gem.glaze.spark.line.none.square.moss" },
  { name: "Ines", role: "Comms writer", face: "flower.clay.lash.line.none.specs.plum" },
  { name: "Omar", role: "Finance hand", face: "shield.glossy.slit.none.none.tie.cocoa" },
  { name: "Sana", role: "People ops", face: "cloud.clay.dot.smile.none.lanyard.iris" },
  { name: "Victor", role: "Release captain", face: "loaf.glossy.shine.line.none.visor.slate" },
  { name: "Mira", role: "Meeting scribe", face: "bean.glaze.closed.none.none.specs.teal" },
];

export type FaceMode = "home" | "work";

/** The curated set a mode draws from. */
export function gentleSetForMode(mode: FaceMode): readonly GentleFace[] {
  return mode === "home" ? HOME_COMPANIONS : WORK_SPECIALISTS;
}

/**
 * The face a name is dealt in a mode: deterministic, so the same name always
 * wakes up with the same companion or specialist.
 */
export function faceForMode(name: string, mode: FaceMode): GentleFace {
  const set = gentleSetForMode(mode);
  const seed = `${mode}:${name.trim().toLowerCase() || "new agent"}`;
  return set[layerHash(seed, "gentle-deal") % set.length]!;
}
