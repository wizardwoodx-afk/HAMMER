/**
 * The three reader profiles with by-id and by-host selection, plus the
 * extraction helpers, re-exported so the family has one front door.
 */


import { articleProfile, docsProfile, forumProfile } from './reader-profiles';
import type { LensReaderProfile } from '../types';

/** Every reader profile the family carries, in canon order. */
export const LENS_READER_PROFILES: readonly LensReaderProfile[] = [
  articleProfile,
  docsProfile,
  forumProfile,
];

/** Profile count, derived so the array stays the single truth. */
export const LENS_READER_COUNT: number = LENS_READER_PROFILES.length;

/** One reader profile by id. Pure. */
export function profileById(id: string): LensReaderProfile | undefined {
  return LENS_READER_PROFILES.find((profile) => profile.id === id);
}

/** The host matches a hint when the lowercased host contains it. Pure. */
function hostMatchesHint(host: string, hint: string): boolean {
  const loweredHost = host.toLowerCase().trim();
  const loweredHint = hint.toLowerCase().trim();
  if (loweredHint.length === 0) return false;
  return loweredHost.includes(loweredHint);
}

/** The first profile whose hostHints cover the host, in registry order. Pure. */
export function profileForHost(host: string): LensReaderProfile | undefined {
  return LENS_READER_PROFILES.find((profile) => {
    return profile.hostHints.some((hint) => hostMatchesHint(host, hint));
  });
}

/** One line per profile: id, density threshold, host hints, purpose. Pure. */
export function readerProfileLines(): readonly string[] {
  return LENS_READER_PROFILES.map((profile) => {
    return (
      profile.id +
      ' — ' + profile.name +
      '; density threshold ' + String(profile.densityThreshold) +
      '; host hints: ' + (profile.hostHints.length > 0 ? profile.hostHints.join(', ') : 'none') +
      '. ' + profile.purpose
    );
  });
}

export { stripBoilerplate } from './boilerplate';
export { buildOutline } from './outline';
export { readableViewFrom } from './reading-time';
