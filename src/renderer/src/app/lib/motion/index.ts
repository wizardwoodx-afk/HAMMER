import { installCarry } from "./carry";
import { installPointerLight } from "./pointer-light";

/** The moving parts that belong to the whole window. Installed by the shell. */
export function installWindowMotion(): () => void {
  const stop = [installCarry(), installPointerLight()];
  return () => stop.forEach((end) => end());
}
