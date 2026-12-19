import React from "react";
import {
  easeBezier,
  easeInCSS,
  easeCubicOut,
  clamp,
  assetSrc,
  fontBdEx700,
  fontHvEx800,
  fontBdCn700,
  vclamp,
  type OverlayCtx,
} from "./util";

interface PlayerNameCardProps {
  ctx: OverlayCtx;
  firstName?: string;
  lastName?: string;
  number?: string;
  teamLogo?: string;
}

export default function PlayerNameCard({
  ctx,
  firstName = "FIRSTNAME",
  lastName = "LASTNAME",
  number = "##",
  teamLogo = "/user/1v1%20logo%203.png",
}: PlayerNameCardProps) {
  const { localT, duration, phase, markers, tk, W } = ctx;

  // Entrance: pnCardEnter 1.2s cubic-bezier(0.22,1,0.36,1) both
  const enterP = easeBezier(clamp(localT / 1.2, 0, 1), [0.22, 1, 0.36, 1]);
  // Leave: pnCardLeave 0.35s ease-in both (component-internal, stacks with wrapper)
  const leaveP = easeInCSS(clamp((localT - (duration - 0.35)) / 0.35, 0, 1));
  const isLeaving = phase === "leaving";
  const moved = isLeaving ? leaveP : enterP;
  const opacity = isLeaving ? 1 - moved : moved;
  const translateX = -40 * (1 - (isLeaving ? leaveP : enterP));
  const scale = 0.95 + 0.05 * (isLeaving ? 1 - leaveP : enterP);

  // Number roll + staggered name updates happen at marker boundaries
  // (transitionKey bumps) — matches the live component's 400ms eased roll and
  // the timeout(0)/timeout(50) name stagger.
  let displayNumber = String(number);
  let shownLastName = lastName;
  if (tk > 0 && markers[tk] && markers[tk].time <= localT) {
    const boundaryT = markers[tk].time;
    const since = localT - boundaryT;
    const prevNum = String(markers[tk - 1]?.props?.number ?? "##");
    const prevParsed = parseInt(prevNum, 10);
    const curParsed = parseInt(String(number), 10);
    if (!isNaN(prevParsed) && !isNaN(curParsed) && prevParsed !== curParsed && since < 0.4) {
      const e = easeCubicOut(since / 0.4);
      displayNumber = String(Math.round(prevParsed + (curParsed - prevParsed) * e));
    }
    if (since < 0.05) {
      shownLastName = String(markers[tk - 1]?.props?.lastName ?? lastName);
    }
  }

  const boxH = vclamp(64, 8.3, 90, W);
  const boxW = vclamp(280, 28, 325, W);
  const innerSize = vclamp(50, 6.5, 70, W);
  const nameSize = vclamp(34, 4.4, 48, W);
  const smallSize = vclamp(10, 1.3, 14, W);
  const bottom = vclamp(40, 6.9, 100, W);
  const left = vclamp(16, 4.3, 83, W);

  return (
    <div
      style={{
        position: "absolute",
        bottom,
        left,
        opacity,
        transform: `translateX(${translateX}px) scale(${scale})`,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          overflow: "hidden",
          background: "#0B2E9E",
          paddingLeft: 10,
          gap: 15,
          height: boxH,
          width: boxW,
        }}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            gap: 5,
            paddingTop: 10,
            paddingBottom: 10,
            flex: 1,
            minWidth: 0,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%" }}>
            <span
              style={{
                lineHeight: 1,
                textTransform: "uppercase",
                fontSize: smallSize,
                color: "#F4D161",
                ...fontHvEx800,
              }}
            >
              {firstName}
            </span>
            <span
              style={{
                lineHeight: 1,
                marginLeft: "auto",
                fontSize: smallSize,
                color: "#F4D161",
                ...fontBdEx700,
              }}
            >
              {displayNumber}
            </span>
          </div>
          <span
            style={{
              lineHeight: 1,
              textTransform: "uppercase",
              letterSpacing: "-0.01em",
              fontSize: nameSize,
              color: "#fff",
              ...fontBdCn700,
            }}
          >
            {shownLastName}
          </span>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
            overflow: "hidden",
            background: "#fff",
            width: boxH,
            height: boxH,
          }}
        >
          {teamLogo ? (
            <img
              src={assetSrc(ctx.assets, teamLogo)}
              alt="Team logo"
              style={{
                objectFit: "contain",
                width: innerSize,
                height: innerSize,
              }}
            />
          ) : (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                width: innerSize,
                height: innerSize,
              }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="#ccc" strokeWidth="1.5" style={{ width: "100%", height: "100%" }}>
                <path d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}