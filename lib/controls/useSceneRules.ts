"use client";

// /controls: the scene rules from the hub (socket-server.mjs "scene:rules"):
// each scene's required / forbidden components, the program scene's status
// (required-but-empty, refusals) and the editor's save (scene-rules:set). The
// hub keeps the rules in the show state (state.sceneRules), which every page
// stores with the rest of the state, so an edit persists like a scene config.

import { useCallback, useEffect, useState } from "react";
import { io, type Socket } from "socket.io-client";
import type { SceneRule } from "@/lib/state-ops";

const SOCKET_URL = "http://localhost:3002";

export interface SceneRulesPayload {
  rules: Record<string, SceneRule>;
  defaults: Record<string, SceneRule>;
  custom: string[];
  problems: string[];
  program: string | null;
  overlayRules: Record<string, "required" | "forbidden" | "free">;
  required: { id: string; props: Record<string, unknown>; locked: string[]; fill: string }[];
  forbidden: string[];
  empty: { id: string; reason: string; partial?: boolean }[];
  focus: { key: string; id: string; name: string | null } | null;
  describe: string | null;
  refused: { at: string; by: string; scene: string; part: string; reason: string }[];
}

let sock: Socket | null = null;
function socket(): Socket | null {
  if (typeof window === "undefined") return null;
  if (!sock) sock = io(SOCKET_URL, { transports: ["websocket", "polling"] });
  return sock;
}

export function useSceneRules() {
  const [data, setData] = useState<SceneRulesPayload | null>(null);
  useEffect(() => {
    const s = socket();
    if (!s) return;
    const on = (p: SceneRulesPayload) => setData(p);
    s.on("scene:rules", on);
    s.emit("scene-rules:get", on);
    return () => {
      s.off("scene:rules", on);
    };
  }, []);
  /** Save one scene's rule (null: back to its default). Resolves with the hub's answer. */
  const save = useCallback((scene: string, rule: SceneRule | null) => {
    return new Promise<{ ok: boolean; error?: string; problems?: string[] }>((resolve) => {
      const s = socket();
      if (!s) return resolve({ ok: false, error: "not connected to the hub" });
      const t = setTimeout(() => resolve({ ok: false, error: "the hub did not answer" }), 5000);
      s.emit("scene-rules:set", { scene, rule }, (r: { ok: boolean; error?: string; problems?: string[] } & Partial<SceneRulesPayload>) => {
        clearTimeout(t);
        if (r?.ok && r.rules) setData(r as SceneRulesPayload);
        resolve(r);
      });
    });
  }, []);
  return { data, save };
}
