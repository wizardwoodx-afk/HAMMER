/* ============================================================================
   FACES - what a face is made of
   ----------------------------------------------------------------------------
   A face is seven small choices, written as one short string that can be
   stored: body.coat.eyes.mouth.ears.wear.colour. A leading "~" says the face
   follows the name: rename the agent and it changes with it. Without the mark
   it was picked by hand and stays.

   Nothing here draws; see draw.ts. The built-in faces are in cast.ts.
   ========================================================================= */

import { layerHash, layerPick } from "../avatar-layers/seed";

export const BODIES = [
  "round", "egg", "bean", "squircle", "gem", "hex", "clover", "star", "cloud",
  "drop", "pill", "bell", "tri", "flower", "heart", "pebble", "arch", "burst",
  "loaf", "shield", "gumdrop", "trefoil",
] as const;
export const COATS = ["plush", "fleece", "glossy", "clay", "glaze", "knit", "glass", "tabby"] as const;
export const EYES = [
  "slit", "bead", "googly", "diamond", "closed", "happy", "wink", "wide",
  "sleepy", "cyclops", "dot", "spark", "lash", "square", "stern",
  "heart", "star", "moon", "half", "shine",
] as const;
export const MOUTHS = ["none", "smile", "line", "oh", "cat", "tooth", "tongue", "smirk"] as const;
export const EARS = [
  "none", "cat", "bear", "bunny", "horns", "antenna", "sprout", "tuft", "floppy", "fin",
] as const;
export const WEARS = [
  "none", "specs", "square", "shades", "monocle", "beret", "cap", "beanie",
  "headset", "bow", "tie", "scarf", "collar", "visor", "crown", "pencil",
  "toque", "hardhat", "straw", "tophat", "goggles", "bandana",
  "patch", "moustache", "blossom", "halo", "lanyard", "stethoscope",
] as const;

export type Body = (typeof BODIES)[number];
export type Coat = (typeof COATS)[number];
export type Eyes = (typeof EYES)[number];
export type Mouth = (typeof MOUTHS)[number];
export type Ears = (typeof EARS)[number];
export type Wear = (typeof WEARS)[number];

/** The dyes. `hue` is what the rest of the app tints an agent's room with. */
export const DYES = {
  cocoa: { hex: "#8a5a3c", hue: 40, label: "Cocoa" },
  clay: { hex: "#c4714e", hue: 18, label: "Clay" },
  coral: { hex: "#f0705c", hue: 10, label: "Coral" },
  persimmon: { hex: "#ee7a24", hue: 28, label: "Persimmon" },
  saffron: { hex: "#e8a91e", hue: 43, label: "Saffron" },
  butter: { hex: "#f1d98a", hue: 50, label: "Butter" },
  moss: { hex: "#7f8d3b", hue: 72, label: "Moss" },
  fern: { hex: "#4f9b4a", hue: 116, label: "Fern" },
  jade: { hex: "#1f9e78", hue: 162, label: "Jade" },
  teal: { hex: "#1c8c9c", hue: 188, label: "Teal" },
  sky: { hex: "#5fb2e8", hue: 204, label: "Sky" },
  cobalt: { hex: "#2f62d9", hue: 222, label: "Cobalt" },
  iris: { hex: "#7a68e0", hue: 249, label: "Iris" },
  plum: { hex: "#7d3f78", hue: 305, label: "Plum" },
  orchid: { hex: "#d077c6", hue: 307, label: "Orchid" },
  rose: { hex: "#ec86a0", hue: 345, label: "Rose" },
  wine: { hex: "#96304a", hue: 345, label: "Wine" },
  bone: { hex: "#e6dcc8", hue: 40, label: "Bone" },
  ash: { hex: "#a3a6a8", hue: 204, label: "Ash" },
  slate: { hex: "#566577", hue: 213, label: "Slate" },
  ink: { hex: "#33363d", hue: 222, label: "Ink" },
} as const;
export type Dye = keyof typeof DYES;
export const DYE_IDS = Object.keys(DYES) as Dye[];

export interface FaceSpec {
  body: Body;
  coat: Coat;
  eyes: Eyes;
  mouth: Mouth;
  ears: Ears;
  wear: Wear;
  dye: Dye;
}

/** What sits on top of the head leaves no room for ears. */
export const HATS: ReadonlySet<Wear> = new Set<Wear>([
  "beret", "cap", "beanie", "crown", "visor", "toque", "hardhat", "straw", "tophat", "bandana",
]);

export function writeFace(spec: FaceSpec, followsName = false): string {
  return `${followsName ? "~" : ""}${[spec.body, spec.coat, spec.eyes, spec.mouth, spec.ears, spec.wear, spec.dye].join(".")}`;
}

/** Reads a stored face. Anything it does not know is refused, never guessed. */
export function readFace(value: string | undefined | null): FaceSpec | null {
  if (!value) return null;
  const parts = value.replace(/^~/, "").split(".");
  if (parts.length !== 7) return null;
  const [body, coat, eyes, mouth, ears, wear, dye] = parts as [string, string, string, string, string, string, string];
  const known =
    (BODIES as readonly string[]).includes(body) &&
    (COATS as readonly string[]).includes(coat) &&
    (EYES as readonly string[]).includes(eyes) &&
    (MOUTHS as readonly string[]).includes(mouth) &&
    (EARS as readonly string[]).includes(ears) &&
    (WEARS as readonly string[]).includes(wear) &&
    Object.hasOwn(DYES, dye);
  return known ? ({ body, coat, eyes, mouth, ears, wear, dye } as FaceSpec) : null;
}

export function followsName(value: string | undefined | null): boolean {
  return value?.startsWith("~") ?? false;
}

/* What a name can grow is fixed. A part added later is there to be chosen, but
   if it joined these lists every agent that follows its name would wake up
   with a different face. */
const GROWN_BODIES = BODIES.slice(0, 18);
const GROWN_EYES = EYES.slice(0, 15);
const GROWN_WEARS = WEARS.slice(1, 16);

/* How often each part turns up. A mouth or a hat on every face would make a
   crowd of costumes; most faces are a body, a coat and a look. */
const COAT_ODDS = [
  { id: "plush", weight: 26 }, { id: "glossy", weight: 20 }, { id: "fleece", weight: 16 },
  { id: "clay", weight: 10 }, { id: "glaze", weight: 9 }, { id: "knit", weight: 8 },
  { id: "tabby", weight: 6 }, { id: "glass", weight: 5 },
] as const;
const MOUTH_ODDS = [
  { id: "none", weight: 58 }, { id: "smile", weight: 12 }, { id: "line", weight: 7 },
  { id: "cat", weight: 7 }, { id: "smirk", weight: 6 }, { id: "oh", weight: 4 },
  { id: "tooth", weight: 3 }, { id: "tongue", weight: 3 },
] as const;
const EAR_ODDS = [
  { id: "none", weight: 48 }, ...EARS.slice(1).map((id) => ({ id, weight: 6 })),
] as const;
const WEAR_ODDS = [
  { id: "none", weight: 46 }, ...GROWN_WEARS.map((id) => ({ id, weight: 4 })),
] as const;
const EYE_ODDS = GROWN_EYES.map((id) => ({
  id,
  weight: id === "slit" ? 14 : id === "bead" ? 10 : id === "cyclops" ? 2 : 5,
}));

/**
 * The face a name grows. Each part reads its own hash of the whole name, so
 * one letter more or less moves all of them.
 */
export function faceForName(name: string): FaceSpec {
  const seed = name.trim().toLowerCase() || "new agent";
  const wear = layerPick(seed, "face-wear", WEAR_ODDS).id;
  const ears = layerPick(seed, "face-ears", EAR_ODDS).id;
  return {
    body: GROWN_BODIES[layerHash(seed, "face-body") % GROWN_BODIES.length]!,
    coat: layerPick(seed, "face-coat", COAT_ODDS).id,
    eyes: layerPick(seed, "face-eyes", EYE_ODDS).id,
    mouth: layerPick(seed, "face-mouth", MOUTH_ODDS).id,
    ears: HATS.has(wear) ? "none" : ears,
    wear,
    dye: DYE_IDS[layerHash(seed, "face-dye") % DYE_IDS.length]!,
  };
}
