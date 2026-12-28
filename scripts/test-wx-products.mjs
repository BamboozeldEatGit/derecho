#!/usr/bin/env node
// Weather products on the radar (lib/radar/products.mjs, radar/ingester/level3.py,
// radar/ingester/products.py, the hub's view state, the line `visual.radar` cue,
// radar_view and on_air_state). Offline: small real NEXRAD Level III fixtures
// (KTLX, 2026-12-27 23:59 UTC) and synthetic grids; no network.
//
//  1. the catalogue: every product has a source with credit and licence, a scale, no mint on the map
//  2. ids, aliases, nearest radar, range, daylight, model hours
//  3. labels (local time with zone; models labelled as a forecast with run and valid time), credits, legends
//  4. fallback: loading / failed / too old -> the composite, and why
//  5. the hub: radar.view with a product, the nearest radar to a warning, re-picked when the map moves,
//     the radar's coverage for a national view, refusals, back to the composite after the hold
//  6. the cue: visual.radar {target, product, site, hour} -> the hub; refusals; presenters keep it
//  7. on_air_state: product requested vs shown, fallback, site / model, run / valid time
//  8. radar_view passes the product
//  9. Python: Level III decode (N0B, N0G, N0S, N0C), polar -> lat/lon grid, colour scales,
//     range folding, LCC (HRRR) and GOES fixed-grid regrids, MESH swath pooling, the
//     on-demand service (loading -> error -> composite) and the HTTP endpoint
// 10. wiring: the overlay, the hub's radar:rendered report, the tools, the skills
//
// Usage: npm run test:wx-products   (RADAR_PYTHON=/path/to/python with numpy, Pillow, flask)

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
import {
  PRODUCTS,
  SCALES,
  SOURCES,
  PRODUCT_IDS,
  COMPOSITE,
  parseProduct,
  nearestSite,
  siteById,
  resolveProduct,
  productLabel,
  productCredit,
  productLegend,
  productShown,
  productFrames,
  productStaleness,
  productFramesUrl,
  productMasksLabels,
  onAirProduct,
  siteBounds,
  solarElevation,
  SITES,
} from "../lib/radar/products.mjs";
import { parseVisual, describeVisual, forPresenter } from "../lib/broadcast/visual.mjs";
import { createCueDesk } from "../lib/broadcast/cue-desk.mjs";
import { buildOnAir, formatOnAir, diffOnAir } from "../lib/broadcast/onair.mjs";
import { createViewHub } from "../lib/scenes/view-hub.mjs";
import { sceneWarnings } from "../lib/scenes/warnings.mjs";
import { radarView } from "../lib/show-runner/view-tools.mjs";
import { buildOverlayData } from "../lib/alerts/overlay-data.mjs";
import { loadReplaySet, snapshotBody } from "../lib/alerts/feed.mjs";
import { createAlertTracker } from "../lib/alerts/diff.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIX = join(ROOT, "test/fixtures/wx-products");
let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    failures.push(name);
    console.log(`  ✗ ${name}${detail !== undefined ? `\n      ${JSON.stringify(detail).slice(0, 400)}` : ""}`);
  }
}
const read = (p) => readFileSync(join(ROOT, p), "utf8");

// ---------------------------------------------------------------------------
console.log("\n1. The catalogue (lib/radar/products.json)");
{
  const ids = PRODUCT_IDS.filter((id) => id !== COMPOSITE);
  check("25 weather products besides the composite", ids.length === 25, ids.length);
  check("every product names a source with a credit and a licence", ids.every((id) => SOURCES[PRODUCTS[id].source]?.credit && SOURCES[PRODUCTS[id].source]?.licence));
  check("every product's scale exists", ids.every((id) => SCALES[PRODUCTS[id].scale]));
  check("ECMWF is credited 'ECMWF' under CC BY 4.0", SOURCES.ecmwf.credit === "ECMWF" && /CC BY 4\.0/.test(SOURCES.ecmwf.licence));
  check("NOAA sources: public domain, attribution, no implied endorsement", ["mrms", "nexrad", "goes", "hrrr", "gfs"].every((s) => /NODD/.test(SOURCES[s].licence) && /no implied endorsement/.test(SOURCES[s].licence)));
  const mint = ["#4ADB94", "#3DCF8D", "#64D9A5", "#B6EDD4"];
  const scaleColours = Object.entries(SCALES).filter(([k]) => k !== "reflectivity").flatMap(([, s]) => [...(s.steps ?? []).map((x) => x[1]), ...(s.grey ?? []).map((x) => x[1]), s.line, s.rangeFolded].filter(Boolean));
  check("no mint in any product colour scale (mint only inside the reflectivity palette, as weather)", scaleColours.every((c) => !mint.includes(String(c).toUpperCase())), scaleColours.filter((c) => mint.includes(String(c).toUpperCase())));
  check("velocity is the NWS table: inbound green, outbound red, range folded purple", SCALES.velocity.steps[0][1] === "#02FC02" && SCALES.velocity.steps.at(-1)[1] === "#FE0000" && SCALES.velocity.rangeFolded === "#77007D");
  check("precipitation is the NWS scale (0.01 in cyan to 10 in white)", SCALES.precip.steps[0][0] === 0.01 && SCALES.precip.steps[0][1] === "#04E9E7" && SCALES.precip.steps.at(-1)[1] === "#FDFDFD");
  check("temperature uses the Derecho temperature scale (docs/DESIGN.md)", SCALES.temperature.steps.map((s) => s[1]).join() === "#6B50C2,#507ADF,#55AEE8,#6DD6E8,#60E7B4,#85B72E,#FFE38D,#FD9320,#F84E3A,#E5259A");
  check("model products loop at most 12 forecast hours, in order", ids.filter((id) => PRODUCTS[id].kind === "model").every((id) => PRODUCTS[id].hours.length <= 12 && PRODUCTS[id].hours.every((h, i, a) => i === 0 || h > a[i - 1])));
  check("CIRA GeoColor is not offered (its licence is not verified for broadcast)", !ids.some((id) => /geocolor/i.test(id)));
  check("the NEXRAD site list: 156 WSR-88D radars from NCEI HOMR, KTLX and KEOX among them, not the research KOUN", SITES.length === 156 && !!siteById("KTLX") && !!siteById("KEOX") && !siteById("KOUN"), SITES.length);
}

// ---------------------------------------------------------------------------
console.log("\n2. Ids, the nearest radar, range, daylight, model hours");
{
  check("aliases: velocity, SRV, cc, hail, ir, water vapor", parseProduct("velocity").id === "nexrad-velocity" && parseProduct("SRV").id === "nexrad-srv" && parseProduct("cc").id === "nexrad-cc" && parseProduct("hail").id === "mrms-hail" && parseProduct("IR").id === "goes-ir" && parseProduct("water vapor").id === "goes-water-vapor");
  check("an unknown product is refused with the list", !parseProduct("debris").ok && /Products:/.test(parseProduct("debris").error));
  check("nearest radar to Moore, OK is KTLX", nearestSite(-97.49, 35.34).site.id === "KTLX");
  check("nearest radar to Coffee County, AL is KEOX (Fort Rucker)", nearestSite(-85.99, 31.4).site.id === "KEOX");
  check("nearest radar to Miami is KAMX", nearestSite(-80.2, 25.8).site.id === "KAMX");
  const warn = { kind: "warning", bounds: [-86.2, 31.2, -85.8, 31.6] };
  const v = resolveProduct({ product: "velocity" }, { target: warn });
  check("velocity on a warning: the radar nearest it, picked automatically, no view change", v.ok && v.product.site === "KEOX" && v.product.siteAuto === true && v.product.viewBounds === null, v);
  const ex = resolveProduct({ product: "srv", site: "kmxx" }, { target: warn });
  check("an explicit site is used (and checked)", ex.ok && ex.product.site === "KMXX" && ex.product.siteAuto === false);
  check("an unknown site is refused", !resolveProduct({ product: "velocity", site: "KZZZ" }, { target: warn }).ok);
  const far = resolveProduct({ product: "srv", site: "KTLX" }, { target: warn });
  check("a radar too far from the target is refused with its distance and reach", !far.ok && /km from that; its storm-relative velocity reaches 230 km/.test(far.error), far);
  check("a single-radar product with nothing to locate it is refused", !resolveProduct({ product: "cc" }, { target: null }).ok);
  const nat = resolveProduct({ product: "velocity" }, { target: { kind: "preset", bounds: [-125, 24, -66, 50] }, fallbackTarget: warn });
  check("a national view: the map goes to the radar's coverage", nat.ok && nat.product.viewBounds && nat.product.viewBounds[2] - nat.product.viewBounds[0] < 10, nat);
  const auto = resolveProduct({ product: "velocity" }, { target: null, fallbackTarget: warn });
  check("auto: the radar nearest the most severe warning", auto.ok && auto.product.site === "KEOX");
  const night = Date.parse("2026-12-28T04:00:00Z");
  const noon = Date.parse("2026-12-27T18:00:00Z");
  check("solar elevation: high at noon CST over Oklahoma, below the horizon at 10 PM", solarElevation(35.3, -97.3, noon) > 25 && solarElevation(35.3, -97.3, night) < 0);
  check("visible satellite at night is refused (use goes-ir)", !resolveProduct({ product: "visible" }, { target: warn, nowMs: night }).ok && /goes-ir/.test(resolveProduct({ product: "visible" }, { target: warn, nowMs: night }).error));
  check("visible satellite in daylight is allowed", resolveProduct({ product: "visible" }, { target: warn, nowMs: noon }).ok);
  check("a model hour must be one of its forecast hours", !resolveProduct({ product: "hrrr-temperature", hour: 30 }, {}).ok && resolveProduct({ product: "gfs-rain", hour: 24 }, {}).product.hour === 24);
  check("composite clears the product; no product leaves it as it is", resolveProduct({ product: "composite" }, {}).product === null && resolveProduct({}, {}).product === undefined);
  check("the frames URL carries product, site and replay time", productFramesUrl("http://x", { id: "nexrad-velocity", site: "KEOX" }, { at: Date.parse("2026-12-14T21:32:00Z") }) === "http://x/radar/product.json?product=nexrad-velocity&site=KEOX&at=2026-12-14T21%3A32%3A00.000Z");
  check("siteBounds: about 230 km around the radar", (() => {
    const b = siteBounds(siteById("KTLX"), 230);
    return Math.abs((b[1] + b[3]) / 2 - 35.333) < 0.01 && b[3] - b[1] > 4 && b[3] - b[1] < 4.3;
  })());
}

// ---------------------------------------------------------------------------
console.log("\n3. Labels, credits, legends");
{
  const fr = { validTimeUtc: "2026-12-28T03:00:00Z", runUtc: "2026-12-28T00:00:00Z", forecastHour: 3 };
  const l = productLabel("hrrr-reflectivity", fr, { runUtc: fr.runUtc }, "America/Chicago");
  check("a model is labelled 'Model forecast' with the model, run and valid time in the view's zone", l.kicker === "Model forecast" && l.text === "HRRR simulated radar · Run Sun 6:00 PM CST · Valid Sun 9:00 PM CST (+3 h)", l);
  const lny = productLabel("gfs-temperature", { ...fr, forecastHour: 3 }, {}, "America/New_York");
  check("the same frame in Eastern time says EST", /Run Sun 7:00 PM EST · Valid Sun 10:00 PM EST/.test(lny.text), lny);
  const ln = productLabel("nexrad-velocity", { validTimeUtc: "2026-12-27T23:59:09Z", site: "KTLX", elevationDeg: 0.5 }, {}, "America/Chicago");
  check("a radar product: site, product, tilt and time with zone", ln.text === "KTLX velocity 0.5° · 5:59 PM CST" && ln.kicker === null, ln);
  check("no valid time: no label (never the clock)", productLabel("nexrad-cc", { validTimeUtc: null }, {}, "America/Chicago") === null);
  check("credit: single radar names NEXRAD Level III and the site", productCredit("nexrad-srv", { site: "KEOX" }) === "Radar: NOAA NWS NEXRAD Level III KEOX");
  check("credit: MRMS, GOES-East, HRRR, ECMWF (CC BY 4.0)", productCredit("mrms-hail") === "Radar: NOAA MRMS" && productCredit("goes-ir", { satellite: "GOES-East" }) === "Satellite: NOAA GOES-East" && productCredit("hrrr-rain") === "Model: NOAA HRRR" && productCredit("ecmwf-temperature") === "Model: ECMWF (CC BY 4.0)");
  check("credit: the composite keeps 'Radar: NOAA MRMS'", productCredit(COMPOSITE) === "Radar: NOAA MRMS");
  const lg = productLegend("nexrad-velocity");
  check("legend: velocity's colours with its two end words and unit", lg.stops.length === 14 && lg.ends.join("|") === "Toward radar|Away from radar" && lg.units === "kt");
  check("legend: isobars are a line, not a colour ramp", productLegend("gfs-pressure").stops.length === 0 && productLegend("gfs-pressure").line);
  check("labels follow echoes for radar products, not for full-cover imagery", productMasksLabels("nexrad-velocity") && productMasksLabels("mrms-hail") && !productMasksLabels("goes-ir") && !productMasksLabels("hrrr-temperature") && productMasksLabels("hrrr-reflectivity"));
}

// ---------------------------------------------------------------------------
console.log("\n4. Fallback to the composite");
{
  const req = { id: "nexrad-velocity", kind: "nexrad" };
  check("nothing asked: the composite, no fallback", productShown(null, null, null).shown === COMPOSITE && productShown(null, null, null).fallback === null);
  check("loading: the composite, fallback 'loading'", productShown(req, { status: "loading" }, null).fallback === "loading" && productShown(req, { status: "loading" }, null).shown === COMPOSITE);
  check("the data failed: the composite, with the reason", productShown(req, { status: "error", error: "no N0G from KEOX in the last 45 minutes" }, null).fallback === "failed: no N0G from KEOX in the last 45 minutes");
  check("too old: the composite", productShown(req, { status: "ok", frames: [{}] }, 50 * 60).shown === COMPOSITE);
  check("fresh frames: the product", productShown(req, { status: "ok", frames: [{}] }, 120).shown === "nexrad-velocity");
  check("legend: reflectivity runs Light to Hail", productLegend("hrrr-reflectivity").ends.join("|") === "Light|Hail");
  check("staleness: velocity delayed after 20 min (clear-air volumes are 10 min apart); a model never stale by its valid time", productStaleness("nexrad-velocity", 16 * 60) === "normal" && productStaleness("nexrad-velocity", 21 * 60) === "delayed" && productStaleness("hrrr-rain", 10 * 3600) === "normal");
  check("rainfall totals (hourly) are not stale at 2 h", productStaleness("mrms-rain-24h", 2 * 3600) === "normal");
  const hrs = [3, 1, 2].map((h) => ({ validTimeUtc: `2026-12-28T0${h}:00:00Z`, forecastHour: h }));
  check("model frames play in forecast-hour order; hour holds one", productFrames({ kind: "model", hour: null }, hrs).map((f) => f.forecastHour).join() === "1,2,3" && productFrames({ kind: "model", hour: 2 }, hrs).length === 1);
}

// ---------------------------------------------------------------------------
console.log("\n5. The hub's view state: radar.view with a product");
const set = loadReplaySet(join(ROOT, "test/fixtures/alerts/replay-2026-12-14-southeast"));
function dataAt(snap) {
  const tr = createAlertTracker();
  tr.apply(snapshotBody(set, snap).features, snap.ms);
  const active = tr.active();
  return buildOverlayData({ active, nowMs: snap.ms, timeZone: "America/Chicago", status: { state: "ok", stale: false, mode: "replay", lastSuccessAt: snap.t, activeCount: active.length }, mode: "replay" });
}
const polyCount = (s) => dataAt(s).warnings.items.filter((w) => ["emergency", "short-fused-warning", "life-threatening-warning", "warning"].includes(w.tier)).length;
const snap = set.snapshots.find((s) => polyCount(s) >= 1);
const d = dataAt(snap);
const at = Date.parse(d.bug.time);
let clock = at;
const emitted = [];
const logs = [];
const vh = createViewHub({ emit: (v) => emitted.push(v), alertData: () => d, clockMs: () => at, mode: () => "replay", now: () => clock, holdMs: 20_000, productHoldMs: 180_000, getText: async () => Promise.reject(new Error("offline")), log: (m) => logs.push(m) });
const w0 = sceneWarnings(d, at, at).warnings.find((w) => w.bounds);
{
  const r = await vh.setRadar({ target: `warning:${w0.id}`, product: "velocity" });
  const want = nearestSite((w0.bounds[0] + w0.bounds[2]) / 2, (w0.bounds[1] + w0.bounds[3]) / 2).site.id;
  check(`velocity on ${w0.event} ${w0.areas?.[0] ?? ""}: the nearest radar (${want}), the map on the warning`, r.ok && r.product?.id === "nexrad-velocity" && r.product.site === want && r.radar.target.kind === "warning", r);
  check("the product goes out to every page (view:update product)", emitted.at(-1)?.product?.id === "nexrad-velocity" && emitted.at(-1).product.site === want);
  check("it is set to go back to the composite after the hold", emitted.at(-1).product.expiresAt === clock + 180_000);
  const same = await vh.setRadar({ target: `warning:${w0.id}`, product: "velocity" });
  check("asking again keeps it (unchanged) and restarts the hold", same.ok && same.unchanged && vh.snapshot().product.expiresAt === clock + 180_000);
  const tgt = await vh.setRadar({ target: "state:Alabama" });
  check("the map moves on without a product: velocity stays, its radar re-picked for the new target", tgt.ok && vh.snapshot().product?.id === "nexrad-velocity" && vh.snapshot().product.site === nearestSite(-86.8, 32.8).site.id, vh.snapshot().product);
  check("the target carries its local zone: Alabama is Central", vh.snapshot().radar.target.timeZone === "America/Chicago");
  const { targetTimeZone } = await import("../lib/scenes/view-hub.mjs");
  check("zones: Virginia Eastern, a Dothan, AL place Central, a split state (TX) unknown, a site box by its state", targetTimeZone({ kind: "state", key: "state:VA" }) === "America/New_York" && targetTimeZone({ kind: "place", label: "Dothan, AL" }) === "America/Chicago" && targetTimeZone({ kind: "state", key: "state:TX" }) === null && targetTimeZone({ kind: "site", state: "VA" }) === "America/New_York" && targetTimeZone({ kind: "preset", preset: "southeast" }) === "America/New_York");
  const nat = await vh.setRadar({ target: "national", product: "cc" });
  check("a national view with a single-radar product: the map shows that radar's coverage", nat.ok && nat.radar.target.kind === "site" && nat.radar.target.bounds[2] - nat.radar.target.bounds[0] < 10, nat.radar);
  const bad = await vh.setRadar({ target: "national", product: "debris-signature" });
  check("an unknown product is refused (400) and nothing changes", !bad.ok && bad.status === 400 && vh.snapshot().product.id === "nexrad-cc");
  const ir = await vh.setRadar({ target: "southeast", product: "ir" });
  check("satellite on a region: the product with the region's longitude (picks GOES-East/West)", ir.ok && vh.snapshot().product.id === "goes-ir" && vh.snapshot().product.lon === -84, vh.snapshot().product);
  const hr = await vh.setRadar({ target: "auto", product: "hrrr-reflectivity", hour: 6 });
  check("a model with one forecast hour held", hr.ok && vh.snapshot().product.model === "HRRR" && vh.snapshot().product.hour === 6);
  const back = await vh.setRadar({ target: "auto", product: "composite" });
  check("product composite: back to the composite", back.ok && vh.snapshot().product === null);
  await vh.setRadar({ target: `warning:${w0.id}`, product: "srv" });
  clock += 181_000;
  await vh.tick();
  check("after the hold the radar goes back to the composite by itself (and says so in the log)", vh.snapshot().product === null && logs.some((m) => /back to the composite/.test(m)));
  clock = at;
  vh.reportRendered("radar", { requested: "nexrad-srv", shown: "composite", fallback: "failed: no N0S from KEOX", frames: 12 });
  check("the program page's report of what it drew is kept (rendered.radar)", vh.snapshot().rendered.radar.shown === "composite" && /failed/.test(vh.snapshot().rendered.radar.fallback));
  check("a malformed report is refused", vh.reportRendered("radar", null) === false);
}

// ---------------------------------------------------------------------------
console.log("\n6. The cue: visual.radar with a product");
{
  const c = parseVisual({ scene: "Warning Focus", radar: { target: "warning:abc", product: "velocity" } });
  check("visual.radar {target, product} parses (product id normalised)", c.ok && c.cue.radar.target === "warning:abc" && c.cue.radar.product === "nexrad-velocity", c);
  check("site and hour are kept", parseVisual({ radar: { target: "auto", product: "srv", site: "keox" } }).cue.radar.site === "KEOX" && parseVisual({ radar: { product: "gfs-rain", hour: 24 } }).cue.radar.hour === 24);
  check("an unknown product is a schema error naming the products", !parseVisual({ radar: { product: "tvs" } }).ok && /Products:/.test(parseVisual({ radar: { product: "tvs" } }).error));
  check("a bad site is refused", !parseVisual({ radar: { product: "velocity", site: "Oklahoma" } }).ok);
  check("a plain target string still works", parseVisual({ radar: "southeast" }).cue.radar === "southeast");
  check("describeVisual names the product", /radar warning:abc nexrad-velocity/.test(describeVisual(c.cue)));
  check("a presenter keeps the product part", forPresenter(c.cue).radar.product === "nexrad-velocity");
  const calls = [];
  const desk = createCueDesk({ now: () => 0, sceneMinMs: 0, programScene: () => "Warning Focus", setScene: async () => ({ ok: true }), setRadar: async (r, o) => (calls.push([r, o]), { ok: true }), setSpc: async () => ({ ok: true }), checkLive: () => null, applyLive: () => ({ ok: true }) });
  const res = await desk.apply({ radar: { target: "warning:abc", product: "nexrad-velocity" } }, { by: "cheif", lineId: "l1" });
  check("the cue desk passes {target, product} to the hub and reports it", calls[0]?.[0]?.product === "nexrad-velocity" && res.applied.some((x) => /radar warning:abc nexrad-velocity/.test(x)), { calls, res });
  const runnerCalls = [];
  const desk2 = createCueDesk({ now: () => 0, sceneMinMs: 0, programScene: () => "Warning Focus", setScene: async () => ({ ok: true }), setRadar: async (r, o) => (runnerCalls.push(o), { ok: true }), setSpc: async () => ({ ok: true }), checkLive: () => null, applyLive: () => ({ ok: true }) });
  await desk2.apply({ radar: { target: "warning:abc", product: "nexrad-srv" } }, { by: "runner", lineId: "l2" });
  check("a runner warning cue with a product still forces the warning view", runnerCalls[0]?.force === true);
  const refuse = createCueDesk({ now: () => 0, sceneMinMs: 0, programScene: () => "Radar Wide", setScene: async () => ({ ok: true }), setRadar: async () => ({ ok: false, error: "KTLX is 640 km from that" }), setSpc: async () => ({ ok: true }), checkLive: () => null, applyLive: () => ({ ok: true }) });
  const rr = await refuse.apply({ radar: { target: "place:Dothan", product: "velocity", site: "KTLX" } }, { by: "gale", lineId: "l3" });
  check("a refused product is reported as a refused radar part (the line still airs)", rr.refused.some((x) => x.part === "radar" && /640 km/.test(x.reason)));
  const srvSrc = read("socket-server.mjs");
  check("the hub's cue path sends product, site and hour to radar.view", /handleAgentCommand\("radar\.view", \{ target: cue\.target \?\? "auto", product: cue\.product, site: cue\.site \?\? null, hour: cue\.hour \?\? null/.test(srvSrc));
}

// ---------------------------------------------------------------------------
console.log("\n7. on_air_state");
{
  const view = vh.snapshot();
  view.product = { id: "nexrad-srv", kind: "nexrad", label: "Storm-relative velocity", site: "KEOX", siteName: "Fort Rucker, AL", expiresAt: 1_000_000 + 90_000 };
  view.rendered = { ...view.rendered, radar: { requested: "nexrad-srv", shown: "composite", fallback: "failed: no N0S from KEOX in the last 45 minutes", frames: 12 } };
  const s = buildOnAir({ state: { live: [{ id: "radar" }] }, schema: [{ id: "radar", kind: "data" }], program: "Warning Focus", obsConnected: true, sceneForMs: 1000, alertData: null, graphics: {}, view, voice: {}, rendered: null, renderedAt: null, pendingCues: 0, nowMs: 1_000_000, rev: 1 });
  check("radar.product: requested srv from KEOX, shown the composite, and why", s.radar.product.requested === "nexrad-srv" && s.radar.product.shown === "composite" && /showing the composite: failed/.test(s.radar.product.fallback) && s.radar.product.site === "KEOX (Fort Rucker, AL)", s.radar.product);
  check("how long until it goes back to the composite", s.radar.product.backToCompositeInSeconds === 90);
  check("the crew's summary line says the fallback", /composite \(asked nexrad-srv; showing the composite: failed/.test(formatOnAir(s)));
  view.rendered.radar = { requested: "hrrr-reflectivity", shown: "hrrr-reflectivity", fallback: null, model: "HRRR", runUtc: "2026-12-28T00:00:00Z", validUtc: "2026-12-28T12:00:00Z", label: "Model forecast · HRRR simulated radar · Run Sun 6:00 PM CST", frames: 12 };
  view.product = { id: "hrrr-reflectivity", kind: "model", label: "Simulated radar", model: "HRRR", hour: null };
  const m = buildOnAir({ state: { live: [] }, schema: [], program: "Radar Wide", obsConnected: true, sceneForMs: 0, alertData: null, graphics: {}, view, voice: {}, rendered: null, renderedAt: null, pendingCues: 0, nowMs: 0, rev: 2 });
  check("a model on air: model, run, valid time, and a note to call it a forecast", m.radar.product.shown === "hrrr-reflectivity" && m.radar.product.model === "HRRR" && m.radar.product.runUtc && m.radar.product.validUtc && /forecast, not radar/.test(m.radar.product.note), m.radar.product);
  check("what changed since the last look includes the product", diffOnAir(s, m).some((x) => /^product /.test(x)), diffOnAir(s, m));
  check("nothing asked: requested and shown composite", onAirProduct(null, null).requested === COMPOSITE && onAirProduct(null, null).shown === COMPOSITE);
}

// ---------------------------------------------------------------------------
console.log("\n8. radar_view passes the product");
{
  const sent = [];
  const ctx = {
    speaker: "cheif",
    command: async (cmd, args) => {
      sent.push([cmd, args]);
      if (cmd === "voice.status") return { ok: true, body: { onAir: "cheif" } };
      if (cmd === "obs.program") return { ok: true, body: { scene: "Warning Focus" } };
      if (cmd === "radar.view") return { ok: true, body: { radar: { target: { kind: "warning", label: "Tornado Warning · Coffee, AL", alertId: "x" } }, product: { id: "nexrad-velocity", label: "Base velocity", site: "KEOX", siteName: "Fort Rucker, AL", at: 0, expiresAt: 180_000 } } };
      return { ok: false };
    },
  };
  const r = await radarView(ctx, { target: "warning:x", product: "velocity" });
  check("radar_view sends product to radar.view and says which radar, the load wait and the hold", sent.find((x) => x[0] === "radar.view")?.[1].product === "velocity" && r.product.site === "KEOX" && /from KEOX/.test(r.note) && /back to the composite after about 180 s/.test(r.note), r);
  const tools = ["cheif-presenter", "gale-presenter"].map((a) => read(`agents/${a}/agent/tools/radar_view.ts`));
  check("both presenters' radar_view tools take product, site and hour", tools.every((t) => /product: z/.test(t) && /site: z/.test(t) && /hour: z/.test(t)));
  check("the visual schema (speak, brief_presenter) accepts {target, product, site, hour}", /product: z\.string\(\)\.max\(40\)/.test(read("lib/broadcast/visual-schema.ts")));
}

// ---------------------------------------------------------------------------
console.log("\n9. Python: decode, grids, colour, fallback, HTTP");
function findPython() {
  for (const py of [process.env.RADAR_PYTHON, "/workspace/work/radar-venv/bin/python", "python3", "python"].filter(Boolean)) {
    const r = spawnSync(py, ["-c", "import numpy, PIL, flask"], { encoding: "utf8" });
    if (r.status === 0) return py;
  }
  return null;
}
const py = findPython();
if (!py) {
  console.warn("  ⚠ skipped: no Python with numpy, Pillow and flask (set RADAR_PYTHON)");
} else {
  const script = String.raw`
import json, sys, os, io
sys.path.insert(0, os.path.join(sys.argv[1], "radar", "ingester"))
import numpy as np
import level3, products as P
FIX = sys.argv[2]
out = {}
def f(name): return open(os.path.join(FIX, name), "rb").read()
for p in ["N0B", "N0G", "N0S", "N0C"]:
    d = level3.decode(f(f"TLX_{p}_2026_12_27_23_59_09"))
    v = d["values"]; fin = np.isfinite(v)
    g = level3.to_grid(d, P.PRODUCTS[{"N0B":"nexrad-reflectivity","N0G":"nexrad-velocity","N0S":"nexrad-srv","N0C":"nexrad-cc"}[p]].get("rangeKm"), max_px=600)
    out[p] = {"code": d["code"], "time": d["volumeTimeUtc"], "elev": d["elevationDeg"], "site": d["site"], "shape": list(v.shape), "min": float(np.nanmin(v)), "max": float(np.nanmax(v)),
              "folded": int(d["folded"].sum()), "radials": [float(d["azimuths"].min()), float(d["azimuths"].max())], "binKm": d["binKm"],
              "levels": sorted(set(np.unique(v[fin]).round(1).tolist()))[:20] if p == "N0S" else None,
              "grid": {"w": g["width"], "h": g["height"], "bounds": g["bounds"], "cover": float(np.isfinite(g["values"]).mean()), "folded": int(g["folded"].sum())}}
# not a Level III product
try:
    level3.decode(b"SDUS54 KOUN 272359\r\r\nN0BTLX\r\r\n" + b"\x00" * 200); out["junk"] = "decoded?!"
except level3.Level3Error as e:
    out["junk"] = str(e)
# colour
vel = np.array([[-70, -30, -0.5, 5, 30, 70]], dtype=np.float32)
out["velRGBA"] = P.colourize(vel, "velocity").tolist()
fold = np.array([[False, False, False, False, False, True]])
out["velFold"] = P.colourize(vel, "velocity", fold)[0, 5].tolist()
out["ccRGBA"] = P.colourize(np.array([[0.1, 0.5, 0.97, np.nan]], dtype=np.float32), "cc").tolist()
out["meshRGBA"] = P.colourize(P.convert(np.array([[5, 13, 26, 80]], dtype=np.float32), "mm_to_in"), "mesh").tolist()
out["refl"] = P.colourize(np.array([[2, 20, 70]], dtype=np.float32), "reflectivity")[0, :, 3].tolist()
ir = P.colourize(np.array([[25, -20, -45, -75, np.nan]], dtype=np.float32), "ir")
out["ir"] = ir.tolist()
iso = P.colourize(np.array([[1007, 1007.5, 1008.2, 1009]] * 2, dtype=np.float32), "isobars")
out["iso"] = iso[0, :, 3].tolist()
out["conv"] = [float(P.convert(np.array([10.0]), "ms_to_kt")[0]), float(P.convert(np.array([273.15]), "K_to_F")[0]), float(P.convert(np.array([101325.0]), "Pa_to_hPa")[0]), float(P.convert(np.array([0.0254]), "m_to_in")[0])]
# MESH / rotation pooling keeps the peak
out["pool"] = P.maxpool2(np.array([[1, 2, np.nan, np.nan], [3, 4, np.nan, 7]], dtype=np.float32)).tolist()
# HRRR LCC: a grid whose values are i + 10000 j; the first grid point must land in cell (0, 0)
attrs = {"GRIB_Latin1InDegrees": 38.5, "GRIB_Latin2InDegrees": 38.5, "GRIB_LoVInDegrees": 262.5, "GRIB_LaDInDegrees": 38.5,
         "GRIB_latitudeOfFirstGridPointInDegrees": 21.138123, "GRIB_longitudeOfFirstGridPointInDegrees": 237.280472, "GRIB_DxInMetres": 3000.0, "GRIB_DyInMetres": 3000.0}
jj, ii = np.mgrid[0:1059, 0:1799]
vals = (ii + 10000 * jj).astype(np.float32)
g = P.lcc_regrid(vals, attrs, [-122.8, 21.08, -122.68, 21.2], 0.03)
c = g["values"][g["height"] // 2, g["width"] // 2]
out["lcc_first"] = float(c)
# the HRRR's NE corner (47.84 N, 60.92 W) is the last cell
g2 = P.lcc_regrid(vals, attrs, [-60.9183 - 0.0151, 47.8424 - 0.0151, -60.9183 + 0.0151, 47.8424 + 0.0151], 0.03)
out["lcc_last"] = float(g2["values"][g2["height"] // 2, g2["width"] // 2])
# GOES: a synthetic fixed grid around the sub-satellite point (75.2 W); the value is the column
proj = {"semi_major_axis": 6378137.0, "semi_minor_axis": 6356752.31414, "perspective_point_height": 35786023.0, "longitude_of_projection_origin": -75.2}
x = np.linspace(-0.02, 0.02, 401); y = np.linspace(0.02, -0.02, 401)
cmi = np.tile(np.arange(401, dtype=np.float32), (401, 1))
gg = P.goes_regrid(cmi, x, y, proj, [-75.3, -0.1, -75.1, 0.1], 0.01)
out["goes_centre"] = float(gg["values"][gg["height"] // 2, gg["width"] // 2])
gw = P.goes_regrid(cmi, x, y, proj, [-76.3, -0.1, -76.1, 0.1], 0.01)
out["goes_west"] = float(gw["values"][gw["height"] // 2, gw["width"] // 2])
out["goes_pick"] = [P.goes_for(-84)["name"], P.goes_for(-118)["name"]]
out["site"] = P.nearest_site(31.4, -85.99)[0]["id"]
out["l3id"] = [P.level3_id("KTLX"), P.level3_id("TJUA")]
from datetime import datetime, timezone
out["runs"] = [r.strftime("%HZ") for r in P.model_runs("GFS", datetime(2026, 12, 28, 1, 30, tzinfo=timezone.utc))][:3]
out["idx"] = P.ranges_from_idx("1:0:d=2026122722:REFC:entire atmosphere:3 hour fcst:\n84:61036015:d=2026122722:APCP:surface:0-3 hour acc fcst:\n90:61449013:d=2026122722:APCP:surface:2-3 hour acc fcst:\n91:61500000:d=x:TMP:2 m above ground:3 hour fcst:\n", lambda l: ":APCP:surface:0-" in l)
# the service: loading, then the failure, then retry later; a good build writes frames with credit and licence
import tempfile, time
tmp = tempfile.mkdtemp()
svc = P.ProductService(tmp)
def boom(*a, **k): raise P.ProductError("no N0G from KTLX in the last 45 minutes (radar down or not sending)")
P.nexrad_frames = boom
r1 = svc.request("nexrad-velocity", site="KTLX")
for _ in range(50):
    if svc.status() and list(svc.status().values())[0]["status"] != "loading": break
    time.sleep(0.05)
r2 = svc.request("nexrad-velocity", site="KTLX")
out["svc"] = [r1["status"], r2["status"], r2.get("error")]
out["svc_bad"] = [svc.request("debris")["status"], svc.request("nexrad-cc")["status"], svc.request("composite")["status"]]
dec = level3.decode(f("TLX_N0G_2026_12_27_23_59_09"))
grid = level3.to_grid(dec, 300, max_px=300)
res = svc.write("nexrad-velocity", [{**grid, "validTime": datetime(2026, 12, 27, 23, 59, 9, tzinfo=timezone.utc), "sourceKey": "TLX_N0G_2026_12_27_23_59_09", "extra": {"site": "KTLX", "elevationDeg": 0.5}}], datetime.now(timezone.utc))
out["write"] = {"meta": res["meta"], "frame": res["frames"][0], "png": os.path.isfile(os.path.join(tmp, res["frames"][0]["id"] + ".png"))}
# HTTP: Flask test client with a stub service
os.environ["RADAR_FRAMES_DIR"] = tempfile.mkdtemp(); os.environ["RADAR_PRODUCTS_DIR"] = tempfile.mkdtemp(); os.environ["RADAR_LIVE"] = "off"
import ingest
class Stub:
    def __init__(self, ans): self.ans = ans
    def request(self, *a, **k): return self.ans
    def status(self): return {}
cl = ingest.app.test_client()
ingest.product_service = Stub({"status": "loading", "since": 0})
a1 = cl.get("/radar/product.json?product=nexrad-velocity&site=KTLX")
ingest.product_service = Stub({"status": "error", "error": "no N0G", "code": 502})
a2 = cl.get("/radar/product.json?product=nexrad-velocity&site=KTLX")
ingest.product_service = Stub({"status": "ok", **res})
a3 = cl.get("/radar/product.json?product=nexrad-velocity&site=KTLX")
a4 = cl.get("/radar/products/frames/..%2Fetc")
out["http"] = [a1.status_code, a1.get_json()["status"], a2.status_code, a2.get_json()["error"], a3.status_code, a3.get_json()["frames"][0]["textureUrl"], a3.get_json()["meta"]["credit"], a4.status_code]
print(json.dumps(out, default=float).replace("NaN", "null"))
`;
  const r = spawnSync(py, ["-c", script, ROOT, FIX], { encoding: "utf8", maxBuffer: 1 << 24 });
  let o = null;
  try {
    o = JSON.parse(r.stdout.trim().split("\n").at(-1));
  } catch {
    check("the Python checks ran", false, (r.stderr || r.stdout).slice(-1500));
  }
  if (o) {
    const { N0B, N0G, N0S, N0C } = o;
    check("N0B (153): KTLX 35.333 N 97.278 W, 0.5°, 720 radials x 1840 bins of 0.25 km, -32..36 dBZ", N0B.code === 153 && N0B.site.lat === 35.333 && N0B.site.lon === -97.278 && N0B.elev === 0.5 && N0B.shape.join() === "720,1840" && N0B.binKm === 0.25 && N0B.min === -32 && N0B.max === 36, N0B);
    check("the volume time is the product's own (2026-12-27 23:59:09 UTC... scan start 23:59)", N0B.time.startsWith("2026-12-27T23:5"), N0B.time);
    check("N0G (154): velocity in m/s within ±63.5, range folding counted apart", N0G.code === 154 && N0G.min >= -63.5 && N0G.max <= 63.5 && N0G.folded > 0, N0G);
    check("N0S (56): the 16-level SRM thresholds in knots (-64..64)", N0S.code === 56 && N0S.shape.join() === "360,230" && JSON.stringify(N0S.levels) === JSON.stringify([-64, -50, -36, -26, -20, -10, -1, 0, 10, 20, 26, 36, 50, 64]), N0S.levels);
    check("N0C (161): correlation coefficient from its float scale/offset, 0.2..1.06", N0C.code === 161 && N0C.min > 0.19 && N0C.max < 1.07, [N0C.min, N0C.max]);
    check("polar -> lat/lon grid centred on the radar, square on the ground, cell-edge bounds", (() => {
      const b = N0G.grid.bounds;
      return Math.abs((b[1] + b[3]) / 2 - 35.333) < 0.01 && Math.abs((b[0] + b[2]) / 2 + 97.278) < 0.01 && N0G.grid.w >= 590 && N0G.grid.h >= 590 && N0G.grid.folded > 0;
    })(), N0G.grid);
    check("reflectivity reaches 460 km, SRV 230 km", N0B.grid.bounds[3] - N0B.grid.bounds[1] > 8 && N0S.grid.bounds[3] - N0S.grid.bounds[1] < 4.3);
    check("a file that is not a supported product is refused with a reason", /divider|code|short|symbology/.test(o.junk), o.junk);
    const rgb = (c) => "#" + c.slice(0, 3).map((x) => x.toString(16).padStart(2, "0")).join("").toUpperCase();
    const vel = o.velRGBA[0].map(rgb);
    check("velocity colours: -70 kt bright green, -30 green, ~0 grey-green, +30 red, +70 bright red", vel[0] === "#02FC02" && vel[1] === "#01C501" && vel[2] === "#7C977B" && vel[3] === "#987777" && vel[4] === "#B90000" && vel[5] === "#FE0000", vel);
    check("range folded: purple", rgb(o.velFold) === "#77007D" && o.velFold[3] === 255);
    check("CC: below 0.2 not drawn; 0.5 lavender-blue; 0.97 dark red-purple; no data transparent", o.ccRGBA[0][0][3] === 0 && rgb(o.ccRGBA[0][1]) === "#5A5FC8" && rgb(o.ccRGBA[0][2]) === "#8B0A3C" && o.ccRGBA[0][3][3] === 0);
    check("MESH: 5 mm not drawn, 13 mm (0.51 in) blue, 26 mm (1.02 in) yellow, 80 mm white", o.meshRGBA[0][0][3] === 0 && rgb(o.meshRGBA[0][1]) === "#3E8EDE" && rgb(o.meshRGBA[0][2]) === "#FADE4E" && rgb(o.meshRGBA[0][3]) === "#F4EFFF");
    check("reflectivity uses the shared Derecho palette (under 5 dBZ not drawn)", o.refl[0] === 0 && o.refl[1] === 255 && o.refl[2] === 255);
    check("IR: warm surfaces dark grey, cold tops coloured, no data transparent", o.ir[0][0][0] < 60 && rgb(o.ir[0][2]) === "#3E8EDE" && rgb(o.ir[0][3]) === "#F84C41" && o.ir[0][4][3] === 0, o.ir[0]);
    check("isobars: a line only where the 4 hPa band changes (1007.5 -> 1008.2)", o.iso[0] === 0 && o.iso[1] > 0 && o.iso[3] === 0, o.iso);
    check("unit conversions: 10 m/s = 19.4 kt, 273.15 K = 32 °F, 101325 Pa = 1013.25 hPa, 0.0254 m = 1 in", Math.abs(o.conv[0] - 19.44) < 0.01 && Math.abs(o.conv[1] - 32) < 1e-6 && Math.abs(o.conv[2] - 1013.25) < 1e-3 && Math.abs(o.conv[3] - 1) < 1e-3, o.conv);
    check("swath pooling keeps each block's real peak (no new values)", JSON.stringify(o.pool) === JSON.stringify([[4, 7]]), o.pool);
    check("HRRR Lambert conformal: the first grid point lands on cell (0, 0)", o.lcc_first === 0, o.lcc_first);
    check("HRRR Lambert conformal: the NE corner lands on the last cell (1798, 1058)", o.lcc_last === 1798 + 10000 * 1058, o.lcc_last);
    check("GOES fixed grid: the sub-satellite point is the centre column", o.goes_centre === 200, o.goes_centre);
    check("GOES fixed grid: 1 degree west is the right scan angle west (column < centre)", o.goes_west < 200 && o.goes_west > 150, o.goes_west);
    check("GOES-East for the Southeast, GOES-West for California", o.goes_pick.join() === "GOES-East,GOES-West");
    check("Python and the app agree on the nearest radar (KEOX for Coffee County)", o.site === "KEOX");
    check("Level III archive ids: KTLX -> TLX, TJUA -> JUA", o.l3id.join() === "TLX,JUA");
    check("GFS run candidates at 01:30 UTC: 00Z, 18Z, 12Z (newest first; each checked for data before use)", o.runs.join() === "00Z,18Z,12Z", o.runs);
    check("idx byte ranges: the run-total APCP (0-3 h), ending before the next message", o.idx.length === 1 && o.idx[0][0] === 61036015 && o.idx[0][1] === 61449012, o.idx);
    check("the service: loading first, then the failure with its reason (the overlay keeps the composite)", o.svc[0] === "loading" && o.svc[1] === "error" && /no N0G from KTLX/.test(o.svc[2]), o.svc);
    check("the service refuses an unknown product, a single-radar product with no site, and the composite", o.svc_bad.every((x) => x === "error"));
    check("written frames carry product, site, tilt, valid time, credit and licence", o.write.png && o.write.meta.credit === "NOAA NWS NEXRAD Level III" && /public domain/.test(o.write.meta.licence) && o.write.frame.site === "KTLX" && o.write.frame.elevationDeg === 0.5 && o.write.frame.validTimeUtc === "2026-12-27T23:59:09Z", o.write);
    check("HTTP: 202 loading, 502 with the error, 200 with frames and credit, no path tricks", o.http[0] === 202 && o.http[1] === "loading" && o.http[2] === 502 && o.http[3] === "no N0G" && o.http[4] === 200 && /^\/radar\/products\/frames\//.test(o.http[5]) && o.http[6] === "NOAA NWS NEXRAD Level III" && o.http[7] === 404, o.http);
  }
}

// ---------------------------------------------------------------------------
console.log("\n10. Wiring");
{
  const ov = read("user/overlays/radar/RadarOverlay.tsx");
  check("the overlay asks the ingester for the hub's product and keeps the composite until it is drawn", /productFramesUrl\(RADAR_BASE_URL, hubProduct/.test(ov) && /productShown\(hubProduct, answer, productAge\)/.test(ov));
  check("the overlay reports what it drew (radar:rendered)", /reportToHub\("radar:rendered"/.test(ov));
  check("the overlay puts the product's credit in the credit line", /replace\(RADAR_ATTRIBUTION, productOn \? productCredit\(/.test(ov));
  check("a model shows the 'Model forecast' kicker and its forecast-hour track", /pLabel\.kicker/.test(ov) && /data-radar-hours/.test(ov));
  check("Split View panels (embedded radars) keep the composite", /const hubProduct: HubProduct \| null = !embedBounds \?/.test(ov));
  const srv = read("socket-server.mjs");
  check("the hub keeps the program page's report (radar:rendered -> reportRendered radar)", /socket\.on\("radar:rendered"[\s\S]{0,80}reportRendered\("radar"/.test(srv));
  check("radar.view takes product, site and hour", /product: typeof product === "string"/.test(srv));
  const docker = read("radar/ingester/Dockerfile");
  check("the ingester image carries the product code, catalogue and site list", /level3\.py/.test(docker) && /products\.py/.test(docker) && /products\.json lib\/radar\/nexrad-sites\.json/.test(docker));
  check("h5py (GOES NetCDF-4) is in the ingester requirements", /h5py==/.test(read("radar/ingester/requirements.txt")));
  for (const a of ["cheif-presenter", "gale-presenter", "cheif-meteorologist", "gale-meteorologist"]) {
    const sk = read(`agents/${a}/agent/skills/broadcast/SKILL.md`);
    check(`${a}: the broadcast skill says when to use each product, sometimes not every line, and never to claim a feature it does not show`, /## Weather products on the radar/.test(sk) && /velocity/.test(sk) && /hail/.test(sk) && /satellite/.test(sk) && /forecast, not radar/.test(sk) && /\*\*sometimes\*\*/.test(sk) && /Never call it a confirmed debris signature/.test(sk));
  }
  check("docs/RADAR.md documents the products and their licences", /## Weather products/.test(read("docs/RADAR.md")) && /CC BY 4\.0/.test(read("docs/RADAR.md")));
  check("docs/DESIGN.md: product scales and the model label", /Weather products/.test(read("docs/DESIGN.md")) && /Model forecast/.test(read("docs/DESIGN.md")));
  check("package.json has test:wx-products", /"test:wx-products"/.test(read("package.json")));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log("Failures:\n" + failures.map((f) => `  - ${f}`).join("\n"));
  process.exit(1);
}
process.exit(0);
