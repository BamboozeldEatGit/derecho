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
  check("overlay_list: camera editorial; the lower third is the meteorologists' (read-only); bug, counter, box, radar data", list.ok && list.editorial.map((o) => o.id).join() === "camera" && list.meteorologistOverlays?.join() === "lower-third" && ["bug", "alert-counter", "alert-box", "radar"].every((id) => list.dataOverlays.includes(id)), list);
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
console.log("\n9. Meteorologists' lower_third tool");
{
  const ALERTS = {
    "urn:wind": { state: "active", factSheet: { event: "Wind Advisory", emergencyLabel: null, maxWindGust: "60 MPH", counties: ["Lubbock, TX"] } },
    "urn:tor": { state: "active", factSheet: { event: "Tornado Warning", emergencyLabel: null, expires: { spoken: "4:45 PM" } } },
    "urn:tor2": { state: "active", factSheet: { event: "Tornado Warning", emergencyLabel: null } },
    "urn:old": { state: "expired", factSheet: { event: "Tornado Warning" } },
  };
  const hub = { onAir: "gale", live: [], liveOverlayProps: {}, tabs: { purple: { overlays: [], overlayProps: {} } } };
  const sent = [];
  const command = async (c, args = {}) => {
    sent.push([c, args]);
    if (c === "voice.status") return { ok: true, status: 200, body: { onAir: hub.onAir } };
    if (c === "state.get") return { ok: true, status: 200, body: { live: hub.live, liveOverlayProps: hub.liveOverlayProps, tabs: hub.tabs } };
    if (c === "alerts.fact") return ALERTS[args.id] ? { ok: true, status: 200, body: ALERTS[args.id] } : { ok: false, status: 404, body: { error: "No alert" } };
    if (c === "alerts.recap") return { ok: true, status: 200, body: { active: [], inEffect: [] } };
    if (c === "tab.clear") return { ok: true, status: 200, body: { tab: args.tab } };
    if (c === "tab.stage") { hub.tabs[args.tab] = { overlays: [args.overlayId], overlayProps: { [args.overlayId]: args.props } }; return { ok: true, status: 200, body: {} }; }
    if (c === "tab.go") { const t = hub.tabs[args.tab]; hub.live = [...hub.live.filter((o) => !t.overlays.includes(o.id)), ...t.overlays.map((id) => ({ id }))]; hub.liveOverlayProps = { ...hub.liveOverlayProps, ...t.overlayProps }; return { ok: true, status: 200, body: { tab: args.tab } }; }
    if (c === "live.hide") { hub.live = hub.live.filter((o) => o.id !== args.overlayId); delete hub.liveOverlayProps[args.overlayId]; return { ok: true, status: 200, body: {} }; }
    return { ok: false, status: 400, body: { error: "?" } };
  };
  let clock = 1_000_000;
  const store = createLowerThirdStore("off");
  const met = (m) => ({ met: m, command, store, now: () => clock, sleep: async () => {} });
  const writes = () => sent.filter(([c]) => ["tab.clear", "tab.stage", "tab.go", "live.hide"].includes(c)).length;

  check("owner: on-air presenter's meteorologist; warnings are Cheif's meteorologist's", lowerThirdOwner({ onAir: "gale" }) === "gale" && lowerThirdOwner({ onAir: "gale", requestedAlertType: "Tornado Warning" }) === "cheif" && lowerThirdOwner({ onAir: "gale", liveAlertType: "Flash Flood Emergency" }) === "cheif" && lowerThirdOwner({ onAir: "cheif", requestedAlertType: "Tornado Watch" }) === "cheif");
  const bare = await lowerThird(met("gale"), { action: "set", headline: "Wind Advisory", details: "Lubbock, TX", alertIds: ["urn:wind"] });
  check("met tool refuses a bare alert name and sends nothing", bare.refused && /only an alert name/.test(bare.error) && writes() === 0, bare);
  const wrongMet = await lowerThird(met("cheif"), { action: "set", headline: "Damaging winds pushing into Lubbock", details: "Lubbock, TX", alertIds: ["urn:wind"] });
  check("met tool: Cheif's meteorologist is refused while Gale is on air (no warning)", wrongMet.refused && wrongMet.status === 409 && /gale-meteorologist/.test(wrongMet.error) && writes() === 0, wrongMet);
  const ungrounded = await lowerThird(met("gale"), { action: "set", headline: "Gusts to 70 mph pushing into Lubbock", details: "Lubbock, TX", alertIds: ["urn:wind"] });
  check("met tool refuses a number that is not in the cited alert", ungrounded.refused && /70/.test(ungrounded.error), ungrounded);
  const uncited = await lowerThird(met("gale"), { action: "set", headline: "Wind Advisory: gusts pushing into Lubbock", details: "Lubbock, TX" });
  check("met tool refuses an alert name with no cited alert of that name", uncited.refused && /no cited alert/.test(uncited.error), uncited);
  const expired = await lowerThird(met("gale"), { action: "set", headline: "Rotation weakening near Jackson", alertIds: ["urn:old"] });
  check("met tool refuses a cited alert that is no longer in effect", expired.refused && /expired/.test(expired.error), expired);
  const s1 = await lowerThird(met("gale"), { action: "set", headline: "Gusts to 60 mph pushing into Lubbock", details: "Lubbock, TX", alertIds: ["urn:wind"] });
  check("met tool sets a grounded summary and takes it live on its own tab (clear, stage, go)", s1.ok && s1.live && hub.live.some((o) => o.id === "lower-third") && hub.liveOverlayProps["lower-third"].headline === "Gusts to 60 mph pushing into Lubbock" && s1.tab === "purple" && sent.filter(([c]) => c.startsWith("tab.")).map(([c]) => c).join() === "tab.clear,tab.stage,tab.go", s1);
  const n1 = writes();
  clock += 3000;
  const dup = await lowerThird(met("gale"), { action: "set", headline: "Gusts to 60 mph pushing into Lubbock", details: "Lubbock, TX", alertIds: ["urn:wind"] });
  check("met tool skips an identical update (nothing sent)", dup.ok && dup.unchanged && writes() === n1, dup);
  const soon = await lowerThird(met("gale"), { action: "set", headline: "Damaging winds pushing into Lubbock", details: "Lubbock, TX", alertIds: ["urn:wind"] });
  check("met tool rate limit: a second change within 20 s is refused (429, retryAfterMs)", soon.refused && soon.status === 429 && soon.retryAfterMs > 0 && writes() === n1, soon);
  clock += 18_000;
  const later = await lowerThird(met("gale"), { action: "set", headline: "Damaging winds pushing into Lubbock", details: "Lubbock, TX", alertIds: ["urn:wind"] });
  check("... and allowed after 20 s", later.ok && hub.liveOverlayProps["lower-third"].headline === "Damaging winds pushing into Lubbock", later);
  clock += 2000;
  const galeWarn = await lowerThird(met("gale"), { action: "set", headline: "Rotation heading for Jackson", details: "Jackson, AL", alertType: "Tornado Warning", alertIds: ["urn:tor"] });
  check("Gale's meteorologist cannot set a warning lower third (Cheif's meteorologist's)", galeWarn.refused && /cheif-meteorologist/.test(galeWarn.error), galeWarn);
  const warn = await lowerThird(met("cheif"), { action: "set", headline: "Tornado Warning: rotation near Jackson", details: "Jackson, AL", alertType: "Tornado Warning", alertIds: ["urn:tor"] });
  check("a new warning goes up at once, inside the 20 s window (Cheif's meteorologist)", warn.ok && hub.liveOverlayProps["lower-third"].alertType === "Tornado Warning", warn);
  clock += 2000;
  const galeOver = await lowerThird(met("gale"), { action: "set", headline: "Damaging winds still hitting Lubbock", details: "Lubbock, TX", alertIds: ["urn:wind"] });
  const galeClear = await lowerThird(met("gale"), { action: "clear" });
  check("while a warning lower third is live, Gale's meteorologist can neither replace nor clear it", galeOver.refused && galeClear.refused && hub.liveOverlayProps["lower-third"].alertType === "Tornado Warning", [galeOver, galeClear]);
  const sameWarnSoon = await lowerThird(met("cheif"), { action: "set", headline: "Rotation moving toward Jackson", details: "Jackson, AL", alertType: "Tornado Warning", alertIds: ["urn:tor"] });
  check("an update to the same warning inside 20 s is held back", sameWarnSoon.refused && sameWarnSoon.status === 429, sameWarnSoon);
  const second = await lowerThird(met("cheif"), { action: "set", headline: "Second rotating storm near Selma", details: "Dallas County, AL", alertType: "Tornado Warning", alertIds: ["urn:tor2"] });
  check("... but another new warning is not", second.ok, second);
  const clr = await lowerThird(met("cheif"), { action: "clear" });
  check("Cheif's meteorologist clears it (live.hide), never held back", clr.ok && clr.cleared && !hub.live.some((o) => o.id === "lower-third"), clr);
  const clr2 = await lowerThird(met("gale"), { action: "clear" });
  check("clearing when nothing is up is a no-op", clr2.ok && clr2.unchanged, clr2);
}

// ---------------------------------------------------------------------------
// 10. Alert box auto-hide (ALERT_BOX_SECONDS), through the real alert sync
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
    check("only alert.new / alert.update / alert.end events (no box event; nothing reads one)", s.events.every((x) => ["alert.new", "alert.update", "alert.end"].includes(x.e)), [...new Set(s.events.map((x) => x.e))]);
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

rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) {
  console.log("Failures:\n" + failures.map((f) => `  - ${f}`).join("\n"));
  process.exit(1);
}
