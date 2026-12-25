/**
 * Every site pack from the four pack files, flattened into one array with
 * by-id and by-host selection. Hosts ask here, not at the pack files.
 */


import { docsSitePacks } from './packs-docs';
import { newsSitePacks } from './packs-news';
import { referenceSitePacks } from './packs-reference';
import { commerceSitePacks } from './packs-commerce';
import type { LensSitePack } from '../types';

/** Every site pack the family carries, flattened in file order. */
export const LENS_SITE_PACKS: readonly LensSitePack[] = [
  ...docsSitePacks,
  ...newsSitePacks,
  ...referenceSitePacks,
  ...commerceSitePacks,
];

/** Pack count, derived so the array stays the single truth. */
export const LENS_PACK_COUNT: number = LENS_SITE_PACKS.length;

/** One site pack by id. Pure. */
export function packById(id: string): LensSitePack | undefined {
  return LENS_SITE_PACKS.find((pack) => pack.id === id);
}

/** The host matches a hint when the lowercased host contains it. Pure. */
function hostMatchesHint(host: string, hint: string): boolean {
  const loweredHost = host.toLowerCase().trim();
  const loweredHint = hint.toLowerCase().trim();
  if (loweredHint.length === 0) return false;
  return loweredHost.includes(loweredHint);
}

/** The first pack whose hostHints cover the host, in registry order. Pure. */
export function packForHost(host: string): LensSitePack | undefined {
  return LENS_SITE_PACKS.find((pack) => {
    return pack.hostHints.some((hint) => hostMatchesHint(host, hint));
  });
}

/** One line per pack: site class, host hints, reader profile, pace. Pure. */
export function sitePackLines(): readonly string[] {
  return LENS_SITE_PACKS.map((pack) => {
    return (
      pack.id +
      ' — ' + pack.name +
      '; class ' + pack.siteClass +
      '; host hints: ' + (pack.hostHints.length > 0 ? pack.hostHints.join(', ') : 'none') +
      '; reader ' + pack.readerProfileId +
      ', ' + String(pack.pacePerMinute) + ' fetches/min' +
      '. ' + pack.purpose
    );
  });
}
