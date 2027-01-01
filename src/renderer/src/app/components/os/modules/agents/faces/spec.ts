/* ============================================================================
   FACES - what a face is made of
   ----------------------------------------------------------------------------
   A face is seven small choices, written as one short string that can be
   stored: body.coat.eyes.mouth.ears.wear.colour. Round nineteen appends
   three more traits for the menagerie mascots — spine.mood.motion — but a
   seven-part string is still a complete face: the missing traits resolve to
   no spine, a calm mood and full cursor tracking, so every face stored
   before the menagerie (and every name-grown face) keeps its exact string.
   A leading "~" says the face follows the name: rename the agent and it
   changes with it. Without the mark it was picked by hand and stays.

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

/* Round nineteen's wider vocabulary lives beside the original lists, never
   inside them: the Atlas room and the name-grown faces index the lists above
   by length, so appending there would quietly re-seat hundreds of existing
   mascots. Anything below is there to be chosen or cast, and drawn. */
export const EXTENDED_BODIES = [
  "acorn", "mushroom", "cactus", "onion", "rocket", "turnip", "mango", "comet",
] as const;
export const EXTENDED_COATS = ["velvet", "speckle", "frost", "corduroy"] as const;
export const EXTENDED_EYES = ["squint", "sideeye", "drowsy", "twinkle"] as const;
export const EXTENDED_MOUTHS = ["grin", "giggle", "pout", "wow"] as const;

/** The spine a mascot carries down its back: none is the bare-headed default. */
export const SPINES = ["none", "plates", "crest", "frill", "nubs", "rings", "sawtooth"] as const;
/** The held expression — happiness worn on the face, not just in the mouth. */
export const MOODS = [
  "calm", "happy", "joyful", "sleepy", "suspicious", "surprised", "grumpy", "inlove",
] as const;
/** How the eyes answer the cursor: full tracking, a lazy drift, parked, or quick darts. */
export const EYE_MOTIONS = ["track", "lazy", "steady", "dart"] as const;

export const ALL_BODIES = [...BODIES, ...EXTENDED_BODIES] as const;
export const ALL_COATS = [...COATS, ...EXTENDED_COATS] as const;
export const ALL_EYES = [...EYES, ...EXTENDED_EYES] as const;
export const ALL_MOUTHS = [...MOUTHS, ...EXTENDED_MOUTHS] as const;

export type Body = (typeof ALL_BODIES)[number];
export type Coat = (typeof ALL_COATS)[number];
export type Eyes = (typeof ALL_EYES)[number];
export type Mouth = (typeof ALL_MOUTHS)[number];
export type Ears = (typeof EARS)[number];
export type Wear = (typeof WEARS)[number];
export type Spine = (typeof SPINES)[number];
export type Mood = (typeof MOODS)[number];
export type EyeMotion = (typeof EYE_MOTIONS)[number];

/** What a seven-part face resolves to: no spine, calm, and eyes that follow. */
export const DEFAULT_SPINE: Spine = "none";
export const DEFAULT_MOOD: Mood = "calm";
export const DEFAULT_MOTION: EyeMotion = "track";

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
  /** Round nineteen traits. Optional so older literals stay valid; a missing
      trait means its default (see faceSpine/faceMood/faceMotion). */
  spine?: Spine;
  mood?: Mood;
  motion?: EyeMotion;
}

/** The spine a spec carries, with the legacy default where none was stored. */
export function faceSpine(spec: FaceSpec): Spine {
  return spec.spine ?? DEFAULT_SPINE;
}
/** The mood a spec holds, with the legacy default where none was stored. */
export function faceMood(spec: FaceSpec): Mood {
  return spec.mood ?? DEFAULT_MOOD;
}
/** The eye motion a spec answers with, defaulting to full cursor tracking. */
export function faceMotion(spec: FaceSpec): EyeMotion {
  return spec.motion ?? DEFAULT_MOTION;
}

/** True when a spec uses any round-nineteen trait beyond the defaults. */
export function hasExtendedTraits(spec: FaceSpec): boolean {
  return (
    faceSpine(spec) !== DEFAULT_SPINE ||
    faceMood(spec) !== DEFAULT_MOOD ||
    faceMotion(spec) !== DEFAULT_MOTION
  );
}

/** The gentle face law (Round 25): harsh parts are swapped for soft kin. */
export const HARSH_EYES: ReadonlySet<string> = new Set(["stern", "cyclops"]);
export const HARSH_MOUTHS: ReadonlySet<string> = new Set(["tooth"]);
export const HARSH_MOODS: ReadonlySet<string> = new Set(["suspicious", "grumpy"]);
export const HARSH_SPINES: ReadonlySet<string> = new Set(["sawtooth"]);
export const HARSH_EARS: ReadonlySet<string> = new Set(["horns"]);
export const HARSH_WEARS: ReadonlySet<string> = new Set(["patch", "moustache"]);

/** The soft twin of a spec: every harsh part swapped for its gentle kin. */
export function gentleFace(spec: FaceSpec): FaceSpec {
  const next: FaceSpec = { ...spec };
  if (HARSH_EYES.has(next.eyes)) next.eyes = next.eyes === "stern" ? "sleepy" : "bead";
  if (HARSH_MOUTHS.has(next.mouth)) next.mouth = "smile";
  if (HARSH_MOODS.has(faceMood(next))) next.mood = "calm";
  if (HARSH_SPINES.has(faceSpine(next))) next.spine = "nubs";
  if (HARSH_EARS.has(next.ears)) next.ears = "tuft";
  if (HARSH_WEARS.has(next.wear)) next.wear = "none";
  return next;
}

/** True when a spec carries no harsh part at all. */
export function isGentleFace(spec: FaceSpec): boolean {
  return (
    !HARSH_EYES.has(spec.eyes) &&
    !HARSH_MOUTHS.has(spec.mouth) &&
    !HARSH_MOODS.has(faceMood(spec)) &&
    !HARSH_SPINES.has(faceSpine(spec)) &&
    !HARSH_EARS.has(spec.ears) &&
    !HARSH_WEARS.has(spec.wear)
  );
}

/** What sits on top of the head leaves no room for ears. */
export const HATS: ReadonlySet<Wear> = new Set<Wear>([
  "beret", "cap", "beanie", "crown", "visor", "toque", "hardhat", "straw", "tophat", "bandana",
]);

export function writeFace(spec: FaceSpec, followsName = false): string {
  const base = [spec.body, spec.coat, spec.eyes, spec.mouth, spec.ears, spec.wear, spec.dye];
  /* Traits at their defaults write the classic seven words, so a name-grown
     face and every stored legacy face round-trips byte for byte. Only a face
     that actually uses a spine, a mood or a different eye motion grows the
     three extra words: …dye.spine.mood.motion. */
  if (hasExtendedTraits(spec)) {
    base.push(faceSpine(spec), faceMood(spec), faceMotion(spec));
  }
  return `${followsName ? "~" : ""}${base.join(".")}`;
}

/** Reads a stored face, seven words (legacy) or ten (menagerie). Anything it
    does not know is refused, never guessed. Traits always come back resolved,
    so a legacy face reads back with its defaults spelled out. */
export function readFace(value: string | undefined | null): FaceSpec | null {
  if (!value) return null;
  const parts = value.replace(/^~/, "").split(".");
  if (parts.length !== 7 && parts.length !== 10) return null;
  const [body, coat, eyes, mouth, ears, wear, dye] = parts as [string, string, string, string, string, string, string];
  const spine = (parts[7] ?? DEFAULT_SPINE) as Spine;
  const mood = (parts[8] ?? DEFAULT_MOOD) as Mood;
  const motion = (parts[9] ?? DEFAULT_MOTION) as EyeMotion;
  const known =
    (ALL_BODIES as readonly string[]).includes(body) &&
    (ALL_COATS as readonly string[]).includes(coat) &&
    (ALL_EYES as readonly string[]).includes(eyes) &&
    (ALL_MOUTHS as readonly string[]).includes(mouth) &&
    (EARS as readonly string[]).includes(ears) &&
    (WEARS as readonly string[]).includes(wear) &&
    Object.hasOwn(DYES, dye) &&
    (SPINES as readonly string[]).includes(spine) &&
    (MOODS as readonly string[]).includes(mood) &&
    (EYE_MOTIONS as readonly string[]).includes(motion);
  return known
    ? ({ body, coat, eyes, mouth, ears, wear, dye, spine, mood, motion } as FaceSpec)
    : null;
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
    /* A name still grows the classic face: no spine, calm, following eyes.
       writeFace omits the defaults, so the grown string never changes. */
    spine: DEFAULT_SPINE,
    mood: DEFAULT_MOOD,
    motion: DEFAULT_MOTION,
  };
}

/**
 * Generates a maximally diverse avatar drawing uniformly from the whole
 * vocabulary — 30 bodies, 12 coats, 24 eyes, 12 mouths, 10 ears, 28
 * accessories, 21 dyes, 7 spines, 8 moods and 4 eye motions (billions of
 * distinct combinations). When `seenSignatures` is supplied, retries to
 * guarantee no two consecutive agents share the same body, coat, or dye.
 */
export function uniqueRandomFace(
  seenSignatures?: ReadonlySet<string>,
  seedHint?: string,
): FaceSpec {
  const baseSeed = seedHint ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  for (let attempt = 0; attempt < 48; attempt++) {
    const s = `${baseSeed}#${attempt}`;
    const body = ALL_BODIES[layerHash(s, "u-body") % ALL_BODIES.length]!;
    const coat = ALL_COATS[layerHash(s, "u-coat") % ALL_COATS.length]!;
    const eyes = ALL_EYES[layerHash(s, "u-eyes") % ALL_EYES.length]!;
    const mouth = ALL_MOUTHS[layerHash(s, "u-mouth") % ALL_MOUTHS.length]!;
    const wear = WEARS[layerHash(s, "u-wear") % WEARS.length]!;
    const ears = HATS.has(wear)
      ? "none"
      : EARS[layerHash(s, "u-ears") % EARS.length]!;
    const dye = DYE_IDS[layerHash(s, "u-dye") % DYE_IDS.length]!;
    const spine = SPINES[layerHash(s, "u-spine") % SPINES.length]!;
    const mood = MOODS[layerHash(s, "u-mood") % MOODS.length]!;
    const motion = EYE_MOTIONS[layerHash(s, "u-motion") % EYE_MOTIONS.length]!;
    const sig = `${body}.${coat}.${dye}`;
    if (!seenSignatures || !seenSignatures.has(sig)) {
      return { body, coat, eyes, mouth, ears, wear, dye, spine, mood, motion };
    }
  }
  return faceForName(baseSeed);
}
