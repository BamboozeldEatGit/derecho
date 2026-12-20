"use client";

// Every Derecho overlay is laid out on the 1920x1080 broadcast frame in
// Figma's pixel coordinates. This scales that frame to the page (1:1 in an
// OBS browser source set to 1920x1080; smaller in previews).

import { useSyncExternalStore, type ReactNode } from "react";

function subscribe(cb: () => void) {
  window.addEventListener("resize", cb);
  return () => window.removeEventListener("resize", cb);
}
const getScale = () => Math.min(window.innerWidth / 1920, window.innerHeight / 1080) || 1;

export default function Stage1080({ children }: { children: ReactNode }) {
  const scale = useSyncExternalStore(subscribe, getScale, () => 1);
  return (
    <div
      className="absolute left-0 top-0 pointer-events-none"
      style={{ width: 1920, height: 1080, transform: `scale(${scale})`, transformOrigin: "0 0", fontFamily: "var(--font-geist-sans), Geist, sans-serif" }}
    >
      {children}
    </div>
  );
}
