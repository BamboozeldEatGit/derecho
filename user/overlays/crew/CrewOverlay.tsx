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

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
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
import {
  ARROW_COLORS,
  AVOID_LOWER_THIRD,
  arrowStroke,
  newWarningKeys,
  planPoint,
  pointFrame,
  pointWarnings,
  pointerReduce,
  ringArrowPath,
  sceneForPath,
  sceneMapView,
} from "@/lib/overlays/crew-point.mjs";
import { useCrewVoice } from "@/lib/overlays/useCrewVoice";
import { useNow, useOverlayData } from "@/lib/overlays/useOverlayData";
import { readRadarView, subscribeRadarView } from "@/lib/radar/view-store";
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
  /** the dark disc's opacity: 1 at home, fades to 0 while the character travels to point */
  disc?: number;
}

/** One character at rest. Pure: no hooks, no clock. */
export function CrewCharacter({ character, expression, ring = 1, blink = false, size = CREW_SIZE, disc = 1 }: CrewCharacterProps) {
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
        opacity={disc >= 1 ? undefined : Math.max(0, disc).toFixed(3)}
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

export interface RingArrowProps {
  character: Character;
  /** 0 ring .. 1 arrow */
  arrow: number;
  /** toward the target, radians (screen) */
  angle: number;
  /** character centre to target, px */
  dist: number;
  /** the coloured voice ring's opacity (it takes over from the dark disc) */
  opacity: number;
  /** voice ring scale 1.00-1.06: the stroke pulses with it */
  ring?: number;
}

/** The forest of the dark disc, as a thin halo around the travelling ring-arrow. */
const ARROW_HALO = "#011B16";
/** Away from the disc the orb keeps a soft forest shadow so it reads on bright echoes. */
const AWAY_SHADOW = "drop-shadow(0 3px 8px rgba(1, 27, 22, 0.55))";

/** The voice ring that unfolds into an arrow (mint for Cheif, blue for Gale). Pure. */
export function RingArrow({ character, arrow, angle, dist, opacity, ring = 1 }: RingArrowProps) {
  if (opacity <= 0.001) return null;
  const d = ringArrowPath(arrow, angle, dist);
  return (
    <svg
      data-part="ring-arrow"
      data-arrow={arrow.toFixed(3)}
      width={CREW_SIZE}
      height={CREW_SIZE}
      viewBox={`0 0 ${CREW_SIZE} ${CREW_SIZE}`}
      overflow="visible"
      style={{ position: "absolute", left: 0, top: 0, overflow: "visible", opacity }}
    >
      {/* A forest halo under the stroke keeps the arrow readable on mint and green echoes. */}
      <path data-part="ring-arrow-halo" d={d} fill="none" stroke={ARROW_HALO} strokeOpacity={0.85} strokeWidth={arrowStroke(ring) + 6} strokeLinecap="round" strokeLinejoin="round" />
      <path d={d} fill="none" stroke={ARROW_COLORS[character]} strokeWidth={arrowStroke(ring)} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** A character away from home, pointing (from pointFrame). */
export interface CrewPointing {
  who: Character;
  x: number;
  y: number;
  disc: number;
  arrow: number;
  angle: number;
  dist: number;
  phase: string;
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
  /** the character out pointing, if any (one at a time) */
  pointing?: CrewPointing | null;
}

/** Both characters in 1920x1080 coordinates. Pure. */
export function CrewView({ layout, y, aside, cheifX, galeX, cheif, gale, visible = true, breathe = true, pointing = null }: CrewViewProps) {
  const slot = (x: number) => ({ position: "absolute" as const, left: x, top: y, width: CREW_SIZE, height: CREW_SIZE, transition: `top ${MOTION.liftMs}ms ${EASE_STANDARD}` });
  // Out pointing: the clock drives the position (no CSS transition), the disc fades, the ring becomes the arrow.
  const away = (who: Character) => (pointing && pointing.who === who ? pointing : null);
  const placed = (who: Character, x: number) => {
    const p = away(who);
    return p ? { position: "absolute" as const, left: Math.round(p.x * 10) / 10, top: Math.round(p.y * 10) / 10, width: CREW_SIZE, height: CREW_SIZE } : slot(x);
  };
  const arrowOf = (who: Character, ring: number) => {
    const p = away(who);
    return p ? <RingArrow character={who} arrow={p.arrow} angle={p.angle} dist={p.dist} opacity={1 - p.disc} ring={ring} /> : null;
  };
  const gp = away("gale");
  const cp = away("cheif");
  return (
    <div
      data-overlay="crew"
      data-layout={layout}
      data-aside={aside ? "true" : "false"}
      data-y={y}
      data-gale={gale.in ? "in" : "out"}
      data-pointing={pointing ? `${pointing.who}:${pointing.phase}` : "none"}
      style={{
        position: "absolute",
        inset: 0,
        opacity: visible && !aside ? 1 : 0,
        transition: `opacity ${MOTION.stepAsideMs}ms ${EASE_STANDARD}`,
      }}
    >
      <div
        data-slot="gale"
        data-away={gp ? "true" : "false"}
        style={{
          ...placed("gale", galeX),
          opacity: gale.in ? 1 : 0,
          transform: gale.in ? "translateX(0)" : `translateX(${CREW_SIZE / 2}px)`,
          transition: `${gp ? "" : `${slot(galeX).transition}, `}opacity ${gale.in ? MOTION.galeInMs : MOTION.galeOutMs}ms ${EASE_STANDARD}, transform ${gale.in ? MOTION.galeInMs : MOTION.galeOutMs}ms ${EASE_STANDARD}`,
          zIndex: gp ? 2 : undefined,
        }}
      >
        <div className={breathe ? "derecho-crew-breathe derecho-crew-breathe--offset" : undefined} style={{ position: "relative", filter: gp ? AWAY_SHADOW : undefined }}>
          {arrowOf("gale", gale.ring)}
          <CrewCharacter character="gale" expression={gale.expression} ring={gp ? 1 : gale.ring} blink={gale.blink} disc={gp ? gp.disc : 1} />
        </div>
      </div>
      <div data-slot="cheif" data-away={cp ? "true" : "false"} style={{ ...placed("cheif", cheifX), zIndex: cp ? 2 : undefined }}>
        <div className={breathe ? "derecho-crew-breathe" : undefined} style={{ position: "relative", filter: cp ? AWAY_SHADOW : undefined }}>
          {arrowOf("cheif", cheif.ring)}
          <CrewCharacter character="cheif" expression={cheif.expression} ring={cp ? 1 : cheif.ring} blink={cheif.blink} disc={cp ? cp.disc : 1} />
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
  /** alert:<id> | place:<name> | lat,lon (lib/overlays/crew-point.mjs) */
  pointTarget?: string;
  pointWho?: string;
  /** 0: until that presenter's line ends (max 12 s) */
  pointHoldMs?: number;
  /** a new id starts a point; the id present when the overlay loads is never replayed */
  pointId?: string;
  phase?: AnimationPhase;
}

type PointerState = { active: ReturnType<typeof pointerReduce>["active"]; pending: unknown };
const noRadar = () => null;
const pathScene = () => sceneForPath(window.location.pathname) as string | null;
const serverScene = () => null;

/** The pointer (one character out at a time) on a clock: performance.now() while someone is out. */
function useCrewPointer() {
  const [state, setState] = useState<PointerState>({ active: null, pending: null });
  const ref = useRef(state);
  const dispatch = (ev: Record<string, unknown>) => {
    const next = pointerReduce(ref.current, ev) as PointerState;
    if (next !== ref.current) {
      ref.current = next;
      setState(next);
    }
  };
  return { state, dispatch, ref };
}

export default function CrewOverlay({ cheifExpression = "auto", galeExpression = "auto", pointTarget = "", pointWho = "cheif", pointHoldMs = 0, pointId = "", phase }: CrewOverlayProps) {
  const { voice, levels } = useCrewVoice();
  const { data, receivedAt } = useOverlayData();
  const lt = useLowerThirdPhase();
  const layout = useSyncExternalStore(noSubscribe, pathLayout, serverLayout);
  const scene = useSyncExternalStore(noSubscribe, pathScene, serverScene);
  const radarView = useSyncExternalStore(subscribeRadarView, readRadarView, noRadar);
  const dataNow = useNow(5_000);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const r = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(r);
  }, []);
  const cheifBlink = useBlink();
  const galeBlink = useBlink();
  const { state: ptr, dispatch, ref: ptrRef } = useCrewPointer();
  const pointingGale = ptr.active?.who === "gale" || (ptr.pending as { who?: string } | null)?.who === "gale";
  const galeIn = useGaleIn(galeWanted(voice) || pointingGale);

  const reading = readKind(alertEvent(data, voice.alertId));
  const slots = crewSlots({ layout, ltPhase: lt });
  const warnings = useMemo(() => pointWarnings(data, receivedAt, dataNow) as { key: string }[], [data, receivedAt, dataNow]);
  const homeOf = (who: string) => ({ x: who === "gale" ? slots.galeX : slots.cheifX, y: slots.y });

  // A new pointId: resolve the target on this output's radar map and send the character.
  const lastId = useRef<string | null>(null);
  // The last refusal, on the overlay's root as data-point-refused (for the operator and tests); no re-render.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const setRefusal = (msg: string | null) => {
    if (msg) rootRef.current?.setAttribute("data-point-refused", msg);
    else rootRef.current?.removeAttribute("data-point-refused");
  };
  useEffect(() => {
    if (lastId.current === null) {
      lastId.current = pointId; // never replay the point that was live when the overlay loaded
      return;
    }
    if (pointId === lastId.current) return;
    lastId.current = pointId;
    if (!pointId || !pointTarget) return;
    const who = pointWho === "gale" ? "gale" : "cheif";
    const fail = (error: string) => {
      setRefusal(error);
      console.warn(`[crew] point ${pointId} refused: ${error}`);
    };
    if (slots.aside) return fail("The crew is stepped aside (lower third up on a panel scene).");
    const mv = sceneMapView({ scene, published: radarView, warnings });
    if (!mv.ok) return fail(mv.error);
    const other = who === "gale" ? homeOf("cheif") : homeOf("gale");
    const avoid = [...(who === "cheif" && !galeIn ? [] : [{ ...other, w: CREW_SIZE, h: CREW_SIZE }]), ...(lt !== "hidden" ? [AVOID_LOWER_THIRD] : [])];
    const plan = planPoint({ id: pointId, who, target: pointTarget, holdMs: pointHoldMs, view: mv.view, warnings, home: homeOf(who), avoid });
    if (!plan.ok) return fail(plan.error);
    setRefusal(null);
    dispatch({ type: "point", req: plan.req, t: performance.now() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pointId]);

  // A new warning pre-empts: everyone home now.
  const warnKeys = warnings.map((w) => w.key).join("|");
  const prevWarn = useRef<string[] | null>(null);
  useEffect(() => {
    const keys = warnings.map((w) => w.key);
    if (prevWarn.current && newWarningKeys(prevWarn.current, warnings).length && ptrRef.current.active) {
      dispatch({ type: "preempt", t: performance.now(), home: homeOf(ptrRef.current.active.who) });
    }
    prevWarn.current = keys;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [warnKeys]);

  // Stepped aside or leaving: home now.
  useEffect(() => {
    if ((slots.aside || phase === "leaving") && ptrRef.current.active) dispatch({ type: "home", t: performance.now() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slots.aside, phase]);

  // The clock: one frame per animation frame while someone is out.
  const [t, setT] = useState(0);
  const tickInfo = useRef({ speaking: voice.speaking as string | null, slots });
  useEffect(() => {
    tickInfo.current = { speaking: voice.speaking, slots };
  });
  const busy = !!(ptr.active || ptr.pending);
  useEffect(() => {
    if (!busy) return;
    let raf = 0;
    const step = () => {
      const now = performance.now();
      const a = ptrRef.current.active;
      const s = tickInfo.current.slots;
      const home = a ? { x: a.who === "gale" ? s.galeX : s.cheifX, y: s.y } : undefined;
      dispatch({ type: "tick", t: now, speaking: tickInfo.current.speaking, home });
      setT(now);
      if (ptrRef.current.active || ptrRef.current.pending) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);

  const a = ptr.active;
  const f = a ? pointFrame(a, t || a.t0) : null;
  const pointing = a && f && !f.done ? { who: a.who as Character, x: f.x, y: f.y, disc: f.disc, arrow: f.arrow, angle: a.angle, dist: a.dist, phase: f.phase } : null;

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
      <div ref={rootRef} style={{ display: "contents" }}>
        <CrewView layout={layout} {...slots} cheif={cheif} gale={gale} visible={shown && phase !== "leaving"} pointing={pointing} />
      </div>
    </Stage1080>
  );
}
