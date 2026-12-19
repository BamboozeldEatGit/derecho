import React from "react";
import {
  assetSrc,
  easeBezier,
  easeOutCSS,
  clamp,
  fontHvEx700,
  vclamp,
  type OverlayCtx,
} from "./util";

interface GameTimerProps {
  ctx: OverlayCtx;
  startQuarter?: string;
  startTime?: string;
  showReplay?: boolean;
}

export default function GameTimer({
  ctx,
  startQuarter = "Start",
  startTime = "9:34",
  showReplay = false,
}: GameTimerProps) {
  const { localT, tk, markers, W } = ctx;

  const curShow = showReplay === true;

  // The live badge animates via CSS transitions when `showReplay` changes
  // (driven by transitionKey in streamout). Find the most recent marker
  // boundary where the flag flipped and replay those exactly:
  //  - max-width / margin-left: 0.4s cubic-bezier(0.4,0,0.2,1)
  //  - opacity:               0.3s ease-out
  let badgeW = 0;
  let badgeOp = 0;
  let badgeML = 0;
  if (tk > 0 && markers[tk] && markers[tk].time <= localT) {
    const prevShow = markers[tk - 1]?.props?.showReplay === true;
    const changed = prevShow !== curShow;
    if (changed) {
      const since = localT - markers[tk].time;
      const maxW = vclamp(70, 10.6, 111, W);
      const ml = vclamp(3, 0.4, 6, W);
      const widthEase = easeBezier(clamp(since / 0.4, 0, 1), [0.4, 0, 0.2, 1]);
      const opacityEase = easeOutCSS(clamp(since / 0.3, 0, 1));
      badgeW = curShow ? widthEase * maxW : (1 - widthEase) * maxW;
      badgeML = curShow ? widthEase * ml : (1 - widthEase) * ml;
      badgeOp = curShow ? opacityEase : 1 - opacityEase;
    } else {
      badgeW = curShow ? vclamp(70, 10.6, 111, W) : 0;
      badgeML = curShow ? vclamp(3, 0.4, 6, W) : 0;
      badgeOp = curShow ? 1 : 0;
    }
  } else if (curShow) {
    badgeW = vclamp(70, 10.6, 111, W);
    badgeML = vclamp(3, 0.4, 6, W);
    badgeOp = 1;
  }

  const timerH = vclamp(28, 4.2, 45, W);
  const top = vclamp(16, 5.9, 64, W);
  const left = vclamp(16, 4.3, 83, W);
  const pad = vclamp(4, 0.5, 8, W);
  const gap = vclamp(2, 0.3, 5, W);
  const subText = vclamp(8, 1.1, 12, W);
  const logoImg = vclamp(18, 2.9, 32, W);
  const badgeText = vclamp(14, 2.2, 20, W);

  return (
    <div
      style={{
        position: "absolute",
        top,
        left,
        display: "inline-flex",
        alignItems: "center",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
          width: timerH,
          height: timerH,
          background: "#000",
        }}
      >
        <img
          src={assetSrc(ctx.assets, "/user/1v1%20logo%203.png")}
          alt="1v1"
          style={{ width: logoImg, height: "auto", display: "block" }}
        />
      </div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap,
          whiteSpace: "nowrap",
          height: timerH,
          padding: `0 ${pad}px`,
          background: "#fff",
        }}
      >
        <span style={{ fontSize: subText, letterSpacing: "0.02em", color: "#767676", ...fontHvEx700 }}>
          {startQuarter}
        </span>
        <span style={{ fontSize: subText, letterSpacing: "0.02em", color: "#000", ...fontHvEx700 }}>
          {startTime}
        </span>
      </div>

      {(badgeW > 0 || badgeOp > 0 || !curShow) && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
            overflow: "hidden",
            marginLeft: badgeML,
            height: timerH,
            background: "#FF0505",
            padding: "0 5px",
            maxWidth: badgeW,
            opacity: badgeOp,
          }}
        >
          <span
            style={{
              color: "#fff",
              lineHeight: 1,
              whiteSpace: "nowrap",
              fontSize: badgeText,
              ...fontHvEx700,
            }}
          >
            REPLAY
          </span>
        </div>
      )}
    </div>
  );
}