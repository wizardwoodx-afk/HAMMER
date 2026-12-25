/* The workshop. Raw data only; readFace turns each string into a spec elsewhere. */

export const ROOM_ID = "workshop";
export const ROOM_LABEL = "The workshop";
export const ROOM_NOTE = "Hard hats, goggles and rolled sleeves";
export const ROOM_FACES: ReadonlyArray<readonly [name: string, face: string]> = [
  ["Anvil", "star.clay.dot.none.none.hardhat.plum"],
  ["Bolt", "squircle.tabby.square.smirk.none.goggles.wine"],
  ["Rivet", "arch.knit.stern.none.none.bandana.iris"],
  ["Gasket", "burst.glossy.slit.none.none.pencil.moss"],
  ["Torque", "pebble.glossy.half.cat.none.lanyard.jade"],
  ["Elspeth", "trefoil.clay.happy.oh.none.hardhat.orchid"],
  ["Spanner", "drop.tabby.square.smirk.none.goggles.fern"],
  ["Lathe", "trefoil.knit.stern.smirk.none.bandana.bone"],
  ["Piston", "cloud.knit.slit.none.none.pencil.saffron"],
  ["Gantry", "loaf.glossy.half.smirk.none.lanyard.clay"],
  ["Solder", "hex.clay.happy.none.none.hardhat.rose"],
  ["Bracket", "shield.tabby.dot.tongue.none.goggles.ink"],
  ["Dowel", "gumdrop.tabby.stern.none.none.bandana.persimmon"],
  ["Flange", "trefoil.knit.slit.none.none.pencil.cocoa"],
  ["Girder", "egg.glossy.half.none.floppy.lanyard.ash"],
  ["Hinge", "gem.clay.happy.tooth.none.hardhat.cobalt"],
  ["Ratchet", "bean.clay.dot.none.none.goggles.coral"],
  ["Sprocket", "loaf.tabby.square.tooth.none.bandana.teal"],
  ["Welder", "shield.knit.slit.line.none.pencil.sky"],
  ["Mason", "gumdrop.knit.half.tongue.sprout.lanyard.butter"],
  ["Joiner", "gumdrop.glossy.happy.smirk.none.hardhat.slate"],
  ["Plumb", "bell.clay.dot.none.none.goggles.plum"],
  ["Trestle", "tri.tabby.square.none.none.bandana.wine"],
  ["Vise", "flower.knit.stern.line.none.pencil.iris"],
  ["Mallet", "gumdrop.knit.half.smile.cat.lanyard.moss"],
];
