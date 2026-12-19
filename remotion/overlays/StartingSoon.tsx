import React from "react";
import {
  easeBezier,
  easeInCSS,
  easeOutCSS,
  clamp,
  assetSrc,
  fontBdEx700,
  fontHvEx900,
  fontRoman400,
  type OverlayCtx,
} from "./util";

const TITLE_BEZ: [number, number, number, number] = [0.22, 1, 0.36, 1];
const LOGO_BEZ: [number, number, number, number] = [0.2, 0.9, 0.2, 1];

interface StartingSoonProps {
  ctx: OverlayCtx;
  panel?: boolean;
}

export default function StartingSoon({ ctx }: StartingSoonProps) {
  const { localT, duration, phase, W, assets } = ctx;

  const leaving = phase === "leaving";

  // Per-element entrance starts at localT=0 with the component's own
  // duration/delay (framer-motion variants). Leave windows start at
  // (duration - elementLeaveDuration).
  const enterP = (dur: number, delay = 0) =>
    easeBezier(clamp((localT - delay) / dur, 0, 1), TITLE_BEZ);
  const leaveP = (dur: number) =>
    easeInCSS(clamp((localT - (duration - dur)) / dur, 0, 1));

  const pageOpacity = leaving
    ? 1 - easeInCSS(clamp((localT - (duration - 0.35)) / 0.35, 0, 1))
    : phase === "entering"
    ? easeOutCSS(clamp(localT / 0.55, 0, 1))
    : 1;

  // Title
  const titleP = leaving ? leaveP(0.32) : enterP(0.9);
  const titleOpacity = leaving ? 1 - titleP : titleP;
  const titleY = leaving ? -14 * titleP : 20 * (1 - titleP);
  const titleBlur = leaving ? 6 * titleP : 10 * (1 - titleP);

  // Logo
  const logoP = leaving ? leaveP(0.3) : enterP(1.1, 0.12);
  const logoOpacity = leaving ? 1 - logoP : logoP;
  const logoScale = leaving ? 1 - (1 - 0.985) * logoP : 0.92 + 0.08 * logoP;
  const logoY = leaving ? 18 * logoP : 36 * (1 - logoP);
  const logoRotate = leaving ? 0 : -1.5 * (1 - logoP);

  // Sponsor
  const sponsorP = leaving ? leaveP(0.28) : enterP(0.75, 0.3);
  const sponsorOpacity = leaving ? 1 - sponsorP : sponsorP;
  const sponsorY = leaving ? 12 * sponsorP : 18 * (1 - sponsorP);
  const sponsorBlur = leaving ? 4 * sponsorP : 8 * (1 - sponsorP);

  // Idle bob (framer-motion keyframes, 6s cycle): y [0,-10,0], rotate[-.4,.4,-.4]
  const cycle = (2 * Math.PI * ctx.t) / 6;
  const bobY = -5 * (1 - Math.cos(cycle));
  const bobRotate = 0.4 * Math.sin(cycle);

  const logoScale2 = logoScale;

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        overflow: "hidden",
        opacity: pageOpacity,
        background:
          "radial-gradient(circle at 50% 42%, rgba(255,255,255,0.07) 0%, rgba(255,255,255,0.025) 22%, rgba(0,0,0,0) 50%), linear-gradient(180deg, #090909 0%, #000 100%)",
      }}
    >
      {/* grid overlay */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          opacity: 0.11,
          mixBlendMode: "screen",
          pointerEvents: "none",
          backgroundImage:
            "linear-gradient(rgba(255,255,255,0.18) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.08) 1px, transparent 1px)",
          backgroundSize: "72px 72px",
          WebkitMaskImage:
            "radial-gradient(circle at center, black 30%, transparent 80%)",
          maskImage:
            "radial-gradient(circle at center, black 30%, transparent 80%)",
        }}
      />

      {/* Title */}
      <div
        style={{
          position: "absolute",
          left: "50%",
          top: Math.min(Math.max(42, 0.06 * W), 98),
          transform: `translateX(-50%) translateY(${titleY}px)`,
          opacity: titleOpacity,
          filter: `blur(${titleBlur}px)`,
        }}
      >
        <div
          style={{
            textTransform: "uppercase",
            letterSpacing: "0.18em",
            color: "rgba(255,255,255,0.9)",
            textAlign: "center",
            fontSize: Math.min(Math.max(32, 0.045 * W), 72),
            lineHeight: 0.92,
            ...fontHvEx900,
          }}
        >
          Starting Soon
        </div>
      </div>

      {/* Logo */}
      <div
        style={{
          position: "absolute",
          left: "50%",
          top: "50%",
          width: Math.min(0.52 * W, 1003),
          height: "auto",
          transform: `translate(-50%, -43%) scale(${logoScale2}) rotate(${logoRotate}deg) translateY(${logoY}px)`,
          opacity: logoOpacity,
        }}
      >
        <div
          style={{
            transform: `translateY(${bobY}px) rotate(${bobRotate}deg)`,
          }}
        >
          <img
            src={assetSrc(assets, "/user/1v1%20logo%20bigNAMETAG.png")}
            alt="1v1 logo"
            width={1003}
            height={1082}
            style={{
              width: "100%",
              height: "auto",
              display: "block",
              filter: "drop-shadow(0 18px 34px rgba(0,0,0,0.45))",
            }}
          />
        </div>
      </div>

      {/* Sponsor */}
      <div
        style={{
          position: "absolute",
          left: "50%",
          bottom: Math.min(Math.max(42, 0.06 * W), 92),
          transform: `translateX(-50%) translateY(${sponsorY}px)`,
          opacity: sponsorOpacity,
          filter: `blur(${sponsorBlur}px)`,
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
          <div
            style={{
              width: Math.min(0.42 * W, 818),
              height: 1,
              background: "rgba(255,255,255,0.65)",
              boxShadow: "0 0 18px rgba(255,255,255,0.22)",
            }}
          />
          <div style={{ marginTop: 20, display: "flex", alignItems: "center", gap: 32 }}>
            <div
              style={{
                textTransform: "uppercase",
                color: "rgba(255,255,255,0.7)",
                letterSpacing: "0.35em",
                fontSize: Math.min(Math.max(10, 0.012 * W), 18),
                ...fontRoman400,
              }}
            >
              Sponsored By
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 32 }}>
              <img
                src={assetSrc(assets, "/user/1v1%20logo%203.png")}
                alt="Sponsor mark"
                width={512}
                height={512}
                style={{
                  height: Math.min(Math.max(30, 0.034 * W), 48),
                  width: "auto",
                  display: "block",
                }}
              />
              <div
                style={{
                  textTransform: "uppercase",
                  color: "rgba(255,255,255,0.6)",
                  letterSpacing: "0.4em",
                  fontSize: Math.min(Math.max(9, 0.01 * W), 14),
                  ...fontBdEx700,
                }}
              >
                1v1 Final
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}