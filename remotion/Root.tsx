import React from "react";
import { Composition } from "remotion";
import Replay from "./Replay";
import type { ReplayProps } from "./Replay";
import { buildDefaultTimeline } from "../lib/replay";

// Structural match for remotion's AnyZodObject (no zod import needed).
type LooseZodObject = { _def: any; _input: any; [k: string]: any };

const root: React.FC = () => {
  return (
    <Composition<LooseZodObject, ReplayProps>
      id="Replay"
      component={Replay}
      defaultProps={{
        timeline: buildDefaultTimeline(),
        width: 1920,
        height: 1080,
        alpha: false,
        assets: {},
      }}
      durationInFrames={1}
      fps={30}
      width={1920}
      height={1080}
      calculateMetadata={async ({ props }) => {
        const tl = props.timeline;
        const fps = tl.fps || 30;
        const durationInFrames = Math.max(
          1,
          Math.ceil((tl.duration || 1) * fps)
        );
        return {
          durationInFrames,
          fps,
          width: props.width || 1920,
          height: props.height || 1080,
        };
      }}
    />
  );
};

export default root;