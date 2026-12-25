/* ============================================================================
   FACES - the garden room
   ----------------------------------------------------------------------------
   Flowers, leaves, seeds, weather and the small creatures that live between
   the rows. Raw data only; readFace turns each string into a spec elsewhere.
   ========================================================================= */

export const ROOM_ID = "garden";
export const ROOM_LABEL = "Garden";
export const ROOM_NOTE = "Things that grow, crawl and bloom";
export const ROOM_FACES: ReadonlyArray<readonly [name: string, face: string]> = [
  ["Sunflower", "hex.plush.closed.tooth.none.shades.rose"],
  ["Poppy", "hex.clay.stern.cat.none.pencil.saffron"],
  ["Basil", "round.glass.bead.line.floppy.none.moss"],
  ["Snail", "star.plush.sleepy.cat.none.pencil.slate"],
  ["Bee", "bell.glaze.lash.smirk.none.crown.cocoa"],
  ["Ladybug", "egg.glossy.slit.tongue.cat.none.moss"],
  ["Daisy", "burst.plush.dot.tooth.none.specs.clay"],
  ["Tulip", "cloud.glass.square.smirk.none.beanie.cobalt"],
  ["Frond", "heart.plush.wink.none.sprout.headset.persimmon"],
  ["Seedling", "drop.glass.googly.line.none.headset.wine"],
  ["Acorn", "arch.tabby.diamond.tongue.none.cap.coral"],
  ["Mist", "tri.glass.stern.cat.none.visor.bone"],
  ["Sunbeam", "drop.glaze.lash.cat.none.specs.wine"],
  ["Breeze", "egg.knit.wide.oh.none.bow.saffron"],
  ["Worm", "bean.fleece.wink.line.floppy.collar.ash"],
  ["Moth", "pill.glaze.diamond.oh.sprout.monocle.persimmon"],
  ["Cricket", "flower.knit.slit.smirk.bear.scarf.jade"],
  ["Frog", "tri.tabby.stern.none.none.tie.cocoa"],
  ["Toadstool", "heart.glaze.cyclops.smile.none.shades.coral"],
  ["Parsley", "bell.clay.stern.smirk.floppy.monocle.rose"],
  ["Briar", "gem.fleece.bead.line.none.tie.bone"],
  ["Willow", "squircle.glossy.googly.cat.none.square.slate"],
  ["Dandelion", "clover.knit.lash.oh.none.scarf.orchid"],
  ["Pollen", "arch.fleece.lash.smirk.none.bow.orchid"],
];
