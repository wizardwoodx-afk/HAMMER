/* The market. Raw data only; readFace turns each string into a spec elsewhere. */

export const ROOM_ID = "market";
export const ROOM_LABEL = "The market";
export const ROOM_NOTE = "They know the price of everything";
export const ROOM_FACES: ReadonlyArray<readonly [name: string, face: string]> = [
  ["Haggle", "shield.glaze.half.tooth.bear.lanyard.jade"],
  ["Tally", "shield.fleece.square.none.none.moustache.rose"],
  ["Barter", "bell.clay.dot.smile.none.cap.sky"],
  ["Bargain", "gem.tabby.bead.tooth.cat.specs.plum"],
  ["Ledgerly", "burst.tabby.star.oh.bunny.lanyard.fern"],
  ["Docket", "loaf.glaze.half.none.fin.moustache.ink"],
  ["Voucher", "loaf.fleece.dot.oh.none.cap.slate"],
  ["Parcel", "squircle.clay.bead.smile.bear.specs.saffron"],
  ["Crate", "egg.clay.star.none.horns.lanyard.persimmon"],
  ["Barrow", "gumdrop.tabby.half.none.none.moustache.clay"],
  ["Bazaar", "trefoil.glaze.square.oh.none.cap.orchid"],
  ["Souk", "shield.fleece.dot.none.none.specs.iris"],
  ["Mercer", "star.fleece.star.tongue.tuft.lanyard.moss"],
  ["Chandler", "trefoil.clay.half.none.none.moustache.ash"],
  ["Draper", "pill.tabby.square.none.none.cap.cocoa"],
  ["Grocer", "pebble.glaze.dot.oh.none.specs.butter"],
  ["Hawker", "flower.glaze.bead.none.none.lanyard.bone"],
  ["Vendor", "gumdrop.fleece.star.none.horns.moustache.wine"],
  ["Tinker", "round.clay.square.oh.none.cap.teal"],
  ["Peddler", "clover.tabby.dot.none.sprout.specs.coral"],
  ["Tradewind", "arch.tabby.bead.none.none.lanyard.cobalt"],
  ["Coinage", "trefoil.glaze.star.none.none.moustache.jade"],
  ["Farthing", "heart.fleece.half.tongue.none.cap.rose"],
  ["Guinea", "loaf.clay.square.none.none.specs.sky"],
  ["Florin", "cloud.clay.bead.none.sprout.lanyard.plum"],
];
