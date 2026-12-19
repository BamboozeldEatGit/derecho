import React from "react";
import { useCurrentFrame, Easing, staticFile } from "remotion";
import {
  interpolateProps,
  isVisibleAt,
  getOverlayAnimFrame,
  activeMarkerIndex,
  type TimelineState,
  type Track,
} from "../lib/replay";
import { replayOverlayConfig } from "./config";
import type { OverlayCtx, Phase } from "./overlays/util";
import StartingSoon from "./overlays/StartingSoon";
import GameTimer from "./overlays/GameTimer";
import ScoreBoard from "./overlays/ScoreBoard";
import PlayerNameCard from "./overlays/PlayerNameCard";

export type ReplayProps = {
  timeline: TimelineState;
  width?: number;
  height?: number;
  /** transparent background (MOV/prores alpha) vs opaque black (MP4) */
  alpha?: boolean;
  /** src -> data URI map for public/ assets the bundle cannot serve */
  assets?: Record<string, string>;
};

const FONT_FACES: Array<[string, string, number]> = [
  ["Helvetica Neue LT Pro BdEx", "/user/HelveticaNeueLTProBdEx.otf", 700],
  ["Helvetica Neue LT Pro HvEx", "/user/HelveticaNeueLTProHvEx.otf", 900],
  ["Helvetica Neue LT Pro", "/user/HelveticaNeueLTProRoman.otf", 400],
  ["Helvetica Neue LT Pro", "/user/HelveticaNeueLTProMd.otf", 500],
  ["Helvetica Neue LT Pro BdCn", "/user/HelveticaNeueLTProBdCn.otf", 700],
];

function fontFaceStyles(assets?: Record<string, string>): string {
  const rules = FONT_FACES.map(([family, src, weight]) => {
    const url = assets?.[src] ?? staticFile(src);
    return `@font-face{font-family:"${family}";src:url("${url}") format("opentype");font-weight:${weight};font-style:normal;font-display:block;}`;
  });
  return rules.join("");
}

function wrapperStyle(phase: Phase, progress: number): React.CSSProperties {
  if (phase === "entering") {
    const e = Easing.bezier(0.4, 0, 0.2, 1)(progress);
    return {
      opacity: e,
      filter: `blur(${(1 - e) * 12}px)`,
    };
  }
  if (phase === "leaving") {
    const e = Easing.bezier(0.42, 0, 1, 1)(progress);
    return {
      opacity: 1 - e,
      filter: `blur(${e * 8}px)`,
      transform: `translateY(${e * 30}px)`,
    };
  }
  return {};
}

function OverlayRenderer({
  track,
  props,
  ctx,
}: {
  track: Track;
  props: Record<string, any>;
  ctx: OverlayCtx;
}) {
  switch (track.overlayId) {
    case "StartingSoon":
      return <StartingSoon ctx={ctx} />;
    case "GameTimer":
      return (
        <GameTimer
          ctx={ctx}
          startQuarter={props.startQuarter}
          startTime={props.startTime}
          showReplay={props.showReplay}
        />
      );
    case "ScoreBoard":
      return (
        <ScoreBoard
          ctx={ctx}
          homeTeam={props.homeTeam}
          awayTeam={props.awayTeam}
          homeScore={props.homeScore}
          awayScore={props.awayScore}
          homeColor={props.homeColor}
          awayColor={props.awayColor}
          quarter={props.quarter}
          gameClock={props.gameClock}
        />
      );
    case "PlayerNameCard":
      return (
        <PlayerNameCard
          ctx={ctx}
          firstName={props.firstName}
          lastName={props.lastName}
          number={props.number}
          teamLogo={props.teamLogo}
        />
      );
    default:
      return null;
  }
}

export default function Replay({
  timeline,
  width = 1920,
  height = 1080,
  alpha = false,
  assets,
}: ReplayProps) {
  const frame = useCurrentFrame();
  const time = frame / timeline.fps;

  const visible = timeline.tracks
    .filter((track) => isVisibleAt(track, time))
    .filter((track) => {
      const inst = getOverlayAnimFrame(
        time,
        track,
        replayOverlayConfig[track.overlayId]?.animation
      );
      return inst.rendered;
    })
    .sort((a, b) => {
      const aP = replayOverlayConfig[a.overlayId]?.priority ?? 0;
      const bP = replayOverlayConfig[b.overlayId]?.priority ?? 0;
      return bP - aP;
    });

  return (
    <div
      style={{
        position: "relative",
        width,
        height,
        background: alpha ? "transparent" : "#000",
        overflow: "hidden",
      }}
    >
      <style dangerouslySetInnerHTML={{ __html: fontFaceStyles(assets) }} />
      {visible.map((track) => {
        const props = interpolateProps(track, time);
        if (!props) return null;
        const config = replayOverlayConfig[track.overlayId];
        const inst = getOverlayAnimFrame(time, track, config?.animation);
        const phase: Phase = inst.phase ?? "entered";
        const ctx: OverlayCtx = {
          t: time,
          localT: time - track.startTime,
          duration: track.endTime - track.startTime,
          phase,
          tk: activeMarkerIndex(track, time),
          markers: track.markers,
          W: width,
          H: height,
          assets,
        };
        return (
          <div
            key={track.overlayId}
            style={{
              position: "absolute",
              inset: 0,
              zIndex: config?.priority ?? 0,
              ...wrapperStyle(phase, inst.progress),
            }}
          >
            <OverlayRenderer track={track} props={props} ctx={ctx} />
          </div>
        );
      })}
    </div>
  );
}