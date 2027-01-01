/* The theatre. Raw data only; readFace turns each string into a spec elsewhere. */

export const ROOM_ID = "theatre";
export const ROOM_LABEL = "The theatre";
export const ROOM_NOTE = "Top hats, good entrances";
export const ROOM_FACES: ReadonlyArray<readonly [name: string, face: string]> = [
  ["Curtain", "star.glossy.star.none.none.tophat.orchid"],
  ["Overture", "trefoil.knit.lash.none.floppy.moustache.jade"],
  ["Encore", "bean.glaze.wink.cat.none.bow.wine"],
  ["Vaudeville", "tri.plush.spark.line.none.halo.butter"],
  ["Pierrot", "cloud.plush.slit.cat.cat.monocle.cobalt"],
  ["Harlequin", "shield.glossy.heart.none.none.tophat.moss"],
  ["Maestro", "squircle.knit.lash.none.fin.moustache.ash"],
  ["Coda", "shield.glaze.wink.line.cat.bow.saffron"],
  ["Libretto", "round.glaze.spark.oh.none.halo.ink"],
  ["Soprano", "hex.plush.slit.none.bunny.monocle.cocoa"],
  ["Tenor", "arch.glossy.heart.none.none.tophat.clay"],
  ["Falsetto", "gumdrop.knit.star.none.antenna.moustache.rose"],
  ["Cabaret", "gumdrop.knit.wink.none.none.bow.teal"],
  ["Mimi", "gumdrop.glaze.spark.oh.none.halo.coral"],
  ["Figment", "shield.plush.slit.none.sprout.monocle.plum"],
  ["Prologue", "pill.glossy.heart.none.none.tophat.bone"],
  ["Cameo", "pebble.glossy.star.none.sprout.moustache.iris"],
  ["Marquee", "drop.knit.lash.none.none.bow.fern"],
  ["Limelight", "egg.glaze.spark.none.none.halo.persimmon"],
  ["Proscenium", "clover.plush.slit.none.none.monocle.sky"],
  ["Ballad", "trefoil.plush.heart.none.none.tophat.slate"],
  ["Tango", "loaf.glossy.star.none.bear.moustache.orchid"],
  ["Foxtrot", "loaf.knit.lash.none.none.bow.jade"],
  ["Waltz", "burst.glaze.wink.none.none.halo.wine"],
  ["Minuet", "heart.glaze.slit.none.horns.monocle.butter"],
];
