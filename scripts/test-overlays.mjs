#!/usr/bin/env node
// test:overlays — the Derecho broadcast overlays (bug, alert-counter,
// alert-box, lower-third): registry and prop schema, the data states
// (unknown -> nothing, stale -> dimmed, never a made-up value), the Figma
// tokens and sizes, and a server render of each overlay's view with data built
// from the real Dec 14 2026 replay set (test/fixtures/alerts). No network.
//
// Usage: npm run test:overlays

import { build } from "esbuild";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import * as F from "../lib/overlays/format.mjs";
import { buildOverlayData, boxItem, areasTimeZone } from "../lib/alerts/overlay-data.mjs";
import { loadReplaySet, snapshotBody } from "../lib/alerts/feed.mjs";
import { createAlertTracker } from "../lib/alerts/diff.mjs";
import { isDataOverlay, extraDataIds, overlayList, overlayStage, overlayTakeCheck, headlineProblem, HEADLINE_MAX_CHARS } from "../lib/show-runner/overlays.mjs";
import { lowerThird, lowerThirdOwner, createLowerThirdStore } from "../lib/show-runner/lower-third.mjs";
import * as C from "../lib/overlays/crew.mjs";
import * as P from "../lib/overlays/crew-point.mjs";
import { crewPoint } from "../lib/show-runner/crew-point.mjs";
import { pointInPolygon } from "../lib/radar/labels.mjs";
import { DERECHO_SCENES, sceneConfig } from "../lib/scenes/obs-scenes.mjs";
import CREW_ART from "../lib/overlays/crew-art.json" with { type: "json" };

const hexOf = (ev) => F.NWS_COLORS.events.find((e) => e.event === ev)?.hex;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPLAY_DIR = join(ROOT, "test/fixtures/alerts/replay-2026-12-14-southeast");

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  \u2713 ${name}`);
  } else {
    failed++;
    failures.push(name);
    console.log(`  \u2717 ${name}${detail !== undefined ? ` -- ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 600)}` : ""}`);
  }
}

// ---------------------------------------------------------------------------
// Bundle the registry and the overlay views for Node (react stays external).
const tmp = mkdtempSync(join(tmpdir(), "derecho-overlays-"));
const entry = join(tmp, "entry.tsx");
writeFileSync(
  entry,
  `export { overlays } from "@/user/overlays/registry";
export { BugView } from "@/user/overlays/bug/BugOverlay";
export { AlertCounterView } from "@/user/overlays/alert-counter/AlertCounterOverlay";
export { AlertBoxView, AlertBoxCard, BOX_TOP, BOX_LEFT } from "@/user/overlays/alert-box/AlertBoxOverlay";
export { LowerThirdView, LT_TEXTURE } from "@/user/overlays/lower-third/LowerThirdOverlay";
export { BOX_TEXTURE } from "@/user/overlays/alert-box/AlertBoxOverlay";
export { dotMatrixCells } from "@/user/overlays/shared/DotMatrix";
export { CrewView, CrewCharacter } from "@/user/overlays/crew/CrewOverlay";
export { NextRiskCard } from "@/components/scenes/QuietScene";
export { CameraTile, SAFE_X, PANEL_TOP } from "@/components/scenes/SceneKit";
`,
);
const outfile = join(tmp, "bundle.mjs");
await build({
  entryPoints: [entry],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile,
  jsx: "automatic",
  logLevel: "error",
  alias: { "@": ROOT },
  loader: { ".css": "empty", ".json": "json" },
  external: ["react", "react-dom", "react/jsx-runtime", "framer-motion", "socket.io-client"],
  nodePaths: [join(ROOT, "node_modules")],
});
// Resolve the externals from the repo's node_modules.
writeFileSync(join(tmp, "package.json"), JSON.stringify({ type: "module" }));
const { symlinkSync } = await import("node:fs");
symlinkSync(join(ROOT, "node_modules"), join(tmp, "node_modules"), "dir");
const M = await import(pathToFileURL(outfile).href);
const render = (el) => renderToStaticMarkup(el);

// ---------------------------------------------------------------------------
console.log("1. Registry and props");
{
  const ids = M.overlays.map((o) => o.id);
  check("bug, alert-counter, alert-box and lower-third are registered next to radar", ["radar", "bug", "alert-counter", "alert-box", "lower-third"].every((id) => ids.includes(id)), ids);
  check("no ticker is registered (no Figma design yet)", !ids.some((id) => /ticker/.test(id)), ids);
  const by = Object.fromEntries(M.overlays.map((o) => [o.id, o]));
  check("bug, counter and box are kind data; lower third is editorial", ["bug", "alert-counter", "alert-box", "radar"].every((id) => by[id].kind === "data") && by["lower-third"].kind === "editorial");
  check("the overlay tools treat bug, counter and box as data and the lower third as editorial", ["bug", "alert-counter", "alert-box"].every((id) => isDataOverlay(id, [])) && !isDataOverlay("lower-third", []));
  check("DERECHO_DATA_OVERLAYS still adds ids", isDataOverlay("my-feed", extraDataIds({ DERECHO_DATA_OVERLAYS: "my-feed" })) && !isDataOverlay("my-feed", extraDataIds({})));
  const lt = by["lower-third"];
  const keys = (lt.props ?? []).map((p) => p.key);
  check("lower third props: headline, details, alertType (+ icon, timeZone, showTime)", ["headline", "details", "alertType", "icon", "timeZone", "showTime"].every((k) => keys.includes(k)), keys);
  const alertType = lt.props.find((p) => p.key === "alertType");
  check("alert types are NWS names, capitalised, with a none option", alertType.options[0].value === "none" && alertType.options.slice(1).every((o) => /^([A-Z][a-z]+ )+(Warning|Watch|Emergency)$/.test(o.value)), alertType.options.map((o) => o.value));
  check("every prop has a valid type and default", M.overlays.every((o) => (o.props ?? []).every((p) => ["string", "number", "boolean", "color", "select", "button"].includes(p.type) && "default" in p && (p.type !== "select" || p.options.some((x) => x.value === p.default)))));
  // The one string prop on a data overlay is alert-box alertId (a broadcast cue pins the box to an alert in effect; the hub checks the id against the sync): never free text.
  check("data overlays have no presenter-facing text props (alert-box alertId is an alert id the hub checks)", ["bug", "alert-counter", "alert-box"].every((id) => (by[id].props ?? []).every((p) => p.type !== "string" || (id === "alert-box" && p.key === "alertId" && p.default === ""))));
  check("the new overlays run their own motion (selfAnimated)", ["bug", "alert-counter", "alert-box", "lower-third"].every((id) => by[id].selfAnimated === true));
  check("lower third enter 1350 ms / leave 1000 ms (Figma 72:527)", lt.animation.enter === 1350 && lt.animation.leave === 1000);
  check("stacking: radar < lower third < bug < counter < box", by.radar.priority < lt.priority && lt.priority < by.bug.priority && by.bug.priority < by["alert-counter"].priority && by["alert-counter"].priority < by["alert-box"].priority);
}

// ---------------------------------------------------------------------------
console.log("\n2. Tokens and helpers (Figma values)");
{
  check("alert colours match Figma (emergency, severe warning, warning, watch, advisory)", F.ALERT_COLOR.emergency === "#E724AB" && F.ALERT_COLOR["severe-warning"] === "#F54842" && F.ALERT_COLOR.warning === "#FA8927" && F.ALERT_COLOR.watch === "#FAD03E" && F.ALERT_COLOR.advisory === "#5CD0EA");
  check("tag chip tints match Figma (#3D1F1C red, #3E2C17 orange, #3E3A1C yellow, #3A1831 pink)", F.tint20("#F54842") === "#3D1F1C" && F.tint20("#FA8927") === "#3E2C17" && F.tint20("#FAD03E") === "#3E3A1C" && F.tint20("#E724AB") === "#3A1831", [F.tint20("#F54842"), F.tint20("#FA8927"), F.tint20("#FAD03E"), F.tint20("#E724AB")]);
  check("mint is the only UI accent; Forest is #011B16", F.COLOR.mint === "#4ADB94" && F.COLOR.forest === "#011B16");
  check("design tiers: Tornado Warning severe, Severe Thunderstorm Warning warning, emergency label emergency",
    F.designTier({ event: "Tornado Warning", tier: "short-fused-warning" }) === "severe-warning" &&
    F.designTier({ event: "Severe Thunderstorm Warning", tier: "short-fused-warning" }) === "warning" &&
    F.designTier({ event: "Tornado Warning", tier: "emergency", emergencyLabel: "Tornado Emergency" }) === "emergency" &&
    F.designTier({ event: "Tornado Watch", tier: "watch" }) === "watch" &&
    F.designTier({ event: "Special Weather Statement", tier: "statement" }) === null);
  // Official NWS colours per event (lib/overlays/nws-colors.json, weather.gov/help-map)
  const T = F.NWS_COLORS;
  check("NWS colour table: weather.gov/help-map, dated, 111 events, unique names, valid hex", T.source === "https://www.weather.gov/help-map" && /^\d{4}-\d{2}-\d{2}$/.test(T.fetchedAt) && T.events.length === 111 && new Set(T.events.map((e) => e.event)).size === T.events.length && T.events.every((e) => /^#[0-9A-F]{6}$/.test(e.hex)), { n: T.events.length });
  check("NWS table spot values (Tornado Warning red, Severe Thunderstorm Warning orange, Flash Flood Warning dark red)", hexOf("Tornado Warning") === "#FF0000" && hexOf("Severe Thunderstorm Warning") === "#FFA500" && hexOf("Flash Flood Warning") === "#8B0000");
  const sv = F.alertColor({ event: "Severe Thunderstorm Warning", tier: "short-fused-warning" });
  const hw = F.alertColor({ event: "High Wind Warning", tier: "warning" });
  const bz = F.alertColor({ event: "Blizzard Warning", tier: "warning" });
  check("Severe Thunderstorm, High Wind and Blizzard Warnings now differ (same tier) and match the NWS table", new Set([sv, hw, bz]).size === 3 && sv === hexOf("Severe Thunderstorm Warning") && hw === hexOf("High Wind Warning") && bz === hexOf("Blizzard Warning") && F.designTier({ event: "High Wind Warning", tier: "warning" }) === F.designTier({ event: "Blizzard Warning", tier: "warning" }), { sv, hw, bz });
  check("every coloured table event draws in its own NWS colour", T.events.filter((e) => e.colorName !== "Transparent").every((e) => F.alertColorForEvent(e.event) === e.hex && F.nwsColor(e.event) === e.hex));
  check("emergencies keep #E724AB (Tornado / Flash Flood Emergency, PDS)", F.alertColor({ event: "Tornado Warning", tier: "emergency", emergencyLabel: "Tornado Emergency" }) === "#E724AB" && F.alertColor({ event: "Flash Flood Warning", emergencyLabel: "Flash Flood Emergency" }) === "#E724AB" && F.alertColorForEvent("Tornado Emergency") === "#E724AB" && F.alertColorForEvent("Flash Flood Emergency") === "#E724AB" && F.alertColor({ event: "Tornado Warning", tier: "short-fused-warning" }, { pds: true }) === "#E724AB");
  check("unknown events and 'Transparent' NWS rows fall back to the tier colour; statements with no tier: none", F.alertColor({ event: "Made Up Warning", tier: "warning" }) === F.ALERT_COLOR.warning && F.alertColorForEvent("Made Up Watch") === F.ALERT_COLOR.watch && F.alertColor({ event: "Blue Alert", tier: "advisory" }) === F.ALERT_COLOR.advisory && F.alertColor({ event: "Made Up Statement", tier: "statement" }) === null);
  check("tiers still decide severity: Tornado Warning severe-warning, Severe Thunderstorm Warning warning", F.designTier({ event: "Tornado Warning", tier: "short-fused-warning" }) === "severe-warning" && F.designTier({ event: "Severe Thunderstorm Warning", tier: "short-fused-warning" }) === "warning");
  check("WCAG maths: black/white 21:1, same colour 1:1", Math.abs(F.contrastRatio("#000000", "#FFFFFF") - 21) < 1e-9 && F.contrastRatio("#FFA500", "#FFA500") === 1);
  const badText = [], badInk = [], badTag = [], flatTint = [], notDefault = [];
  for (const e of [...T.events, { event: "emergency", hex: F.ALERT_COLOR.emergency }, ...Object.entries(F.ALERT_COLOR).map(([k, hex]) => ({ event: k, hex }))]) {
    const p = F.alertPalette(e.hex);
    if (!["#000000", "#FFFFFF"].includes(p.text) || F.contrastRatio(p.text, p.fill) < 4.5) badText.push(e.event);
    if (F.contrastRatio("#000000", p.fill) >= 4.5 && p.text !== "#000000") notDefault.push(e.event);
    if (F.contrastRatio(p.ink, F.COLOR.surface) < 4.5) badInk.push(e.event);
    if (F.contrastRatio(p.tagText, p.tagBg) < 4.5) badTag.push(e.event);
    if (p.tagBg === F.COLOR.surface || p.tagBg !== F.tint20(p.ink)) flatTint.push(e.event);
  }
  check("every NWS colour: chip/tile text black or white at >= 4.5:1", badText.length === 0, badText);
  check("every NWS colour: black text kept wherever black reaches 4.5:1 (Figma default)", notDefault.length === 0, notDefault);
  check("every NWS colour: name text / dot-matrix ink >= 4.5:1 on the dark surface", badInk.length === 0, badInk);
  check("every NWS colour: tag chip text >= 4.5:1 on its 20% tint, tint distinct from the surface", badTag.length === 0 && flatTint.length === 0, { badTag, flatTint });
  check("dark NWS colours take white text (Flash Flood Warning, Ice Storm Warning, Extreme Cold Warning); light ones black", F.textOn("#8B0000") === "#FFFFFF" && F.textOn(hexOf("Ice Storm Warning")) === "#FFFFFF" && F.textOn(hexOf("Extreme Cold Warning")) === "#FFFFFF" && F.textOn("#FFA500") === "#000000" && F.textOn("#FF0000") === "#000000");
  check("one shade per alert: bright colours as given, dark ones (Flash Flood Warning #8B0000) lightened the same for fill and ink", F.alertPalette("#FFA500").ink === "#FFA500" && F.alertPalette("#FFA500").fill === "#FFA500" && F.alertPalette("#8B0000").fill === F.alertPalette("#8B0000").ink && F.alertPalette("#8B0000").ink !== "#8B0000" && F.contrastRatio(F.alertPalette("#8B0000").ink, F.COLOR.surface) >= 4.5);
  check("zones read as CT/ET/MT/PT", F.genericZone("CST") === "CT" && F.genericZone("EDT") === "ET" && F.untilText("Until 4:45 PM CST") === "Until 4:45 PM CT" && F.untilText(null) === null);
  check("places keep NWS names, grouped by state, then '+N more'", JSON.stringify(F.placeCandidates(["Coffee, AL", "Dale, AL", "Pinellas, FL"])) === JSON.stringify(["Coffee and Dale, AL; Pinellas, FL", "Coffee and Dale, AL +1 more", "Coffee, AL +2 more"]));
  check("time zone by state; split states are never guessed", areasTimeZone(["Coffee, AL"]) === "America/Chicago" && areasTimeZone(["Pinellas, FL"]) === null && areasTimeZone(["Coffee, AL", "Fulton, GA"]) === null);
  check("box until in the area's own zone (NWS wrote EST for Coffee County, AL)", F.boxUntil({ until: "2026-12-14T22:15:00Z", untilLabel: "Until 5:15 PM EST", areas: ["Coffee, AL"] }) === "Until 4:15 PM CT");
  check("box until falls back to the NWS label for a split state", F.boxUntil({ until: "2026-12-14T22:15:00Z", untilLabel: "Until 5:15 PM EST", areas: ["Pinellas, FL"] }) === "Until 5:15 PM ET");
  check("no end time: no until chip (never invented)", F.boxUntil({ until: null, untilLabel: null, areas: ["Coffee, AL"] }) === null);
  const bug = { time: "2026-12-14T21:32:00.000Z", rate: 10 };
  check("sync clock runs forward at the replay rate", F.syncClockMs(bug, 1000, 7000) === Date.parse(bug.time) + 60_000);
  check("sync clock: no time, no clock", F.syncClockMs(null, 0, 0) === null && F.syncClockMs({ time: "nope" }, 0, 0) === null);
  check("icons: every lower-third topic icon and the alert icons exist", F.TOPIC_ICONS.every((k) => F.ICON_SET[k]) && F.iconForEvent("Tornado Warning") === "basics/tornado" && F.iconForEvent("Severe Thunderstorm Warning") === "severe/severe-thunderstorm");
}

// ---------------------------------------------------------------------------
console.log("\n3. Data states (unknown, stale, ok)");
const set = loadReplaySet(REPLAY_DIR);
const snapAt = (pred) => set.snapshots.find(pred);
const coffeeSnap = snapAt((s) => snapshotBody(set, s).features.some((f) => f.properties.event === "Tornado Warning" && /Coffee/.test(f.properties.areaDesc)));
const firstSnap = set.snapshots[0];
function dataAt(snap, { stale = false, box = true } = {}) {
  const tr = createAlertTracker();
  tr.apply(snapshotBody(set, snap).features, snap.ms);
  const active = tr.active();
  const tw = active.find((a) => a.event === "Tornado Warning" && /Coffee/.test(a.areaDesc ?? ""));
  const status = { state: stale ? "stale" : "ok", stale, mode: "replay", lastSuccessAt: snap.t, activeCount: active.length };
  const d = buildOverlayData({ active, nowMs: snap.ms, timeZone: "America/Chicago", status, mode: "replay", boxQueue: box && tw ? [{ ...boxItem(tw, { timeZone: "America/Chicago" }), addedAt: snap.t }] : [] });
  d.bug.rate = 10;
  return d;
}
const none = buildOverlayData({ active: [], nowMs: firstSnap.ms, timeZone: "America/Chicago", status: { state: "error", stale: true, mode: "replay", lastSuccessAt: null, activeCount: null }, mode: "replay" });
const before = dataAt(firstSnap);
const during = dataAt(coffeeSnap);
const stale = dataAt(coffeeSnap, { stale: true });
{
  check("the replay has the Coffee County, AL Tornado Warning", !!coffeeSnap && during.box.queue.length === 1, coffeeSnap?.t);
  check("unknown: no data and a feed that never answered are both unknown", F.dataState(null) === "unknown" && F.dataState(none) === "unknown");
  check("stale and ok", F.dataState(stale) === "stale" && F.dataState(during) === "ok");
  check("unknown: no chips, no box, no bug time", F.counterChips(none).length === 0 && F.boxContent(none) === null && F.bugTimeText(none, 0, 0) === null && F.bugTimeText(null, 0, 0) === null);
  check("unknown: the lower third keeps the default tile (no alert colour without data)", F.lowerThirdTile(none, { alertType: "Tornado Warning" }).alertActive === false && F.lowerThirdTile(null, { alertType: "Tornado Warning" }).background === F.COLOR.surfaceRaised);
  const empty = buildOverlayData({ active: [], nowMs: firstSnap.ms, timeZone: "America/Chicago", status: { state: "ok", stale: false, lastSuccessAt: firstSnap.t }, mode: "replay" });
  check("nothing active: counter hidden (never '0 alerts')", F.counterChips(empty).length === 0);
}

// ---------------------------------------------------------------------------
console.log("\n4. Counter");
{
  const chips = F.counterChips(during);
  check("3 chips at most, most severe first", chips.length >= 1 && chips.length <= 3 && chips[0].tier === "severe-warning", chips);
  check("singular for a count of 1 ('1 Tornado Warning')", chips[0].count === 1 && chips[0].label === "Tornado Warning", chips[0]);
  check("plural from the NWS name otherwise ('4 Flash Flood Warnings')", chips.some((c) => c.count > 1 && /Warnings$|Watches$/.test(c.label)), chips);
  check("nationwide counts straight from the sync (nothing added)", chips.every((c) => during.counter.items.some((i) => i.count === c.count)));
  const html = render(h(M.AlertCounterView, { chips, stale: false }));
  check("render: chips at x 96, y 54, 32 px high, 6 px radius, black text", /left:96px;top:54px;height:32px/.test(html) && /border-radius:6px/.test(html) && /color:#000000/.test(html), html.slice(0, 400));
  check("render: count SemiBold 18, name Medium 18", /font-weight:600/.test(html) && /font-weight:500/.test(html) && /font-size:18px/.test(html));
  check("render: chips in each event's NWS colour (Tornado Warning #FF0000)", html.includes("background:#FF0000") && chips.every((c) => html.includes(`background:${c.color};color:${c.textColor}`) && c.color === (F.nwsColor(c.key) ?? F.ALERT_COLOR[c.tier])), chips);
  const mixed = { ...during, counter: { visible: true, items: [
    { event: "Severe Thunderstorm Warning", tier: "short-fused-warning", count: 2, label: "Severe Thunderstorm Warnings" },
    { event: "High Wind Warning", tier: "warning", count: 3, label: "High Wind Warnings" },
    { event: "Blizzard Warning", tier: "warning", count: 1, label: "Blizzard Warnings" },
  ] } };
  const mc = F.counterChips(mixed);
  check("counter: Severe Thunderstorm / High Wind / Blizzard Warning chips in three different NWS colours", mc.map((c) => c.color).join() === [hexOf("Severe Thunderstorm Warning"), hexOf("High Wind Warning"), hexOf("Blizzard Warning")].join() && mc[2].label === "Blizzard Warning", mc);
  const ffw = F.counterChips({ ...during, counter: { visible: true, items: [{ event: "Flash Flood Warning", tier: "life-threatening-warning", count: 4, label: "Flash Flood Warnings" }] } })[0];
  check("counter: dark NWS colour gets white text (Flash Flood Warning)", ffw.color === "#8B0000" && ffw.textColor === "#FFFFFF" && render(h(M.AlertCounterView, { chips: [ffw], stale: false })).includes("background:#8B0000;color:#FFFFFF"));
  const st = render(h(M.AlertCounterView, { chips: F.counterChips(stale), stale: true }));
  check("stale: same real counts, dimmed", st.includes('data-stale="true"') && /opacity:0.55/.test(st) && st.includes("Tornado Warning"));
  const unk = render(h(M.AlertCounterView, { chips: F.counterChips(none), stale: false }));
  check("unknown: no chips rendered", !/data-chip/.test(unk));
}

// ---------------------------------------------------------------------------
console.log("\n5. New alert box");
{
  const b = F.boxContent(during);
  check("box: the NWS name exactly, alert colour, icon", b.name === "Tornado Warning" && b.color === "#FF0000" && b.icon === "basics/tornado", b);
  check("box: place from the NWS areas", b.places[0] === "Coffee, AL", b.places);
  check("box: until in the county's own zone (Central)", b.until === "Until 4:15 PM CT", b.until);
  check("box: one NWS tag only", b.tag === "Radar indicated", b.tag);
  const html = render(h(M.AlertBoxView, { box: b, place: b.places[0], stale: false }));
  check("render: card min 560, padding 24, radius 12, surface + border", /min-width:560px/.test(html) && /padding:24px/.test(html) && /border-radius:12px/.test(html) && html.includes("#0F1513") && html.includes("1px solid #1D2522"));
  check("render: 36 px icon tile in the NWS colour (#FF0000) with a black icon", /width:36px;height:36px;border-radius:8px;background:#FF0000/.test(html) && /stroke="#000000"/.test(html));
  check("render: name Medium 20 in alert colour (Figma 96:3419); place Regular 48 white, -2% tracking, one line", /color:#FF0000;font-weight:500;font-size:20px;line-height:26px/.test(html) && /color:#F6F9F8;font-weight:400;font-size:48px;line-height:52.8px;letter-spacing:-0.96px;white-space:nowrap/.test(html));
  check("render: until chip surface-raised + muted; tag chip 20% tint + alert colour (>= 4.5:1)", html.includes("background:#151C1A;color:#9EA7A4") && html.includes(`background:${F.tint20("#FF0000")};color:${b.tagText}`) && F.contrastRatio(b.tagText, b.tagBg) >= 4.5, { tagBg: b.tagBg, tagText: b.tagText });
  check("top left under the counter chips: x 96, y 98 (chips y 54 + 32 + 12 gap), left-aligned, never over the counter", M.BOX_TOP === 98 && M.BOX_LEFT === 96 && /left:96px;top:98px/.test(html) && /data-overlay="alert-box"[^>]*justify-content:flex-start/.test(html));
  check("unknown / empty queue: nothing drawn", render(h(M.AlertBoxView, { box: null, place: null, stale: false })) === '<div data-overlay="alert-box" data-empty="true"></div>' && F.boxContent(before) === null);
  const st = F.boxContent(stale);
  check("stale: the real box stays, dimmed", st?.name === "Tornado Warning" && /opacity:0.55/.test(render(h(M.AlertBoxView, { box: st, place: st.places[0], stale: true }))));
  const emergency = F.boxContent({ ...during, box: { queue: [{ ...during.box.queue[0], emergency: true, emergencyLabel: "Tornado Emergency", tier: "emergency" }] } });
  check("emergency label and colour (Figma Tornado Emergency)", emergency.name === "Tornado Emergency" && emergency.color === "#E724AB" && emergency.tagBg === "#3A1831" && emergency.iconColor === "#000000");
  // Dot-matrix texture (Figma 96:3419)
  check("texture: dot matrix in the alert colour, clipped to the box radius, behind the content", /data-part="texture"[^>]*position:absolute;inset:0;border-radius:11px;overflow:hidden;z-index:-1/.test(html) && /<svg data-part="dot-matrix" width="180" height="196"/.test(html) && /<g fill="#FF0000"/.test(html) && /isolation:isolate/.test(html) && html.indexOf('data-part="texture"') < html.indexOf('data-part="icon-tile"'));
  const emHtml = render(h(M.AlertBoxView, { box: emergency, place: "x", stale: false }));
  check("texture follows the alert colour (emergency magenta)", /<g fill="#E724AB"/.test(emHtml) && !/<g fill="#FF0000"/.test(emHtml));
  const boxFor = (event, tier, extra = {}) => F.boxContent({ ...during, box: { queue: [{ ...during.box.queue[0], event, tier, emergency: false, emergencyLabel: null, ...extra }] } });
  const svBox = boxFor("Severe Thunderstorm Warning", "short-fused-warning");
  const ffBox = boxFor("Flash Flood Warning", "life-threatening-warning");
  check("box: Severe Thunderstorm Warning orange #FFA500, black icon", svBox.color === "#FFA500" && svBox.iconColor === "#000000" && svBox.ink === "#FFA500");
  check("box: Flash Flood Warning tile, name, tag and texture share one readable shade; icon readable on the tile", ffBox.color === ffBox.ink && F.contrastRatio(ffBox.ink, F.COLOR.surface) >= 4.5 && F.contrastRatio(ffBox.iconColor, ffBox.color) >= 4.5);
  check("box: a PDS warning takes the emergency colour", boxFor("Tornado Warning", "short-fused-warning", { chips: ["PDS"] }).color === "#E724AB");
  const cells = M.dotMatrixCells({ ...M.BOX_TEXTURE, fade: "diagonal" });
  const mean = (xs) => xs.reduce((t, c) => t + c.a, 0) / Math.max(1, xs.length);
  const W = M.BOX_TEXTURE.width, Hh = M.BOX_TEXTURE.height;
  const br = cells.filter((c) => c.x > W * 0.66 && c.y > Hh * 0.5);
  const tl = cells.filter((c) => c.x < W * 0.33 && c.y < Hh * 0.5);
  check("texture: square 8 px cells on a 10 px pitch inside the area; deterministic", cells.length > 100 && cells.every((c) => c.x >= -10 && c.y >= -10 && c.x + 8 <= W && c.y + 8 <= Hh && c.a > 0 && c.a <= 1) && JSON.stringify(cells) === JSON.stringify(M.dotMatrixCells({ ...M.BOX_TEXTURE, fade: "diagonal" })));
  check("texture: strong at the bottom right, fading out toward the top left", mean(br) > 0.6 && mean(br) > mean(tl) * 3 && tl.length < br.length, { br: mean(br), tl: mean(tl), nbr: br.length, ntl: tl.length });
}

// ---------------------------------------------------------------------------
console.log("\n6. Stream bug");
{
  const t = F.bugTimeText(during, 0, 0);
  check("bug time: the sync clock where the most severe weather is (Coffee County, AL: Central)", t === "3:32 PM CT" && during.bug.focus?.timeZone === "America/Chicago", { t, focus: during.bug.focus });
  check("bug time runs at the replay rate (10x: 6 s later is 1 min later)", F.bugTimeText(during, 0, 6000) === "3:33 PM CT");
  check("bug time is the replay time (Dec 14 2026), not the machine clock", during.bug.time.startsWith("2026-12-14T21:32"), during.bug.time);
  const html = render(h(M.BugView, { variant: "default", markOnly: false, timeText: t, stale: false }));
  check("render: bottom left at x 96, y 964, 40 px high, 8 px gap", /left:96px;top:964px;height:40px/.test(html) && /gap:8px/.test(html));
  check("render: mint mark with the ink swirl", html.includes('fill="#4ADB94"') && html.includes('fill="#080E0C"'));
  check("render: text slot clipped, min 163 px, Geist Light 32/40", /height:40px;min-width:163px;overflow:hidden/.test(html) && /font-weight:300;font-size:32px;line-height:40px/.test(html));
  check("render: wordmark, time, then the duplicate wordmark (loop buffer); cycling", (html.match(/>Derecho</g) ?? []).length === 2 && html.includes(">3:32 PM CT<") && html.includes("derecho-bug-strip--cycle"));
  const noData = render(h(M.BugView, { variant: "default", markOnly: false, timeText: null, stale: false }));
  check("no data: wordmark only, no cycle, no time", !noData.includes("derecho-bug-strip--cycle") && (noData.match(/>Derecho</g) ?? []).length === 1 && !/PM|AM/.test(noData));
  const markOnly = render(h(M.BugView, { variant: "default", markOnly: true, timeText: t, stale: false }));
  check("mark only: text slot hidden (lower third up)", /data-mark-only="true"/.test(markOnly) && /overflow:hidden;opacity:0/.test(markOnly));
  const white = render(h(M.BugView, { variant: "white", markOnly: false, timeText: null, stale: false }));
  const ink = render(h(M.BugView, { variant: "ink", markOnly: false, timeText: null, stale: false }));
  check("White: no circle, white swirl", !white.includes("<circle") && white.includes('fill="#F6F9F8"') && /drop-shadow/.test(white));
  check("Ink: ink circle, mint swirl, ink text, no shadow", ink.includes('<circle cx="20" cy="20" r="20" fill="#080E0C"') && ink.includes('fill="#4ADB94"') && ink.includes("color:#080E0C") && !/drop-shadow/.test(ink));
  const st = render(h(M.BugView, { variant: "default", markOnly: false, timeText: t, stale: true }));
  check("stale: the time is dimmed", /data-stale="true"/.test(st) && /data-part="time"[^>]*opacity:0.55/.test(st));
}

// ---------------------------------------------------------------------------
console.log("\n7. Lower third");
{
  const tile = F.lowerThirdTile(during, { alertType: "Tornado Warning", icon: "auto" });
  check("active alert type: NWS-colour tile (#FF0000) with a black icon", tile.alertActive && tile.background === "#FF0000" && tile.texture === "#FF0000" && tile.iconColor === "#000000" && tile.icon === "basics/tornado", tile);
  const inactive = F.lowerThirdTile(during, { alertType: "Hurricane Warning", icon: "auto" });
  check("alert type not active: default tile (no colour for drama)", !inactive.alertActive && inactive.background === "#151C1A" && inactive.iconColor === "#F6F9F8");
  const general = F.lowerThirdTile(during, { alertType: "none", icon: "auto" });
  check("general story: default tile, default icon", general.background === "#151C1A" && general.icon === "basics/cloud-lightning");
  check("chosen topic icon is used", F.lowerThirdTile(during, { alertType: "none", icon: "severe/supercell" }).icon === "severe/supercell");
  const html = render(h(M.LowerThirdView, { headline: "Storms firing along the dryline", place: "Western Oklahoma", timeText: "4:12 PM CT", tile: general, mode: "visible" }));
  check("render: bar x 152-1824 at y 952, 64 high (mask at x 136, bar at +16)", /left:136px;top:952px;width:1688px;height:64px/.test(html) && /left:16px;top:0;width:1672px;height:64px/.test(html));
  check("render: fully rounded pill (Figma 96:3557): surface, border, shadow, padding 12/12, gap 8", html.includes("background:#0F1513;border:1px solid #1D2522;border-radius:9999px;box-shadow:0 2px 12px rgba(1, 27, 22, 0.45)") && /gap:8px;padding-left:12px;padding-right:12px/.test(html));
  check("render: 40 px round tile, 24 px icon; headline Medium 30 one line", /data-part="tile" style="position:relative;width:40px;height:40px;border-radius:9999px/.test(html) && /<svg width="24" height="24"/.test(html) && /font-weight:500;font-size:30px;line-height:39px;color:#F6F9F8;white-space:nowrap/.test(html));
  const chipRe = (part) => new RegExp(`data-part="${part}" style="display:flex;align-items:center;gap:8px;flex:none;padding:8px 12px;border-radius:9999px;background:#151C1A"`);
  check("render: place and time are two separate dark pill chips (padding 12/8, gap 8)", chipRe("place").test(html) && chipRe("time").test(html) && html.indexOf('data-part="headline"') < html.indexOf('data-part="place"') && html.indexOf('data-part="place"') < html.indexOf('data-part="time"'));
  check("render: chips Regular 22 muted with 20 px location / hourly icons", /font-weight:400;font-size:22px;line-height:28.6px;color:#9EA7A4/.test(html) && /<svg width="20" height="20"[^>]*data-icon="map\/location"/.test(html) && /data-icon="broadcast\/hourly"/.test(html));
  check("render: no hairline divider and no combined meta pill", !/width:2px;height:20px/.test(html) && !/data-part="meta/.test(html));
  check("render: shimmer layer behind the content, 7.5% white, 22 px blur", html.includes("derecho-lt-shimmer") && /rgba\(255,255,255,0.075\);filter:blur\(22px\)/.test(html) && html.indexOf("derecho-lt-shimmer") < html.indexOf('data-part="tile"'));
  check("render: no 'Live' tag", !/\bLive\b|\bLIVE\b/.test(html));
  // Dot-matrix texture (Figma 96:3557)
  check("texture: default tile colour on a general story, behind the content, right side", /data-part="texture" style="position:absolute;right:0;top:0"/.test(html) && /<svg data-part="dot-matrix" width="560" height="62"/.test(html) && /<g fill="#151C1A"/.test(html) && html.indexOf('data-part="texture"') < html.indexOf('data-part="tile"'));
  const alertHtml = render(h(M.LowerThirdView, { headline: "x", place: "Western Oklahoma", timeText: "4:12 PM CT", tile, mode: "visible" }));
  check("texture: alert colour when the tile is in the alert colour", /<g fill="#FF0000"/.test(alertHtml));
  const darkTile = F.lowerThirdTile({ ...during, counter: { ...during.counter, byEvent: [{ event: "Flash Flood Warning", count: 2 }] } }, { alertType: "Flash Flood Warning", icon: "auto" });
  check("lower third: dark NWS colour (Flash Flood Warning) tile and texture share one readable shade; icon readable", darkTile.background === darkTile.texture && F.contrastRatio(darkTile.texture, F.COLOR.surface) >= 4.5 && F.contrastRatio(darkTile.iconColor, darkTile.background) >= 4.5, darkTile);
  check("chips sit over the texture (texture drawn first, chips opaque)", alertHtml.indexOf('data-part="texture"') < alertHtml.indexOf('data-part="place"') && chipRe("place").test(alertHtml));
  const ltCells = M.dotMatrixCells({ ...M.LT_TEXTURE, fade: "left" });
  const avg = (xs) => xs.reduce((t, c) => t + c.a, 0) / Math.max(1, xs.length);
  const right = ltCells.filter((c) => c.x > M.LT_TEXTURE.width * 0.66);
  const left = ltCells.filter((c) => c.x < M.LT_TEXTURE.width * 0.33);
  check("texture: fades out toward the left", avg(right) > 0.7 && right.length > left.length, { right: avg(right), left: avg(left) });
  const noTime = render(h(M.LowerThirdView, { headline: "x", place: "Western Oklahoma", timeText: null, tile: general, mode: "visible" }));
  check("no data / showTime off: the time chip is left out, never made up; place chip stays", !/data-part="time"/.test(noTime) && chipRe("place").test(noTime));
  const entering = render(h(M.LowerThirdView, { headline: "x", place: null, timeText: null, tile: general, mode: "entering" }));
  const exiting = render(h(M.LowerThirdView, { headline: "x", place: null, timeText: null, tile: general, mode: "exiting" }));
  check("motion classes: mask opens then text fades in; exit reverses", entering.includes("derecho-lt-mask--entering") && entering.includes("derecho-lt-text--entering") && exiting.includes("derecho-lt-mask--exiting") && exiting.includes("derecho-lt-text--exiting"));
  const drop = render(h(M.LowerThirdView, { headline: "x", place: "P", timeText: "T", tile: general, mode: "visible", drop: 1 }));
  check("a long headline drops the time first", !/data-part="time"/.test(drop) && /data-part="place"/.test(drop));
  check("lower third time follows the sync clock (focus zone)", F.bugTimeText(during, 0, 0) === "3:32 PM CT");
}

// ---------------------------------------------------------------------------
console.log("\n8. Presenter overlay tools");
{
  const schema = M.overlays.map((o) => ({ id: o.id, name: o.name, kind: o.kind, animation: o.animation, props: o.props }));
  const state = { live: [{ id: "bug" }, { id: "alert-counter" }], tabs: { blue: { name: "Blue", overlays: [], explicitOff: [] } }, liveOverlayProps: {} };
  const sent = [];
  const command = async (c, args) => {
    sent.push(c);
    if (c === "voice.status") return { ok: true, status: 200, body: { onAir: "cheif" } };
    if (c === "overlays.list") return { ok: true, status: 200, body: { overlays: schema } };
    if (c === "state.get") return { ok: true, status: 200, body: state };
    if (c === "tab.stage") return { ok: true, status: 200, body: { tab: args.tab, overlayId: args.overlayId, enabled: true } };
    return { ok: false, status: 400, body: { error: "?" } };
  };
  const ctx = { speaker: "cheif", command, extra: [] };
  const list = await overlayList(ctx);
  check("overlay_list: camera and crew editorial; the lower third and the on-air graphics are the meteorologists' (read-only); bug, counter, box, radar data", list.ok && list.editorial.map((o) => o.id).join() === "camera,crew" && list.meteorologistOverlays?.join() === "lower-third,graphics" && ["bug", "alert-counter", "alert-box", "radar"].every((id) => list.dataOverlays.includes(id)), list);
  for (const id of ["bug", "alert-counter", "alert-box"]) {
    const r = await overlayStage(ctx, { tab: "blue", overlayId: id });
    check(`overlay_stage refuses the data overlay ${id}`, r.ok === false && r.refused === true && r.status === 403, r);
  }
  const n0 = sent.filter((c) => c === "tab.stage").length;
  const pres = await overlayStage(ctx, { tab: "red", overlayId: "lower-third", props: { headline: "Damaging winds pushing into Lubbock" } });
  check("presenter overlay_stage of the lower third is refused: the meteorologists run it", pres.ok === false && pres.refused && pres.status === 403 && /meteorologists run the lower third/.test(pres.error) && sent.filter((c) => c === "tab.stage").length === n0, pres);
  // A presenter take that would change the lower third (an operator tab holding one) is refused too.
  state.tabs.green = { name: "Green", overlays: ["camera", "lower-third"], explicitOff: [], overlayProps: { "lower-third": { headline: "Old" } } };
  const tk = await overlayTakeCheck(ctx, { tab: "green" });
  check("presenter take of a tab that would put the lower third on air is refused", tk?.refused && /meteorologists run the lower third/.test(tk.error) && /lower-third \(would go on air\)/.test(tk.error), tk);
  state.tabs.green = { name: "Green", overlays: [], explicitOff: ["lower-third"], overlayProps: {} };
  state.live.push({ id: "lower-third" });
  const tk2 = await overlayTakeCheck(ctx, { tab: "green" });
  check("... or take it off air", tk2?.refused && /lower-third \(would go off air\)/.test(tk2.error), tk2);
  state.live.pop();
  state.tabs.green = { name: "Green", overlays: ["camera"], explicitOff: [], overlayProps: {} };
  check("a presenter take with only their own editorial overlay passes the check", (await overlayTakeCheck(ctx, { tab: "green" })) === null);

  // The headline rule: a short summary, never only an alert name, exact NWS names, no invented numbers.
  const hp = (headline, facts) => headlineProblem({ headline }, { facts });
  check("headline: a present-tense summary is accepted", hp("Damaging winds pushing into Lubbock") === null && hp("Tornado Warning: rotation heading for Jackson") === null && hp("Storms to watch tonight across Texas") === null);
  for (const h of ["Wind Advisory", "Tornado Warning", "Wind Advisory for Lubbock", "Tornado Emergency"]) check(`headline: the bare alert name "${h}" is refused`, /only an alert name/.test(hp(h) ?? ""), hp(h));
  for (const h of ["Wind Advisory (Updated): gusts hit Lubbock", "Tornado Warning Expired near Jackson", "Expired Tornado Warning near Jackson", "New Tornado Warning: rotation near Jackson", "Tornado Warning Update for Jackson storms", "Tornado Warning Cancelled, storms weakening"]) check(`headline: the mangled alert name in "${h}" is refused`, /NWS name only/.test(hp(h) ?? ""), hp(h));
  for (const h of ["Severe T-storm Warning near Jackson", "wind advisory gusts hit Lubbock", "Severe Storm Warning near Jackson"]) check(`headline: "${h}" is not an exact NWS name`, /exact NWS|NWS name only/.test(hp(h) ?? ""), hp(h));
  check(`headline: longer than ${HEADLINE_MAX_CHARS} characters is refused (one line)`, /characters/.test(hp("Rotating storm near Jackson under a Tornado Warning") ?? ""));
  check("headline: numbers only when a cited alert has them", /not in the cited alerts/.test(hp("Gusts to 60 mph pushing into Lubbock") ?? "") && hp("Gusts to 60 mph pushing into Lubbock", '{"maxWindGust":"60 MPH"}') === null && hp("Rotation near Jackson until 4:45 PM", '{"expires":{"spoken":"4:45 PM"}}') === null);
}

// ---------------------------------------------------------------------------
// 10. Alert box auto-hide (ALERT_BOX_SECONDS), through the real alert sync
console.log("\n10a. The alert box's spot (top left, x 96 from y 98) stays clear on every scene");
{
  // The box: x 96, y 98, at least 560 wide; one line of place (52.8 px) under the name row and the until chip.
  const boxHtml = render(h(M.AlertBoxView, { box: { id: "x", name: "Tornado Warning", event: "Tornado Warning", tier: "short-fused-warning", color: "#FF0000", iconColor: "#000", ink: "#FF5C5C", tagBg: "#333", tagText: "#fff", places: ["Coffee, AL"], until: "Until 4:15 PM CT", tag: "Radar Indicated", icon: null }, place: "Coffee, AL", stale: false }));
  check("the box still sits top left under the counter (x 96, y 98)", /left:96px;top:98px/.test(boxHtml));
  const box = { x0: 96, y0: 98, x1: 96 + 560, y1: 98 + 24 + 36 + 10 + 52.8 + 10 + 4 + 32 + 24 };
  const quiet = render(h(M.NextRiskCard, { risk: { status: "risk", day: 2, level: 2, weekday: "Tuesday" } }));
  check("Quiet Weather's next-risk card is top right (right 96, y 118, 520 wide): never under the box", /data-next-risk="risk"/.test(quiet) && /right:96px;top:118px;width:520px/.test(quiet) && !/left:96px/.test(quiet) && 1920 - 96 - 520 > box.x1, quiet.slice(0, 300));
  check("Quiet's card is a Derecho card: #0F1513 with the 1 px neutral border", /background:#0F1513/.test(quiet) && /border:1px solid/.test(quiet));
  const cam = render(h(M.CameraTile, { feed: { sourceId: "s", cameraId: "c", credit: "Oklahoma Mesonet", place: "Norman", source: null, label: null, live: true, frameUrl: "/x" } }));
  // Multi-Cam's first cell is at x 96, y 118: a chip at its top left would sit under the box.
  check("camera tiles put LIVE and the place top right (Multi-Cam's first cell is under the box's spot)", /data-camera-chips[^>]*right:16px;top:16px/.test(cam) && !/data-camera-chips[^>]*left:16px/.test(cam), cam.slice(0, 400));
  check("the box's spot and the counter row never overlap (chips y 54-86, box from y 98)", 54 + 32 < box.y0);
}

console.log("\n10. Alert box auto-hide (ALERT_BOX_SECONDS)");
{
  const { createAlertSync, DEFAULTS: SYNC_DEFAULTS } = await import("../lib/alerts/sync.mjs");
  const { parseArea } = await import("../lib/alerts/area.mjs");
  const feats = snapshotBody(set, coffeeSnap).features;
  const tor = feats.find((f) => f.properties.event === "Tornado Warning" && /Coffee/.test(f.properties.areaDesc));
  const baseline = feats.filter((f) => f !== tor);
  /** A sync on a test clock: poll 1 is the baseline (no Coffee warning), poll 2 brings it. */
  function makeSync(alertBoxSeconds) {
    let t = coffeeSnap.ms - 60_000;
    let features = baseline;
    const timers = [];
    const published = [];
    const events = [];
    const sync = createAlertSync({
      feed: { mode: "replay", source: "test", fetch: async () => ({ status: 200, features }) },
      area: parseArea("ALL"),
      now: () => t,
      publish: (d) => published.push(d),
      emit: (e, p) => events.push({ e, p }),
      alertBoxSeconds,
      setTimer: (fn, ms) => (timers.push({ fn, ms }), timers.length),
      clearTimer: (id) => timers[id - 1] && (timers[id - 1].fn = null),
    });
    return {
      sync, published, events, timers,
      at: (ms) => (t = ms),
      bring: () => (features = feats),
      fireBoxTimer: () => {
        const tm = [...timers].reverse().find((x) => x.fn && x.ms < 45_000);
        if (!tm) return false;
        const fn = tm.fn;
        tm.fn = null;
        fn();
        return true;
      },
    };
  }
  check("default ALERT_BOX_SECONDS is 5", SYNC_DEFAULTS.alertBoxSeconds === 5);
  {
    const s = makeSync(undefined);
    await s.sync.tick();
    s.bring();
    s.at(coffeeSnap.ms);
    const d1 = (await s.sync.tick()).data;
    check("a new warning raises the box", d1.box.queue.some((b) => /Coffee/.test((b.areas ?? []).join(" "))), d1.box.queue);
    s.at(coffeeSnap.ms + 3000);
    check("still in the box at 3 s (poll on the same feed)", (await s.sync.tick()).data.box.queue.length === 1);
    s.at(coffeeSnap.ms + 5000);
    check("out of the box at 5 s", (await s.sync.tick()).data.box.queue.length === 0);
    // alert.known (ee2b5a8) carries the alerts already in effect at sync start to the hub's registry; it is not a box event.
    check("only alert.known / alert.new / alert.update / alert.end events (no box event; nothing reads one)", s.events.every((x) => ["alert.known", "alert.new", "alert.update", "alert.end"].includes(x.e)) && !s.events.some((x) => /box/i.test(x.e)), [...new Set(s.events.map((x) => x.e))]);
  }
  {
    // Between polls (30-60 s apart) the running sync republishes when the box time is up.
    const s = makeSync(5);
    await s.sync.tick();
    s.bring();
    s.at(coffeeSnap.ms);
    s.sync.start();
    await new Promise((r) => setImmediate(r));
    const shown = s.published.at(-1);
    check("running sync: the box is up after the poll", shown.box.queue.length === 1);
    const boxTimer = s.timers.find((x) => x.fn && x.ms === 5000);
    check("running sync: a box timer is set for 5 s (real time at speed 1)", !!boxTimer, s.timers.map((x) => x.ms));
    s.at(coffeeSnap.ms + 5000);
    const n = s.published.length;
    check("box timer fires", s.fireBoxTimer());
    check("... and republishes with the box empty, before the next poll", s.published.length === n + 1 && s.published.at(-1).box.queue.length === 0 && s.published.at(-1).counter.totals.all === shown.counter.totals.all);
    s.sync.stop();
  }
  {
    const s = makeSync(0);
    await s.sync.tick();
    s.bring();
    s.at(coffeeSnap.ms);
    await s.sync.tick();
    s.at(coffeeSnap.ms + 9 * 60_000);
    check("ALERT_BOX_SECONDS=0: the old 10-minute window (still up at 9 min)", (await s.sync.tick()).data.box.queue.length === 1);
    s.at(coffeeSnap.ms + 10 * 60_000);
    check("ALERT_BOX_SECONDS=0: gone at 10 min", (await s.sync.tick()).data.box.queue.length === 0);
  }
  const src = (await import("node:fs")).readFileSync(join(ROOT, "scripts/alert-sync.mjs"), "utf8");
  check("scripts/alert-sync.mjs passes ALERT_BOX_SECONDS to the sync", /alertBoxSeconds:\s*process\.env\.ALERT_BOX_SECONDS/.test(src));
}

// ---------------------------------------------------------------------------
console.log("\n9. Crew (Cheif and Gale)");
{
  const by = Object.fromEntries(M.overlays.map((o) => [o.id, o]));
  const crew = by.crew;
  check("crew is registered: editorial, bottom-right, self-animated, on by default", !!crew && crew.kind === "editorial" && crew.position === "bottom-right" && crew.selfAnimated === true && crew.defaultLive === true, crew && { kind: crew.kind, defaultLive: crew.defaultLive });
  // The meteorologists' graphics layer is on by default too: it draws nothing until a graphic is set (lib/graphics/desk.mjs).
  check("only the crew and the graphics layer are on by default among the new overlays (data overlays stay with the operator)", M.overlays.filter((o) => o.defaultLive).map((o) => o.id).join() === "graphics,crew");
  const keys = (crew.props ?? []).map((p) => p.key);
  check("crew props: cheifExpression and galeExpression, default auto, the 11 faces", keys.slice(0, 2).join() === "cheifExpression,galeExpression" && crew.props.slice(0, 2).every((p) => p.default === "auto" && p.options.length === 12 && C.CREW_EXPRESSIONS.every((e) => p.options.some((o) => o.value === e))));
  check("crew point props: pointTarget, pointWho (cheif|gale), pointHoldMs 0-12000, pointId (flat props the hub validates)", keys.slice(2).join() === "pointTarget,pointWho,pointHoldMs,pointId" && crew.props[3].options.map((o) => o.value).join() === "cheif,gale" && crew.props[4].min === 0 && crew.props[4].max === 12000 && crew.props[2].type === "string");
  check("crew is not a data overlay for the presenter tools (they may set its face)", !isDataOverlay("crew", []));
  check("stacking: radar < crew < lower third", by.radar.priority < crew.priority && crew.priority < by["lower-third"].priority);

  // Art: Figma's crew states 6:21 / 6:22 / 6:26 (Youtube page) and the Crew component set's other faces.
  const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;
  check("art: 11 expressions x Cheif and Gale from the Figma export", ["cheif", "gale"].every((c) => C.CREW_EXPRESSIONS.every((e) => Array.isArray(CREW_ART.eyes[c][e]) && CREW_ART.eyes[c][e].length > 0)));
  check("art: the Figma state frame (256): forest disc r 128 at 128,128, orb r 93.3 (6:21)", CREW_ART.frame === 256 && CREW_ART.disc.fill === "#011B16" && CREW_ART.disc.r === 128 && near(CREW_ART.orb.r, 93.291, 1e-3) && Math.abs(CREW_ART.orb.cx - 128) < 1 && Math.abs(CREW_ART.orb.cy - 128) < 1, { disc: CREW_ART.disc, orb: CREW_ART.orb });
  const stops = (k) => CREW_ART.orbStops[k].map((s) => s.color).join();
  check("art: Cheif orb as measured on Figma's orb 6:19 #B6EDD4 -> #64D9A5 -> #3DCF8D, light from the top left", stops("cheif") === "#B6EDD4,#64D9A5,#3DCF8D" && CREW_ART.gradient.cx < CREW_ART.orb.cx && CREW_ART.gradient.cy < CREW_ART.orb.cy, stops("cheif"));
  check("art: Gale orb is Cheif's with green and blue swapped (the component set's rule) #B6D4ED -> #64A5D9 -> #3D8DCF", stops("gale") === "#B6D4ED,#64A5D9,#3D8DCF", stops("gale"));
  check("art: Angry orb red #F6B3AC -> #E5534B -> #C2403A", stops("angry") === "#F6B3AC,#E5534B,#C2403A", stops("angry"));
  check("art: Worried has no sweat drop (eyes only, black)", CREW_ART.eyes.cheif.worried.every((e) => (e.attrs.stroke ?? e.attrs.fill) === "#0A0A0A"));
  const pillAngle = (e) => { const n = e.attrs.d.match(/-?[\d.]+/g).map(Number); return (Math.atan2(n[3] - n[1], n[2] - n[0]) * 180) / Math.PI; };
  check("art: Neutral is Figma 6:21's two short vertical pills (round caps, tilted 77 deg, #0A0A0A), on Gale too; Excited keeps its white glint", ["cheif", "gale"].every((c) => CREW_ART.eyes[c].neutral.length === 2 && CREW_ART.eyes[c].neutral.every((e) => e.tag === "path" && e.attrs["stroke-linecap"] === "round" && e.attrs.stroke === "#0A0A0A" && Math.abs(pillAngle(e) - 76.9) < 0.1)) && CREW_ART.eyes.cheif.excited.some((e) => e.attrs.fill === "white"));
  check("art: rim (6:22 / 6:26) r 101 coming, r 95 out, blur 2.7, #93C4AC -> #4ADB94; Gale's blue", CREW_ART.rim.coming === 101 && CREW_ART.rim.out === 95 && CREW_ART.rim.blur === 2.7 && CREW_ART.rim.stops.cheif.join() === "#93C4AC,#4ADB94" && CREW_ART.rim.stops.gale.join() === "#93ACC4,#4A94DB");
  check("art: tail pointer (6:30) mint #A7E9CB -> #4BD295 with a 4 px white stroke inside; Gale's blue", CREW_ART.pointer.stops.cheif.join() === "#A7E9CB,#4BD295" && CREW_ART.pointer.stops.gale.join() === "#A7CBE9,#4B95D2" && CREW_ART.pointer.stroke.color === "#FFFFFF" && CREW_ART.pointer.stroke.insideWidth === 4 && /^M[\d. LCZ]+Z$/.test(CREW_ART.pointer.d));

  // Positions (Figma scene drafts 100:1940, 100:1969, 100:2022, 100:2077, 100:2138, 100:2190).
  check("home: 200 px at x 1624, y 784 (96 px from the right and bottom edges)", C.CREW_SIZE === 200 && C.HOME.x === 1624 && C.HOME.y === 784 && 1920 - C.HOME.x - 200 === 96 && 1080 - C.HOME.y - 200 === 96);
  const full = C.crewSlots({ layout: "full", ltPhase: "hidden" });
  const fullLt = C.crewSlots({ layout: "full", ltPhase: "visible" });
  check("full-frame scenes: y 784, raised to y 736 while the lower third is up (entering too)", full.y === 784 && fullLt.y === 736 && C.crewSlots({ ltPhase: "entering" }).y === 736 && !fullLt.aside);
  check("Gale sits 24 px left of Cheif, same size (x 1400)", full.galeX === 1400 && full.cheifX - full.galeX - 200 === 24);
  // Lower third pill: x 152-1824, y 952-1016 (96:3557). Bug: x 96-307, y 964-1004.
  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const LT = { x: 152, y: 952, w: 1672, h: 64 };
  const BUG = { x: 96, y: 964, w: 211, h: 40 };
  for (const who of ["cheif", "gale"]) {
    const x = who === "cheif" ? fullLt.cheifX : fullLt.galeX;
    check(`${who} clears the lower third with the ring at full voice (1.06)`, !overlaps(C.crewBox(x, fullLt.y, 1.06), LT), C.crewBox(x, fullLt.y, 1.06));
    check(`${who} never covers the bug`, !overlaps(C.crewBox(x, full.y, 1.06), BUG));
  }
  // Credits: radar / outlook map credit chips sit bottom-right at 16 px (y >= 1038).
  check("crew clears the map credit chips (bottom 16 px) at full voice", C.crewBox(C.HOME.x, C.HOME.y, 1.06).y + C.crewBox(C.HOME.x, C.HOME.y, 1.06).h < 1080 - 16 - 26);
  // Outlook legend: right 96, top 118, 380 wide; at most ~7 rows -> under y 500.
  check("crew clears the Outlook legend", !overlaps(C.crewBox(C.HOME.x, C.HOME_RAISED_Y, 1.06), { x: 1920 - 96 - 380, y: 118, w: 380, h: 382 }));
  // Panel scenes: Split View panels to y 758, Multi-Cam tiles to y 766, credit chips in their bottom-right corner.
  check("layout: /5 Split View and /4 Multi-Cam are panel scenes; /7 /6 /3 /2 /streamout are full", C.crewLayoutFor("/5") === "panels" && C.crewLayoutFor("/4") === "panels" && ["/7", "/6", "/3", "/2", "/streamout", "/previewout", ""].every((p) => C.crewLayoutFor(p) === "full"));
  const pan = C.crewSlots({ layout: "panels", ltPhase: "hidden" });
  const panLt = C.crewSlots({ layout: "panels", ltPhase: "visible" });
  check("panel scenes: crew at y 784, below the Multi-Cam tiles (766) at full voice", pan.y === 784 && !pan.aside && C.crewBox(pan.cheifX, pan.y, 1.06).y > C.PANELS_BOTTOM && C.crewBox(pan.galeX, pan.y, 1.06).y > C.PANELS_BOTTOM);
  check("panel scenes: the crew steps aside while the lower third is up (no room between tiles and bar)", panLt.aside === true && panLt.y === 784);
  check("the crew is drawn on scenes 1-6 (their overlay outputs) and never on Standby", C.crewScenes().length === 6 && !C.crewScenes().includes("Standby") && DERECHO_SCENES.find((s) => s.name === "Standby").overlayUrl === null);
  check("no scene config hides the crew (on by default on every per-scene output)", DERECHO_SCENES.every((s) => !s.hide.includes("crew") && sceneConfig(s)?.overlays?.crew?.enabled !== false));

  // Speaking state (hub voice:get-status).
  const v0 = C.crewVoice({ current: { id: "l1", speaker: "cheif", alertId: "A1" }, queue: [{ speaker: "gale" }], onAir: "cheif" });
  check("voice mapping: speaking, on air, queue and the line's alert", v0.speaking === "cheif" && v0.onAir === "cheif" && v0.queued.join() === "gale" && v0.alertId === "A1", v0);
  check("voice mapping: nothing / muted / junk -> nobody", C.crewVoice(null).speaking === null && C.crewVoice({ onAir: null }).onAir === null && C.crewVoice({ current: { speaker: "x" }, onAir: "bob" }).speaking === null);
  check("Gale wanted: on air, speaking or queued; not when only Cheif is", C.galeWanted({ onAir: "gale" }) && C.galeWanted({ speaking: "gale" }) && C.galeWanted({ queued: ["gale"] }) && !C.galeWanted({ onAir: "cheif", speaking: "cheif", queued: ["cheif"] }));

  // Gale enter / leave.
  let g = C.galePresence(null, false, 0);
  check("Gale starts offstage", g.in === false);
  g = C.galePresence(g, true, 1000);
  check("Gale enters when on air or speaking", g.in === true);
  g = C.galePresence(g, false, 2000);
  check("Gale stays between lines (inside 3 s)", g.in === true);
  g = C.galePresence(g, true, 2500);
  g = C.galePresence(g, false, 3000);
  check("a new line resets the linger", C.galePresence(g, false, 5400).in === true);
  check("Gale leaves 3 s after the last line", C.galePresence(g, false, 5600).in === false);

  // Expression fallback.
  check("expression: auto -> Neutral", C.resolveExpression("auto") === "neutral" && C.resolveExpression(undefined) === "neutral" && C.resolveExpression("smirk") === "neutral");
  check("expression: a set face wins when no warning is read", C.resolveExpression("happy") === "happy" && C.resolveExpression("angry", "watch") === "angry");
  check("expression: auto while a Tornado / Severe Thunderstorm warning is read -> Determined", C.resolveExpression("auto", C.readKind("Tornado Warning")) === "determined" && C.resolveExpression("auto", C.readKind("Severe Thunderstorm Warning")) === "determined" && C.resolveExpression("auto", C.readKind("Tornado Emergency")) === "determined");
  check("expression: auto while a tornado / severe watch is read -> Worried", C.resolveExpression("auto", C.readKind("Tornado Watch")) === "worried" && C.resolveExpression("auto", C.readKind("Severe Thunderstorm Watch")) === "worried");
  check("expression: other alerts leave auto Neutral", C.resolveExpression("auto", C.readKind("Flood Warning")) === "neutral" && C.readKind(null) === null);
  check("expression: no joking during a warning (playful faces give way to Determined; serious ones stay)", ["happy", "excited", "wink", "laughing", "sleepy", "angry"].every((e) => C.resolveExpression(e, "warning") === "determined") && ["worried", "surprised", "thinking", "neutral"].every((e) => C.resolveExpression(e, "warning") === e));
  const data = { warnings: { items: [{ id: "urn:1", key: "K1", event: "Tornado Warning" }] }, ticker: { items: [{ id: "urn:2", key: "K2", event: "Tornado Watch", emergencyLabel: null }] }, box: { queue: [] } };
  check("the line's alert is found in the sync data by id or key", C.alertEvent(data, "urn:1") === "Tornado Warning" && C.alertEvent(data, "K2") === "Tornado Watch" && C.alertEvent(data, "nope") === null && C.alertEvent(null, "urn:1") === null);

  // Ring and motion.
  check("ring: 1.00 silent, 1.06 at full voice, clamped", C.ringScale(0) === 1 && C.ringScale(1) === 1.06 && C.ringScale(5) === 1.06 && C.ringScale(-1) === 1 && C.ringScale(0.5) === 1.03);
  check("approximate level stays in 0-1 (ring never past 1.06)", Array.from({ length: 200 }, (_, i) => C.approxLevel(i * 37)).every((l) => l >= 0 && l <= 1));
  check("blink every 3-6 s, 100 ms", C.nextBlinkDelay(() => 0) === 3000 && C.nextBlinkDelay(() => 1) === 6000 && C.MOTION.blinkMs === 100);
  check("breathing 2 px over 4 s, ease standard", C.MOTION.breathPx === 2 && C.MOTION.breathMs === 4000 && C.EASE_STANDARD === "cubic-bezier(0.4, 0, 0.2, 1)");

  // Server render.
  const base = { layout: "full", ...full, cheif: { expression: "neutral", ring: 1, blink: false }, gale: { in: false, expression: "neutral", ring: 1, blink: false }, breathe: false };
  const html = render(h(M.CrewView, base));
  check("render: Cheif at home, Gale out", /data-overlay="crew"/.test(html) && /data-y="784"/.test(html) && /data-gale="out"/.test(html) && /left:1624px;top:784px/.test(html) && /left:1400px/.test(html), html.slice(0, 400));
  check("render: both are the same 200 px", (html.match(/width="200" height="200"/g) ?? []).length === 2);
  const speaking = render(h(M.CrewView, { ...base, cheif: { expression: "determined", ring: C.ringScale(1), blink: false }, gale: { ...base.gale, in: true } }));
  check("render: speaking keeps disc fixed and raises soft voice glow, Gale in", /data-ring="1.060"/.test(speaking) && /data-disc-scale="1.000"/.test(speaking) && /data-part="voice-glow"/.test(speaking) && !/data-part="ring"[^>]*scale/.test(speaking) && !/data-part="orb"[^>]*transform/.test(speaking) && /data-gale="in"/.test(speaking) && /data-expression="determined"/.test(speaking));
  const angry = render(h(M.CrewCharacter, { character: "gale", expression: "angry" }));
  check("render: Angry uses the red orb on Gale too", /#E5534B/i.test(angry) && !/#64A5D9/i.test(angry));
  const blink = render(h(M.CrewCharacter, { character: "cheif", expression: "neutral", blink: true }));
  const noBlink = render(h(M.CrewCharacter, { character: "cheif", expression: "sleepy", blink: true }));
  check("render: blink squashes open eyes; closed eyes (Sleepy) do not blink", /data-blink="true"/.test(blink) && /scale\(1 0.1\)/.test(blink) && /data-blink="false"/.test(noBlink));
  check("render: an unknown face falls back to Neutral", /data-expression="neutral"/.test(render(h(M.CrewCharacter, { character: "cheif", expression: "bogus" }))));
  const aside = render(h(M.CrewView, { ...base, layout: "panels", ...panLt }));
  check("render: stepped aside is fully transparent", /data-aside="true"/.test(aside) && /opacity:0/.test(aside));
  check("render: no mouth, no text in the art", !/<text/.test(html));
}

// ---------------------------------------------------------------------------
console.log("\n10. Crew pointing");
{
  // Real warnings: the Dec 14 replay moment with the most polygon warnings.
  const polyCount = (snap) => P.pointWarnings(dataAt(snap, { box: false }), Date.now(), Date.now()).length;
  const snap2 = set.snapshots.reduce((best, s) => (polyCount(s) > polyCount(best) ? s : best), set.snapshots[0]);
  const d2 = dataAt(snap2, { box: false });
  const warnings = P.pointWarnings(d2, Date.now(), Date.now());
  check("replay: a moment with 2+ polygon warnings", warnings.length >= 2, warnings.length);
  const SE = [-90.0, 28.0, -78.0, 37.0]; // the southeast preset (lib/radar/presets.ts)
  const home = { x: C.HOME.x, y: C.HOME.y };
  const galeHome = { x: C.GALE_X, y: C.HOME.y };
  const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;

  // Targets.
  check("target: alert:<id>, place:<name>, lat,lon, none, junk", P.parseTarget("alert:KMOB.TO.W.0042").kind === "alert" && P.parseTarget("place:Boone, NC").name === "Boone, NC" && P.parseTarget(" 35.2, -97.4 ").lat === 35.2 && P.parseTarget("").kind === "none" && P.parseTarget("Boone").kind === "invalid" && P.parseTarget("95,10").kind === "invalid");

  // The map fit matches MapLibre fitBounds (padding 0): one axis exact, the other shows more, same centre.
  const vb = P.mercatorFit(SE, 1920, 1080);
  const exactX = near(vb[0], SE[0], 1e-6) && near(vb[2], SE[2], 1e-6);
  const exactY = near(vb[1], SE[1], 1e-6) && near(vb[3], SE[3], 1e-6);
  check("mercatorFit: one axis fits exactly, the other contains the preset", (exactX || exactY) && vb[0] <= SE[0] + 1e-9 && vb[1] <= SE[1] + 1e-9 && vb[2] >= SE[2] - 1e-9 && vb[3] >= SE[3] - 1e-9, vb);
  check("mercatorFit: a tall box on 1920x1080 is height-limited (shows more longitude, same centre)", (() => { const c = P.mercatorFit([-100, 30, -98, 40], 1920, 1080); return near(c[1], 30, 1e-6) && near(c[3], 40, 1e-6) && c[0] < -100 && c[2] > -98 && near((c[0] + c[2]) / 2, -99, 1e-9); })());
  const rw = P.sceneMapView({ scene: "Radar Wide", radarBounds: SE, warnings });
  check("Radar Wide: the full-frame map (computed fit when no radar has published)", rw.ok && rw.view.rect.w === 1920 && rw.view.source === "radar-fit");
  const published = { viewBox: vb, width: 1920, height: 1080, projection: "mercator", places: [{ name: "Boone", lon: -81.6746, lat: 36.2168, rank: 12 }, { name: "Asheville", lon: -82.5515, lat: 35.5951, rank: 7 }] };
  const pub = P.sceneMapView({ scene: "Radar Wide", published, warnings });
  check("Radar Wide: the radar overlay's own published view wins (same bounds the radar draws)", pub.ok && pub.view.source === "radar-overlay" && pub.view.viewBox === vb && pub.view.places.length === 2);

  // Alert centroid.
  const w0 = warnings[0];
  const c0 = P.ringsCentroid(w0.rings);
  check(`alert centroid of ${w0.event} (${w0.areas.join("; ")}) is inside its polygon`, !!c0 && pointInPolygon(c0[0], c0[1], w0.rings[0]), c0);
  check("centroid of a square is its centre", (() => { const c = P.ringsCentroid([[[-90, 30], [-89, 30], [-89, 31], [-90, 31], [-90, 30]]]); return near(c[0], -89.5) && near(c[1], 30.5); })());
  const r0 = P.resolveTarget(`alert:${w0.key}`, pub.view, warnings);
  const px = P.projectToFrame(c0[0], c0[1], pub.view);
  check("alert:<key> resolves to the centroid's screen point", r0.ok && near(r0.x, px.x) && near(r0.y, px.y), r0);
  check("alert:<NWS id> works too", P.resolveTarget(`alert:${w0.id}`, pub.view, warnings).ok);
  check("unknown alert: refused", !P.resolveTarget("alert:nope", pub.view, warnings).ok);
  // Projection: the warning polygon's corners land where MapLibre puts them (west edge x 0, Mercator rows).
  check("projection: the view's west/north corner is (0,0), east/south (1920,1080)", (() => { const a = P.projectToFrame(vb[0], vb[3], pub.view); const b = P.projectToFrame(vb[2], vb[1], pub.view); return near(a.x, 0, 1e-6) && near(a.y, 0, 1e-6) && near(b.x, 1920, 1e-6) && near(b.y, 1080, 1e-6); })());

  // Places.
  const boone = P.resolveTarget("place:Boone, NC", pub.view, warnings);
  check("place: matched in the radar's own place list (name, state suffix and case ignored)", boone.ok && boone.label === "Boone" && P.resolveTarget("place:boone", pub.view, warnings).ok, boone);
  check("place not on the map: refused", !P.resolveTarget("place:Tulsa", pub.view, warnings).ok);
  check("place with no place list (no radar labels on this output): refused with a clear message", (() => { const r = P.resolveTarget("place:Boone", rw.view, warnings); return !r.ok && /labels/.test(r.error); })());

  // Off screen and scenes without a map.
  const off = P.resolveTarget("44.98,-93.27", pub.view, warnings); // Minneapolis on the southeast view
  check("lat,lon off the view: refused, never guessed", !off.ok && /off the map/.test(off.error), off);
  check("a target within 24 px of the map edge counts as off view", !P.resolveTarget(`${(vb[1] + 0.01).toFixed(4)},${((vb[0] + vb[2]) / 2).toFixed(4)}`, pub.view, warnings).ok);
  for (const sc of ["Outlook", "Quiet Weather", "Multi-Cam", "Standby"]) check(`${sc}: no map, refused`, !P.sceneMapView({ scene: sc, published, warnings }).ok);
  check("Radar Wide with no radar drawn yet: refused", !P.sceneMapView({ scene: "Radar Wide", warnings }).ok);
  const sv = P.sceneMapView({ scene: "Split View", warnings });
  check("Split View (2+ warnings): panel A's map at x 96 y 118, 856x640, fitted to the first warning's zoom", sv.ok && sv.view.rect.x === 96 && sv.view.rect.y === 118 && sv.view.rect.w === 856 && sv.view.rect.h === 640 && JSON.stringify(sv.view.viewBox) === JSON.stringify(P.mercatorFit(warnings[0].bounds, 856, 640)));
  check("Split View: panel A's warning is on screen, the second warning's centroid is not (it is in panel B)", P.resolveTarget(`alert:${warnings[0].key}`, sv.view, warnings).ok);
  check("Split View with one warning: refused (panel width depends on the camera)", !P.sceneMapView({ scene: "Split View", warnings: warnings.slice(0, 1) }).ok);
  check("Split View: place names refused (the panel's labels are on another page)", !P.resolveTarget("place:Boone", sv.view, warnings).ok);
  const wf = P.sceneMapView({ scene: "Warning Focus", radarBounds: P.fullRadarBounds({ scene: "Warning Focus", warnings, presetBounds: SE }), warnings });
  const wfr = P.resolveTarget(`alert:${warnings[0].key}`, wf.view, warnings);
  check("Warning Focus: the zoom on the most severe warning, its centroid near the middle", wf.ok && wfr.ok && Math.abs(wfr.x - 960) < 300 && Math.abs(wfr.y - 540) < 250, wfr);

  // The spot beside the target.
  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const boxAt = (s) => ({ x: s.x, y: s.y, w: C.CREW_SIZE, h: C.CREW_SIZE });
  let spotsOk = true;
  const bad = [];
  for (const [label, view] of [["Radar Wide", pub.view], ["Warning Focus", wf.view], ["Split View", sv.view]]) {
    for (const w of warnings) {
      for (const lt of [false, true]) {
        const plan = P.planPoint({ id: "t", who: "cheif", target: `alert:${w.key}`, view, warnings, home, avoid: [{ ...galeHome, w: 200, h: 200 }, ...(lt ? [P.AVOID_LOWER_THIRD] : [])] });
        if (!plan.ok) continue;
        const b = boxAt(plan.req.spot);
        const tgt = plan.req.target;
        const zones = [...P.AVOID_ALWAYS, ...(view.avoid ?? []), { ...galeHome, w: 200, h: 200 }, ...(lt ? [P.AVOID_LOWER_THIRD] : [])];
        const coversTarget = tgt.x >= b.x - 8 && tgt.x <= b.x + b.w + 8 && tgt.y >= b.y - 8 && tgt.y <= b.y + b.h + 8;
        const insideSafe = b.x >= P.SAFE.x && b.y >= P.SAFE.y && b.x + b.w <= P.SAFE.x + P.SAFE.w && b.y + b.h <= P.SAFE.y + P.SAFE.h;
        const tip = P.pointerTip(b.x, b.y, plan.req.angle);
        const gap = Math.hypot(tgt.x - tip.x, tgt.y - tip.y);
        const tipOk = near(gap, plan.req.dist - P.POINTER.tipR * P.FRAME_PX, 1e-6) && gap > 40;
        if (coversTarget || !insideSafe || zones.some((z) => overlaps(b, z)) || !tipOk) {
          spotsOk = false;
          bad.push({ label, key: w.key, lt, b, tgt });
        }
      }
    }
  }
  check("spot: inside the safe frame, never on the target, the alert box, counter, bug, lower third, panel labels/credits or the other character; the pointer aims at it and stops short of it", spotsOk, bad.slice(0, 3));
  const blocked = P.pointSpot({ x: 960, y: 540 }, home, { avoid: [{ x: 0, y: 0, w: 1920, h: 1080 }] });
  check("spot: no room -> refused", !blocked.ok);

  // Choreography on a fake clock (Figma page 30 States: ring in 0.4 s, ring to pointer 0.3 s, travel 0.6-1.2 s, hold >= 2 s, back in reverse).
  const plan = P.planPoint({ id: "p1", who: "cheif", target: `alert:${w0.key}`, view: pub.view, warnings, home, avoid: [] });
  check("plan ok", plan.ok, plan);
  const T0 = 10_000;
  const p = P.startPoint(plan.req, T0);
  const MO = P.POINT_MOTION;
  const f = (t, q = p) => P.pointFrame(q, t);
  const leave = P.leaveAt(p);
  const arrive = P.arriveAt(p);
  check("timings from Figma: ring in 400 ms, pointer out 300 ms, pointer in 300 ms, ring out 400 ms, hold at least 2 s", MO.ringInMs === 400 && MO.pointerOutMs === 300 && MO.pointerInMs === 300 && MO.ringOutMs === 400 && MO.minHoldMs === 2000);
  check("travel 600-1200 ms, ease standard (0.4, 0, 0.2, 1)", p.travelMs >= 600 && p.travelMs <= 1200 && C.EASE_STANDARD === "cubic-bezier(0.4, 0, 0.2, 1)" && near(P.EASE(0), 0) && near(P.EASE(1), 1));
  check("t0: at home, disc full, no rim, pointer in, phase ring", f(T0).phase === "ring" && f(T0).disc === 1 && f(T0).rim === 0 && f(T0).pointer === 0 && f(T0).x === home.x && f(T0).y === home.y);
  check("ring in (Figma 6:22, pointer coming): at home the rim comes up and the disc fades out over 400 ms, ease out, before the move", f(T0 + 200).rim > 0.5 && f(T0 + 200).disc < 0.5 && f(T0 + 200).x === home.x && f(leave).disc === 0 && f(leave).rim === 1 && leave === T0 + 400 && P.EASE_OUT(0.5) > 0.5);
  check("pointer out (Figma 6:26) over the first 300 ms of the glide", f(leave + 150).phase === "travel" && f(leave + 150).pointer > 0 && f(leave + 150).pointer < 1 && f(leave + MO.pointerOutMs).pointer === 1 && f(leave - 1).pointer === 0);
  const path = Array.from({ length: 61 }, (_, i) => f(leave + (p.travelMs * i) / 60));
  const dists = path.map((q) => Math.hypot(q.x - p.spot.x, q.y - p.spot.y));
  check("glide: closer every frame, no overshoot (no bounce), arrives exactly beside the target", dists.every((dd, i) => i === 0 || dd <= dists[i - 1] + 1e-9) && f(arrive).x === p.spot.x && f(arrive).y === p.spot.y);
  check("the disc stays gone while travelling (Hussain, 2:40 PM), the rim stays up", path.every((q) => q.disc === 0 && q.rim === 1));
  const aimErr = path.map((q) => { const cx = q.x + 100; const cy = q.y + 100; return Math.abs(Math.atan2(p.target.y - cy, p.target.x - cx) - q.angle); });
  check("the pointer turns around the disc to aim at the target the whole way", aimErr.every((e) => e < 1e-9) && near(f(arrive).angle, p.angle, 1e-9));
  const hs = P.holdStartAt(p);
  check("hold starts on arrival, pointer fully out", hs === arrive && f(hs).phase === "hold" && f(hs).pointer === 1);
  check("hold: while that presenter speaks", !P.holdOver(p, hs + 5000, "cheif") && !P.holdOver(p, hs + 500, null));
  check("hold: ends when their line ends, after at least 2 s (Figma: hold on target at least 2 s)", !P.holdOver(p, hs + 1900, null) && P.holdOver(p, hs + 2000, null) && P.holdOver(p, hs + 2100, "gale"));
  check("hold: never past 12 s", P.holdOver(p, hs + 12_000, "cheif"));
  const ph = { ...p, holdMs: 3000 };
  check("hold: holdMs when given (3 s), at least 2 s, capped at 12 s", !P.holdOver(ph, hs + 2900, null) && P.holdOver(ph, hs + 3000, "cheif") && !P.holdOver({ ...p, holdMs: 1000 }, hs + 1500, null) && !P.holdOver({ ...p, holdMs: 60_000 }, hs + 11_000, null));
  const R = hs + 2000;
  const pr = P.beginReturn(p, R);
  check("back (reverse): the pointer goes in over 300 ms, the glide home starts 200 ms into it", f(R + 100, pr).phase === "fold" && f(R + 100, pr).pointer < 1 && f(R + 100, pr).x === p.spot.x && f(R + MO.pointerInMs, pr).pointer === 0 && pr.ret.delayMs === 200 && f(R + 250, pr).x !== p.spot.x);
  const back = R + pr.ret.delayMs + pr.ret.travelMs;
  check("back: glides home in 600-1200 ms, then the rim goes down and the disc comes back over 400 ms (idle)", pr.ret.travelMs >= 600 && pr.ret.travelMs <= 1200 && f(back, pr).x === home.x && f(back, pr).y === home.y && f(back - 1, pr).disc === 0 && f(back + 200, pr).phase === "ring-out" && f(back + MO.ringOutMs, pr).disc === 1 && f(back + MO.ringOutMs, pr).rim === 0 && f(back + MO.ringOutMs, pr).done && f(back + MO.ringOutMs, pr).phase === "home");
  const retPath = Array.from({ length: 41 }, (_, i) => f(R + pr.ret.delayMs + (pr.ret.travelMs * i) / 40, pr));
  const rd = retPath.map((q) => Math.hypot(q.x - home.x, q.y - home.y));
  check("back: no overshoot", rd.every((dd, i) => i === 0 || dd <= rd[i - 1] + 1e-9));
  // No flashing: disc, rim and pointer each go one way, then back once.
  const all = Array.from({ length: 400 }, (_, i) => f(T0 + i * 20, pr));
  const flipsOf = (k) => {
    let n = 0;
    let last = 0;
    for (let i = 1; i < all.length; i++) {
      const sgn = Math.sign(all[i][k] - all[i - 1][k]);
      if (sgn && last && sgn !== last) n++;
      if (sgn) last = sgn;
    }
    return n;
  };
  check("no flashing: the disc, the rim and the pointer each change direction once", flipsOf("disc") <= 1 && flipsOf("rim") <= 1 && flipsOf("pointer") <= 1, [flipsOf("disc"), flipsOf("rim"), flipsOf("pointer")]);

  // Pre-emption by a new warning.
  check("newWarningKeys: only keys not seen before", P.newWarningKeys(["A", "B"], [{ key: "A" }, { key: "C" }]).join() === "C" && P.newWarningKeys(["A"], [{ key: "A" }]).length === 0);
  let st = P.pointerReduce(null, { type: "point", req: plan.req, t: T0 });
  st = P.pointerReduce(st, { type: "tick", t: hs + 500, speaking: "cheif" });
  check("pointer: holding while Cheif speaks", st.active && P.pointFrame(st.active, hs + 500).phase === "hold");
  const PE = hs + 600;
  st = P.pointerReduce(st, { type: "preempt", t: PE });
  const pf = (t) => P.pointFrame(st.active, t);
  check("a new warning pre-empts: pointer in over 200 ms and the glide home starts at once", st.active.ret.preempt && st.active.ret.delayMs === 0 && Math.hypot(pf(PE + 100).x - p.spot.x, pf(PE + 100).y - p.spot.y) > 1 && pf(PE + MO.preemptFoldMs).pointer === 0);
  const peEnd = PE + st.active.ret.travelMs + MO.ringOutMs;
  st = P.pointerReduce(st, { type: "tick", t: peEnd, speaking: "cheif" });
  check("pre-empted: home with the disc back, pointer free", st.active === null);
  // Pre-empt mid-travel too.
  let st2 = P.pointerReduce(null, { type: "point", req: plan.req, t: T0 });
  const midT = P.leaveAt(st2.active) + 300;
  st2 = P.pointerReduce(st2, { type: "preempt", t: midT });
  const mid = P.pointFrame({ ...st2.active, ret: null }, midT);
  check("pre-empted mid-travel: turns back from where it is", near(P.pointFrame(st2.active, midT).x, mid.x) && P.pointFrame(st2.active, midT + st2.active.ret.travelMs + MO.ringOutMs).done);
  // Pre-empted while the rim is coming up at home: the rim goes back down, the disc comes back.
  let st5 = P.pointerReduce(null, { type: "point", req: plan.req, t: T0 });
  st5 = P.pointerReduce(st5, { type: "preempt", t: T0 + 200 });
  const r5 = P.pointFrame(st5.active, T0 + 200 + MO.ringOutMs);
  check("pre-empted during ring in: never leaves home, disc back, rim down", r5.done && r5.disc === 1 && r5.rim === 0 && r5.x === home.x);
  // Pre-empt drops a waiting point.
  let st3 = P.pointerReduce(null, { type: "point", req: plan.req, t: T0 });
  st3 = P.pointerReduce(st3, { type: "point", req: { ...plan.req, id: "p2", who: "gale", home: galeHome }, t: T0 + 50 });
  st3 = P.pointerReduce(st3, { type: "preempt", t: T0 + 60 });
  check("pre-empt drops the point that was waiting", st3.pending === null);

  // One pointer at a time.
  const galePlan = P.planPoint({ id: "g1", who: "gale", target: "place:Asheville", view: pub.view, warnings, home: galeHome, avoid: [{ ...home, w: 200, h: 200 }] });
  check("Gale can point at a town", galePlan.ok, galePlan);
  check("a town is approached from above or below (its label runs sideways), a warning from the side", galePlan.ok && Math.abs(Math.sin(galePlan.req.angle)) > 0.7 && Math.abs(Math.cos(plan.req.angle)) > 0.7, galePlan.ok && [galePlan.req.angle, plan.req.angle]);
  let s4 = P.pointerReduce(null, { type: "point", req: plan.req, t: T0 });
  s4 = P.pointerReduce(s4, { type: "tick", t: T0 + 300, speaking: "cheif" });
  s4 = P.pointerReduce(s4, { type: "point", req: galePlan.req, t: T0 + 300 });
  check("second point while Cheif is out: Cheif heads home, Gale waits", s4.active.who === "cheif" && !!s4.active.ret && s4.pending?.who === "gale");
  let both = false;
  let galeStarted = null;
  for (let t = T0 + 300; t < T0 + 8000; t += 16) {
    s4 = P.pointerReduce(s4, { type: "tick", t, speaking: "gale" });
    if (s4.active?.who === "gale" && galeStarted === null) galeStarted = t;
    const awayCheif = s4.active?.who === "cheif" && !P.pointFrame(s4.active, t).done;
    if (awayCheif && s4.active?.who === "gale") both = true;
  }
  check("only one character is away at a time; Gale leaves after Cheif is home", !both && galeStarted !== null && s4.active?.who === "gale");

  // The tail pointer (Figma 6:30 on 6:26).
  check("pointer geometry matches the art (aim 75 deg bottom right, tip r 156.7, base outside the orb)", near(P.POINTER.aimDeg, CREW_ART.pointer.aimDeg, 1e-6) && near(P.POINTER.tipR, CREW_ART.pointer.tipR, 1e-6) && near(P.POINTER.baseR, CREW_ART.pointer.baseR, 1e-6) && P.POINTER.baseR > CREW_ART.orb.r && P.POINTER.tipR > CREW_ART.disc.r && P.POINTER.frame === CREW_ART.frame);
  check("pointer rotation: 0 at Figma's own aim, turns about the centre to any angle", near(P.pointerRotation((75.011 * Math.PI) / 180), 0, 1e-3) && near(P.pointerRotation(Math.PI), 104.989, 1e-3) && near(P.pointerRotation(-Math.PI / 2), -165.011, 1e-3));
  check("pointer in: slid under the orb (tip inside r 93.3); out: Figma's place", near(P.POINTER.tipR - P.pointerInset(0), 90, 1e-3) && P.pointerInset(1) === 0 && P.POINTER.tipR - P.pointerInset(0) < CREW_ART.orb.r);

  // Render.
  const base = { layout: "full", ...C.crewSlots({ layout: "full", ltPhase: "hidden" }), cheif: { expression: "determined", ring: 1.06, blink: false }, gale: { in: true, expression: "neutral", ring: 1, blink: false }, breathe: false };
  const hold = P.pointFrame(p, hs + 100);
  const pointingHtml = render(h(M.CrewView, { ...base, pointing: { who: "cheif", x: hold.x, y: hold.y, disc: hold.disc, rim: hold.rim, pointer: hold.pointer, angle: hold.angle, phase: hold.phase } }));
  const rot = P.pointerRotation(hold.angle);
  check("render: Cheif away beside the target, disc gone, rim up at its Figma radius (r 95, never scaled by the voice), the voice glow carrying the level (r 101 at full voice), the mint tail pointer out and turned to the target", /data-pointing="cheif:hold"/.test(pointingHtml) && new RegExp(`left:${p.spot.x}px;top:${p.spot.y}px`).test(pointingHtml) && /data-part="ring"[^>]*opacity="0.000"/.test(pointingHtml) && /data-part="rim"[^>]*r="95"/.test(pointingHtml) && /data-part="voice-glow" data-glow-r="101"[^>]*opacity="1.000"/.test(pointingHtml) && /data-part="pointer" data-pointer="1.000"/.test(pointingHtml) && new RegExp(`rotate\\(${rot} 128 128\\)"`).test(pointingHtml) && /stop-color="#A7E9CB"/.test(pointingHtml) && /stroke="#FFFFFF" stroke-width="8"/.test(pointingHtml), pointingHtml.slice(0, 600));
  check("render: no long arrow, no forest halo or drop shadow (not in Figma)", !/ring-arrow|drop-shadow/.test(pointingHtml));
  check("render: Gale stays home with her disc while Cheif points", /data-slot="gale" data-away="false"[^>]*left:1400px/.test(pointingHtml));
  const gHtml = render(h(M.CrewView, { ...base, pointing: { who: "gale", x: 900, y: 400, disc: 0.5, rim: 0.5, pointer: 0.5, angle: 0, phase: "travel" } }));
  check("render: Gale's pointer and rim are blue, half-faded disc mid-way, pointer half out (slid in toward the centre)", /stop-color="#A7CBE9"/.test(gHtml) && /stop-color="#93ACC4"/.test(gHtml) && /data-slot="gale" data-away="true"/.test(gHtml) && /opacity="0.500"/.test(gHtml) && /data-pointer="0.500"[^>]*translate\(/.test(gHtml));
  check("render: at home no rim and no pointer are drawn", !/data-part="(rim|pointer)"/.test(render(h(M.CrewView, base))));

  // The presenters' crew_point tool.
  const stateC = { live: [{ id: "bug" }, { id: "crew" }, { id: "radar" }], tabs: { blue: { name: "Blue", overlays: ["crew"], explicitOff: [] } }, liveOverlayProps: { radar: { view: "southeast" }, crew: { cheifExpression: "worried" } } };
  const mk = ({ onAir = "cheif", scene = "Radar Wide" } = {}) => {
    const sent = [];
    const command = async (c, args) => {
      sent.push([c, args]);
      if (c === "voice.status") return { ok: true, status: 200, body: { onAir } };
      if (c === "obs.program") return { ok: true, status: 200, body: { scene, connected: true } };
      if (c === "alerts.get") return { ok: true, status: 200, body: { data: d2 } };
      if (c === "state.get") return { ok: true, status: 200, body: stateC };
      if (c === "tab.stage") return { ok: true, status: 200, body: { tab: args.tab } };
      if (c === "tab.go") return { ok: true, status: 200, body: { tab: args.tab, deferred: true } };
      return { ok: false, status: 400, body: { error: "?" } };
    };
    return { sent, ctx: { speaker: "cheif", command, extra: [], viewBounds: (id) => (id === "southeast" ? SE : null), now: () => Date.now(), newId: () => "pid-1" } };
  };
  const a1 = mk();
  const ok1 = await crewPoint(a1.ctx, { target: `alert:${w0.key}`, tab: "blue" });
  const stagedArgs = a1.sent.find(([c]) => c === "tab.stage")?.[1];
  const goArgs = a1.sent.find(([c]) => c === "tab.go")?.[1];
  check("crew_point: stages the point props on the crew (keeping its face) and takes the tab after the line starts", ok1.ok && ok1.pointed && stagedArgs?.overlayId === "crew" && stagedArgs.props.pointTarget === `alert:${w0.key}` && stagedArgs.props.pointWho === "cheif" && stagedArgs.props.pointId === "pid-1" && stagedArgs.props.pointHoldMs === 0 && stagedArgs.props.cheifExpression === "worried" && goArgs?.afterLine === "cheif", ok1);
  check("crew_point: says where on screen and that a new warning sends them home", !!ok1.at && /new warning/.test(ok1.note));
  const offAir = await crewPoint(mk({ onAir: "gale" }).ctx, { target: `alert:${w0.key}`, tab: "blue" });
  check("crew_point: off air -> refused, nothing staged", !offAir.ok && offAir.refused && /not on air/.test(offAir.error));
  const b2 = mk({ scene: "Multi-Cam" });
  const noMap = await crewPoint(b2.ctx, { target: `alert:${w0.key}`, tab: "blue" });
  check("crew_point: a scene without a map -> refused, nothing staged", !noMap.ok && /no radar map/.test(noMap.error) && !b2.sent.some(([c]) => c === "tab.stage"));
  const b3 = mk();
  const offView = await crewPoint(b3.ctx, { target: "44.98,-93.27", tab: "blue" });
  check("crew_point: off the map on screen -> refused, nothing staged", !offView.ok && /off the map/.test(offView.error) && !b3.sent.some(([c]) => c === "tab.stage"), offView);
  const plc = await crewPoint(mk().ctx, { target: "place:Boone", tab: "blue" });
  check("crew_point: a place on Radar Wide is staged, marked unverified (the overlay matches it against the map's labels)", plc.ok && plc.verified === false && /stays home/.test(plc.note));
  const plcS = await crewPoint(mk({ scene: "Split View" }).ctx, { target: "place:Boone", tab: "blue" });
  check("crew_point: a place on Split View -> refused", !plcS.ok && /Split View/.test(plcS.error));
  const wf1 = await crewPoint(mk({ scene: "Warning Focus" }).ctx, { target: `alert:${warnings[0].key}`, who: "gale", holdMs: 4000, tab: "blue" });
  check("crew_point: Warning Focus, Gale, holdMs 4000", wf1.ok && wf1.who === "gale");
  const junk = await crewPoint(mk().ctx, { target: "over there", tab: "blue" });
  check("crew_point: a target that is not alert:/place:/lat,lon -> refused", !junk.ok && junk.status === 400);
  check("crew_point parser accepts Split View panel targets", P.parseTarget("panel:a").kind === "panel" && P.parseTarget("panel:b").panel === "b");

  // md: / watch: / panel targets on the maps the scene pages report (hub view.get)
  check("target: md:<n> and watch:<n> parse; md: without a number is refused", P.parseTarget("md:2544").kind === "md" && P.parseTarget("md:2544").number === 2544 && P.parseTarget("watch: 727").kind === "watch" && P.parseTarget("md:soon").kind === "invalid");
  const mdRing = [[-87.9, 33.4], [-86.2, 35.4], [-84.7, 34.9], [-85.5, 33.0], [-87.9, 33.4]];
  const spcData = { mds: [{ number: 2544, label: "MD 2544", polygon: mdRing, bounds: [-87.9, 33.0, -84.7, 35.4] }], watches: [{ number: 727, event: "Tornado Watch", label: "Tornado Watch 727", bounds: [-82.9, 27.3, -80.5, 29.3] }] };
  const outlookVb = P.mercatorFit([-91, 30, -80, 37], 1920, 1080);
  const viewOutlook = { spcData, rendered: { outlook: { viewBox: outlookVb, layer: "mds", focus: "md:2544" } } };
  const ov = P.sceneMapViews({ scene: "Outlook", warnings, view: viewOutlook });
  const mdHit = ov.ok && P.resolveTarget("md:2544", ov.views[0], warnings, spcData);
  check("Outlook: the map the page reported; md:2544 resolves to its polygon's centroid on screen", ov.ok && ov.views[0].source === "outlook" && mdHit.ok && mdHit.label === "MD 2544" && mdHit.x > 0 && mdHit.x < 1920, mdHit);
  check("Outlook with no report from the page: refused, never guessed", !P.sceneMapViews({ scene: "Outlook", warnings, view: null }).ok);
  check("an MD that is not in effect: refused", !P.resolveTarget("md:2549", ov.views[0], warnings, spcData).ok);
  check("watch:727 resolves to the middle of its counties (when on the map)", (() => { const v = { ...ov.views[0], viewBox: P.mercatorFit([-84, 26, -79, 31], 1920, 1080) }; const r = P.resolveTarget("watch:727", v, warnings, spcData); return r.ok && r.label === "Tornado Watch 727"; })());
  const splitRendered = { spcData, rendered: { split: { layout: "two-panel", panels: [
    { slot: "a", rect: { x: 96, y: 118, w: 856, h: 640 }, type: "warning", bounds: warnings[0].bounds, alertId: warnings[0].id },
    { slot: "b", rect: { x: 968, y: 118, w: 856, h: 640 }, type: "md", bounds: [-87.9, 33.0, -84.7, 35.4], number: 2544 },
  ] } } };
  const svs = P.sceneMapViews({ scene: "Split View", warnings, view: splitRendered });
  check("Split View (as the page drew it): both map panels are pointable views", svs.ok && svs.views.length === 2 && svs.views[1].rect.x === 968 && svs.views[1].slot === "b");
  check("panel:a -> its warning; panel:b -> its MD", P.panelTargetOf(splitRendered, "a").target === `alert:${warnings[0].id}` && P.panelTargetOf(splitRendered, "b").target === "md:2544");
  const camPanel = { rendered: { split: { layout: "radar-cam", panels: [{ slot: "b", rect: { x: 1416, y: 680, w: 408, h: 230 }, type: "camera", cameraId: "c" }] } } };
  check("panel:b on a camera: refused (a camera is not a map)", !P.panelTargetOf(camPanel, "b").ok && /camera/.test(P.panelTargetOf(camPanel, "b").error));
  const mdB = P.resolveTarget("md:2544", svs.views[1], warnings, spcData);
  check("md:2544 on Split View panel B lands inside panel B", mdB.ok && mdB.x > 968 && mdB.x < 1824 && mdB.y > 118 && mdB.y < 758, mdB);
  // the tool: Outlook md target, Split View panel B (md) and panel on a camera, through view.get
  const mkV = ({ scene, view }) => {
    const sent = [];
    const command = async (c, args) => {
      sent.push([c, args]);
      if (c === "voice.status") return { ok: true, status: 200, body: { onAir: "gale" } };
      if (c === "obs.program") return { ok: true, status: 200, body: { scene, connected: true } };
      if (c === "alerts.get") return { ok: true, status: 200, body: { data: d2 } };
      if (c === "state.get") return { ok: true, status: 200, body: stateC };
      if (c === "view.get") return { ok: true, status: 200, body: view };
      if (c === "tab.stage") return { ok: true, status: 200, body: { tab: args.tab } };
      if (c === "tab.go") return { ok: true, status: 200, body: { tab: args.tab, deferred: true } };
      return { ok: false, status: 400, body: { error: "?" } };
    };
    return { sent, ctx: { speaker: "gale", command, viewBounds: () => null, now: () => Date.now(), newId: () => "pid-v" } };
  };
  const o1 = mkV({ scene: "Outlook", view: viewOutlook });
  const po = await crewPoint(o1.ctx, { target: "md:2544", tab: "blue" });
  check("crew_point md:2544 on Outlook: Gale points at the MD (staged and taken with her line)", po.ok && po.at?.label === "MD 2544" && o1.sent.find(([c]) => c === "tab.stage")?.[1]?.props?.pointTarget === "md:2544", po);
  const s1 = mkV({ scene: "Split View", view: splitRendered });
  const pb = await crewPoint(s1.ctx, { target: "panel:b", tab: "blue" });
  check("crew_point panel:b on Split View: resolves to that panel's MD and points inside panel B", pb.ok && s1.sent.find(([c]) => c === "tab.stage")?.[1]?.props?.pointTarget === "md:2544" && pb.at.x > 968, pb);
  const pc = await crewPoint(mkV({ scene: "Split View", view: camPanel }).ctx, { target: "panel:b", tab: "blue" });
  check("crew_point panel:b on a camera panel: refused, keep talking", !pc.ok && /camera/.test(pc.error) && /Keep talking/.test(pc.next));
  check("crew_point md: on Radar Wide: refused (MDs are pointed at on Outlook or a Split View panel)", !(await crewPoint(mkV({ scene: "Radar Wide", view: viewOutlook }).ctx, { target: "md:2544", tab: "blue" })).ok);
}

// ---------------------------------------------------------------------------
console.log("\n11. Voice glow ring (Part A): the glow is the visualizer; disc and rim never scale with the voice");
{
  const C = await import("../lib/overlays/crew.mjs");
  const glowOf = (html) => {
    const m = /data-part="voice-glow" data-glow-r="([\d.]+)"[^>]*opacity="([\d.]+)"/.exec(html);
    return m ? { r: Number(m[1]), o: Number(m[2]) } : null;
  };
  const one = (props) => render(h(M.CrewCharacter, { character: "cheif", expression: "neutral", ...props }));
  const silent = one({ ring: C.ringScale(0) });
  const half = one({ ring: C.ringScale(0.5) });
  const full = one({ ring: C.ringScale(1) });
  check("silent: no glow (opacity 0), disc scale fixed 1.000", glowOf(silent)?.o === 0 && /data-disc-scale="1.000"/.test(silent), glowOf(silent));
  check("the glow rises with the level: radius 95 -> 98 -> 101 (Figma rim radii), opacity 0 -> 0.5 -> 1", glowOf(half)?.r === 98 && glowOf(half)?.o === 0.5 && glowOf(full)?.r === 101 && glowOf(full)?.o === 1, { half: glowOf(half), full: glowOf(full) });
  check("talking: the disc and the orb never scale or move", /data-disc-scale="1.000"/.test(full) && /data-part="ring"[^>]*r="128"/.test(full) && !/data-part="orb"[^>]*transform/.test(full));
  check("fade in ~150 ms, out ~300 ms (CSS on the glow's opacity)", /opacity 150ms/.test(full) && /opacity 300ms/.test(silent));
  const awayLoud = one({ ring: C.ringScale(1), disc: 0, rim: 1, pointer: 1 });
  const awayQuiet = one({ ring: C.ringScale(0), disc: 0, rim: 1, pointer: 1 });
  const rimR = (html) => Number(/data-part="rim"[^>]*r="([\d.]+)"/.exec(html)?.[1]);
  check("away from home: the rim stays at its Figma radius whatever the voice does (95 out, never x1.06)", rimR(awayLoud) === 95 && rimR(awayQuiet) === 95, { loud: rimR(awayLoud), quiet: rimR(awayQuiet) });
  check("away from home: the glow is still the visualizer", glowOf(awayLoud)?.o === 1 && glowOf(awayQuiet)?.o === 0);
  check("no seam: the glow is a filled soft disc behind the orb (no stroked ring leaving a dark band at the orb's edge)", /data-part="voice-glow"[^>]*fill="url\(#derecho-crew-cheif-cheif-voice-glow\)"/.test(full) && !/data-part="voice-glow"[^>]*stroke=/.test(full) && /data-glow-r="95"/.test(silent) && 95 > 93.291);
  check("the glow sits under the orb (drawn before it)", full.indexOf('data-part="voice-glow"') < full.indexOf('data-part="orb"'));
  const gale = render(h(M.CrewCharacter, { character: "gale", expression: "neutral", ring: C.ringScale(1) }));
  check("Gale the same, in blue", glowOf(gale)?.o === 1 && /#4A94DB/.test(gale));
}

rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) {
  console.log("Failures:\n" + failures.map((f) => `  - ${f}`).join("\n"));
  process.exit(1);
}
