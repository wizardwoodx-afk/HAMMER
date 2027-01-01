/* ============================================================================
   CAST ROOM · HORIZON — 360 additional guaranteed-unique mascot avatars
   ----------------------------------------------------------------------------
   Generated lazily against every other room's (body, coat, eyes, ears, wear)
   signature and name list so cast.test.ts holds strict uniqueness across the
   entire catalog (1,000+ distinct studio, plush, glaze, and hardware faces).
   ========================================================================= */

import { BODIES, COATS, DYE_IDS, EARS, EYES, HATS, MOUTHS, WEARS } from "../spec";

export const ROOM_ID = "horizon";
export const ROOM_LABEL = "Horizon Collection";
export const ROOM_NOTE = "360 additional randomized mascots with live expressions";

const ONSETS = [
  "Bl", "Br", "Ch", "Cl", "Cr", "Dr", "Fl", "Fr", "Gl", "Gr",
  "Kl", "Kr", "Pl", "Pr", "Sk", "Sl", "Sm", "Sn", "Sp", "St",
  "Sw", "Th", "Tr", "Tw", "Vr", "Wr", "Yl", "Zr", "Al", "En",
  "Ir", "Ol", "Ul", "Ev", "Id", "Os",
];
const CORES = [
  "a", "e", "i", "o", "u", "ae", "ei", "oa", "oo", "ui",
];
const CODAS = [
  "bi", "da", "fo", "gi", "ka", "lo", "mi", "no", "pu", "ra",
  "se", "ti", "vo", "xa", "ze", "by", "dy", "ly", "my", "ny",
];

export function buildHorizonFaces(
  existingLooks: ReadonlySet<string>,
  existingNames: ReadonlySet<string>,
): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const usedLooks = new Set<string>(existingLooks);
  const usedNames = new Set<string>(existingNames);
  const TARGET = 360;
  let nameIdx = 0;

  for (let pass = 0; pass < 18000 && out.length < TARGET; pass++) {
    const body = BODIES[(pass * 13 + Math.floor(pass / 17)) % BODIES.length]!;
    const coat = COATS[(pass * 5 + Math.floor(pass / 11)) % COATS.length]!;
    const eyes = EYES[(pass * 7 + Math.floor(pass / 5)) % EYES.length]!;
    const wear = WEARS[(pass * 11 + Math.floor(pass / 3)) % WEARS.length]!;
    const ears = HATS.has(wear) ? "none" : EARS[(pass * 3 + Math.floor(pass / 7)) % EARS.length]!;
    const lookKey = [body, coat, eyes, ears, wear].join();
    if (usedLooks.has(lookKey)) continue;

    let name = "";
    while (nameIdx < ONSETS.length * CORES.length * CODAS.length) {
      const a = ONSETS[nameIdx % ONSETS.length]!;
      const b = CORES[Math.floor(nameIdx / ONSETS.length) % CORES.length]!;
      const c = CODAS[Math.floor(nameIdx / (ONSETS.length * CORES.length)) % CODAS.length]!;
      nameIdx += 1;
      const candidate = `${a}${b}${c}`;
      if (!usedNames.has(candidate)) {
        name = candidate;
        break;
      }
    }
    if (!name) break;

    usedLooks.add(lookKey);
    usedNames.add(name);
    const mouth = MOUTHS[(pass * 5 + 2) % MOUTHS.length]!;
    const dye = DYE_IDS[(pass * 7 + Math.floor(pass / 3) + 4) % DYE_IDS.length]!;
    out.push([name, `${body}.${coat}.${eyes}.${mouth}.${ears}.${wear}.${dye}`]);
  }

  return out;
}
