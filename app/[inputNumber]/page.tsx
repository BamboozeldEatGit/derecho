"use client";

import { use, useEffect, useState, useRef, useMemo, useSyncExternalStore } from "react";
import { overlays, overlayImports } from "@/user/overlays/registry";
import type { AnimationPhase } from "@/user/overlays/registry";
import { store, type AppState, type InputOverlayConfig } from "@/lib/store";
import { fetchVmixState } from "@/lib/vmix";
import { ObsWebSocketClient } from "@/lib/obs";

interface OverlayState {
  id: string;
  enabled: boolean;
  offsetX: number;
  offsetY: number;
}

interface AnimOverlay extends OverlayState {
  phase: AnimationPhase;
}

const subscribe = (cb: () => void) => store.subscribe(cb);
const getSnapshot = () => store.getState();
const serverSnapshot: AppState = {
  preview: [],
  live: [],
  keybinds: {},
  previewOverlayProps: {},
  liveOverlayProps: {},
  inputOverlayConfigs: {},
  vmixActiveInputKey: null,
  obsActiveSceneUuid: null,
  previousLiveOverlayProps: {},
  broadcastMode: "vmix",
  obsUrl: "ws://localhost:4455",
  obsConnected: false,
  sceneTransitionVideoEndedAt: null,
  previewTabs: {},
  activePreviewTab: "green",
};
const getServerSnapshot = () => serverSnapshot;

function OverlayAnim({ phase, offsetX, offsetY, zIndex, selfAnimated, children }: {
  phase: AnimationPhase;
  offsetX: number;
  offsetY: number;
  zIndex: number;
  /** the overlay runs its own enter/leave motion: no wrapper fade or blur */
  selfAnimated?: boolean;
  children: React.ReactNode;
}) {
  const [revealed, setRevealed] = useState(phase !== "entering");

  useEffect(() => {
    if (phase === "entering" && !revealed) {
      const raf = requestAnimationFrame(() => setRevealed(true));
      return () => cancelAnimationFrame(raf);
    }
  }, [phase, revealed]);

  const isLeaving = phase === "leaving";
  const show = !isLeaving && revealed;

  if (selfAnimated) {
    return (
      <div className="absolute inset-0" style={{ zIndex, transform: `translate(${offsetX}px, ${offsetY}px)` }}>
        {children}
      </div>
    );
  }

  return (
    <div
      className="absolute inset-0"
      style={{
        zIndex,
        transform: `translate(${offsetX}px, ${offsetY}px)`,
      }}
    >
      <div
        className="absolute inset-0"
        style={{
          opacity: isLeaving ? 0 : show ? 1 : 0,
          filter: isLeaving ? "blur(8px)" : show ? "blur(0px)" : "blur(12px)",
          transform: isLeaving ? "translateY(30px)" : "translateY(0)",
          transition: isLeaving
            ? "opacity 0.35s ease-in, filter 0.35s ease-in, transform 0.35s ease-in"
            : "opacity 1.2s cubic-bezier(0.4, 0, 0.2, 1), filter 1.2s cubic-bezier(0.4, 0, 0.2, 1)",
        }}
      >
        {children}
      </div>
    </div>
  );
}

function OverlayComponent({ id, phase, transitionKey, props }: { id: string; phase: AnimationPhase; transitionKey: number; props: Record<string, any> }) {
  const [Component, setComponent] = useState<React.ComponentType<any> | null>(null);

  useEffect(() => {
    const imp = overlayImports[id];
    if (imp) imp().then((mod) => setComponent(() => mod.default));
  }, [id]);

  if (!Component) return null;
  return <Component phase={phase} transitionKey={transitionKey} {...props} />;
}

export default function InputStreamOutPage({
  params,
}: {
  params: Promise<{ inputNumber: string }>;
}) {
  const { inputNumber } = use(params);
  const storeState = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const [inputKey, setInputKey] = useState<string | null>(null);
  const [renderQueue, setRenderQueue] = useState<AnimOverlay[]>([]);
  const [transitionKeys, setTransitionKeys] = useState<Record<string, number>>({});
  const [showInputSpecific, setShowInputSpecific] = useState(false);
  const [transitionProps, setTransitionProps] = useState<Record<string, Record<string, any>> | null>(null);

  const bgSet = useRef(false);
  const prevIdsRef = useRef<string[]>([]);
  const prevLivePropsRef = useRef<Record<string, Record<string, any>>>({});
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevActiveRef = useRef(false);
  const isFirstActivation = useRef(true);
  const animInitDone = useRef(false);
  const lastStingerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!bgSet.current) {
      document.body.style.background = "transparent";
      document.documentElement.style.background = "transparent";
      bgSet.current = true;
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    let interval: ReturnType<typeof setInterval>;

    async function resolve() {
      const mode = store.getState().broadcastMode;
      if (mode === "obs") {
        const { obsUrl } = store.getState();
        const client = new ObsWebSocketClient(obsUrl, "");
        try {
          await client.connect();
          const scenes = await client.getSceneList();
          client.disconnect();
          const num = parseInt(inputNumber, 10);
          const scene = scenes[num - 1];
          if (mounted) setInputKey(scene?.sceneUuid ?? null);
        } catch {
          if (mounted) setInputKey(null);
        }
        return;
      }
      try {
        const vmix = await fetchVmixState();
        const num = parseInt(inputNumber, 10);
        const input = vmix.inputs.find((i) => i.number === num);
        if (mounted) setInputKey(input?.key ?? null);
      } catch {
        if (mounted) setInputKey(null);
      }
    }

    resolve();
    interval = setInterval(resolve, 3000);
    return () => {
      mounted = false;
      clearInterval(interval);
    };
  }, [inputNumber]);

  const activeKey = storeState.broadcastMode === "obs" ? storeState.obsActiveSceneUuid : storeState.vmixActiveInputKey;
  const isActive = inputKey !== null && activeKey === inputKey;

  useEffect(() => {
    if (isActive && !prevActiveRef.current) {
      setTransitionProps(storeState.previousLiveOverlayProps);
      prevActiveRef.current = true;

      if (isFirstActivation.current) {
        isFirstActivation.current = false;
        setShowInputSpecific(true);
      } else if (storeState.broadcastMode === "obs") {
        setShowInputSpecific(false);
      } else {
        const config = inputKey ? storeState.inputOverlayConfigs[inputKey] : undefined;
        const delay = config?.transitionDelay ?? 0;
        if (delay > 0) {
          setShowInputSpecific(false);
          timerRef.current = setTimeout(() => {
            setShowInputSpecific(true);
            timerRef.current = null;
          }, delay);
        } else {
          setShowInputSpecific(true);
        }
      }
    } else if (!isActive && prevActiveRef.current) {
      setShowInputSpecific(false);
      setTransitionProps(null);
      prevActiveRef.current = false;
      lastStingerRef.current = null;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    } else {
      prevActiveRef.current = isActive;
    }

    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [isActive, inputKey, storeState.inputOverlayConfigs, storeState.previousLiveOverlayProps, storeState.broadcastMode]);

  useEffect(() => {
    if (
      storeState.broadcastMode === "obs" &&
      isActive &&
      prevActiveRef.current &&
      storeState.sceneTransitionVideoEndedAt !== null &&
      storeState.sceneTransitionVideoEndedAt !== lastStingerRef.current
    ) {
      lastStingerRef.current = storeState.sceneTransitionVideoEndedAt;
      setShowInputSpecific(true);
    }
  }, [storeState.sceneTransitionVideoEndedAt, isActive, storeState.broadcastMode]);

  const effectiveState = useMemo(() => {
    if (!inputKey) return { live: [] as OverlayState[], props: {} as Record<string, Record<string, any>> };

    const config = storeState.inputOverlayConfigs[inputKey];
    const result: { id: string; offsetX: number; offsetY: number }[] = [];

    for (const master of storeState.live) {
      const entry = config?.overlays?.[master.id];
      const configHides = entry?.enabled === false;

      if (configHides) continue;

      if (master.enabled) {
        result.push({ id: master.id, offsetX: master.offsetX, offsetY: master.offsetY });
      }
    }

    const live: OverlayState[] = result.map((s) => ({ id: s.id, enabled: true, offsetX: s.offsetX, offsetY: s.offsetY }));

    const props: Record<string, Record<string, any>> = {};
    for (const s of result) {
      const entry = config?.overlays?.[s.id];
      const configShows = entry?.enabled === true;
      if (isActive && configShows && showInputSpecific && entry?.props) {
        props[s.id] = { ...entry.props, ...(storeState.liveOverlayProps[s.id] ?? {}) };
      } else {
        props[s.id] = { ...(storeState.liveOverlayProps[s.id] ?? {}) };
      }
    }

    return { live, props };
  }, [isActive, showInputSpecific, inputKey, storeState.live, storeState.liveOverlayProps, storeState.inputOverlayConfigs]);

  const live = effectiveState.live;
  const liveOverlayProps = effectiveState.props;

  useEffect(() => {
    const prev = prevLivePropsRef.current;
    const next = liveOverlayProps;
    if (prev === next) return;
    if (Object.keys(prev).length === 0 && Object.keys(next).length === 0) return;
    const changed: string[] = [];
    const allIds = new Set([...Object.keys(prev), ...Object.keys(next)]);
    for (const id of allIds) {
      const a = prev[id] ?? {};
      const b = next[id] ?? {};
      if (
        Object.keys(a).length !== Object.keys(b).length ||
        Object.keys(a).some((k) => a[k] !== b[k])
      ) {
        changed.push(id);
      }
    }
    if (changed.length > 0) {
      setTransitionKeys((ks) => {
        const nextKs = { ...ks };
        for (const id of changed) {
          nextKs[id] = (ks[id] ?? 0) + 1;
        }
        return nextKs;
      });
    }
    prevLivePropsRef.current = next;
  }, [liveOverlayProps]);

  useEffect(() => {
    Promise.all(overlays.map((o) => o.import()));
  }, []);

  useEffect(() => {
    const curEnabled = live.filter((s) => s.enabled);
    const curIds = curEnabled.map((s) => s.id);
    const prevIds = prevIdsRef.current;

    if (prevIds.length === 0 && renderQueue.length === 0 && !animInitDone.current) {
      animInitDone.current = true;
      const initial = curEnabled.map((s) => ({ ...s, phase: "entered" as const }));
      setRenderQueue(initial);
      prevIdsRef.current = initial.map((s) => s.id);
      return;
    }

    if (prevIds.length === curIds.length && prevIds.every((id, i) => id === curIds[i])) return;

    const prevSet = new Set(prevIds);
    const curSet = new Set(curIds);

    const entering = curEnabled.filter((s) => !prevSet.has(s.id));
    const leavingIds = prevIds.filter((id) => !curSet.has(id));

    if (entering.length === 0 && leavingIds.length === 0) return;

    setRenderQueue((prev) => {
      let next = [...prev];
      for (const id of leavingIds) {
        const cfg = overlays.find((o) => o.id === id);
        if (cfg) {
          const dur = cfg.animation?.leave ?? 0;
          if (dur > 0) {
            next = next.map((o) =>
              o.id === id ? { ...o, phase: "leaving" as const } : o,
            );
          } else {
            next = next.filter((o) => o.id !== id);
          }
        }
      }
      for (const s of entering) {
        const cfg = overlays.find((o) => o.id === s.id);
        const dur = cfg?.animation?.enter ?? 0;
        next = next.filter((o) => o.id !== s.id);
        next.push({
          ...s,
          phase: dur > 0 ? ("entering" as const) : ("entered" as const),
        });
      }
      return next;
    });

    for (const id of leavingIds) {
      const cfg = overlays.find((o) => o.id === id);
      const dur = cfg?.animation?.leave ?? 0;
      if (dur > 0) {
        setTimeout(() => {
          setRenderQueue((prev) => prev.filter((o) => o.id !== id));
        }, dur);
      }
    }

    for (const s of entering) {
      const cfg = overlays.find((o) => o.id === s.id);
      const dur = cfg?.animation?.enter ?? 0;
      if (dur > 0) {
        setTimeout(() => {
          setRenderQueue((prev) =>
            prev.map((o) =>
              o.id === s.id ? { ...o, phase: "entered" as const } : o,
            ),
          );
        }, dur);
      }
    }

    prevIdsRef.current = curIds;
  }, [live]);

  const sorted = renderQueue
    .map((s) => ({ state: s, config: overlays.find((o) => o.id === s.id)! }))
    .filter((x) => x.config)
    .sort((a, b) => b.config.priority - a.config.priority);

  const hasContent = sorted.length > 0;

  return (
    <div className="w-screen h-screen relative overflow-hidden" style={{ background: "transparent" }}>
      {sorted.map(({ state: s, config }) => (
        <OverlayAnim
          key={s.id}
          phase={s.phase}
          offsetX={s.offsetX}
          offsetY={s.offsetY}
          zIndex={config.priority}
          selfAnimated={config.selfAnimated}
        >
          <OverlayComponent
            id={s.id}
            phase={s.phase}
            transitionKey={transitionKeys[s.id] ?? 0}
            props={liveOverlayProps[s.id] ?? {}}
          />
        </OverlayAnim>
      ))}
      {!hasContent && <div className="absolute bottom-2 left-1/2 -translate-x-1/2 text-[10px] text-white/20" />}
    </div>
  );
}
