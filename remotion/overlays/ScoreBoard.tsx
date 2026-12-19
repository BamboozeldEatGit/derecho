import React from "react";
import {
  assetSrc,
  fontBdEx700,
  fontHvEx800,
  vclamp,
  type OverlayCtx,
} from "./util";

interface ScoreBoardProps {
  ctx: OverlayCtx;
  homeTeam?: string;
  awayTeam?: string;
  homeScore?: number;
  awayScore?: number;
  homeColor?: string;
  awayColor?: string;
  quarter?: string;
  gameClock?: string;
}

export default function ScoreBoard({
  ctx,
  homeTeam = "HOME",
  awayTeam = "AWAY",
  homeScore = 0,
  awayScore = 0,
  homeColor = "#0B2E9E",
  awayColor = "#000000",
  quarter = "Q1",
  gameClock = "12:00",
}: ScoreBoardProps) {
  const { W } = ctx;

  const cellH = vclamp(56, 8.3, 90, W);
  const cellW = vclamp(140, 20.8, 250, W);
  const scoreBox = vclamp(56, 8.3, 90, W);
  const scoreText = vclamp(28, 4.4, 48, W);
  const logoBox = vclamp(28, 4.2, 45, W);
  const logoImg = vclamp(18, 2.9, 32, W);
  const subText = vclamp(8, 1.1, 12, W);
  const subPad = vclamp(4, 0.5, 8, W);
  const subGap = vclamp(2, 0.3, 5, W);
  const bottom = vclamp(40, 6.9, 100, W);

  return (
    <div
      style={{
        position: "absolute",
        bottom,
        left: "50%",
        transform: "translateX(-50%)",
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
        <div style={{ display: "flex" }}>
          {/* Home */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              height: cellH,
              width: cellW,
              background: homeColor,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%", flex: 1 }}>
              <span style={{ color: "#fff", lineHeight: 1, fontSize: scoreText, ...fontBdEx700 }}>
                {homeTeam}
              </span>
            </div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
                background: "#fff",
                width: scoreBox,
                height: scoreBox,
              }}
            >
              <span style={{ color: "#000", lineHeight: 1, fontSize: scoreText, ...fontBdEx700 }}>
                {String(homeScore)}
              </span>
            </div>
          </div>

          {/* Away */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              height: cellH,
              width: cellW,
              background: awayColor,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%", flex: 1 }}>
              <span style={{ color: "#fff", lineHeight: 1, fontSize: scoreText, ...fontBdEx700 }}>
                {awayTeam}
              </span>
            </div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
                background: "#fff",
                width: scoreBox,
                height: scoreBox,
              }}
            >
              <span style={{ color: "#000", lineHeight: 1, fontSize: scoreText, ...fontBdEx700 }}>
                {String(awayScore)}
              </span>
            </div>
          </div>
        </div>

        <div style={{ display: "inline-flex", alignItems: "center" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
              width: logoBox,
              height: logoBox,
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
              gap: subGap,
              whiteSpace: "nowrap",
              height: logoBox,
              padding: `0 ${subPad}px`,
              background: "#fff",
            }}
          >
            <span style={{ fontSize: subText, color: "#767676", ...fontHvEx800 }}>{quarter}</span>
            <span style={{ fontSize: subText, color: "#000", ...fontHvEx800 }}>{gameClock}</span>
          </div>
        </div>
      </div>
    </div>
  );
}