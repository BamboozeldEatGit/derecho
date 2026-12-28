// The hub's view state (lib/scenes/view-state.mjs): radar view, Split View
// layout and panels, the Outlook layer and focus, the SPC MDs and watches,
// and the place labels the radar pages report. socket-server.mjs owns one;
// every change goes out as "view:update" to every page.
//
// Holds: a presenter's choice (radar_view, split_view, spc_view) holds for
// holdMs (SCENE_MIN_SECONDS) against the runner's shot plans and map-follow;
// a new warning (force) always wins. Stale targets fall back by themselves: a
// warning that ended, a camera that left the queue, an MD or watch no longer
// in effect -> that panel / view goes back to auto.

import { parseViewTarget, resolveMapTarget, resolvePanel, matchLineTargets, fitTargets, padBounds, SPC_LAYERS, SPLIT_LAYOUTS, RADAR_VIEW_SCENES } from "./view-state.mjs";
import { sceneWarnings } from "./warnings.mjs";
import { findCounties, findState, allStates, statesAt } from "./geo-index.mjs";
import { loadMds, watchRecords } from "./spc-layers.mjs";
import { resolveProduct, PRODUCT_HOLD_MS, PRODUCTS } from "../radar/products.mjs";
import { STATE_TIME_ZONES } from "../alerts/overlay-data.mjs";

/** The local zone of what the radar shows (labels and model times in the viewer's zone): the warning's, else the state's when it has one zone; null when unsure. */
export function targetTimeZone(t, warnings = []) {
  if (!t) return null;
  if (t.kind === "warning") return warnings.find((w) => w.id === t.alertId)?.timeZone ?? null;
  // the regional presets' zones (lib/radar/presets.ts)
  if (t.kind === "preset") return { southeast: "America/New_York", northeast: "America/New_York", west: "America/Los_Angeles" }[t.preset] ?? "America/Chicago";
  const st = t.kind === "state" ? String(t.key).slice(6) : t.kind === "site" ? t.state ?? null : (String(t.label ?? "").match(/,\s*([A-Z]{2})$/) ?? [])[1] ?? null;
  return st ? STATE_TIME_ZONES[st] ?? null : null;
}

const AUTO = { type: "auto" };

/**
 * @param {{
 *   emit: (state: any) => void,
 *   alertData: () => any,
 *   clockMs: () => number,
 *   mode: () => "live" | "replay",
 *   cameras?: () => Promise<any[]>,
 *   getText?: (url: string) => Promise<string>,
 *   now?: () => number,
 *   holdMs?: number,
 *   mdPollMs?: number,
 *   log?: (m: string) => void,
 *   fixturesDir?: string,
 * }} o
 */
export function createViewHub(o) {
  const now = o.now ?? (() => Date.now());
  const holdMs = o.holdMs ?? 20_000;
  const log = o.log ?? (() => {});
  let rev = 0;
  const productHoldMs = o.productHoldMs ?? PRODUCT_HOLD_MS;
  const st = {
    radar: null, // { target, setBy, at }
    // The weather product on the full-frame radar (lib/radar/products.mjs): null = the MRMS composite.
    // { id, kind, label, site?, siteName?, siteAuto?, model?, hour?, setBy, at, expiresAt }
    product: null,
    split: { layout: "auto", a: AUTO, b: AUTO, setBy: null, at: 0 },
    spc: { layer: "day1", focus: null, setBy: null, at: 0 },
  };
  const held = { radar: 0, split: 0, spc: 0 }; // presenter choice holds until
  /** name|lon|lat -> place */
  const places = new Map();
  let spcData = { mode: null, mds: [], watches: [], mdsAt: 0, mdsClock: null, error: null };
  /** What the scene pages report they drew (Split View's panels, the Outlook map's view), for the crew and crew_point. */
  const rendered = { split: null, outlook: null, radar: null };
  let mdLoading = null;

  function publish() {
    rev++;
    o.emit(snapshot());
  }

  function snapshot() {
    return {
      rev,
      radar: st.radar ? { ...st.radar } : null,
      product: st.product ? { ...st.product } : null,
      split: { ...st.split },
      spc: { ...st.spc },
      rendered: { split: rendered.split, outlook: rendered.outlook, radar: rendered.radar },
      spcData: {
        mode: spcData.mode,
        error: spcData.error,
        mds: spcData.mds.map(({ number, label, concerning, areasAffected, probabilityOfWatchPercent, untilText, validStart, validEnd, summary, polygon, bounds, watchRef }) => ({ number, label, concerning, areasAffected, probabilityOfWatchPercent, untilText, validStart, validEnd, summary, polygon, bounds, watchRef })),
        watches: spcData.watches.map(({ number, event, label, areas, untilText, geometry, bounds }) => ({ number, event, label, areas, untilText, geometry, bounds })),
      },
    };
  }

  function warningsNow() {
    const t = now();
    return sceneWarnings(o.alertData(), t, t).warnings ?? [];
  }

  function refreshWatches() {
    const d = o.alertData();
    spcData.watches = watchRecords(d?.watches?.items ?? []);
  }

  /** MDs: every mdPollMs live (SPC's feed), or when the replay clock moved 5+ minutes. */
  async function refreshMds(force = false) {
    // No alert data yet: the hub cannot tell a replay from a live show, so it fetches nothing
    // (a replay rehearsal must never reach SPC's live feed while the sync is still starting).
    if (!o.alertData()) return null;
    const mode = o.mode();
    const clock = o.clockMs();
    const pollMs = o.mdPollMs ?? 3 * 60_000;
    const due = force || spcData.mode !== mode || (mode === "live" ? now() - spcData.mdsAt >= pollMs : spcData.mdsClock == null || Math.abs(clock - spcData.mdsClock) >= 5 * 60_000);
    if (!due || mdLoading) return mdLoading;
    mdLoading = (async () => {
      try {
        const mds = await loadMds({ mode, clockMs: clock, getText: o.getText, fixturesDir: o.fixturesDir });
        const changed = JSON.stringify(mds.map((m) => m.number)) !== JSON.stringify(spcData.mds.map((m) => m.number)) || spcData.mode !== mode;
        spcData = { ...spcData, mode, mds, mdsAt: now(), mdsClock: clock, error: null };
        if (changed) {
          log(`[view] SPC MDs (${mode}): ${mds.map((m) => m.number).join(", ") || "none in effect"}`);
          sweep();
          publish();
        }
      } catch (e) {
        spcData = { ...spcData, mode, mds: mode === spcData.mode ? spcData.mds : [], mdsAt: now(), mdsClock: clock, error: `SPC mesoscale discussions unavailable: ${e?.message ?? e}` };
        log(`[view] ${spcData.error}`);
      } finally {
        mdLoading = null;
      }
    })();
    return mdLoading;
  }

  function placeList() {
    const t = now();
    for (const [k, p] of places) if (t - p.at > 60 * 60_000) places.delete(k);
    return [...places.values()];
  }

  /** The radar pages report the place labels their map shows (name, lon, lat). */
  function reportPlaces(list) {
    if (!Array.isArray(list)) return 0;
    let n = 0;
    for (const p of list.slice(0, 600)) {
      const name = typeof p?.name === "string" ? p.name.trim().slice(0, 60) : "";
      const lon = Number(p?.lon);
      const lat = Number(p?.lat);
      if (!name || !Number.isFinite(lon) || !Number.isFinite(lat) || lon < -180 || lon > 180 || lat < -90 || lat > 90) continue;
      const k = `${name.toLowerCase()}|${lon.toFixed(2)}|${lat.toFixed(2)}`;
      if (!places.has(k)) {
        const s = statesAt(lon, lat);
        places.set(k, { name, lon, lat, state: s.length === 1 ? s[0].abbr : null, rank: Number(p.rank) || null, at: now() });
      } else places.get(k).at = now();
      n++;
    }
    return n;
  }

  /** A scene page's report of what it drew (validated, sizes capped). */
  function reportRendered(kind, v) {
    if (kind !== "split" && kind !== "outlook" && kind !== "radar") return false;
    if (!v || typeof v !== "object") return false;
    if (kind === "radar") {
      // The full-frame radar's report of the product it drew (or the composite and why).
      const str = (x, n = 160) => (typeof x === "string" ? x.slice(0, n) : null);
      const next = {
        requested: str(v.requested, 40),
        shown: str(v.shown, 40) ?? "composite",
        fallback: str(v.fallback, 300),
        site: str(v.site, 8),
        model: str(v.model, 12),
        runUtc: str(v.runUtc, 30),
        validUtc: str(v.validUtc, 30),
        label: str(v.label, 200),
        frames: Number.isFinite(Number(v.frames)) ? Number(v.frames) : null,
        at: now(),
      };
      const same = JSON.stringify({ ...rendered.radar, at: 0 }) === JSON.stringify({ ...next, at: 0 });
      rendered.radar = next;
      if (!same) publish();
      return true;
    }
    const box = (b) => (Array.isArray(b) && b.length === 4 && b.every((x) => Number.isFinite(Number(x))) ? b.map(Number) : null);
    const rect = (r) => (r && ["x", "y", "w", "h"].every((k) => Number.isFinite(Number(r[k]))) ? { x: Number(r.x), y: Number(r.y), w: Number(r.w), h: Number(r.h) } : null);
    let next;
    if (kind === "split") {
      next = {
        layout: String(v.layout ?? "empty").slice(0, 20),
        crewHome: v.crewHome && typeof v.crewHome === "object" ? v.crewHome : null,
        panels: (Array.isArray(v.panels) ? v.panels : []).slice(0, 2).map((p) => ({
          slot: p?.slot === "b" ? "b" : "a",
          rect: rect(p?.rect),
          type: String(p?.type ?? "").slice(0, 12),
          source: p?.source === "chosen" ? "chosen" : "auto",
          bounds: box(p?.bounds),
          alertId: typeof p?.alertId === "string" ? p.alertId.slice(0, 200) : null,
          number: Number.isFinite(Number(p?.number)) && p?.number != null ? Number(p.number) : null,
          cameraId: p?.cameraId != null ? String(p.cameraId).slice(0, 120) : null,
          label: typeof p?.label === "string" ? p.label.slice(0, 160) : null,
        })),
        at: now(),
      };
    } else {
      next = { viewBox: box(v.viewBox), layer: SPC_LAYERS.includes(v.layer) ? v.layer : "day1", focus: typeof v.focus === "string" ? v.focus.slice(0, 20) : null, at: now() };
    }
    const same = JSON.stringify({ ...rendered[kind], at: 0 }) === JSON.stringify({ ...next, at: 0 });
    rendered[kind] = next;
    if (!same) publish();
    return true;
  }

  /** Map-follow: what a spoken line names, from real data only (warnings, places on the radar map, counties, states, MDs, watches). */
  async function matchLine(text) {
    await refreshMds();
    const c = await ctx();
    return matchLineTargets(text, c).map(({ kind, key, label, bounds, point, alertId, number, event, matched, at }) => ({ kind, key, label, bounds, point: point ?? null, alertId: alertId ?? null, number: number ?? null, event: event ?? null, matched, at }));
  }

  async function ctx() {
    await refreshMds().catch(() => {});
    refreshWatches();
    const d = o.alertData();
    const warnings = warningsNow();
    const alertAreas = [...new Set([...(d?.ticker?.items ?? []).flatMap((x) => x.areas ?? [])])];
    let cameras = [];
    if (o.cameras && o.mode() === "live") cameras = await o.cameras().catch(() => []);
    return { mode: o.mode(), warnings, places: placeList(), findCounties, findState, states: allStates(), mds: spcData.mds, watches: spcData.watches, alertAreas, cameras };
  }

  const refuse = (status, error) => ({ ok: false, status, error, next: "Keep talking; do not retry this in this turn." });

  function holdCheck(area, setBy, force) {
    if (setBy === "presenter" || force) return null;
    const left = held[area] - now();
    return left > 0 ? refuse(409, `held: a presenter chose this view ${Math.round((holdMs - left) / 1000)} s ago`) : null;
  }

  /** radar_view / map-follow / shot plans. target null or "auto" -> the scene's default view. */
  async function setRadar({ target, targets = null, setBy = "presenter", force = false, reason = null, product = undefined, site = null, hour = null }) {
    const h = holdCheck("radar", setBy, force);
    if (h) return h;
    const c = await ctx();
    const wantsProduct = product !== undefined && product !== null && product !== "";
    let r;
    let t = { kind: "auto" };
    if (Array.isArray(targets) && targets.length > 1) {
      // Several things named in one line (map-follow) or a recap: fit them all.
      const hits = [];
      for (const x of targets) {
        const one = resolveMapTarget(parseViewTarget(x), c);
        if (!one.ok) return refuse(404, one.error);
        if (one.target) hits.push(one.target);
      }
      const bounds = fitTargets(hits);
      if (!bounds) return refuse(404, "Nothing to fit.");
      r = { ok: true, target: { kind: "fit", key: `fit:${hits.map((x) => x.key).sort().join("+")}`, label: hits.map((x) => x.label).join(" and "), bounds: padBounds(bounds, { pad: 0.12, min: 1 }), parts: hits.map((x) => x.key) } };
    } else {
      t = parseViewTarget((Array.isArray(targets) && targets.length === 1 ? targets[0] : target) ?? "auto");
      r = resolveMapTarget(t, c);
    }
    if (!r.ok) return refuse(t.kind === "invalid" ? 400 : 404, r.error);
    let nextTarget = r.target;
    let nextProduct = st.product;
    let productNote = null;
    // The most severe warning stands in for "auto" when a single-site product needs a place.
    const fallbackTarget = (() => {
      const w = warningsNow().filter((x) => x.bounds)[0];
      return w ? { bounds: w.bounds } : null;
    })();
    if (wantsProduct) {
      const pr = resolveProduct({ product, site, hour }, { target: nextTarget, fallbackTarget, nowMs: now() });
      if (!pr.ok) return refuse(400, pr.error);
      nextProduct = pr.product ? { ...pr.product, setBy, at: now(), expiresAt: now() + productHoldMs } : null;
    } else if (st.product?.kind === "nexrad" && st.product.siteAuto && nextTarget) {
      // The map moved on: the radar nearest the new target (or back to the composite when none reaches it).
      const pr = resolveProduct({ product: st.product.id }, { target: nextTarget, fallbackTarget, nowMs: now() });
      if (pr.ok && pr.product) nextProduct = { ...st.product, ...pr.product };
      else {
        nextProduct = null;
        productNote = `${PRODUCTS[st.product.id]?.short ?? st.product.id} went back to the composite: ${pr.ok ? "no radar" : pr.error}`;
      }
    }
    // A single-site product with no close-up target: the map shows that radar's coverage.
    if (nextProduct?.kind === "nexrad" && nextProduct.viewBounds && (!nextTarget || nextTarget.bounds[2] - nextTarget.bounds[0] > 9)) {
      nextTarget = { kind: "site", key: `site:${nextProduct.site}`, label: `${nextProduct.site} radar (${nextProduct.siteName})`, bounds: nextProduct.viewBounds, site: nextProduct.site, state: String(nextProduct.siteName ?? "").slice(-2) };
    }
    const productKey = (x) => (x ? `${x.id}|${x.site ?? ""}|${x.hour ?? ""}|${x.lon ?? ""}` : "composite");
    const productSame = productKey(nextProduct) === productKey(st.product);
    if (productSame && st.product && nextProduct && wantsProduct) st.product.expiresAt = now() + productHoldMs; // asked again: it stays up
    if (productSame && nextTarget && st.radar?.target?.key === nextTarget.key) return { ok: true, unchanged: true, radar: st.radar, product: st.product };
    if (productSame && !nextTarget && !st.radar) return { ok: true, unchanged: true, radar: null, product: st.product };
    if (nextTarget && nextTarget.timeZone === undefined) nextTarget = { ...nextTarget, timeZone: targetTimeZone(nextTarget, c.warnings) };
    st.radar = nextTarget ? { target: nextTarget, setBy, at: now(), reason } : null;
    if (!productSame) {
      st.product = nextProduct;
      if (productNote) log(`[view] ${productNote}`);
    }
    if (setBy === "presenter") held.radar = now() + holdMs;
    publish();
    return { ok: true, radar: st.radar, product: st.product, ...(productNote ? { note: productNote } : {}) };
  }

  /** split_view. */
  async function setSplit({ action = "set", panel = null, target = null, layout = null, setBy = "presenter", force = false }) {
    const h = holdCheck("split", setBy, force);
    if (h) return h;
    if (layout != null && !SPLIT_LAYOUTS.includes(layout)) return refuse(400, `layout is ${SPLIT_LAYOUTS.join(", ")}.`);
    if (action === "swap") [st.split.a, st.split.b] = [st.split.b, st.split.a];
    else if (action === "reset") st.split = { ...st.split, a: AUTO, b: AUTO, layout: "auto" };
    else if (action === "set") {
      if (panel != null && panel !== "a" && panel !== "b") return refuse(400, "panel is a or b.");
      if (panel == null && target != null) return refuse(400, "Say which panel (a or b) the target goes in.");
      if (panel) {
        const c = await ctx();
        const r = resolvePanel(parseViewTarget(target ?? "auto"), c);
        if (!r.ok) return refuse(404, r.error);
        const other = panel === "a" ? st.split.b : st.split.a;
        if (r.panel.type !== "auto" && other?.key && other.key === r.panel.key) return refuse(409, `Panel ${panel === "a" ? "B" : "A"} already shows that.`);
        st.split[panel] = r.panel;
      }
      if (layout) st.split.layout = layout;
    } else return refuse(400, "action is set, swap or reset.");
    st.split.setBy = setBy;
    st.split.at = now();
    if (setBy === "presenter") held.split = now() + holdMs;
    publish();
    return { ok: true, split: { ...st.split } };
  }

  /** spc_view. */
  async function setSpc({ action = "layer", layer = null, focus = null, setBy = "presenter", force = false }) {
    const h = holdCheck("spc", setBy, force);
    if (h) return h;
    await refreshMds();
    refreshWatches();
    if (action === "clear") st.spc = { layer: "day1", focus: null, setBy, at: now() };
    else if (action === "layer") {
      if (!SPC_LAYERS.includes(layer)) return refuse(400, `layer is ${SPC_LAYERS.join(", ")}.`);
      if (layer === "mds" && !spcData.mds.length) return refuse(404, spcData.error ?? `No mesoscale discussions in effect${o.mode() === "replay" ? " at the replay time" : ""}.`);
      if (layer === "watches" && !spcData.watches.length) return refuse(404, "No Tornado or Severe Thunderstorm Watch in effect.");
      st.spc = { layer, focus: null, setBy, at: now() };
    } else if (action === "focus") {
      const t = parseViewTarget(String(focus ?? ""));
      if (t.kind !== "md" && t.kind !== "watch") return refuse(400, "focus is md:<number> or watch:<number>.");
      const r = resolveMapTarget(t, await ctx());
      if (!r.ok) return refuse(404, r.error);
      st.spc = { layer: t.kind === "md" ? "mds" : "watches", focus: r.target, setBy, at: now() };
    } else return refuse(400, "action is layer, focus or clear.");
    if (setBy === "presenter") held.spc = now() + holdMs;
    publish();
    return { ok: true, spc: { ...st.spc } };
  }

  /** Stale fallback: targets that are no longer real go back to auto. Returns true when something changed. */
  function sweep(cameraIds = null) {
    let changed = false;
    const warnings = warningsNow();
    const has = (t) => {
      if (!t) return true;
      if (t.kind === "warning") return warnings.some((w) => w.id === t.alertId || `warning:${w.key}` === t.key);
      if (t.kind === "fit") return (t.parts ?? []).every((k) => !k.startsWith("warning:") || warnings.some((w) => `warning:${w.key}` === k));
      if (t.kind === "md" || t.type === "md") return spcData.mds.some((m) => m.number === t.number);
      if (t.kind === "watch" || t.type === "watch") return spcData.watches.some((m) => m.number === t.number);
      if (t.type === "camera") return cameraIds == null || cameraIds.includes(t.cameraId);
      return true;
    };
    if (st.radar && !has(st.radar.target)) {
      log(`[view] radar ${st.radar.target.key} ended: back to the scene's default`);
      st.radar = null;
      changed = true;
    }
    for (const p of ["a", "b"]) {
      const x = st.split[p];
      if (x?.type && x.type !== "auto" && !has(x.kind ? x : { ...x, kind: x.type === "map" ? x.kind : x.type })) {
        log(`[view] split panel ${p.toUpperCase()} ${x.key} went stale: auto`);
        st.split[p] = AUTO;
        changed = true;
      }
    }
    if (st.spc.focus && !has(st.spc.focus)) {
      st.spc = { ...st.spc, focus: null };
      changed = true;
    }
    return changed;
  }

  /** Called on every alert data update and every few seconds. */
  async function tick() {
    if (st.product && st.product.expiresAt && now() >= st.product.expiresAt) {
      log(`[view] radar product ${st.product.id} done (${Math.round(productHoldMs / 1000)} s): back to the composite`);
      st.product = null;
      if (st.radar?.target?.kind === "site") st.radar = null;
      publish();
    }
    refreshWatches();
    void refreshMds();
    let ids = null;
    if (o.cameras && (st.split.a.type === "camera" || st.split.b.type === "camera")) ids = (await o.cameras().catch(() => [])).map((c) => c.cameraId);
    if (sweep(ids)) publish();
  }

  return {
    snapshot,
    setRadar,
    setSplit,
    setSpc,
    reportPlaces,
    reportRendered,
    matchLine,
    tick,
    refreshMds,
    ctx,
    places: placeList,
    state: () => st,
    isRadarScene: (scene) => RADAR_VIEW_SCENES.includes(scene),
  };
}
