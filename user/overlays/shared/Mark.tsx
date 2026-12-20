// The Derecho mark: a 40 px circle with the swirl (Figma 60:112).
import PATHS from "@/lib/overlays/mark-paths.json";
import { COLOR } from "@/lib/overlays/format.mjs";

export type BugStyle = "default" | "white" | "ink";

export default function Mark({ variant = "default", size = 40 }: { variant?: BugStyle; size?: number }) {
  const circle = variant === "default" ? COLOR.mint : variant === "ink" ? COLOR.ink : null;
  const swirl = variant === "default" ? COLOR.ink : variant === "ink" ? COLOR.mint : COLOR.textPrimary;
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-label="Derecho" role="img" style={{ display: "block" }} data-mark={variant}>
      {circle && <circle cx="20" cy="20" r="20" fill={circle} />}
      {(PATHS as string[]).map((d, i) => (
        <path key={i} d={d} fill={swirl} />
      ))}
    </svg>
  );
}
