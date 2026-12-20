"use client";

// The alert sync's data for the data overlays, plus when this browser got it
// (the bug and lower third run the sync clock forward from there) and a
// ticking "now". Null data means unknown: the overlays then show nothing.

import { useEffect, useRef, useState } from "react";
import { lastAlertDataAt, useAlertData } from "@/lib/alerts/useAlertData";
import type { AlertOverlayData } from "@/lib/alerts/types";

export interface OverlayFeed {
  data: AlertOverlayData | null;
  receivedAt: number;
}

export function useOverlayData(): OverlayFeed {
  const data = useAlertData();
  const [receivedAt, setReceivedAt] = useState(() => lastAlertDataAt());
  const last = useRef<AlertOverlayData | null>(null);
  useEffect(() => {
    if (data && data !== last.current) {
      last.current = data;
      setReceivedAt(lastAlertDataAt() || Date.now());
    }
  }, [data]);
  return { data, receivedAt };
}

/** Date.now(), re-read every `ms` (the clock text only changes once a minute). */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
