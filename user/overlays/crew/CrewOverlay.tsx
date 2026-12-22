"use client";

// Crew: Cheif and Gale on screen (Figma file g8XfnnEMf3jwJkGEzMCWJm, Crew
// component set 46:15203; Personality 30 States 46:15450, 31 On screen
// 46:15510, 34 Rules 46:15723; scene drafts 100:1937).
//
// Home is the bottom-right corner: 200 px, 96 px from the frame edges
// (x 1624, y 784), raised to y 736 while the lower third is up. Cheif, the
// main presenter, is there all show. Gale (same size, blue) enters 24 px to
// his left while Gale is on air, speaking or queued, and leaves 3 s after.
// The forest ring is their voice: while a character's line plays it scales
// 1.00-1.06 with the /voice page's level. Blink 100 ms every 3-6 s, breathing
// 2 px over 4 s, ease standard. No mouths, no bounce, no flashing.
//
// The art is Figma's own SVG export (public/crew/*.svg, turned into
// lib/overlays/crew-art.json by scripts/crew-art.mjs): ring, orb gradient and
// eye geometry are exact. The overlay draws ring and orb itself so the ring
// can pulse without moving the face.

import { useEffect, useState, useSyncExternalStore } from "react";
import type { AnimationPhase } from "@/user/overlays/registry";
import Stage1080 from "@/user/overlays/shared/Stage1080";
import ART from "@/lib/overlays/crew-art.json";
import {
  BLINKS,
  CREW_SIZE,
  EASE_STANDARD,
  MOTION,
  alertEvent,
  crewLayoutFor,
  crewSlots,
  galeWanted,
  nextBlinkDelay,
  readKind,
  resolveExpression,
  ringScale,
} from "@/lib/overlays/crew.mjs";
import { useCrewVoice } from "@/lib/overlays/useCrewVoice";
import { useOverlayData } from "@/lib/overlays/useOverlayData";
import { useLowerThirdPhase } from "@/lib/overlays/stage";
import "@/user/overlays/crew/crew.css";

export type Character = "cheif" | "gale";

type ArtEl = { tag: "ellipse" | "circle" | "path"; attrs: Record<string, string | number> };
const art = ART as unknown as {
  ring: { cx: number; cy: number; r: number; fill: string };
  orb: { cx: number; cy: number; r: number };
  gradient: { gradientTransform: string };
  orbStops: Record<string, { offset: number; color: string }[]>;
  eyes: Record<Character, Record<string, ArtEl[]>>;
};

// The viewBox is the ring's own box in the export's coordinates, so the ring fills the 200 px exactly.
const VB = `${art.ring.cx - art.ring.r} ${art.ring.cy - art.ring.r} ${2 * art.ring.r} ${2 * art.ring.r}`;
const EYE_CY = 160; // the eyes' centre line (export coordinates), the blink squashes toward it

const camel = (k: string) => k.replace(/-([a-z])/g, (_m, c) => c.toUpperCase());

export interface CrewCharacterProps {
  character: Character;
  expression: string;
  /** ring scale, 1.00-1.06 */
  ring?: number;
  /** eyes shut (100 ms blink) */
  blink?: boolean;
  size?: number;
}

/** One character at rest. Pure: no hooks, no clock. */
export function CrewCharacter({ character, expression, ring = 1, blink = false, size = CREW_SIZE }: CrewCharacterProps) {
  const face = art.eyes[character]?.[expression] ? expression : "neutral";
  const orbKey = face === "angry" ? "angry" : character;
  const gid = `derecho-crew-orb-${character}-${orbKey}`;
  const { cx, cy } = art.ring;
  const shut = blink && BLINKS.includes(face);
  return (
    <svg
      data-character={character}
      data-expression={face}
      data-ring={ring.toFixed(3)}
      data-blink={shut ? "true" : "false"}
      width={size}
      height={size}
      viewBox={VB}
      overflow="visible"
      style={{ display: "block", overflow: "visible" }}
      aria-label={`${character === "cheif" ? "Cheif" : "Gale"}, ${face}`}
    >
      <defs>
        <radialGradient id={gid} cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform={art.gradient.gradientTransform}>
          {art.orbStops[orbKey].map((s) => (
            <stop key={s.offset} offset={s.offset} stopColor={s.color} />
          ))}
        </radialGradient>
      </defs>
      <circle
        data-part="ring"
        cx={cx}
        cy={cy}
        r={art.ring.r}
        fill={art.ring.fill}
        transform={ring === 1 ? undefined : `translate(${cx} ${cy}) scale(${ring}) translate(${-cx} ${-cy})`}
      />
      <circle data-part="orb" cx={art.orb.cx} cy={art.orb.cy} r={art.orb.r} fill={`url(#${gid})`} />
      <g data-part="eyes" transform={shut ? `translate(0 ${EYE_CY}) scale(1 0.1) translate(0 ${-EYE_CY})` : undefined}>
        {art.eyes[character][face].map((el, i) => {
          const props = Object.fromEntries(Object.entries(el.attrs).map(([k, v]) => [camel(k), v]));
          if (el.tag === "ellipse") return <ellipse key={i} {...props} />;
          if (el.tag === "circle") return <circle key={i} {...props} />;
          return <path key={i} {...props} />;
        })}
      </g>
    </svg>
  );
}

export interface CrewSlotState {
  expression: string;
  ring: number;
  blink: boolean;
}

export interface CrewViewProps {
  layout: "full" | "panels";
  /** top of the crew (784 home, 736 above the lower third) */
  y: number;
  /** stepped aside (a panel scene with the lower third up) */
  aside: boolean;
  cheifX: number;
  galeX: number;
  cheif: CrewSlotState;
  gale: CrewSlotState & { in: boolean };
  /** the overlay itself is on (enter/leave) */
  visible?: boolean;
  /** breathing animation (off in still renders) */
  breathe?: boolean;
}

/** Both characters in 1920x1080 coordinates. Pure. */
export function CrewView({ layout, y, aside, cheifX, galeX, cheif, gale, visible = true, breathe = true }: CrewViewProps) {
  const slot = (x: number) => ({ position: "absolute" as const, left: x, top: y, width: CREW_SIZE, height: CREW_SIZE, transition: `top ${MOTION.liftMs}ms ${EASE_STANDARD}` });
  return (
    <div
      data-overlay="crew"
      data-layout={layout}
      data-aside={aside ? "true" : "false"}
      data-y={y}
      data-gale={gale.in ? "in" : "out"}
      style={{
        position: "absolute",
        inset: 0,
        opacity: visible && !aside ? 1 : 0,
        transition: `opacity ${MOTION.stepAsideMs}ms ${EASE_STANDARD}`,
      }}
    >
      <div
        data-slot="gale"
        style={{
          ...slot(galeX),
          opacity: gale.in ? 1 : 0,
          transform: gale.in ? "translateX(0)" : `translateX(${CREW_SIZE / 2}px)`,
          transition: `${slot(galeX).transition}, opacity ${gale.in ? MOTION.galeInMs : MOTION.galeOutMs}ms ${EASE_STANDARD}, transform ${gale.in ? MOTION.galeInMs : MOTION.galeOutMs}ms ${EASE_STANDARD}`,
        }}
      >
        <div className={breathe ? "derecho-crew-breathe derecho-crew-breathe--offset" : undefined}>
          <CrewCharacter character="gale" expression={gale.expression} ring={gale.ring} blink={gale.blink} />
        </div>
      </div>
      <div data-slot="cheif" style={slot(cheifX)}>
        <div className={breathe ? "derecho-crew-breathe" : undefined}>
          <CrewCharacter character="cheif" expression={cheif.expression} ring={cheif.ring} blink={cheif.blink} />
        </div>
      </div>
    </div>
  );
}

/** Blink 100 ms at a random 3-6 s interval. */
function useBlink(): boolean {
  const [shut, setShut] = useState(false);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const schedule = () => {
      t = setTimeout(() => {
        setShut(true);
        t = setTimeout(() => {
          setShut(false);
          schedule();
        }, MOTION.blinkMs);
      }, nextBlinkDelay());
    };
    schedule();
    return () => clearTimeout(t);
  }, []);
  return shut;
}

/** Gale in while wanted; out galeLingerMs after (the rule galePresence in lib/overlays/crew.mjs states and the tests check). */
function useGaleIn(wanted: boolean): boolean {
  const [linger, setLinger] = useState(false);
  const [prevWanted, setPrevWanted] = useState(wanted);
  if (prevWanted !== wanted) {
    // Adjust state on a prop change during render (React's documented pattern): start lingering when Gale stops being wanted.
    setPrevWanted(wanted);
    setLinger(!wanted);
  }
  useEffect(() => {
    if (wanted || !linger) return;
    const t = setTimeout(() => setLinger(false), MOTION.galeLingerMs);
    return () => clearTimeout(t);
  }, [wanted, linger]);
  return wanted || linger;
}

const noSubscribe = () => () => {};
const pathLayout = () => crewLayoutFor(window.location.pathname) as "full" | "panels";
const serverLayout = () => "full" as const;

export interface CrewOverlayProps {
  /** "auto" (default) or one of the eleven expressions; the presenter on air sets their own */
  cheifExpression?: string;
  galeExpression?: string;
  phase?: AnimationPhase;
}

export default function CrewOverlay({ cheifExpression = "auto", galeExpression = "auto", phase }: CrewOverlayProps) {
  const { voice, levels } = useCrewVoice();
  const { data } = useOverlayData();
  const lt = useLowerThirdPhase();
  const layout = useSyncExternalStore(noSubscribe, pathLayout, serverLayout);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const r = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(r);
  }, []);
  const cheifBlink = useBlink();
  const galeBlink = useBlink();
  const galeIn = useGaleIn(galeWanted(voice));

  const reading = readKind(alertEvent(data, voice.alertId));
  const slots = crewSlots({ layout, ltPhase: lt });
  const cheif = {
    expression: resolveExpression(cheifExpression, voice.speaking === "cheif" ? reading : null),
    ring: ringScale(levels.cheif),
    blink: cheifBlink,
  };
  const gale = {
    in: galeIn,
    expression: resolveExpression(galeExpression, voice.speaking === "gale" ? reading : null),
    ring: ringScale(levels.gale),
    blink: galeBlink,
  };

  return (
    <Stage1080>
      <CrewView layout={layout} {...slots} cheif={cheif} gale={gale} visible={shown && phase !== "leaving"} />
    </Stage1080>
  );
}
