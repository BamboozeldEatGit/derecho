"use client";

import { useEffect, useRef, useState } from "react";
import { useSocketStatus } from "@/lib/realtime";

export default function HubConnectionGuard() {
  const status = useSocketStatus();
  const [triggered, setTriggered] = useState(false);
  const graceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isLanding = typeof window !== "undefined" && window.location.pathname === "/";

  useEffect(() => {
    if (isLanding) return;
    if (status === "disconnected") {
      if (!graceRef.current) {
        graceRef.current = setTimeout(() => setTriggered(true), 2000);
      }
    } else if (graceRef.current) {
      clearTimeout(graceRef.current);
      graceRef.current = null;
    }
  }, [status, isLanding]);

  useEffect(() => {
    if (triggered) window.location.assign("/");
  }, [triggered]);

  return null;
}