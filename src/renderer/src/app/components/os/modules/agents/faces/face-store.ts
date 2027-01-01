/* One place that knows which face each agent wears. Avatars are drawn on every
   screen from nothing but an id; this lets all of them follow one change. */

import { create } from "zustand";

interface FaceState {
  faces: Readonly<Record<string, string>>;
}

export const useFaces = create<FaceState>(() => ({ faces: {} }));

export function rememberFaces(rows: ReadonlyArray<{ id: string; avatarFace?: string }>): void {
  useFaces.setState((state) => {
    let next: Record<string, string> | null = null;
    for (const row of rows) {
      if (state.faces[row.id] === row.avatarFace) continue;
      next ??= { ...state.faces };
      if (row.avatarFace) next[row.id] = row.avatarFace;
      else delete next[row.id];
    }
    return next ? { faces: next } : state;
  });
}

export function useStoredFace(id: string | undefined): string | undefined {
  return useFaces((state) => (id ? state.faces[id] : undefined));
}
