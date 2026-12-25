/**
 * shared/types/index.ts — The RSIRALS contract barrel.
 *
 * The ONLY cross-module import surface, mirroring the SelfImpulse house
 * pattern: modules import types from `../types` and never from each
 * other's internals.
 */

export * from './ids';
export * from './records';
export * from './states';
export * from './contracts';
