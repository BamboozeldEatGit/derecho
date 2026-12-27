// The director: shot plans, map-follow and the visual cadence (docs/SHOW-RUNNER.md,
// "Shot plans and map-follow"). Runs in the show runner. Every spoken line
// gets a plan when it starts playing (hub voice.started), so the picture
// changes with the words even when a model forgets its tools:
//
//   warning-read  Warning Focus, the radar flies to the warning, Cheif points at it
//   recap         2+ warnings: Split View with one warning per panel, Cheif points at A;
//                 else Radar Wide fitted to the warnings, pointing at the top one
//   radar-walk    Radar Wide, the radar flies to what the line names (or the most
//                 severe warning), the speaker points at the named town / warning
//   spc           Outlook with the matching layer; an MD or watch named by number is
//                 focused (card) and pointed at
//   camera        Split View radar-cam with the camera in B, or Multi-Cam (2+ live feeds)
//   quiet         Quiet Weather
//   handoff       nothing moves: the incoming character enters and greets
//   talk          map-follow only
//
// Map-follow (every line on a map scene): the warnings, towns, counties,
// states, MDs and watches the line names (lib/scenes/view-state.mjs
// matchLineTargets, real data only) move the map there: at most one move every
// 6 s, each view held at least 4 s, a presenter's own choice respected for
// SCENE_MIN_SECONDS (the hub refuses the runner while it holds), a new warning
// always wins. Several things in one line: fit them all. After ~20 s with
// nothing named the radar eases back to the scene's default.
//
// Cadence: while someone talks and nothing visual changed for cadenceMs
// (25 s), one gentle change (a zoom, a swap, a point, a layer), never
// flashing. Scenes go through the same hold as the scene policy (no switch
// within SCENE_MIN_SECONDS of the last unless a warning starts), never
// Standby; Multi-Cam is checked by the hub.
//
// Log: [runner] shot <kind> -> <what> (<result>); [runner] follow "<text>" -> <target> (zoom/point/skip <why>).

import { crewPoint } from "./crew-point.mjs";
import { createSceneGate } from "./scene-gate.mjs";
import { graphicsSceneHold } from "../graphics/scene-hold.mjs";

export const DIRECTOR_DEFAULTS = {
  sceneMinMs: 20_000,
  followGapMs: 6_000,
  followHoldMs: 4_000,
  followReturnMs: 20_000,
  cadenceMs: 25_000,
  pointTab: "red",
};

const MAP_SCENES = ["Radar Wide", "Warning Focus", "Split View"];
const isWarningEvent = (e) => /(Warning|Emergency)$/.test(String(e ?? ""));
const SPC_WORDS = /\b(spc|storm prediction center|outlook|mesoscale|discussion|\bmd\b|watch(es)?|risk|day (two|three|2|3)|tomorrow)\b/i;
const RADAR_WORDS = /\b(radar|echo(es)?|storms?|line of|cells?|supercells?|rotation|hail core|moving|tracking|heading|squall|bow(ing)?|couplet)\b/i;
const CAMERA_WORDS = /\b(cameras?|cams?|live looks?|live shots?|footage|video)\b/i;
const RECAP_WORDS = /\b(recap|rundown|round ?up|across the board|all (the |of the )?warnings|here'?s where|let'?s run through|quick look at everything)\b/i;

/**
 * Classify a line into a shot kind. Pure.
 * @param {{ speaker: string, text: string, alertId?: string | null, alertIds?: string[], seqKind?: string | null, shot?: string | null }} line
 * @param {{ warnings: { id: string, key: string, event: string }[], watches?: number, mds?: number, liveCameras?: number, matched?: { kind: string }[] }} c
 */
export function classifyLine(line, c) {
  const text = String(line.text ?? "");
  const warnings = c.warnings ?? [];
  if (line.shot) return line.shot;
  if (line.seqKind === "handoff" || line.seqKind === "handback") return "handoff";
  const w = line.alertId ? warnings.find((x) => x.id === line.alertId || x.key === line.alertId) : null;
  if (w && isWarningEvent(w.event) && line.speaker === "cheif") return "warning-read";
  if ((c.liveCameras ?? 0) > 0 && CAMERA_WORDS.test(text)) return "camera";
  const namedWarnings = (c.matched ?? []).filter((m) => m.kind === "warning").length;
  if ((line.alertIds?.length ?? 0) >= 2 || line.seqKind === "recap" || namedWarnings >= 2 || (warnings.length >= 2 && RECAP_WORDS.test(text))) return "recap";
  if ((c.matched ?? []).some((m) => m.kind === "md" || m.kind === "watch")) return "spc";
  if (line.speaker === "gale" && SPC_WORDS.test(text)) return "spc";
  if (warnings.length && RADAR_WORDS.test(text)) return "radar-walk";
  if (!warnings.length && !(c.watches ?? 0) && !(c.mds ?? 0)) return "quiet";
  return "talk";
}

/** The SPC layer a line asks for. */
export function spcLayerFor(text) {
  const s = String(text ?? "");
  if (/\b(day three|day 3)\b/i.test(s)) return "day3";
  if (/\b(day two|day 2|tomorrow)\b/i.test(s)) return "day2";
  if (/\b(mesoscale|discussion|\bmd\b)/i.test(s)) return "mds";
  if (/\bwatch(es)?\b/i.test(s)) return "watches";
  return "day1";
}

/**
 * @param {{
 *   hub: (command: string, args?: any, o?: { admin?: boolean }) => Promise<{ ok: boolean, status: number, body: any }>,
 *   recap: () => Promise<any>,
 *   now?: () => number,
 *   log?: (m: string) => void,
 *   frozen?: () => boolean,
 *   cfg?: Partial<typeof DIRECTOR_DEFAULTS>,
 *   newId?: () => string,
 * }} o
 */
export function createDirector(o) {
  const cfg = { ...DIRECTOR_DEFAULTS, ...(o.cfg ?? {}) };
  const now = o.now ?? (() => Date.now());
  const log = o.log ?? (() => {});
  const hub = o.hub;
  const admin = (c, a) => hub(c, a, { admin: true }).catch(() => null);
  const frozen = o.frozen ?? (() => false);
  /** Every visual change: { at, kind, what } (last 30 min) */
  const visuals = [];
  const shots = [];
  // Shared with the scene policy (runner.mjs): one SCENE_MIN_SECONDS hold for every runner switch.
  const gate = o.gate ?? createSceneGate({ minMs: cfg.sceneMinMs, now });
  let lastMoveAt = -Infinity;
  let lastNamedAt = -Infinity;
  let runnerRadarSet = false;
  /** A warning read keeps its zoom until the line is done (the return clock starts then). */
  let readHold = false;
  /** Warnings the hub said are no longer in effect: never zoomed again (id -> when). */
  const ended = new Map();
  let speaking = null;
  let speakingText = "";
  let speakingSince = 0;
  let cadenceStep = 0;
  let busy = Promise.resolve();
  let pointSeq = 0;

  function visual(kind, what) {
    visuals.push({ at: now(), kind, what });
    const cut = now() - 30 * 60_000;
    while (visuals.length && visuals[0].at < cut) visuals.shift();
  }

  /** Serialise: one plan at a time, in line order. */
  function serial(fn) {
    const p = busy.then(fn, fn);
    busy = p.catch(() => {});
    return p;
  }

  async function program() {
    const p = await admin("obs.program", {});
    return p?.ok ? p.body?.scene ?? null : null;
  }

  /** Scene change with the hold (warnings bypass it). */
  async function scene(name, why, { force = false } = {}) {
    if (!name || name === "Standby") return { ok: false, skipped: "never Standby" };
    const cur = await program();
    if (cur === name) return { ok: true, unchanged: true };
    if (!force) {
      const lastRunnerScene = gate.last();
      if (cur && lastRunnerScene && cur !== lastRunnerScene && now() - gate.lastAt() < cfg.sceneMinMs) return { ok: false, skipped: `presenter chose ${cur}` };
      const held = gate.check();
      if (held) return { ok: false, skipped: held };
      // Never hide a meteorologist's graphic mid-read (only a warning cuts in).
      const gh = await graphicsSceneHold(admin, name);
      if (gh) return { ok: false, skipped: gh };
    }
    const r = await admin("obs.scene", { name });
    gate.switched(name, !!r?.ok);
    if (r?.ok) {
      visual("scene", name);
      return { ok: true };
    }
    return { ok: false, error: r?.body?.error ?? r?.status ?? "no answer", fallback: r?.body?.fallback ?? null };
  }

  async function radar(args, why) {
    const r = await admin("radar.view", { ...args, setBy: "runner", reason: why });
    const gone = /^warning:(.+)$/.exec(String(args.target ?? ""));
    if (gone && r && !r.ok && /no warning in effect/i.test(String(r.body?.error ?? ""))) ended.set(gone[1], now());
    if (r?.ok && !r.body?.unchanged) {
      lastMoveAt = now();
      runnerRadarSet = !!r.body?.radar;
      visual("zoom", r.body?.radar?.target?.label ?? "default");
    }
    return r;
  }

  async function point(speaker, target) {
    if (!target || !speaker) return { ok: false, error: "no target" };
    const r = await crewPoint(
      { speaker, command: (c, a, k) => hub(c, a, { admin: true }).catch(() => ({ ok: false, status: 502, body: {} })), newId: () => `runner-pt-${now().toString(36)}-${++pointSeq}` },
      { target, tab: cfg.pointTab, holdMs: 0 },
    );
    if (r.ok) visual("point", target);
    return r;
  }

  const res = (r) => (r == null ? "no answer" : r.ok ? (r.unchanged || r.body?.unchanged ? "unchanged" : "ok") : r.skipped ? `skip: ${r.skipped}` : `refused: ${r.error ?? r.body?.error ?? r.status}`);

  async function context(text) {
    const recap = await o.recap().catch(() => null);
    const active = recap?.active ?? [];
    const v = await admin("view.get", {});
    const view = v?.ok ? v.body : null;
    const match = text ? await admin("view.match", { text }) : null;
    const matched = match?.ok ? match.body?.targets ?? [] : [];
    const cams = recap?.mode === "replay" ? [] : (await admin("cameras.queue", {}))?.body?.entries ?? [];
    // Only warnings still in effect at the sync clock (an ended one is never zoomed or pointed at).
    const clock = Date.parse(recap?.syncClock ?? "") || null;
    const cut = now() - 30 * 60_000;
    for (const [id, at] of ended) if (at < cut) ended.delete(id);
    const warnings = active.filter((a) => isWarningEvent(a.event) && !ended.has(a.id) && !(clock && a.expiresAt && Date.parse(a.expiresAt) <= clock) && a.state !== "expired" && a.state !== "cancelled");
    return { recap, active, warnings, view, matched, cams, mode: recap?.mode === "replay" ? "replay" : "live" };
  }

  /** The shot plan for one line, then map-follow. */
  async function lineStarted(evt) {
    if (frozen()) return;
    const speaker = evt?.speaker;
    if (speaker !== "cheif" && speaker !== "gale") return;
    const text = String(evt.text ?? "");
    if (readHold) {
      // The next line means the warning read is over: its zoom stays ~followReturnMs more, from now.
      readHold = false;
      lastMoveAt = Math.max(lastMoveAt, now());
    }
    speaking = speaker;
    speakingText = text;
    speakingSince = now();
    const c = await context(text);
    const kind = classifyLine(
      { speaker, text, alertId: evt.alertId ?? null, alertIds: evt.alertIds ?? [], seqKind: evt.seqKind ?? null, shot: evt.shot ?? null },
      { warnings: c.warnings, watches: c.view?.spcData?.watches?.length ?? 0, mds: c.view?.spcData?.mds?.length ?? 0, liveCameras: c.cams.length, matched: c.matched },
    );
    const out = [];
    let moved = false;
    if (kind === "warning-read") {
      const w = c.warnings.find((x) => x.id === evt.alertId || x.key === evt.alertId);
      const id = w?.id ?? evt.alertId;
      const z = await radar({ target: `warning:${id}`, force: true }, "warning read");
      out.push(`zoom ${w?.event ?? id} (${res(z)})`);
      if (z?.ok) readHold = true;
      const s = await scene("Warning Focus", "warning read", { force: true });
      out.push(`scene Warning Focus (${res(s)})`);
      const p = await point("cheif", `alert:${id}`);
      out.push(`point alert:${id} (${res(p)})`);
      moved = true;
    } else if (kind === "recap") {
      const named = c.matched.filter((m) => m.kind === "warning");
      const ids = (named.length >= 2 ? named.map((m) => m.alertId) : (evt.alertIds?.length >= 2 ? evt.alertIds : c.warnings.map((w) => w.id))).filter(Boolean);
      if (ids.length >= 2) {
        const a = await admin("split.view", { action: "set", panel: "a", target: `warning:${ids[0]}`, layout: "two-panel", setBy: "runner" });
        const b = await admin("split.view", { action: "set", panel: "b", target: `warning:${ids[1]}`, setBy: "runner" });
        out.push(`split A ${ids[0]} (${res(a)}), B ${ids[1]} (${res(b)})`);
        if (a?.ok || b?.ok) visual("panel", "recap");
        const s = await scene("Split View", "recap");
        out.push(`scene Split View (${res(s)})`);
        const p = await point(speaker, "panel:a");
        out.push(`point panel:a (${res(p)})`);
      } else if (ids.length === 1) {
        const z = await radar({ target: `warning:${ids[0]}` }, "recap");
        out.push(`zoom (${res(z)})`);
        out.push(`scene Radar Wide (${res(await scene("Radar Wide", "recap"))})`);
        out.push(`point (${res(await point(speaker, `alert:${ids[0]}`))})`);
      }
      moved = true;
    } else if (kind === "spc") {
      const focus = c.matched.find((m) => m.kind === "md" || m.kind === "watch");
      const sv = focus
        ? await admin("spc.view", { action: "focus", focus: `${focus.kind}:${focus.number}`, setBy: "runner" })
        : await admin("spc.view", { action: "layer", layer: spcLayerFor(text), setBy: "runner" });
      if (sv?.ok) visual("layer", focus ? focus.key : spcLayerFor(text));
      out.push(`${focus ? `focus ${focus.label}` : `layer ${spcLayerFor(text)}`} (${res(sv)})`);
      if (sv?.ok || sv?.status === 409) {
        const s = await scene("Outlook", "SPC talk");
        out.push(`scene Outlook (${res(s)})`);
        if (focus) out.push(`point ${focus.kind}:${focus.number} (${res(await point(speaker, `${focus.kind}:${focus.number}`))})`);
      }
      moved = true;
    } else if (kind === "radar-walk") {
      const s = await scene("Radar Wide", "radar walk-through");
      out.push(`scene Radar Wide (${res(s)})`);
      if (!c.matched.length && c.warnings[0]) {
        const z = await radar({ target: `warning:${c.warnings[0].id}` }, "radar walk-through");
        out.push(`zoom ${c.warnings[0].event} (${res(z)})`);
        out.push(`point (${res(await point(speaker, `alert:${c.warnings[0].id}`))})`);
        moved = true;
      }
    } else if (kind === "camera") {
      const cam = c.cams[0];
      if (c.cams.length >= 2) out.push(`scene Multi-Cam (${res(await scene("Multi-Cam", "camera reaction"))})`);
      else if (cam) {
        const b = await admin("split.view", { action: "set", panel: "b", target: `camera:${cam.cameraId}`, layout: "radar-cam", setBy: "runner" });
        if (b?.ok) visual("panel", `camera ${cam.cameraId}`);
        out.push(`split B camera ${cam.place ?? cam.cameraId} (${res(b)})`);
        out.push(`scene Split View (${res(await scene("Split View", "camera reaction"))})`);
      }
      moved = true;
    } else if (kind === "quiet") {
      out.push(`scene Quiet Weather (${res(await scene("Quiet Weather", "quiet"))})`);
    }
    if (kind !== "talk" && kind !== "handoff") log(`[runner] shot ${kind} -> ${out.join("; ") || "nothing to do"}`);
    if (kind === "handoff") log(`[runner] shot handoff -> ${speaker === "gale" ? "Gale enters and greets" : "Cheif takes it back"} (no move)`);
    shots.push({ at: now(), kind, speaker, out });
    if (shots.length > 200) shots.shift();
    if (!moved && kind !== "handoff") await follow(text, c, speaker);
  }

  /** Map-follow for one line. */
  async function follow(text, c, speaker) {
    const hits = c.matched;
    if (!hits.length) return;
    lastNamedAt = now();
    const label = hits.map((h) => `"${h.matched}"`).join(", ");
    const prog = await program();
    if (now() - lastMoveAt < Math.max(cfg.followGapMs, cfg.followHoldMs)) {
      log(`[runner] follow ${label} -> skip (rate limit: last move ${Math.round((now() - lastMoveAt) / 1000)} s ago)`);
      return;
    }
    if (prog === "Outlook") {
      const f = hits.find((h) => h.kind === "md" || h.kind === "watch");
      if (!f) return log(`[runner] follow ${label} -> skip (Outlook: only MDs and watches move it)`);
      const r = await admin("spc.view", { action: "focus", focus: `${f.kind}:${f.number}`, setBy: "runner" });
      if (r?.ok) {
        lastMoveAt = now();
        visual("zoom", f.label);
      }
      const p = r?.ok ? await point(speaker, `${f.kind}:${f.number}`) : null;
      return log(`[runner] follow "${f.matched}" -> ${f.label} (zoom ${res(r)}${p ? `, point ${res(p)}` : ""})`);
    }
    if (prog === "Split View") {
      const ws = hits.filter((h) => h.kind !== "state");
      if (!ws.length) return log(`[runner] follow ${label} -> skip (Split View: a state is too wide for a panel)`);
      const a = await admin("split.view", { action: "set", panel: "a", target: hitTarget(ws[0]), setBy: "runner" });
      const b = ws[1] ? await admin("split.view", { action: "set", panel: "b", target: hitTarget(ws[1]), setBy: "runner" }) : null;
      if (a?.ok || b?.ok) {
        lastMoveAt = now();
        visual("panel", ws.map((h) => h.label).join(" + "));
      }
      const p = a?.ok && ws[0].kind !== "county" ? await point(speaker, "panel:a") : null;
      return log(`[runner] follow ${label} -> panel A ${ws[0].label}${ws[1] ? `, B ${ws[1].label}` : ""} (${res(a)}${b ? `/${res(b)}` : ""}${p ? `, point ${res(p)}` : ""})`);
    }
    if (prog !== "Radar Wide" && prog !== "Warning Focus") return log(`[runner] follow ${label} -> skip (${prog ?? "no scene"} has no map to move)`);
    const r = await radar(hits.length > 1 ? { targets: hits.map(hitTarget) } : { target: hitTarget(hits[0]) }, "map-follow");
    const first = hits.find((h) => h.kind === "warning" || h.kind === "place" || h.kind === "md" || h.kind === "watch");
    const p = r?.ok && first ? await point(speaker, first.kind === "warning" ? `alert:${first.alertId}` : first.kind === "place" ? `place:${first.label.split(",")[0]}` : `${first.kind}:${first.number}`) : null;
    log(`[runner] follow ${label} -> ${hits.map((h) => h.label).join(" + ")} (zoom ${res(r)}${p ? `, point ${res(p)}` : first ? "" : ", no point: a state or county"})`);
  }

  const hitTarget = (h) => (h.kind === "warning" ? `warning:${h.alertId}` : h.kind === "place" ? `place:${h.label}` : h.kind === "md" || h.kind === "watch" ? `${h.kind}:${h.number}` : h.kind === "state" ? `state:${h.label}` : h.kind === "county" ? `county:${h.label.replace(/ County,/, ",")}` : h.key);

  /** Every couple of seconds: return to default after a quiet spell; keep something moving while someone talks. */
  async function tick() {
    if (frozen()) return;
    const t = now();
    if (readHold && t - speakingSince >= 60_000) readHold = false; // never stuck if a done event is lost
    if (runnerRadarSet && !readHold && t - lastNamedAt >= cfg.followReturnMs && t - lastMoveAt >= cfg.followReturnMs) {
      const quietFor = Math.round((t - Math.max(lastNamedAt, lastMoveAt)) / 1000);
      const v = await admin("view.get", {});
      if (v?.ok && v.body?.radar?.setBy === "runner") {
        const r = await radar({ target: "auto" }, "nothing named");
        log(`[runner] follow -> back to the scene's default view after ${quietFor} s with nothing named (${res(r)})`);
      }
      runnerRadarSet = false;
    }
    const last = visuals.length ? visuals[visuals.length - 1].at : -Infinity;
    // No cadence during a warning read: the map stays on the warning Cheif is reading.
    if (speaking && !readHold && t - speakingSince < 60_000 && t - last >= cfg.cadenceMs && t - lastMoveAt >= cfg.followGapMs) await cadence();
  }

  /** One gentle change on the scene on program. */
  async function cadence() {
    const prog = await program();
    const c = await context(null);
    const step = cadenceStep++;
    let what = null;
    let r = null;
    const ws = c.warnings;
    if (prog === "Radar Wide" || prog === "Warning Focus") {
      if (ws.length) {
        const w = ws[step % ws.length];
        r = await radar({ target: `warning:${w.id}` }, "cadence");
        what = `zoom ${w.event} (${(w.counties ?? []).slice(0, 2).join("; ")})`;
        if (r?.ok && speaking) await point(speaking, `alert:${w.id}`);
      } else {
        r = await radar({ target: step % 2 ? "auto" : "national" }, "cadence");
        what = step % 2 ? "default view" : "national view";
      }
    } else if (prog === "Split View") {
      r = step % 2 ? await admin("split.view", { action: "swap", setBy: "runner" }) : speaking ? await point(speaking, "panel:b") : null;
      what = step % 2 ? "swap panels" : "point at panel B";
      if (r?.ok && step % 2) visual("panel", "swap");
    } else if (prog === "Outlook") {
      const mds = c.view?.spcData?.mds ?? [];
      const watches = c.view?.spcData?.watches ?? [];
      const items = [...mds.map((m) => `md:${m.number}`), ...watches.map((w) => `watch:${w.number}`)];
      if (items.length) {
        const f = items[step % items.length];
        r = await admin("spc.view", { action: "focus", focus: f, setBy: "runner" });
        what = `focus ${f}`;
        if (r?.ok) {
          visual("layer", f);
          if (speaking) await point(speaking, f);
        }
      } else {
        const layer = ["day1", "day2", "day3"][step % 3];
        r = await admin("spc.view", { action: "layer", layer, setBy: "runner" });
        what = `layer ${layer}`;
        if (r?.ok) visual("layer", layer);
      }
    }
    if (what) log(`[runner] shot cadence -> ${what} (${res(r)})`);
  }

  function voiceEvent(evt) {
    const lineOver = (evt.type === "voice.done" && evt.speaker === speaking) || evt.type === "voice.stopped" || evt.type === "voice.cleared";
    if (lineOver) {
      speaking = null;
      // The warning read is over: its zoom stays ~followReturnMs more, counted from now.
      if (readHold) lastMoveAt = Math.max(lastMoveAt, now());
      readHold = false;
    }
  }

  function stats() {
    const t = now();
    const lastMin = visuals.filter((v) => t - v.at <= 60_000).length;
    const last10 = visuals.filter((v) => t - v.at <= 10 * 60_000).length;
    return {
      visualsLastMinute: lastMin,
      visualsPerMinute10: Math.round((last10 / 10) * 10) / 10,
      lastVisualAt: visuals.length ? new Date(visuals[visuals.length - 1].at).toISOString() : null,
      lastVisual: visuals.length ? visuals[visuals.length - 1] : null,
      recentShots: shots.slice(-5).map((s) => ({ at: new Date(s.at).toISOString(), kind: s.kind, speaker: s.speaker })),
    };
  }

  return {
    onLineStart: (evt) => serial(() => lineStarted(evt)),
    onVoiceEvent: voiceEvent,
    tick: () => serial(() => tick()),
    stats,
    visuals: () => [...visuals],
  };
}
