/* ============================================================================
   FACES - the harbor room
   ----------------------------------------------------------------------------
   Salt, weather and working boats: keepers, crew, tide and the things that
   come up in the nets. Raw data only; readFace turns each string into a spec
   elsewhere.
   ========================================================================= */

export const ROOM_ID = "harbor";
export const ROOM_LABEL = "Harbor";
export const ROOM_NOTE = "Salt air, lamp light and the turn of the tide";
export const ROOM_FACES: ReadonlyArray<readonly [name: string, face: string]> = [
  ["Skipper", "round.knit.wide.smile.none.monocle.teal"],
  ["Bosun", "hex.fleece.googly.cat.antenna.bow.coral"],
  ["Keeper", "bell.glaze.sleepy.line.none.scarf.saffron"],
  ["Tide", "cloud.glass.cyclops.smile.none.none.sky"],
  ["Squall", "burst.tabby.diamond.smirk.floppy.monocle.slate"],
  ["Gale", "tri.glossy.spark.oh.sprout.none.ash"],
  ["Brine", "drop.clay.square.tooth.none.headset.wine"],
  ["Barnacle", "gem.tabby.bead.tooth.tuft.none.bone"],
  ["Kelp", "squircle.knit.spark.smile.none.visor.moss"],
  ["Urchin", "bean.glossy.lash.tooth.horns.none.plum"],
  ["Otter", "pebble.plush.happy.smile.bear.collar.cocoa"],
  ["Walrus", "pill.fleece.stern.tooth.floppy.scarf.bone"],
  ["Pelican", "egg.knit.closed.smile.none.specs.butter"],
  ["Gull", "clover.clay.wink.smirk.none.pencil.ash"],
  ["Heron", "arch.plush.cyclops.line.none.beret.rose"],
  ["Marlin", "gem.glass.slit.smirk.fin.tie.cobalt"],
  ["Lobster", "star.clay.googly.smile.antenna.none.coral"],
  ["Jelly", "bell.plush.sleepy.oh.tuft.none.orchid"],
  ["Octo", "flower.tabby.wide.smirk.none.monocle.wine"],
  ["Narwhal", "arch.knit.wide.smile.none.crown.sky"],
  ["Drift", "pebble.tabby.sleepy.line.tuft.scarf.bone"],
  ["Pearl", "round.glaze.spark.smile.none.none.bone"],
  ["Reef", "flower.clay.bead.smile.none.scarf.coral"],
  ["Compass", "squircle.glossy.cyclops.oh.none.monocle.saffron"],
];
