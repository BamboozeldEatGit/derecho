"use client";

// Crew: Cheif and Gale on screen (Figma file g8XfnnEMf3jwJkGEzMCWJm: crew
// states 6:21 "Cheif", 6:22 "Cheif w/ pointer collapse", 6:26 "Cheif w/
// pointer out" on the Youtube page; Crew component set 46:15203 for the other
// faces; Personality 30 States 46:15450, 31 On screen 46:15510, 34 Rules
// 46:15723; scene drafts 100:1937).
//
// Home is the bottom-right corner: 200 px, 96 px from the frame edges
// (x 1624, y 784), raised to y 736 while the lower third is up. Cheif, the
// main presenter, is there all show. Gale (same size, blue) enters 24 px to
// his left while Gale is on air, speaking or queued, and leaves 3 s after.
// The forest disc is their voice at home: while a character's line plays it
// scales 1.00-1.06 with the /voice page's level. Blink 100 ms every 3-6 s,
// breathing 2 px over 4 s, ease standard. No mouths, no bounce, no flashing.
//
// The art (lib/overlays/crew-art.json, from scripts/crew-art.mjs) is drawn in
// the Figma state frame, 256 x 256 (disc r 128 at 128,128), shown at 200 px:
// disc, the soft rim (pointer coming), the tail pointer (pointer out), the orb
// gradient and the pill eyes.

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
  AVOID_LOWER_THIRD,
  newWarningKeys,
  planPoint,
  planGraphicPoint,
  parseTarget,
  pointFrame,
  pointWarnings,
  pointerInset,
  pointerReduce,
  pointerRotation,
  sceneForPath,
  sceneMapViews,
} from "@/lib/overlays/crew-point.mjs";
import { useCrewVoice } from "@/lib/overlays/useCrewVoice";
import { useNow, useOverlayData } from "@/lib/overlays/useOverlayData";
import { readRadarView, subscribeRadarView } from "@/lib/radar/view-store";
import { useViewState } from "@/lib/scenes/useViewState";
import { useGraphics } from "@/lib/graphics/useGraphics";
import { visibleOn } from "@/lib/graphics/view.mjs";
import { useLowerThirdPhase } from "@/lib/overlays/stage";
import "@/user/overlays/crew/crew.css";

export type Character = "cheif" | "gale";

type ArtEl = { tag: "ellipse" | "circle" | "path"; attrs: Record<string, string | number> };
const art = ART as unknown as {
  frame: number;
  disc: { cx: number; cy: number; r: number; fill: string };
  orb: { cx: number; cy: number; r: number };
  gradient: { cx: number; cy: number; r: number };
  orbStops: Record<string, { offset: number; color: string }[]>;
  rim: { coming: number; out: number; blur: number; stops: Record<string, string[]> };
  pointer: {
    d: string;
    aimDeg: number;
    gradient: { x1: number; y1: number; x2: number; y2: number };
    stops: Record<string, string[]>;
    stroke: { color: string; insideWidth: number };
  };
  eyeCy: number;
  eyes: Record<Character, Record<string, ArtEl[]>>;
};

// The viewBox is the Figma state frame (256), so the disc fills the 200 px exactly.
const VB = `0 0 ${art.frame} ${art.frame}`;
const AIM = (art.pointer.aimDeg * Math.PI) / 180;

const camel = (k: string) => k.replace(/-([a-z])/g, (_m, c) => c.toUpperCase());
const f3 = (v: number) => Math.round(v * 1000) / 1000;

export interface CrewCharacterProps {
  character: Character;
  expression: string;
  /** voice scale, 1.00-1.06: the disc at home, the rim while away */
  ring?: number;
  /** eyes shut (100 ms blink) */
  blink?: boolean;
  size?: number;
  /** the dark disc's opacity: 1 at home, fades to 0 before the character travels to point */
  disc?: number;
  /** the soft rim's opacity (Figma 6:22 "pointer collapse": the pointer is coming) */
  rim?: number;
  /** the tail pointer, 0 in .. 1 out (Figma 6:26 "pointer out") */
  pointer?: number;
  /** where the pointer aims, radians (screen); Figma's own aim is 75 deg, bottom right */
  pointerAngle?: number;
}

/** One character. Pure: no hooks, no clock. */
export function CrewCharacter({ character, expression, ring = 1, blink = false, size = CREW_SIZE, disc = 1, rim = 0, pointer = 0, pointerAngle = AIM }: CrewCharacterProps) {
  const face = art.eyes[character]?.[expression] ? expression : "neutral";
  const orbKey = face === "angry" ? "angry" : character;
  const id = `derecho-crew-${character}-${orbKey}`;
  const { cx, cy } = art.disc;
  const shut = blink && BLINKS.includes(face);
  const glowLevel = Math.max(0, Math.min(1, (ring - 1) / (MOTION.ringMax - 1)));
  // The rim shrinks from 101 (coming) to 95 (out) as the pointer comes out. It never scales with the
  // voice, at home or away: the voice glow below is the only audio visualizer.
  const rimR = f3(art.rim.coming + (art.rim.out - art.rim.coming) * Math.max(0, Math.min(1, pointer)));
  // The voice glow: a soft filled disc (blurred, like Figma's rim 6:25 / 6:27) behind the orb, its
  // radius 95-101 and opacity following the level. Filled, so it meets the orb with no seam (a
  // stroked ring left a dark band between the orb's edge at r 93.3 and the ring).
  const glowR = f3(art.rim.out + (art.rim.coming - art.rim.out) * glowLevel);
  const rimStops = art.rim.stops[orbKey] ?? art.rim.stops[character];
  const ptrStops = art.pointer.stops[character];
  const pg = art.pointer.gradient;
  const inset = pointerInset(pointer);
  return (
    <svg
      data-character={character}
      data-expression={face}
      data-ring={ring.toFixed(3)}
      data-rim-r={rimR}
      data-disc-scale="1.000"
      data-glow-level={glowLevel.toFixed(3)}
      data-blink={shut ? "true" : "false"}
      width={size}
      height={size}
      viewBox={VB}
      overflow="visible"
      style={{ display: "block", overflow: "visible" }}
      aria-label={`${character === "cheif" ? "Cheif" : "Gale"}, ${face}`}
    >
      <defs>
        <radialGradient id={`${id}-orb`} cx={art.gradient.cx} cy={art.gradient.cy} r={art.gradient.r} gradientUnits="userSpaceOnUse">
          {art.orbStops[orbKey].map((s) => (
            <stop key={s.offset} offset={s.offset} stopColor={s.color} />
          ))}
        </radialGradient>
        <linearGradient id={`${id}-voice-glow`} x1={cx} y1={f3(cy - glowR)} x2={cx} y2={f3(cy + glowR)} gradientUnits="userSpaceOnUse">
          <stop stopColor={rimStops[0]} />
          <stop offset={1} stopColor={rimStops[1]} />
        </linearGradient>
        <filter id={`${id}-voice-blur`} x="-20%" y="-20%" width="140%" height="140%" colorInterpolationFilters="sRGB">
          <feGaussianBlur stdDeviation={art.rim.blur} />
        </filter>
        {rim > 0.001 ? (
          <>
            <linearGradient id={`${id}-rim`} x1={cx} y1={f3(cy - rimR)} x2={cx} y2={f3(cy + rimR)} gradientUnits="userSpaceOnUse">
              <stop stopColor={rimStops[0]} />
              <stop offset={1} stopColor={rimStops[1]} />
            </linearGradient>
            <filter id={`${id}-blur`} x="-20%" y="-20%" width="140%" height="140%" colorInterpolationFilters="sRGB">
              <feGaussianBlur stdDeviation={art.rim.blur} />
            </filter>
          </>
        ) : null}
        {pointer > 0.001 ? (
          <>
            <linearGradient id={`${id}-ptr`} x1={pg.x1} y1={pg.y1} x2={pg.x2} y2={pg.y2} gradientUnits="userSpaceOnUse">
              <stop stopColor={ptrStops[0]} />
              <stop offset={1} stopColor={ptrStops[1]} />
            </linearGradient>
            <clipPath id={`${id}-ptr-clip`}>
              <path d={art.pointer.d} />
            </clipPath>
          </>
        ) : null}
      </defs>
      <circle
        data-part="ring"
        cx={cx}
        cy={cy}
        r={art.disc.r}
        fill={art.disc.fill}
        opacity={disc >= 1 ? undefined : Math.max(0, disc).toFixed(3)}
      />
      <circle
        data-part="voice-glow"
        data-glow-r={glowR}
        cx={cx}
        cy={cy}
        r={glowR}
        fill={`url(#${id}-voice-glow)`}
        filter={`url(#${id}-voice-blur)`}
        opacity={glowLevel.toFixed(3)}
        style={{ transition: `opacity ${glowLevel > 0.001 ? 150 : 300}ms ${EASE_STANDARD}` }}
      />
      {rim > 0.001 ? <circle data-part="rim" cx={cx} cy={cy} r={rimR} fill={`url(#${id}-rim)`} filter={`url(#${id}-blur)`} opacity={rim >= 1 ? undefined : rim.toFixed(3)} /> : null}
      {pointer > 0.001 ? (
        // Under the orb, so it slides out from behind it; out, it clears the orb as in Figma.
        <g
          data-part="pointer"
          data-pointer={pointer.toFixed(3)}
          data-rotate={pointerRotation(pointerAngle)}
          transform={`rotate(${pointerRotation(pointerAngle)} ${cx} ${cy})${inset ? ` translate(${f3(-Math.cos(AIM) * inset)} ${f3(-Math.sin(AIM) * inset)})` : ""}`}
        >
          <path d={art.pointer.d} fill={`url(#${id}-ptr)`} />
          <path d={art.pointer.d} fill="none" stroke={art.pointer.stroke.color} strokeWidth={art.pointer.stroke.insideWidth * 2} clipPath={`url(#${id}-ptr-clip)`} />
        </g>
      ) : null}
      <circle data-part="orb" cx={art.orb.cx} cy={art.orb.cy} r={art.orb.r} fill={`url(#${id}-orb)`} />
      <g data-part="eyes" transform={shut ? `translate(0 ${art.eyeCy}) scale(1 0.1) translate(0 ${-art.eyeCy})` : undefined}>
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

/** A character away from home, pointing (from pointFrame). */
export interface CrewPointing {
  who: Character;
  x: number;
  y: number;
  disc: number;
  rim: number;
  pointer: number;
  /** the pointer's aim at the target, radians */
  angle: number;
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
  /** Gale's top when it differs from Cheif's (Split View radar-cam: the right column, Gale under Cheif) */
  galeY?: number;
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
export function CrewView({ layout, y, aside, cheifX, galeX, galeY, cheif, gale, visible = true, breathe = true, pointing = null }: CrewViewProps) {
  const slot = (x: number, top = y) => ({ position: "absolute" as const, left: x, top, width: CREW_SIZE, height: CREW_SIZE, transition: `top ${MOTION.liftMs}ms ${EASE_STANDARD}, left ${MOTION.liftMs}ms ${EASE_STANDARD}` });
  // Out pointing: the clock drives the position (no CSS transition), the disc fades, the rim comes up, the pointer comes out.
  const away = (who: Character) => (pointing && pointing.who === who ? pointing : null);
  const placed = (who: Character, x: number) => {
    const p = away(who);
    return p ? { position: "absolute" as const, left: Math.round(p.x * 10) / 10, top: Math.round(p.y * 10) / 10, width: CREW_SIZE, height: CREW_SIZE } : slot(x, who === "gale" && galeY != null ? galeY : y);
  };
  const pose = (who: Character) => {
    const p = away(who);
    return p ? { disc: p.disc, rim: p.rim, pointer: p.pointer, pointerAngle: p.angle } : {};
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
        <div className={breathe ? "derecho-crew-breathe derecho-crew-breathe--offset" : undefined} style={{ position: "relative" }}>
          <CrewCharacter character="gale" expression={gale.expression} ring={gale.ring} blink={gale.blink} {...pose("gale")} />
        </div>
      </div>
      <div data-slot="cheif" data-away={cp ? "true" : "false"} style={{ ...placed("cheif", cheifX), zIndex: cp ? 2 : undefined }}>
        <div className={breathe ? "derecho-crew-breathe" : undefined} style={{ position: "relative" }}>
          <CrewCharacter character="cheif" expression={cheif.expression} ring={cheif.ring} blink={cheif.blink} {...pose("cheif")} />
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
  const hubView = useViewState();
  // The meteorologists' graphics on air (crew_point graphic:<slot>).
  const gfx = useGraphics();
  // Split View radar + cam: the crew's home is the top of the right column (Gale under Cheif), clear of the map and the lower third.
  const columnHome = scene === "Split View" ? hubView?.rendered?.split?.crewHome ?? null : null;
  const baseSlots = crewSlots({ layout, ltPhase: lt });
  const slots = columnHome
    ? { ...baseSlots, aside: false, y: columnHome.cheif.y, cheifX: columnHome.cheif.x, galeX: columnHome.gale.x, galeY: columnHome.gale.y }
    : { ...baseSlots, galeY: undefined as number | undefined };
  const warnings = useMemo(() => pointWarnings(data, receivedAt, dataNow) as { key: string }[], [data, receivedAt, dataNow]);
  const homeOf = (who: string) => ({ x: who === "gale" ? slots.galeX : slots.cheifX, y: who === "gale" && slots.galeY != null ? slots.galeY : slots.y });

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
    const other0 = who === "gale" ? homeOf("cheif") : homeOf("gale");
    const avoid0 = [...(who === "cheif" && !galeIn ? [] : [{ ...other0, w: CREW_SIZE, h: CREW_SIZE }]), ...(lt !== "hidden" ? [AVOID_LOWER_THIRD] : [])];
    const tk = parseTarget(pointTarget) as { kind: string; slot?: string };
    if (tk.kind === "graphic") {
      const sc = scene ?? gfx?.scene ?? null;
      const graphics = (gfx?.graphics ?? []).map((g) => ({ ...g, visible: visibleOn(g, sc, { cameraLive: !!gfx?.cameraLive, warningsInEffect: !!gfx?.warningsInEffect }).visible }));
      const gp = planGraphicPoint({ id: pointId, who, slot: tk.slot as string, graphics, home: homeOf(who), avoid: avoid0, holdMs: pointHoldMs });
      if (!gp.ok) return fail(String((gp as { error?: string }).error ?? "No graphic to point at."));
      setRefusal(null);
      dispatch({ type: "point", req: gp.req, t: performance.now() });
      return;
    }
    const mv = sceneMapViews({ scene, published: radarView, warnings, view: hubView });
    if (!mv.ok) return fail(mv.error);
    const other = who === "gale" ? homeOf("cheif") : homeOf("gale");
    const avoid = [...(who === "cheif" && !galeIn ? [] : [{ ...other, w: CREW_SIZE, h: CREW_SIZE }]), ...(lt !== "hidden" ? [AVOID_LOWER_THIRD] : [])];
    const spc = { mds: hubView?.spcData?.mds ?? [], watches: hubView?.spcData?.watches ?? [] };
    // The first map on screen the target is on (Split View: panel A, then B).
    let plan: ReturnType<typeof planPoint> = { ok: false, error: "No map on screen." };
    for (const view of mv.views) {
      plan = planPoint({ id: pointId, who, target: pointTarget, holdMs: pointHoldMs, view, warnings, home: homeOf(who), avoid, spc });
      if (plan.ok) break;
    }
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
      const home = a ? { x: a.who === "gale" ? s.galeX : s.cheifX, y: a.who === "gale" && s.galeY != null ? s.galeY : s.y } : undefined;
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
  const pointing = a && f && !f.done ? { who: a.who as Character, x: f.x, y: f.y, disc: f.disc, rim: f.rim, pointer: f.pointer, angle: f.angle, phase: f.phase } : null;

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
