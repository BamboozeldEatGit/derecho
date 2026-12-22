"use client";

// Alert counter (Figma section 65:3049, chip set 65:3065). Top left at
// x 96, y 54: up to 3 chips for the 3 most severe alert types nationwide,
// most severe first. Each chip is the event's official NWS colour (emergencies:
// #E724AB) with black text, or white where black fails 4.5:1: the count
// (Geist SemiBold 18) and the NWS name (Medium 18), singular for a count of 1.
// Hidden when nothing is active and when the data is unknown; dimmed when the
// feed is stale. Motion (65:3307/3311/3315): the number rolls like a slot
// machine when it changes, a new chip fades in, a removed chip fades out.

import { AnimatePresence, motion } from "framer-motion";
import type { AnimationPhase } from "@/user/overlays/registry";
import Stage1080 from "@/user/overlays/shared/Stage1080";
import { STALE_STYLE, counterChips, dataState } from "@/lib/overlays/format.mjs";
import { useOverlayData } from "@/lib/overlays/useOverlayData";
import "@/user/overlays/shared/overlays.css";

export interface CounterChip {
  key: string;
  count: number;
  label: string;
  tier: string;
  /** Official NWS colour for the event (emergency magenta for emergencies). */
  color: string;
  /** Black or white, whichever reads at >= 4.5:1 on `color`. */
  textColor: string;
}

const EASE = [0.4, 0, 0.2, 1] as const;
const LINE = 23.4;

function CountRoll({ count }: { count: number }) {
  return (
    <span style={{ position: "relative", display: "inline-block", height: LINE, overflow: "hidden", fontWeight: 600 }}>
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={count}
          data-part="count"
          initial={{ y: LINE }}
          animate={{ y: 0 }}
          exit={{ y: -LINE }}
          transition={{ duration: 0.5, ease: [0.42, 0, 0.58, 1] }}
          style={{ display: "block" }}
        >
          {count}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** The counter at rest, in 1920x1080 coordinates. Pure apart from motion. */
export function AlertCounterView({ chips, stale }: { chips: CounterChip[]; stale: boolean }) {
  return (
    <div
      data-overlay="alert-counter"
      data-stale={stale ? "true" : "false"}
      style={{ position: "absolute", left: 96, top: 54, height: 32, display: "flex", gap: 8, ...(stale ? STALE_STYLE : null), transition: "opacity 400ms, filter 400ms" }}
    >
      <AnimatePresence initial={false}>
        {chips.map((c) => (
          <motion.div
            key={c.key}
            layout
            data-chip={c.key}
            data-tier={c.tier}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.4, ease: EASE }}
            style={{
              height: 32,
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "0 12px",
              borderRadius: 6,
              background: c.color,
              color: c.textColor,
              fontSize: 18,
              lineHeight: `${LINE}px`,
              whiteSpace: "nowrap",
            }}
          >
            <CountRoll count={c.count} />
            <span data-part="label" style={{ fontWeight: 500 }}>
              {c.label}
            </span>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

export default function AlertCounterOverlay({ phase }: { phase?: AnimationPhase }) {
  const { data } = useOverlayData();
  const state = dataState(data);
  const chips = phase === "leaving" ? [] : (counterChips(data) as CounterChip[]);
  return (
    <Stage1080>
      <AlertCounterView chips={chips} stale={state === "stale"} />
    </Stage1080>
  );
}
