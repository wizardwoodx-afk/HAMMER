/* The boardroom. Raw data only; readFace turns each string into a spec elsewhere.
   Round thirteen: the professional end of the cast — sober coats, steady
   eyes, collars and ties. Desk-ready without going grey. */

export const ROOM_ID = "boardroom";
export const ROOM_LABEL = "Boardroom";
export const ROOM_NOTE = "Collars, ties and steady eyes";
export const ROOM_FACES: ReadonlyArray<readonly [name: string, face: string]> = [
  ["Ashworth", "egg.glaze.half.line.none.specs.slate"],
  ["Bellamy", "squircle.glaze.slit.smirk.none.tie.ink"],
  ["Crane", "shield.clay.half.none.none.collar.cobalt"],
  ["Dalloway", "pebble.glass.half.line.none.monocle.teal"],
  ["Ellery", "arch.clay.shine.line.none.tie.wine"],
  ["Fenwick", "loaf.glaze.dot.none.none.lanyard.ash"],
  ["Garrick", "shield.glaze.stern.line.none.specs.cocoa"],
  ["Hollis", "egg.clay.shine.smirk.none.collar.slate"],
  ["Irving", "squircle.clay.slit.line.none.lanyard.ink"],
  ["Jarvis", "gem.glossy.half.line.none.tie.cobalt"],
  ["Kellaway", "arch.glass.dot.line.none.specs.cobalt"],
  ["Prescott", "shield.clay.stern.line.none.tie.wine"],
];
