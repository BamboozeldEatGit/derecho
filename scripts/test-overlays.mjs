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
import { isDataOverlay, extraDataIds, overlayList, overlayStage, headlineProblem } from "../lib/show-runner/overlays.mjs";
import * as C from "../lib/overlays/crew.mjs";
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
export { AlertBoxView, AlertBoxCard, BOX_TOP, BOX_TOP_BELOW_COUNTER } from "@/user/overlays/alert-box/AlertBoxOverlay";
export { LowerThirdView, LT_TEXTURE } from "@/user/overlays/lower-third/LowerThirdOverlay";
export { BOX_TEXTURE } from "@/user/overlays/alert-box/AlertBoxOverlay";
export { dotMatrixCells } from "@/user/overlays/shared/DotMatrix";
export { CrewView, CrewCharacter } from "@/user/overlays/crew/CrewOverlay";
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
  check("data overlays have no presenter-facing text props", ["bug", "alert-counter", "alert-box"].every((id) => (by[id].props ?? []).every((p) => p.type !== "string")));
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
  check("render: top centre at y 54", /top:54px;display:flex;justify-content:center/.test(html));
  const below = render(h(M.AlertBoxView, { box: b, place: b.places[0], top: M.BOX_TOP_BELOW_COUNTER, stale: false }));
  check("clear of the counter: drops to y 102 when needed", M.BOX_TOP_BELOW_COUNTER === 102 && /top:102px/.test(below));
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
  check("overlay_list: lower third, camera and crew editorial; bug, counter, box, radar data", list.ok && list.editorial.map((o) => o.id).join() === "lower-third,camera,crew" && ["bug", "alert-counter", "alert-box", "radar"].every((id) => list.dataOverlays.includes(id)), list);
  const ok = await overlayStage(ctx, { tab: "blue", overlayId: "lower-third", props: { headline: "Test" } });
  check("overlay_stage stages the lower third", ok.ok === true, ok);
  for (const id of ["bug", "alert-counter", "alert-box"]) {
    const r = await overlayStage(ctx, { tab: "blue", overlayId: id });
    check(`overlay_stage refuses the data overlay ${id}`, r.ok === false && r.refused === true && r.status === 403, r);
  }
  // Headlines use the NWS name only.
  for (const headline of ["Tornado Warning (Updated)", "Tornado Warning Expired", "Tornado Warning Update", "New Tornado Warning", "Tornado Warning Cancelled"]) {
    const r = await overlayStage(ctx, { tab: "red", overlayId: "lower-third", props: { headline, details: "Jackson, AL", alertType: "Tornado Warning" } });
    check(`overlay_stage refuses the headline "${headline}" (NWS name only)`, r.ok === false && r.refused && /NWS/.test(r.error), r);
  }
  const good = await overlayStage(ctx, { tab: "red", overlayId: "lower-third", props: { headline: "Tornado Warning", details: "Jackson, AL", alertType: "Tornado Warning" } });
  check("overlay_stage accepts the exact NWS name", good.ok === true, good);
  check("headlineProblem: a name other than the alertType is refused; non-alert headlines are free", !!headlineProblem({ headline: "Severe Thunderstorm Warning", alertType: "Tornado Warning" }) && headlineProblem({ headline: "Tonight's storms" }) === null && headlineProblem({ headline: "Tornado Emergency", alertType: "Tornado Warning" }) === null);
}

// ---------------------------------------------------------------------------
console.log("\n9. Crew (Cheif and Gale)");
{
  const by = Object.fromEntries(M.overlays.map((o) => [o.id, o]));
  const crew = by.crew;
  check("crew is registered: editorial, bottom-right, self-animated, on by default", !!crew && crew.kind === "editorial" && crew.position === "bottom-right" && crew.selfAnimated === true && crew.defaultLive === true, crew && { kind: crew.kind, defaultLive: crew.defaultLive });
  check("only the crew is on by default among the new overlays (data overlays stay with the operator)", M.overlays.filter((o) => o.defaultLive).map((o) => o.id).join() === "crew");
  const keys = (crew.props ?? []).map((p) => p.key);
  check("crew props: cheifExpression and galeExpression, default auto, the 11 faces", keys.join() === "cheifExpression,galeExpression" && crew.props.every((p) => p.default === "auto" && p.options.length === 12 && C.CREW_EXPRESSIONS.every((e) => p.options.some((o) => o.value === e))));
  check("crew is not a data overlay for the presenter tools (they may set its face)", !isDataOverlay("crew", []));
  check("stacking: radar < crew < lower third", by.radar.priority < crew.priority && crew.priority < by["lower-third"].priority);

  // Art: Figma's own export, 22 variants.
  check("art: 11 expressions x Cheif and Gale from the Figma export", ["cheif", "gale"].every((c) => C.CREW_EXPRESSIONS.every((e) => Array.isArray(CREW_ART.eyes[c][e]) && CREW_ART.eyes[c][e].length > 0)));
  check("art: forest ring disc, orb 184/256 of the ring", CREW_ART.ring.fill === "#011B16" && Math.abs(CREW_ART.orb.r / CREW_ART.ring.r - 184 / 256) < 0.002, { ring: CREW_ART.ring, orb: CREW_ART.orb });
  const stops = (k) => CREW_ART.orbStops[k].map((s) => s.color).join();
  check("art: Cheif orb #A8EACC -> #4ADB94 -> #3FC985", stops("cheif") === "#A8EACC,#4ADB94,#3FC985", stops("cheif"));
  check("art: Gale orb #A8C9EA -> #4A98DB -> #3F8AC9", stops("gale") === "#A8C9EA,#4A98DB,#3F8AC9", stops("gale"));
  check("art: Angry orb red #F6B3AC -> #E5534B -> #C2403A", stops("angry") === "#F6B3AC,#E5534B,#C2403A", stops("angry"));
  check("art: Worried has no sweat drop (eyes only, black)", CREW_ART.eyes.cheif.worried.every((e) => (e.attrs.stroke ?? e.attrs.fill) === "#0A0A0A"));
  check("art: Excited eyes have a white glint; Neutral are round ellipses", CREW_ART.eyes.cheif.excited.some((e) => e.attrs.fill === "white") && CREW_ART.eyes.cheif.neutral.every((e) => e.tag === "ellipse"));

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
  check("render: speaking scales the ring only (orb and eyes untouched), Gale in", /data-ring="1.060"/.test(speaking) && /data-part="ring"[^>]*scale\(1.06\)/.test(speaking) && !/data-part="orb"[^>]*transform/.test(speaking) && /data-gale="in"/.test(speaking) && /data-expression="determined"/.test(speaking));
  const angry = render(h(M.CrewCharacter, { character: "gale", expression: "angry" }));
  check("render: Angry uses the red orb on Gale too", /#E5534B/i.test(angry) && !/#4A98DB/i.test(angry));
  const blink = render(h(M.CrewCharacter, { character: "cheif", expression: "neutral", blink: true }));
  const noBlink = render(h(M.CrewCharacter, { character: "cheif", expression: "sleepy", blink: true }));
  check("render: blink squashes open eyes; closed eyes (Sleepy) do not blink", /data-blink="true"/.test(blink) && /scale\(1 0.1\)/.test(blink) && /data-blink="false"/.test(noBlink));
  check("render: an unknown face falls back to Neutral", /data-expression="neutral"/.test(render(h(M.CrewCharacter, { character: "cheif", expression: "bogus" }))));
  const aside = render(h(M.CrewView, { ...base, layout: "panels", ...panLt }));
  check("render: stepped aside is fully transparent", /data-aside="true"/.test(aside) && /opacity:0/.test(aside));
  check("render: no mouth, no text in the art", !/<text/.test(html));
}

rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) {
  console.log("Failures:\n" + failures.map((f) => `  - ${f}`).join("\n"));
  process.exit(1);
}
