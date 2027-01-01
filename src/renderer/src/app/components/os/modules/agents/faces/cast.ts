/* ============================================================================
   FACES - the built-in cast
   ----------------------------------------------------------------------------
   Rooms of ready faces, from desk-sober to soft toy. Every one is a
   different face, not the same one in another colour: cast.test.ts holds that
   no two share body, coat, eyes and what they wear.
   ========================================================================= */

import { readFace, type FaceSpec } from "./spec";
import * as studio from "./rooms/cast-room-studio";
import * as garden from "./rooms/cast-room-garden";
import * as harbor from "./rooms/cast-room-harbor";
import * as kitchen from "./rooms/cast-room-kitchen";
import * as cosmos from "./rooms/cast-room-cosmos";
import * as workshop from "./rooms/cast-room-workshop";
import * as clinic from "./rooms/cast-room-clinic";
import * as fields from "./rooms/cast-room-fields";
import * as theatre from "./rooms/cast-room-theatre";
import * as bakery from "./rooms/cast-room-bakery";
import * as seafarers from "./rooms/cast-room-seafarers";
import * as market from "./rooms/cast-room-market";
import * as daydream from "./rooms/cast-room-daydream";
import * as cuddle from "./rooms/cast-room-cuddle";
import * as boardroom from "./rooms/cast-room-boardroom";
import * as atlas from "./rooms/cast-room-atlas";
import * as horizon from "./rooms/cast-room-horizon";
/* Round nineteen's menagerie: five hundred more mascots with spines, squints,
   held happiness and cursor-born eye motion — one hundred to a room. */
import * as spinebacks from "./rooms/cast-room-spinebacks";
import * as squinters from "./rooms/cast-room-squinters";
import * as joybursts from "./rooms/cast-room-joybursts";
import * as starers from "./rooms/cast-room-starers";
import * as dreamspines from "./rooms/cast-room-dreamspines";

export interface CastFace {
  /** Stored value; also the key. */
  id: string;
  name: string;
  spec: FaceSpec;
}
export interface CastRoom {
  id: string;
  label: string;
  note: string;
  faces: CastFace[];
}

const ROOMS: Array<[string, string, string, string]> = [
  ["desk", "At the desk", "Calm and professional", `
Harlow squircle.clay.slit.none.none.tie.slate
Verity round.glaze.slit.line.none.specs.cobalt
Osgood egg.clay.stern.line.none.monocle.moss
Quill arch.glossy.slit.none.none.pencil.ink
Beatrix pebble.clay.lash.smirk.none.square.wine
Ferris hex.glossy.square.none.none.tie.teal
Audrey egg.glaze.closed.smile.none.collar.rose
Sterling pill.clay.stern.none.none.collar.ash
Marguerite round.clay.lash.none.none.beret.plum
Tobias squircle.glaze.dot.line.none.square.jade
Imogen drop.glossy.slit.smirk.none.specs.iris
Clement bell.clay.sleepy.line.none.bow.cocoa
Rowena arch.glaze.lash.smile.none.headset.persimmon
Winslow hex.clay.slit.smile.none.visor.fern
Ingrid pebble.glossy.stern.none.none.headset.slate
Lionel gem.clay.dot.smile.none.tie.saffron
`],
  ["plush", "Plush", "Long soft coats", `
Marlow round.plush.slit.none.none.none.cobalt
Bramble star.plush.bead.none.none.none.fern
Tumble cloud.plush.wide.smile.none.none.sky
Moppet egg.plush.sleepy.none.tuft.none.rose
Hobnob squircle.plush.square.none.none.none.clay
Fidget burst.plush.googly.oh.none.none.saffron
Nimbus cloud.plush.closed.smile.none.none.bone
Pocket pebble.plush.dot.cat.bear.none.cocoa
Thistle flower.plush.slit.none.horns.none.plum
Ruffle bell.plush.happy.none.none.scarf.coral
Yonder tri.plush.slit.none.none.none.iris
Gusto heart.plush.wink.tongue.none.none.wine
Clover clover.plush.bead.smile.none.none.jade
Bumble pill.plush.googly.none.antenna.none.butter
Grizzle hex.plush.stern.none.bear.none.ash
Snug bean.plush.closed.none.none.beanie.teal
`],
  ["inflated", "Inflated", "Smooth, geometric, a little unreal", `
Orbit round.glossy.slit.none.none.none.ink
Facet gem.glossy.slit.none.none.none.sky
Quatre clover.glossy.slit.none.none.none.persimmon
Nova star.glossy.wide.none.none.none.saffron
Hexa hex.glossy.slit.none.none.none.iris
Pulse heart.glossy.square.none.none.none.coral
Capsule pill.glossy.dot.none.none.none.bone
Delta tri.glossy.cyclops.none.none.none.jade
Petal flower.glossy.happy.none.none.none.orchid
Flare burst.glossy.slit.none.none.none.wine
Cumulus cloud.glossy.sleepy.none.none.none.ash
Dewdrop drop.glossy.bead.none.none.none.teal
Vault arch.glossy.square.none.none.none.cobalt
Kidney bean.glossy.wink.none.none.none.moss
Block squircle.glossy.stern.none.none.none.slate
Ovoid egg.glossy.spark.none.none.none.rose
`],
  ["fleece", "Fleece and beads", "Curly coats, button eyes, small hats", `
Dot round.fleece.bead.none.none.beret.coral
Pebbles pebble.fleece.googly.none.none.none.butter
Crumb squircle.fleece.diamond.none.none.none.cocoa
Biscuit egg.fleece.bead.smile.none.bow.clay
Lull cloud.fleece.closed.none.none.none.sky
Truffle bean.fleece.bead.none.none.specs.plum
Sorbet drop.fleece.happy.none.none.none.rose
Woolly round.fleece.dot.cat.horns.none.bone
Popcorn clover.fleece.wide.oh.none.none.saffron
Fennel arch.fleece.sleepy.none.sprout.none.fern
Macaron pill.fleece.wink.smile.none.beanie.orchid
Coco bell.fleece.diamond.none.none.headset.ink
Muffin heart.fleece.bead.tongue.none.none.persimmon
Juniper hex.fleece.spark.none.none.scarf.teal
Taffy flower.fleece.googly.smile.none.none.iris
Rolo star.fleece.closed.cat.none.none.ash
`],
  ["animals", "Small animals", "Ears first", `
Pip round.plush.bead.cat.cat.none.persimmon
Hazel egg.fleece.bead.none.bunny.none.bone
Otis pebble.plush.sleepy.line.floppy.none.saffron
Mochi squircle.clay.happy.cat.bear.none.rose
Figaro round.tabby.slit.cat.cat.bow.ash
Bao round.fleece.dot.smile.bear.none.ink
Clementine drop.plush.wide.none.cat.scarf.clay
Bixby pill.clay.googly.tooth.bunny.none.sky
Fern squircle.glossy.wide.smile.sprout.none.fern
Nori bell.tabby.bead.none.cat.none.slate
Dumpling egg.plush.closed.smile.bear.scarf.butter
Scout pebble.fleece.wink.tongue.floppy.none.cocoa
Finley drop.glossy.googly.oh.fin.none.cobalt
Vesper heart.clay.lash.tooth.horns.none.wine
Beetle round.glossy.square.none.antenna.none.jade
Tansy flower.tabby.happy.cat.bunny.none.orchid
`],
  ["knit", "Knitted", "Made by hand, evening colours", `
Purl round.knit.dot.none.none.beanie.wine
Garter squircle.knit.square.line.none.none.jade
Cable egg.knit.sleepy.none.none.scarf.cobalt
Bobbin pill.knit.bead.smile.none.none.persimmon
Darn hex.knit.stern.line.none.none.slate
Mitten arch.knit.happy.none.cat.none.rose
Tweed pebble.knit.slit.none.none.specs.moss
Skein drop.knit.closed.smile.none.none.iris
Argyle gem.knit.diamond.none.none.none.teal
Fairisle heart.knit.bead.none.none.none.coral
Jumper cloud.knit.googly.cat.none.none.sky
Yarrow flower.knit.wide.none.none.none.saffron
Bootie bean.knit.wink.none.bear.none.butter
Tassel bell.knit.lash.smirk.tuft.none.plum
`],
  ["kiln", "Kiln and glass", "Glaze, clay and coloured light", `
Celadon round.glaze.closed.none.none.none.jade
Temmoku egg.glaze.slit.none.none.none.cocoa
Raku pebble.glaze.stern.none.none.none.ink
Delft squircle.glaze.lash.smile.none.none.cobalt
Majolica flower.glaze.happy.smile.none.none.saffron
Bisque bell.glaze.dot.oh.none.none.coral
Prism gem.glass.slit.none.none.none.iris
Lantern pill.glass.closed.none.none.none.persimmon
Marble round.glass.bead.none.none.none.teal
Beacon hex.glass.wide.none.none.none.sky
Ampoule drop.glass.spark.none.none.none.orchid
Cinder star.glass.slit.none.none.none.coral
Adobe arch.clay.sleepy.none.none.none.clay
Terra bean.clay.dot.smile.none.none.fern
`],
  ["night", "Night shift", "Odd ones, on purpose", `
Cy round.plush.cyclops.tooth.horns.none.fern
Blink cloud.fleece.cyclops.none.none.none.iris
Boo bell.glass.wide.oh.none.none.bone
Hex burst.clay.diamond.tooth.none.none.plum
Regent star.plush.lash.smirk.none.crown.wine
Neon squircle.glass.square.line.none.shades.orchid
Gumshoe egg.plush.stern.line.none.cap.moss
Static burst.tabby.googly.none.antenna.none.teal
Mango drop.tabby.happy.tongue.none.shades.saffron
Zigzag tri.tabby.wide.tooth.none.none.persimmon
Duke arch.plush.slit.smirk.none.monocle.ink
Domino gem.tabby.sleepy.none.none.none.bone
Pluto round.clay.wink.none.none.headset.slate
Comet star.glaze.spark.oh.none.none.cobalt
Jinx heart.tabby.stern.cat.cat.none.ink
Bandit pill.tabby.closed.smirk.none.shades.ash
`],
];

const EXTRA_ROOMS = [studio, garden, harbor, kitchen, cosmos, workshop, clinic, fields, theatre, bakery, seafarers, market, daydream, cuddle, boardroom, atlas, spinebacks, squinters, joybursts, starers, dreamspines];

const BASE_CAST: CastRoom[] = [
  ...ROOMS.map(([id, label, note, lines]) => ({
    id,
    label,
    note,
    faces: lines.trim().split("\n").map((line) => {
      const [name, face] = line.split(" ") as [string, string];
      const spec = readFace(face);
      if (!spec) throw new Error(`cast: ${name} is not a face (${face})`);
      return { id: face, name, spec };
    }),
  })),
  ...EXTRA_ROOMS.map((room) => ({
    id: room.ROOM_ID,
    label: room.ROOM_LABEL,
    note: room.ROOM_NOTE,
    faces: room.ROOM_FACES.map(([name, face]) => {
      const spec = readFace(face);
      if (!spec) throw new Error(`cast: ${name} is not a face (${face})`);
      return { id: face, name, spec };
    }),
  })),
];

const _existingLooks = new Set<string>(
  BASE_CAST.flatMap((room) =>
    room.faces.map(({ spec }) => [spec.body, spec.coat, spec.eyes, spec.ears, spec.wear].join()),
  ),
);
const _existingNames = new Set<string>(
  BASE_CAST.flatMap((room) => room.faces.map((face) => face.name)),
);
const HORIZON_ROOM: CastRoom = {
  id: horizon.ROOM_ID,
  label: horizon.ROOM_LABEL,
  note: horizon.ROOM_NOTE,
  faces: horizon.buildHorizonFaces(_existingLooks, _existingNames).map(([name, face]) => {
    const spec = readFace(face);
    if (!spec) throw new Error(`cast: ${name} is not a face (${face})`);
    return { id: face, name, spec };
  }),
};

export const CAST: readonly CastRoom[] = [...BASE_CAST, HORIZON_ROOM];

export const CAST_FACES: readonly CastFace[] = CAST.flatMap((room) => room.faces);
