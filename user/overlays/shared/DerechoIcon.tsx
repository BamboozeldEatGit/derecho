// A Derecho icon (icons/all.json, 24x24, 1.5 px strokes) in any colour.
import { ICON_SET } from "@/lib/overlays/format.mjs";

export default function DerechoIcon({ name, size = 24, color = "currentColor" }: { name: string | null; size?: number; color?: string }) {
  const inner = name ? (ICON_SET as Record<string, string>)[name] : null;
  if (!inner) return null;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ color, display: "block" }}
      aria-hidden
      data-icon={name}
      dangerouslySetInnerHTML={{ __html: inner }}
    />
  );
}
