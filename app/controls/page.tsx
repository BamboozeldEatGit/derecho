"use client";

// /controls: the human operator's desk. Built to be read at a glance and
// worked fast during severe weather:
//   top    what is live now (program scene, who speaks, Agent Mode, alert sync, links)
//   centre PREVIEW | TRANSITION | PROGRAM, the scenes, the overlays of the preview bus
//   right  on air now, voice, emergency (Standby, stop voice, freeze agents)
// Every control drives the same store/hub commands as before: the preview
// tabs (previewTabs / store.setTab*), TRANSITION (transition:go + preview ->
// live), scenes (transition:preview-select), shortcuts, scene configs.

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ArrowRight, ChevronDown, ChevronUp, Film, Keyboard, Lock, RefreshCw, Settings, Square, VolumeX, Volume2, Snowflake } from "lucide-react";

import Link from "next/link";
import BrowserAddDialog from "@/components/BrowserAddDialog";
import ReplayProjectPicker from "@/components/ReplayProjectPicker";
import SceneConfigDialog from "@/components/SceneConfigDialog";
import SceneRulesDialog from "@/components/SceneRulesDialog";
import { useSceneRules, type SceneRulesPayload } from "@/lib/controls/useSceneRules";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { store, type AppState } from "@/lib/store";
import {
  useVmixState,
  useObsState,
  useSocketStatus,
  selectPreview,
  goTransition,
  refreshOverlaySources,
  type HubVmixInput,
} from "@/lib/realtime";
import { useAlertData, lastAlertDataAt } from "@/lib/alerts/useAlertData";
import { useOperator } from "@/lib/controls/useOperator";
import { sceneButtons, standbyScene, alertSyncSummary, voiceSummary, speakerName } from "@/lib/controls/operator.mjs";
import { cn } from "@/lib/utils";
import { overlays, type PropDefinition } from "@/user/overlays/registry";

// ---------------------------------------------------------------------------
// Derecho dark UI tokens. Mint is the only UI accent; alert colours are for alerts only.
const C = {
  canvas: "bg-[#011B16]",
  s1: "bg-[#0F1513]",
  s2: "bg-[#151C1A]",
  border: "border-[#1D2522]",
  text: "text-[#F6F9F8]",
  muted: "text-[#9EA7A4]",
  mint: "text-[#4ADB94]",
};
const LABEL = "text-[11px] font-medium uppercase tracking-[0.08em] text-[#9EA7A4]";

// ---------------------------------------------------------------------------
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
function useAppState() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}


// ---------------------------------------------------------------------------
// Keyboard shortcuts (unchanged actions; overlay toggles act on the active preview bus)

function eventToShortcut(e: { key: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean }): string {
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("ctrl");
  if (e.shiftKey) parts.push("shift");
  if (e.altKey) parts.push("alt");
  if (e.metaKey) parts.push("meta");
  const key = e.key;
  if (key === "Control" || key === "Shift" || key === "Alt" || key === "Meta") return "";
  parts.push(key.length === 1 ? key.toLowerCase() : key);
  return parts.join("+");
}

function formatShortcut(s: string): string {
  const names: Record<string, string> = {
    ctrl: "Ctrl", shift: "Shift", alt: "Alt", meta: "Meta", " ": "Space", enter: "Enter", escape: "Esc",
    arrowup: "↑", arrowdown: "↓", arrowleft: "←", arrowright: "→", tab: "Tab", backspace: "Bksp", delete: "Del",
  };
  return s
    .split("+")
    .map((p) => names[p] ?? names[p.toLowerCase()] ?? p.toUpperCase())
    .join("+");
}

function shortcutFor(state: AppState, action: string): string | null {
  return Object.entries(state.keybinds).find(([, v]) => v === action)?.[0] ?? null;
}

function toggleInActiveTab(overlayId: string) {
  const st = store.getState();
  const tabId = st.activePreviewTab;
  const tab = st.previewTabs[tabId];
  if (!tab) return;
  const cur = tab.overlays.find((o) => o.id === overlayId);
  store.setTabOverlayEnabled(tabId, overlayId, !cur?.enabled);
}

function dispatchShortcut(action: string) {
  if (action === "__transition__") return doTransition();
  if (action.startsWith("__toggle__:")) return toggleInActiveTab(action.slice("__toggle__:".length));
  if (action.startsWith("__prop_toggle__:")) {
    const [, id, propKey] = action.split(":");
    const st = store.getState();
    const cur = st.previewTabs[st.activePreviewTab]?.overlayProps[id]?.[propKey];
    store.setTabOverlayProp(st.activePreviewTab, id, propKey, !cur);
    return;
  }
  if (action.startsWith("__action__:")) {
    const [, id, propKey] = action.split(":");
    store.runPropAction(id, propKey);
    return;
  }
  toggleInActiveTab(action);
}

/** TRANSITION: cut the broadcast software to the next source (if one is set), then preview -> live. */
function doTransition() {
  const nextKey = store.getState().nextSourceKey ?? null;
  if (nextKey) {
    goTransition(nextKey);
    store.setNextSourceKey(null);
  }
  store.transitionToLive();
}

function setNext(key: string) {
  store.setNextSourceKey(key);
  store.previewInputOverlayConfig(key);
  selectPreview(key);
}

// ---------------------------------------------------------------------------
// Small parts

function Pill({ tone = "neutral", children, className }: { tone?: "mint" | "neutral" | "warn" | "dim"; children: React.ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md px-2 h-6 text-[12px] font-semibold uppercase tracking-[0.06em] whitespace-nowrap",
        tone === "mint" && "bg-[#4ADB94] text-[#011B16]",
        tone === "neutral" && "bg-[#151C1A] text-[#F6F9F8] border border-[#1D2522]",
        tone === "warn" && "bg-[#F6F9F8] text-[#011B16]",
        tone === "dim" && "bg-transparent text-[#9EA7A4] border border-[#1D2522]",
        className,
      )}
    >
      {children}
    </span>
  );
}

function Dot({ on }: { on: boolean }) {
  return <span className={cn("size-2.5 rounded-full shrink-0", on ? "bg-[#4ADB94]" : "bg-[#3A4441]")} />;
}

function Panel({ title, right, children, className }: { title: string; right?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-xl border flex flex-col min-h-0", C.s1, C.border, className)}>
      <header className="flex items-center justify-between gap-2 px-4 h-11 shrink-0">
        <h2 className={LABEL}>{title}</h2>
        {right}
      </header>
      <div className="px-4 pb-4 min-h-0 flex-1 flex flex-col">{children}</div>
    </section>
  );
}

function StatusBlock({ label, children, title }: { label: string; children: React.ReactNode; title?: string }) {
  return (
    <div className="flex flex-col justify-center gap-0.5 px-4 border-l border-[#1D2522] min-w-0" title={title}>
      <span className={LABEL}>{label}</span>
      <div className="flex items-center gap-2 min-w-0 text-[15px] font-semibold text-[#F6F9F8]">{children}</div>
    </div>
  );
}

function KeybindInput({ action, state }: { action: string; state: AppState }) {
  const [capturing, setCapturing] = useState(false);
  const binding = shortcutFor(state, action);
  return (
    <div className="flex items-center gap-1 shrink-0">
      <input
        readOnly
        value={capturing ? "press keys…" : binding ? formatShortcut(binding) : ""}
        placeholder="Set key"
        title="Click, then press a key or combo"
        onFocus={() => setCapturing(true)}
        onBlur={() => setCapturing(false)}
        onKeyDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const short = eventToShortcut(e);
          if (short) {
            store.setKeybind(short, action);
            setCapturing(false);
            (e.target as HTMLElement).blur();
          }
        }}
        className={cn(
          "h-8 w-28 rounded-md bg-[#011B16] text-[12px] text-center text-[#F6F9F8] border focus:outline-none cursor-pointer placeholder:text-[#9EA7A4]",
          capturing ? "border-[#4ADB94]" : "border-[#1D2522]",
        )}
      />
      {binding && (
        <button onClick={() => store.clearKeybind(action)} className="h-8 px-2 text-[12px] text-[#9EA7A4] hover:text-[#F6F9F8]" title="Clear shortcut">
          Clear
        </button>
      )}
    </div>
  );
}

function PropField({ prop, value, onValue }: { prop: PropDefinition; value: unknown; onValue: (v: unknown) => void }) {
  const base = "h-9 rounded-md bg-[#011B16] text-[13px] text-[#F6F9F8] border border-[#1D2522] focus:outline-none focus:border-[#4ADB94]";
  const fallback = prop.default;
  switch (prop.type) {
    case "number":
      return (
        <input type="number" value={Number(value ?? fallback ?? 0)} min={prop.min} max={prop.max} step={prop.step} onChange={(e) => onValue(Number(e.target.value))} className={`${base} w-full px-2`} />
      );
    case "boolean":
      return (
        <button
          role="switch"
          aria-checked={!!value}
          onClick={() => onValue(!value)}
          className={cn("w-12 h-7 rounded-full relative transition-colors", value ? "bg-[#4ADB94]" : "bg-[#2A3330]")}
        >
          <span className={cn("absolute left-0 top-1 size-5 rounded-full bg-[#F6F9F8] transition-transform", value ? "translate-x-6" : "translate-x-1")} />
        </button>
      );
    case "color":
      return <input type="color" value={String(value ?? fallback ?? "#000000")} onChange={(e) => onValue(e.target.value)} className="h-9 w-14 rounded-md border border-[#1D2522] bg-[#011B16] cursor-pointer" />;
    case "select":
      return (
        <select value={String(value ?? fallback ?? "")} onChange={(e) => onValue(e.target.value)} className={`${base} w-full px-2`}>
          {(prop.options ?? []).map((opt) => (
            <option key={String(opt.value)} value={String(opt.value)}>
              {opt.label}
            </option>
          ))}
        </select>
      );
    case "string":
    default:
      return <input value={String(value ?? "")} onChange={(e) => onValue(e.target.value)} className={`${base} w-full px-2`} />;
  }
}

// ---------------------------------------------------------------------------
// Top bar: what is live now

function TopBar({
  state,
  programName,
  connected,
  hubConnected,
  op,
  onReplay,
  onShortcut,
}: {
  state: AppState;
  programName: string | null;
  connected: boolean;
  hubConnected: boolean;
  op: ReturnType<typeof useOperator>;
  onReplay: () => void;
  onShortcut: () => void;
}) {
  const data = useAlertData();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, []);
  const sync = alertSyncSummary(data, data ? lastAlertDataAt() || now : 0, now);
  const v = voiceSummary(op.voice);
  const agent = op.agent;
  const [refreshing, setRefreshing] = useState(false);
  const isObs = state.broadcastMode === "obs";
  const lastSuccess = sync.lastSuccessAt ? new Date(sync.lastSuccessAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" }) : null;

  return (
    <header className={cn("flex items-stretch h-16 shrink-0 border-b", C.border, C.s1)}>
      <div className="flex items-center gap-3 px-5 shrink-0">
        <span className="text-[18px] font-semibold tracking-[-0.01em] text-[#F6F9F8]">Derecho</span>
        <span className={cn("text-[13px]", C.muted)}>Control</span>
      </div>

      <StatusBlock label="Program" title={connected ? `${isObs ? "OBS" : "vMix"} connected` : `${isObs ? "OBS" : "vMix"} not connected`}>
        {connected ? (
          <>
            <Pill tone="mint">Live</Pill>
            <span className="truncate max-w-[220px]" data-testid="program-name">{programName ?? "—"}</span>
          </>
        ) : (
          <Pill tone="warn">{isObs ? "OBS offline" : "vMix offline"}</Pill>
        )}
      </StatusBlock>

      <StatusBlock label="Speaking" title={v.engine ? `Voice engine ${v.engine}, mode ${v.mode}` : undefined}>
        {v.speaking ? (
          <>
            <Pill tone="mint" className="normal-case tracking-normal text-[13px]">{v.speaking}</Pill>
            <span className={cn("text-[13px] font-normal", C.muted)}>
              {v.urgent ? "warning read · " : ""}
              {v.sentence}
              {v.queued ? ` · ${v.queued} queued` : ""}
            </span>
          </>
        ) : (
          <span className={cn("font-normal", C.muted)}>{op.voice ? (v.queued ? `Nobody · ${v.queued} queued` : "Nobody") : "—"}</span>
        )}
        {v.muted && <Pill tone="warn">Muted</Pill>}
        {v.dryRun && <Pill tone="dim">Dry run</Pill>}
      </StatusBlock>

      <StatusBlock label="Agent Mode" title={agent?.agentApiKeySet === false ? "The hub has no agent key, so agents cannot connect" : undefined}>
        {agent ? (
          <>
            <button
              role="switch"
              aria-checked={agent.agentMode}
              onClick={() => op.setAgentMode(!agent.agentMode)}
              className={cn("w-12 h-7 rounded-full relative transition-colors shrink-0", agent.agentMode ? "bg-[#4ADB94]" : "bg-[#2A3330]")}
              title={agent.agentMode ? "Turn Agent Mode off" : "Turn Agent Mode on"}
            >
              <span className={cn("absolute left-0 top-1 size-5 rounded-full bg-[#F6F9F8] transition-transform", agent.agentMode ? "translate-x-6" : "translate-x-1")} />
            </button>
            <span>{agent.agentMode ? "On" : "Off"}</span>
            {agent.frozen && <Pill tone="warn">Frozen</Pill>}
          </>
        ) : (
          <span className={cn("font-normal", C.muted)}>—</span>
        )}
      </StatusBlock>

      <StatusBlock
        label="Alert sync"
        title={[sync.error ? `Last error: ${sync.error}` : null, sync.failures ? `${sync.failures} failed polls` : null, sync.hubSilent ? "The hub has not heard from the alert sync for over 3 minutes" : null].filter(Boolean).join("\n") || undefined}
      >
        {sync.state === "waiting" ? (
          <span className={cn("font-normal", C.muted)}>Waiting for data</span>
        ) : (
          <>
            <Pill tone={sync.mode === "replay" ? "neutral" : "mint"}>{sync.mode === "replay" ? `Replay ${sync.rate !== 1 ? `${sync.rate}×` : ""}` : "Live"}</Pill>
            {sync.state === "ok" ? (
              <span className="whitespace-nowrap">{sync.active ?? "—"} active</span>
            ) : (
              <Pill tone="warn">{sync.state === "error" ? "Error" : "Stale"}</Pill>
            )}
            <span className={cn("text-[13px] font-normal whitespace-nowrap", C.muted)} data-testid="sync-last-poll">
              {lastSuccess ? `poll ${lastSuccess}` : "no good poll"}
            </span>
          </>
        )}
      </StatusBlock>

      <div className="flex-1" />

      <div className="flex items-center gap-1 px-3 border-l border-[#1D2522]">
        <span className="flex items-center gap-2 px-2 text-[12px] text-[#9EA7A4]" title={hubConnected ? "Hub connected (localhost:3002)" : "Hub not connected"}>
          <Dot on={hubConnected} /> Hub
        </span>
        <IconButton
          label="Refresh sources"
          onClick={async () => {
            setRefreshing(true);
            try {
              const r = await refreshOverlaySources();
              op.report(r.ok ? `Refreshed ${r.count ?? ""} overlay sources`.replace("  ", " ") : `Refresh failed: ${r.error ?? ""}`, r.ok);
            } finally {
              setRefreshing(false);
            }
          }}
          disabled={refreshing}
        >
          <RefreshCw className={cn("size-4", refreshing && "animate-spin")} />
        </IconButton>
        <IconButton label="Shortcut" onClick={onShortcut}>
          <Keyboard className="size-4" />
        </IconButton>
        <IconButton label="Replay" onClick={onReplay}>
          <Film className="size-4" />
        </IconButton>
        <Link href="/settings" className="flex flex-col items-center justify-center gap-0.5 w-16 h-12 rounded-lg text-[#9EA7A4] hover:text-[#F6F9F8] hover:bg-[#151C1A]">
          <Settings className="size-4" />
          <span className="text-[10px]">Settings</span>
        </Link>
      </div>
    </header>
  );
}

function IconButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button onClick={onClick} disabled={disabled} className="flex flex-col items-center justify-center gap-0.5 w-16 h-12 rounded-lg text-[#9EA7A4] hover:text-[#F6F9F8] hover:bg-[#151C1A] disabled:opacity-50">
      {children}
      <span className="text-[10px] whitespace-nowrap">{label}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Monitors + TRANSITION

function Monitor({ label, sub, src, hint, live }: { label: string; sub?: string | null; src: string | null; hint?: string; live?: boolean }) {
  return (
    <div className="flex-1 min-w-0 flex flex-col gap-2">
      <div className="flex items-center gap-2 min-w-0 h-6">
        {live ? <Pill tone="mint">{label}</Pill> : <Pill tone="neutral">{label}</Pill>}
        {sub && <span className="truncate text-[14px] font-medium text-[#F6F9F8]">{sub}</span>}
      </div>
      <div className={cn("relative w-full aspect-video overflow-hidden rounded-lg border bg-black", live ? "border-[#4ADB94]" : "border-[#1D2522]")}>
        {src != null ? (
          <iframe src={src} title={label} className="absolute inset-0 w-full h-full border-0 pointer-events-none" />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-[13px] text-[#9EA7A4]">No {label.toLowerCase()} source</div>
        )}
        {hint && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="px-3 py-1.5 rounded-md bg-[#011B16]/80 text-[13px] text-[#9EA7A4]">{hint}</span>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Scenes (OBS: the 7 Derecho scenes in OBS's order; vMix: its inputs)

type SceneBtn = { key: string | null; name: string; number: number | null; program: boolean; preview: boolean; missing: boolean; standby?: boolean };

/** A scene's rules as chips: required (locked on while it is on air) and forbidden (kept off). */
function RuleChips({ name, rules, program }: { name: string; rules: SceneRulesPayload | null; program: boolean }) {
  const rule = rules?.rules?.[name];
  if (!rule) return null;
  const nameOf = (id: string) => overlays.find((o) => o.id === id)?.name.replace(/ \(.*\)$/, "") ?? id;
  const empty = program ? new Map((rules?.empty ?? []).map((e) => [e.id, e])) : new Map();
  const all = rule.forbidden.includes("*");
  return (
    <div className="mt-1.5 flex flex-wrap gap-1" data-testid={`rules-${name}`}>
      {rule.required.map((e) => {
        const em = empty.get(e.id);
        return (
          <span
            key={e.id}
            title={`${nameOf(e.id)} is required on ${name}: it comes on with the scene and cannot be turned off while it is on air${e.props ? ` (${Object.entries(e.props).map(([k, v]) => `${k}: ${v}`).join(", ")}${e.fill === "if-empty" ? ", only when empty" : ""})` : ""}${em ? `. Required but empty now: ${em.reason}` : ""}`}
            className={cn("inline-flex items-center gap-1 h-5 px-1.5 rounded text-[10px] font-semibold uppercase tracking-[0.04em] border", em && !em.partial ? "border-dashed border-[#9EA7A4] text-[#9EA7A4]" : "border-[#4ADB94]/50 text-[#4ADB94]")}
          >
            <Lock className="size-2.5" /> {nameOf(e.id)}
            {em && !em.partial ? " · empty" : ""}
          </span>
        );
      })}
      {all ? (
        <span className="inline-flex items-center h-5 px-1.5 rounded text-[10px] font-semibold uppercase tracking-[0.04em] border border-[#1D2522] text-[#9EA7A4]" title={`Every overlay is off while ${name} is on air`}>All off</span>
      ) : (
        rule.forbidden.map((id) => (
          <span key={id} className="inline-flex items-center h-5 px-1.5 rounded text-[10px] font-semibold uppercase tracking-[0.04em] border border-[#1D2522] text-[#9EA7A4] line-through" title={`${nameOf(id)} is off while ${name} is on air`}>
            {nameOf(id)}
          </span>
        ))
      )}
    </div>
  );
}

function ScenesRow({ state, items, onConfigure, onRules, rules, connected }: { state: AppState; items: SceneBtn[]; onConfigure: (b: SceneBtn) => void; onRules: (b: SceneBtn) => void; rules: SceneRulesPayload | null; connected: boolean }) {
  const nextKey = state.nextSourceKey ?? null;
  return (
    <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.max(items.length, 1)}, minmax(0, 1fr))` }}>
      {items.map((s) => {
        const isNext = !!s.key && s.key === nextKey;
        return (
          <div key={s.key ?? s.name} className="relative min-w-0">
            <button
              disabled={!s.key || !connected}
              onClick={() => s.key && setNext(s.key)}
              data-testid={`scene-${s.name}`}
              title={s.missing ? `${s.name} is not in OBS (run npm run scenes:setup)` : `Set ${s.name} as next, then press TRANSITION`}
              className={cn(
                "w-full h-[72px] rounded-lg border text-left px-3 flex flex-col justify-center gap-1 transition-colors",
                s.program ? "bg-[#4ADB94] border-[#4ADB94] text-[#011B16]" : isNext ? "bg-[#151C1A] border-[#4ADB94] text-[#F6F9F8] ring-1 ring-[#4ADB94]" : "bg-[#151C1A] border-[#1D2522] text-[#F6F9F8] hover:border-[#9EA7A4]",
                s.missing && "border-dashed opacity-50",
              )}
            >
              <span className="text-[15px] font-semibold leading-tight pr-14 line-clamp-2 break-words" title={s.name}>{s.name}</span>
              <span className={cn("text-[11px] font-semibold uppercase tracking-[0.08em]", s.program ? "text-[#011B16]" : isNext ? "text-[#4ADB94]" : "text-[#9EA7A4]")}>
                {s.program ? "On air" : isNext ? "Next" : s.missing ? "Missing in OBS" : s.number != null ? `Overlay /${s.number}` : "\u00a0"}
              </span>
            </button>
            {s.key && (
              <button
                onClick={() => onConfigure(s)}
                title={`Scene overlay config for ${s.name}`}
                className={cn("absolute top-1.5 right-1.5 p-1.5 rounded-md", s.program ? "text-[#011B16]/70 hover:bg-[#011B16]/10" : "text-[#9EA7A4] hover:text-[#F6F9F8] hover:bg-[#0F1513]")}
              >
                <Settings className="size-3.5" />
              </button>
            )}
            {rules?.rules?.[s.name] && (
              <button
                onClick={() => onRules(s)}
                data-testid={`rules-edit-${s.name}`}
                title={`Required components for ${s.name}`}
                className={cn("absolute top-1.5 right-8 p-1.5 rounded-md", s.program ? "text-[#011B16]/70 hover:bg-[#011B16]/10" : "text-[#9EA7A4] hover:text-[#F6F9F8] hover:bg-[#0F1513]")}
              >
                <Lock className="size-3.5" />
              </button>
            )}
            <RuleChips name={s.name} rules={rules} program={s.program} />
          </div>
        );
      })}
      {items.length === 0 && <div className="text-[13px] text-[#9EA7A4] py-4">{connected ? "No scenes found" : "Not connected to the broadcast software"}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Preview buses (tabs) and their overlays

function TabsRow({ state }: { state: AppState }) {
  const tabs = Object.values(state.previewTabs);
  return (
    <div className="flex gap-1.5 flex-wrap" role="tablist">
      {tabs.map((t) => {
        const active = t.id === state.activePreviewTab;
        const n = t.overlays.filter((o) => o.enabled).length;
        return (
          <button
            key={t.id}
            role="tab"
            aria-selected={active}
            onClick={() => store.setActivePreviewTab(t.id)}
            data-testid={`tab-${t.id}`}
            title={`${t.name}: stage overlays here, then TRANSITION`}
            className={cn(
              "h-10 px-4 rounded-lg border text-[14px] font-medium flex items-center gap-2",
              active ? "bg-[#151C1A] border-[#4ADB94] text-[#F6F9F8]" : "bg-transparent border-[#1D2522] text-[#9EA7A4] hover:text-[#F6F9F8]",
            )}
          >
            {t.name.replace(/^Preview\s+/i, "")}
            <span className={cn("min-w-5 h-5 px-1.5 rounded text-[11px] font-semibold inline-flex items-center justify-center", n ? "bg-[#4ADB94] text-[#011B16]" : "bg-[#0F1513] text-[#9EA7A4]")}>{n}</span>
          </button>
        );
      })}
    </div>
  );
}

function OverlayCard({ overlay, state, tabId, expanded, onExpand }: { overlay: (typeof overlays)[number]; state: AppState; tabId: string; expanded: boolean; onExpand: () => void }) {
  const tab = state.previewTabs[tabId];
  const os = tab?.overlays.find((o) => o.id === overlay.id);
  const enabled = !!os?.enabled;
  const onAir = !!state.live.find((o) => o.id === overlay.id)?.enabled;
  const props = tab?.overlayProps[overlay.id] ?? {};
  const fields = (overlay.props ?? []).filter((p) => p.type !== "button");
  const buttons = (overlay.props ?? []).filter((p) => p.type === "button");
  const key = shortcutFor(state, `__toggle__:${overlay.id}`);

  return (
    <div className={cn("rounded-lg border flex flex-col", expanded ? "col-span-full" : "", enabled ? "border-[#4ADB94]/60 bg-[#151C1A]" : "border-[#1D2522] bg-[#151C1A]")}>
      <div className="flex items-center gap-3 px-3 h-[60px]">
        <button
          role="switch"
          aria-checked={enabled}
          aria-label={`${overlay.name} in ${tab?.name ?? tabId}`}
          data-testid={`overlay-toggle-${overlay.id}`}
          onClick={() => tab && store.setTabOverlayEnabled(tabId, overlay.id, !enabled)}
          className={cn("w-12 h-7 rounded-full relative transition-colors shrink-0", enabled ? "bg-[#4ADB94]" : "bg-[#2A3330]")}
        >
          <span className={cn("absolute left-0 top-1 size-5 rounded-full bg-[#F6F9F8] transition-transform", enabled ? "translate-x-6" : "translate-x-1")} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold text-[#F6F9F8] truncate" title={overlay.description}>{overlay.name}</div>
          <div className="flex items-center gap-2 min-w-0 text-[12px] text-[#9EA7A4]">
            {onAir && <Pill tone="mint" className="h-[18px] px-1.5 text-[10px]">On air</Pill>}
            <span className="truncate">
              {enabled ? "In preview" : "Off"}
              {overlay.kind === "data" ? " · data" : ""}
              {key ? ` · key ${formatShortcut(key)}` : ""}
            </span>
          </div>
        </div>
        <button onClick={onExpand} data-testid={`overlay-expand-${overlay.id}`} className="h-9 px-2.5 rounded-md text-[12px] text-[#9EA7A4] hover:text-[#F6F9F8] hover:bg-[#0F1513] flex items-center gap-1" title={expanded ? "Hide settings" : "Settings and shortcuts"}>
          {expanded ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
          {fields.length + buttons.length > 0 ? "Props" : "Keys"}
        </button>
      </div>
      {expanded && (
        <div className="border-t border-[#1D2522] p-3 grid gap-x-6 gap-y-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))" }}>
          {fields.map((p) => (
            <label key={p.key} className="flex items-center justify-between gap-3 min-h-9">
              <span className="text-[13px] text-[#9EA7A4] truncate" title={p.key}>
                {p.label}
              </span>
              <span className="w-40 shrink-0 flex justify-end">
                <PropField prop={p} value={props[p.key]} onValue={(v) => store.setTabOverlayProp(tabId, overlay.id, p.key, v)} />
              </span>
            </label>
          ))}
          {buttons.map((p) => (
            <button key={p.key} onClick={() => store.runPropAction(overlay.id, p.key)} className="h-9 rounded-md bg-[#0F1513] border border-[#1D2522] text-[13px] text-[#F6F9F8] hover:border-[#9EA7A4]">
              {p.label}
            </button>
          ))}
          <div className="flex items-center justify-between gap-3 min-h-9">
            <span className="text-[13px] text-[#9EA7A4]">Offset x / y</span>
            <span className="flex gap-1.5">
              <input type="number" value={os?.offsetX ?? 0} onChange={(e) => store.setTabOverlayOffset(tabId, overlay.id, Number(e.target.value), os?.offsetY ?? 0)} className="h-9 w-[76px] rounded-md bg-[#011B16] text-[13px] text-center text-[#F6F9F8] border border-[#1D2522]" />
              <input type="number" value={os?.offsetY ?? 0} onChange={(e) => store.setTabOverlayOffset(tabId, overlay.id, os?.offsetX ?? 0, Number(e.target.value))} className="h-9 w-[76px] rounded-md bg-[#011B16] text-[13px] text-center text-[#F6F9F8] border border-[#1D2522]" />
            </span>
          </div>
          <div className="flex items-center justify-between gap-3 min-h-9">
            <span className="text-[13px] text-[#9EA7A4]">Toggle key</span>
            <KeybindInput action={`__toggle__:${overlay.id}`} state={state} />
          </div>
          {(overlay.props ?? [])
            .filter((p) => p.type === "button" || p.type === "boolean")
            .map((p) => (
              <div key={`k-${p.key}`} className="flex items-center justify-between gap-3 min-h-9">
                <span className="text-[13px] text-[#9EA7A4] truncate">Key: {p.label}</span>
                <KeybindInput action={p.type === "button" ? `__action__:${overlay.id}:${p.key}` : `__prop_toggle__:${overlay.id}:${p.key}`} state={state} />
              </div>
            ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Right rail: on air now, voice, emergency

function OnAirList({ state, rules }: { state: AppState; rules: SceneRulesPayload | null }) {
  const live = overlays.filter((o) => state.live.find((s) => s.id === o.id)?.enabled);
  const refused = (rules?.refused ?? []).slice(-3);
  return (
    <Panel title="Overlays on air" right={<span className="text-[13px] font-semibold text-[#F6F9F8]">{live.length}</span>}>
      {live.length === 0 ? (
        <p className="text-[14px] text-[#9EA7A4]">No overlays on air.</p>
      ) : (
        <ul className="flex flex-col gap-1.5" data-testid="on-air-list">
          {live.map((o) => (
            <li key={o.id} className="flex items-center gap-2.5 h-9 px-3 rounded-md bg-[#151C1A] text-[14px] text-[#F6F9F8]">
              <Dot on />
              <span className="truncate flex-1">{o.name}</span>
              {rules?.overlayRules?.[o.id] === "required" && (
                <span className="inline-flex items-center gap-1 text-[11px] text-[#4ADB94]" title={`Required by ${rules.program}: it stays on while that scene is on air`}>
                  <Lock className="size-3" /> {rules.program}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {(rules?.empty ?? []).filter((e) => !e.partial).map((e) => (
        <p key={e.id} className="mt-2 text-[12px] text-[#9EA7A4]" data-testid={`required-empty-${e.id}`}>
          {rules?.program} requires {e.id}, but it is empty: {e.reason}
        </p>
      ))}
      {refused.map((r) => (
        <p key={`${r.at}-${r.part}`} className="mt-2 text-[12px] text-[#F6F9F8]" role="status">
          Refused ({r.by}): {r.reason}
        </p>
      ))}
    </Panel>
  );
}

function VoicePanel({ op, lastSpeaker }: { op: ReturnType<typeof useOperator>; lastSpeaker: string }) {
  const v = voiceSummary(op.voice);
  return (
    <Panel title="Voice" right={v.mode ? <span className="text-[12px] text-[#9EA7A4]">{v.engine} · {v.mode}</span> : null}>
      <div className="flex flex-col gap-3">
        <div>
          <div className="text-[12px] text-[#9EA7A4] mb-1.5">Presenter on air</div>
          <div className="grid grid-cols-3 gap-1.5">
            {(["cheif", "gale", null] as const).map((sp) => {
              const sel = op.voice ? (op.voice.onAir ?? null) === sp : false;
              return (
                <button
                  key={String(sp)}
                  onClick={() => op.setOnAir(sp)}
                  className={cn("h-10 rounded-md border text-[14px] font-medium", sel ? "bg-[#4ADB94] border-[#4ADB94] text-[#011B16]" : "bg-[#151C1A] border-[#1D2522] text-[#F6F9F8] hover:border-[#9EA7A4]")}
                >
                  {speakerName(sp)}
                </button>
              );
            })}
          </div>
        </div>
        <div className="flex items-center gap-2 text-[14px] text-[#F6F9F8] min-h-6">
          {v.speaking ? (
            <>
              <Dot on /> {v.speaking} speaking {v.sentence ? `(${v.sentence})` : ""}
            </>
          ) : (
            <span className="text-[#9EA7A4]">Nobody speaking</span>
          )}
          <span className="ml-auto text-[#9EA7A4] text-[13px]">{v.queued} queued</span>
        </div>
        <div className="flex items-center gap-2 text-[12px] text-[#9EA7A4]" aria-label="Ready segment bank">
          <span>Ready bank</span>
          <span className={cn("font-medium", op.bank?.underMinimum ? "text-amber-300" : "text-[#F6F9F8]")}>{op.bank?.enabled ? `${Math.floor(op.bank.seconds ?? 0)}s` : "off"}</span>
          {op.bank?.underMinimum && <span className="text-amber-300">below 2 min</span>}
          {op.bank?.lastWriteAt && <span>· wrote {new Date(op.bank.lastWriteAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>}
        </div>
        <button
          onClick={() => op.setOnAir(v.muted ? lastSpeaker : null)}
          className="h-11 rounded-md border border-[#1D2522] bg-[#151C1A] text-[14px] font-medium text-[#F6F9F8] hover:border-[#9EA7A4] flex items-center justify-center gap-2"
          title={v.muted ? `Put ${speakerName(lastSpeaker)} back on air` : "Nobody on air: presenters can't speak until unmuted"}
        >
          {v.muted ? <Volume2 className="size-4" /> : <VolumeX className="size-4" />}
          {v.muted ? `Unmute (${speakerName(lastSpeaker)})` : "Mute presenters"}
        </button>
      </div>
    </Panel>
  );
}

function EmergencyPanel({ op, standbyKey, standbyOnAir, connected }: { op: ReturnType<typeof useOperator>; standbyKey: string | null; standbyOnAir: boolean; connected: boolean }) {
  const frozen = !!op.agent?.frozen;
  return (
    <section className="rounded-xl border-2 border-[#F6F9F8]/25 bg-[#0F1513] p-4 flex flex-col gap-2" aria-label="Emergency">
      <h2 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#F6F9F8] mb-1">Emergency</h2>
      <button
        disabled={!standbyKey || !connected}
        onClick={() => {
          if (!standbyKey) return;
          goTransition(standbyKey);
          op.report("Cut to Standby", true);
        }}
        data-testid="emergency-standby"
        className={cn("h-14 rounded-lg text-[16px] font-semibold flex items-center justify-center gap-2 disabled:opacity-40", standbyOnAir ? "bg-[#151C1A] text-[#9EA7A4] border border-[#1D2522]" : "bg-[#F6F9F8] text-[#011B16] hover:bg-white")}
        title={standbyKey ? "Cut the program to the Standby scene now" : "No Standby scene in OBS"}
      >
        <Square className="size-4" /> {standbyOnAir ? "Standby is on air" : "Cut to Standby"}
      </button>
      <button
        onClick={() => op.stopVoice()}
        data-testid="emergency-stop-voice"
        className="h-12 rounded-lg border border-[#F6F9F8]/40 bg-[#151C1A] text-[15px] font-semibold text-[#F6F9F8] hover:border-[#F6F9F8] flex items-center justify-center gap-2"
        title="Stop the line on air now and clear the voice queue"
      >
        <VolumeX className="size-4" /> Stop voice now
      </button>
      <button
        onClick={() => op.setFrozen(!frozen)}
        data-testid="emergency-freeze"
        className={cn("h-12 rounded-lg border text-[15px] font-semibold flex items-center justify-center gap-2", frozen ? "bg-[#F6F9F8] text-[#011B16] border-[#F6F9F8]" : "bg-[#151C1A] text-[#F6F9F8] border-[#F6F9F8]/40 hover:border-[#F6F9F8]")}
        title={frozen ? "Agents are frozen: their commands are refused. Click to unfreeze." : "Freeze Agent Mode: refuse every agent command (kill switch)"}
      >
        <Snowflake className="size-4" /> {frozen ? "Agents frozen · Unfreeze" : "Freeze agents"}
      </button>
    </section>
  );
}

function TransitionShortcutDialog({ open, onOpenChange, state }: { open: boolean; onOpenChange: (o: boolean) => void; state: AppState }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton className="bg-[#0F1513] text-[#F6F9F8] ring-[#1D2522]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[#F6F9F8]">
            <ArrowRight className="size-4 text-[#4ADB94]" /> Transition shortcut
          </DialogTitle>
          <DialogDescription className="text-[#9EA7A4]">Bind a keyboard shortcut that triggers the preview → live transition.</DialogDescription>
        </DialogHeader>
        <div className="flex items-center justify-between gap-2 rounded-lg border border-[#1D2522] bg-[#011B16] px-3 py-2">
          <span className="text-[13px] text-[#F6F9F8]">Trigger transition</span>
          <KeybindInput action="__transition__" state={state} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------

export default function ControlsPage() {
  const state = useAppState();
  const vmix = useVmixState();
  const obs = useObsState();
  const socketStatus = useSocketStatus();
  const op = useOperator();
  const isObs = state.broadcastMode === "obs";
  const connected = socketStatus === "connected" && (isObs ? obs.connected : vmix.connected);

  const [transitionDialogOpen, setTransitionDialogOpen] = useState(false);
  const [replayPickerOpen, setReplayPickerOpen] = useState(false);
  const [configFor, setConfigFor] = useState<SceneBtn | null>(null);
  const [rulesFor, setRulesFor] = useState<SceneBtn | null>(null);
  const sceneRules = useSceneRules();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);

  // Remember the last presenter on air, so Unmute puts them back.
  const lastSpeaker = op.lastOnAir;
  const lastAction = op.lastAction;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      const shortcut = eventToShortcut(e);
      if (!shortcut) return;
      const action = store.getState().keybinds[shortcut];
      if (!action) return;
      e.preventDefault();
      dispatchShortcut(action);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const items: SceneBtn[] = useMemo(() => {
    if (isObs) return sceneButtons(obs.scenes, obs.programSceneUuid, obs.previewSceneUuid).map((s) => ({ key: s.uuid, name: s.name, number: s.number, program: s.program, preview: s.preview, missing: s.missing, standby: s.standby }));
    return vmix.inputs.map((i: HubVmixInput) => ({ key: i.key, name: i.title, number: i.number, program: i.key === vmix.activeInputKey, preview: i.number === vmix.previewInputNumber, missing: false }));
  }, [isObs, obs.scenes, obs.programSceneUuid, obs.previewSceneUuid, vmix.inputs, vmix.activeInputKey, vmix.previewInputNumber]);

  const program = items.find((s) => s.program) ?? null;
  const nextItem = items.find((s) => s.key && s.key === state.nextSourceKey) ?? null;
  const standby = isObs ? standbyScene(obs.scenes) : null;
  // The LIVE monitor shows this scene's overlay output (/N, 1-based in the hub's list).
  const liveNumber = isObs
    ? obs.programSceneUuid
      ? obs.scenes.findIndex((s) => s.sceneUuid === obs.programSceneUuid) + 1
      : null
    : vmix.activeInputNumber ?? null;
  const activeTab = state.previewTabs[state.activePreviewTab];
  const stagedCount = activeTab?.overlays.filter((o) => o.enabled).length ?? 0;
  const transitionKey = shortcutFor(state, "__transition__");

  const transition = useCallback(() => {
    doTransition();
    setFlash(true);
    setTimeout(() => setFlash(false), 400);
  }, []);

  return (
    <div className={cn("h-full flex flex-col overflow-hidden", C.canvas, C.text)} style={{ fontFamily: "var(--font-geist-sans), system-ui, sans-serif" }}>
      <BrowserAddDialog />
      <TransitionShortcutDialog open={transitionDialogOpen} onOpenChange={setTransitionDialogOpen} state={state} />
      <ReplayProjectPicker open={replayPickerOpen} onOpenChange={setReplayPickerOpen} />
      <SceneConfigDialog
        itemKey={configFor?.key ?? ""}
        itemLabel={configFor?.name ?? ""}
        isScene={isObs}
        open={configFor != null}
        onOpenChange={(open) => {
          if (!open) setConfigFor(null);
        }}
      />

      <SceneRulesDialog
        scene={rulesFor?.name ?? ""}
        rule={rulesFor ? sceneRules.data?.rules?.[rulesFor.name] ?? null : null}
        isCustom={!!rulesFor && !!sceneRules.data?.custom?.includes(rulesFor.name)}
        open={rulesFor != null}
        onOpenChange={(open) => {
          if (!open) setRulesFor(null);
        }}
        onSave={sceneRules.save}
      />

      <TopBar
        state={state}
        programName={program?.name ?? (isObs ? obs.programSceneName : null)}
        connected={connected}
        hubConnected={socketStatus === "connected"}
        op={op}
        onReplay={() => setReplayPickerOpen(true)}
        onShortcut={() => setTransitionDialogOpen(true)}
      />

      <div className="flex-1 min-h-0 flex gap-4 p-4">
        <main className="flex-1 min-w-0 flex flex-col gap-4 min-h-0 overflow-y-auto">
          {/* Monitors */}
          <section className={cn("rounded-xl border p-4 flex items-stretch gap-4 shrink-0", C.s1, C.border)}>
            <Monitor
              label="Preview"
              sub={`${activeTab?.name ?? ""}${nextItem && !nextItem.program ? ` → ${nextItem.name}` : ""}`}
              src="/previewout"
              hint={stagedCount === 0 ? "Nothing staged in this preview bus" : undefined}
            />
            <div className="flex flex-col items-center justify-center gap-2 shrink-0 w-[150px]">
              <button
                onClick={transition}
                data-testid="transition"
                className={cn("w-full h-24 rounded-xl text-[17px] font-bold tracking-[0.04em] flex flex-col items-center justify-center gap-1 transition-colors", flash ? "bg-white text-[#011B16]" : "bg-[#4ADB94] text-[#011B16] hover:bg-[#6BE5A9]")}
                title="Take preview to live (and cut to the next scene if one is set)"
              >
                <ArrowRight className="size-6" />
                TRANSITION
              </button>
              <span className="text-[12px] text-[#9EA7A4] text-center leading-tight">
                {nextItem && !nextItem.program ? (
                  <>
                    cuts to <span className="text-[#F6F9F8]">{nextItem.name}</span>
                  </>
                ) : (
                  "overlays only"
                )}
              </span>
              <button onClick={() => setTransitionDialogOpen(true)} className="text-[12px] text-[#9EA7A4] hover:text-[#F6F9F8] underline-offset-2 hover:underline">
                {transitionKey ? `key ${formatShortcut(transitionKey)}` : "set a key"}
              </button>
            </div>
            <Monitor label="Program" sub={program?.name ?? null} src={liveNumber != null && liveNumber > 0 ? `/${liveNumber}` : null} live={connected && !!program} />
          </section>

          {/* Scenes */}
          <section className={cn("rounded-xl border p-4 shrink-0", C.s1, C.border)}>
            <div className="flex items-center justify-between mb-3">
              <h2 className={LABEL}>{isObs ? "Scenes" : "Inputs"}</h2>
              <span className="text-[12px] text-[#9EA7A4]">Pick the next scene, then TRANSITION</span>
            </div>
            <ScenesRow state={state} items={items} onConfigure={setConfigFor} onRules={setRulesFor} rules={sceneRules.data} connected={connected} />
          </section>

          {/* Preview bus overlays */}
          <section className={cn("rounded-xl border p-4 flex flex-col gap-3 min-h-[240px]", C.s1, C.border)}>
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-4">
                <h2 className={LABEL}>Preview bus</h2>
                <TabsRow state={state} />
              </div>
              <span className="text-[12px] text-[#9EA7A4]">Switch overlays on in the bus, check PREVIEW, then TRANSITION</span>
            </div>
            <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))" }}>
              {overlays.map((o) => (
                <OverlayCard key={o.id} overlay={o} state={state} tabId={state.activePreviewTab} expanded={expanded === o.id} onExpand={() => setExpanded(expanded === o.id ? null : o.id)} />
              ))}
            </div>
          </section>
        </main>

        <aside className="w-[340px] shrink-0 flex flex-col gap-4 min-h-0 overflow-y-auto">
          <EmergencyPanel op={op} standbyKey={standby?.sceneUuid ?? null} standbyOnAir={!!standby && standby.sceneUuid === obs.programSceneUuid} connected={connected} />
          <VoicePanel op={op} lastSpeaker={lastSpeaker} />
          <OnAirList state={state} rules={sceneRules.data} />
          {lastAction && (
            <div role="status" className={cn("rounded-lg px-3 py-2 text-[13px] border", lastAction.ok ? "border-[#1D2522] bg-[#151C1A] text-[#F6F9F8]" : "border-[#F6F9F8] bg-[#F6F9F8] text-[#011B16]")}>
              {lastAction.text}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
