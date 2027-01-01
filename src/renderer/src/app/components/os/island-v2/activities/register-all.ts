/**
 * SelfImpulse — Dynamic Island renderer registration.
 *
 * Importing this file registers every shipped activity renderer —
 * one import per module, no side effects beyond registration. The
 * shell imports it once; the playground and docs can import it
 * independently to warm the registry.
 */

import './call'
import './audio'
import './timer'
import './maps'
import './sports'
import './flight'
import './delivery'
import './ride'
import './charging'
import './faceid'
import './airdrop'
import './applepay'
import './privacy'
import './recording'
import './hotspot'
import './airpods'
import './system'
import './findmy'
import './shareplay'
import './weather'
import './translate'
import './enterprise'
import './jobs'

/** Registration is import-time; this export proves the file loaded. */
export const ALL_RENDERERS_REGISTERED = true
