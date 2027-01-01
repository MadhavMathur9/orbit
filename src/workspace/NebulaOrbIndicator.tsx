import { Orb } from "@yogesharc/thinking-orbs";

export interface NebulaOrbIndicatorProps {
  active: boolean;
  mode?: "reasoning" | "working";
  size?: number;
  label?: string;
}

/**
 * Animated 3D dot-matrix orb powered by @yogesharc/thinking-orbs.
 * Replaces static blinking dots whenever Nebula is thinking or designing.
 */
export function NebulaOrbIndicator({
  active,
  mode = "reasoning",
  size = 18,
  label,
}: NebulaOrbIndicatorProps) {
  return (
    <span
      className={`ws-nebula-orb ${active ? "is-active" : "is-settled"}`}
      aria-hidden={!label}
    >
      {!active ? (
        <Orb state="idle" size={size} speed={0.45} paused label={label} />
      ) : mode === "working" ? (
        <Orb state="working" variant="gyro" size={size} speed={1.15} label={label} />
      ) : (
        <Orb state="reasoning" variant="default" size={size} speed={1.15} label={label} />
      )}
    </span>
  );
}
