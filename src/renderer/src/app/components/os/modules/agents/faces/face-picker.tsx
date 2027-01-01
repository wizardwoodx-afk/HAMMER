"use client";

/* ============================================================================
   FACES - choosing one
   ----------------------------------------------------------------------------
   Three ways to a face: let the name grow it, take a ready one from the cast,
   or change one part at a time. Every option is shown as the whole face it
   would give, never as a word or a swatch of a part.
   ========================================================================= */

import { useMemo, useState, type CSSProperties, type KeyboardEvent } from "react";
import { cn } from "@/lib/utils";
import { AgentAvatar } from "../agent-avatar";
import "./faces.css";
import { CAST } from "./cast";
import {
  ALL_BODIES, ALL_COATS, ALL_EYES, ALL_MOUTHS, DYES, DYE_IDS, EARS, EYE_MOTIONS, HATS, MOODS, SPINES, WEARS,
  faceForName, followsName, readFace, writeFace, type FaceSpec,
} from "./spec";

const FOCUS = "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";

const PARTS = [
  { id: "body", label: "Shape", options: ALL_BODIES },
  { id: "coat", label: "Coat", options: ALL_COATS },
  { id: "eyes", label: "Eyes", options: ALL_EYES },
  { id: "mouth", label: "Mouth", options: ALL_MOUTHS },
  { id: "ears", label: "Ears", options: EARS },
  { id: "spine", label: "Spines", options: SPINES },
  { id: "mood", label: "Mood", options: MOODS },
  { id: "motion", label: "Eye motion", options: EYE_MOTIONS },
  { id: "wear", label: "Wearing", options: WEARS },
] as const;
type PartId = (typeof PARTS)[number]["id"];

/** The same face with one part changed; a hat takes the ears off. */
export function withPart(spec: FaceSpec, part: PartId, option: string): FaceSpec {
  const next = { ...spec, [part]: option } as FaceSpec;
  if (part === "wear" && HATS.has(next.wear)) next.ears = "none";
  if (part === "ears" && next.ears !== "none" && HATS.has(next.wear)) next.wear = "none";
  return next;
}

/**
 * Roving arrow-key focus inside one picker group: Left/Up and Right/Down walk
 * the items, Home/End jump to the ends, and the ring wraps. Focus only - a
 * swatch is chosen with Enter/Space, like any button.
 */
function moveWithinGroup(event: KeyboardEvent<HTMLElement>): void {
  const step =
    event.key === "ArrowRight" || event.key === "ArrowDown"
      ? 1
      : event.key === "ArrowLeft" || event.key === "ArrowUp"
        ? -1
        : 0;
  if (step === 0 && event.key !== "Home" && event.key !== "End") return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)"));
  const index = items.indexOf(document.activeElement as HTMLElement);
  if (index < 0) return;
  event.preventDefault();
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? items.length - 1
        : (index + step + items.length) % items.length;
  items[next]?.focus();
}

export function FacePicker({
  value,
  name,
  disabled = false,
  onChange,
  className,
}: {
  /** The stored face; a leading "~" means it follows the name. */
  value: string;
  name: string;
  disabled?: boolean;
  onChange: (face: string) => void;
  className?: string;
}) {
  const spec = useMemo(() => readFace(value) ?? faceForName(name), [value, name]);
  const plain = writeFace(spec);
  const auto = followsName(value);
  const [mode, setMode] = useState<"cast" | "parts">("cast");
  const [room, setRoom] = useState(CAST[0]!.id);
  const [part, setPart] = useState<PartId>("body");
  const faces = CAST.find((entry) => entry.id === room)!;
  const options = PARTS.find((entry) => entry.id === part)!;

  const shuffle = () => onChange(writeFace(faceForName(`${name}#${Math.random().toString(36).slice(2, 9)}`)));

  return (
    <div className={cn("si-faces", className)}>
      <div className="si-faces-bar">
        <div className="si-seg">
        <button type="button" disabled={disabled} aria-pressed={auto} className={FOCUS} onClick={() => onChange(writeFace(faceForName(name), true))}>
          From name
        </button>
        <button type="button" aria-pressed={!auto && mode === "cast"} className={FOCUS} onClick={() => { setMode("cast"); if (auto) onChange(plain); }}>
          Ready-made
        </button>
        <button type="button" aria-pressed={!auto && mode === "parts"} className={FOCUS} onClick={() => { setMode("parts"); if (auto) onChange(plain); }}>
          Make your own
        </button>
        </div>
        <button type="button" disabled={disabled} className={cn("ml-auto", FOCUS)} onClick={shuffle}>
          Shuffle
        </button>
      </div>

      {auto ? (
        <p className="si-faces-note">Change a letter of the name and the face changes with it.</p>
      ) : (
        <>
          <div role="tablist" aria-label={mode === "cast" ? "Kinds of face" : "Parts of the face"} onKeyDown={moveWithinGroup} className="si-faces-tabs scrollbar-none">
            {(mode === "cast" ? CAST : PARTS).map((entry) => {
              const on = entry.id === (mode === "cast" ? room : part);
              return (
                <button
                  key={entry.id}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  className={FOCUS}
                  onClick={() => (mode === "cast" ? setRoom(entry.id) : setPart(entry.id as PartId))}
                >
                  {entry.label}
                </button>
              );
            })}
          </div>

          <div key={mode === "cast" ? room : part} role="group" aria-label={mode === "cast" ? faces.label : options.label} onKeyDown={moveWithinGroup} className="si-faces-grid scrollbar-minimal">
            {mode === "cast"
              ? faces.faces.map((face, index) => (
                  <button
                    key={face.id}
                    type="button"
                    data-face={face.id}
                    aria-pressed={face.id === plain}
                    aria-label={`Face: ${face.name}`}
                    title={face.name}
                    disabled={disabled}
                    className={cn("si-faces-cell", FOCUS)}
                    style={{ "--at": index } as CSSProperties}
                    onClick={() => onChange(face.id)}
                  >
                    <AgentAvatar size="lg" face={face.id} gaze={face.id === plain ? "ahead" : "aside"} />
                  </button>
                ))
              : options.options.map((option, index) => {
                  const face = writeFace(withPart(spec, part, option));
                  return (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={spec[part] === option}
                      aria-label={`${options.label}: ${option}`}
                      title={option}
                      disabled={disabled}
                      className={cn("si-faces-cell", FOCUS)}
                      style={{ "--at": index } as CSSProperties}
                      onClick={() => onChange(face)}
                    >
                      <AgentAvatar size="lg" face={face} gaze={spec[part] === option ? "ahead" : "aside"} />
                    </button>
                  );
                })}
          </div>

          {/* the colour belongs to every face, ready-made or not */}
          <div role="group" aria-label="Colour" onKeyDown={moveWithinGroup} className="si-faces-dyes">
            {DYE_IDS.map((dye) => (
              <button
                key={dye}
                type="button"
                aria-pressed={spec.dye === dye}
                aria-label={`Colour: ${DYES[dye].label}`}
                title={DYES[dye].label}
                disabled={disabled}
                className={FOCUS}
                style={{ "--dye": DYES[dye].hex } as CSSProperties}
                onClick={() => onChange(writeFace({ ...spec, dye }))}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
