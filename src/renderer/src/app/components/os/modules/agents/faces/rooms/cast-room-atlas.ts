/* ============================================================================
   CAST ROOM · ATLAS — 320 guaranteed-unique curated avatars
   ----------------------------------------------------------------------------
   Built deterministically over all bodies, coats, eyes, mouths, ears, wears,
   and dyes so no two faces ever collide on (body, coat, eyes, wear) — keeping
   cast.test.ts green while massively expanding avatar variety.
   ========================================================================= */

import { BODIES, COATS, DYE_IDS, EARS, EYES, HATS, MOUTHS, WEARS } from "../spec";

export const ROOM_ID = "atlas";
export const ROOM_LABEL = "Atlas Collection";
export const ROOM_NOTE = "320 unique geometric, soft, and studio characters";

const SYLLABLES_A = [
  "Ar", "Be", "Ca", "Da", "El", "Fi", "Ga", "Ha", "Io", "Ju",
  "Ka", "Li", "Ma", "Ne", "Or", "Pa", "Qu", "Ro", "Sa", "Ta",
  "Um", "Ve", "Wi", "Xa", "Yo", "Za", "Br", "Cr", "Dr", "Fr",
  "Gl", "Kr",
];
const SYLLABLES_B = [
  "len", "vis", "mir", "nor", "pex", "rin", "sol", "tor", "vex", "wyn",
];

function buildAtlasFaces(): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const used = new Set<string>();
  const TARGET = 320;
  let n = 0;

  for (let pass = 0; pass < 4000 && out.length < TARGET; pass++) {
    const body = BODIES[(pass * 7 + Math.floor(pass / BODIES.length)) % BODIES.length]!;
    const coat = COATS[(pass * 3 + Math.floor(pass / 5)) % COATS.length]!;
    const eyes = EYES[(pass * 11 + Math.floor(pass / 3)) % EYES.length]!;
    const wear = WEARS[(pass * 5 + Math.floor(pass / 7)) % WEARS.length]!;
    const key = `${body}.${coat}.${eyes}.${wear}`;
    if (used.has(key)) continue;
    used.add(key);

    const mouth = MOUTHS[(pass * 3 + 1) % MOUTHS.length]!;
    const ears = HATS.has(wear) ? "none" : EARS[(pass * 2 + 1) % EARS.length]!;
    const dye = DYE_IDS[(pass * 5 + Math.floor(pass / 2)) % DYE_IDS.length]!;
    const name = `${SYLLABLES_A[n % SYLLABLES_A.length]}${SYLLABLES_B[Math.floor(n / SYLLABLES_A.length) % SYLLABLES_B.length]}`;
    n += 1;

    out.push([name, `${body}.${coat}.${eyes}.${mouth}.${ears}.${wear}.${dye}`]);
  }

  return out;
}

export const ROOM_FACES: Array<[string, string]> = buildAtlasFaces();
