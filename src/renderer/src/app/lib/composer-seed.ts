/* ============================================================================
   COMPOSER SEED — starter prompts hand one line to the docked composer
   ----------------------------------------------------------------------------
   A tiny in-memory bus, not a store: nothing persists, nothing crosses IPC,
   and no frozen store learns a new key. The home starters write a prompt; the
   mounted home composer picks it up, replaces its field and takes the caret.
   ========================================================================= */

type SeedListener = (text: string) => void;

const listeners = new Set<SeedListener>();

export function seedComposer(text: string): void {
  for (const listener of listeners) listener(text);
}

export function onComposerSeed(listener: SeedListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
