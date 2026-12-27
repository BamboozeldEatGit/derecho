#!/usr/bin/env node
// test:graphics — the meteorologists' on-air graphics (docs/DESIGN.md §12):
// the spec schema and design rules (lib/graphics/spec.mjs), layout and
// overflow refusal, slots against the fixed zones on every scene, grounding in
// this session's tool results (lib/graphics/trace.mjs: numbers, places, times
// and zones, replay isolation), the hub desk (lib/graphics/desk.mjs: pace,
// auto-clear, stale clear, ownership, a new warning's yield, one per slot), the
// graphic tool (lib/graphics/tool.mjs), presenters pointing at a graphic, the
// runner's scene hold, a server render of every component, and the real hub
// sending the same graphics to every page. No network.
//
// Usage: npm run test:graphics

import { build } from "esbuild";
import { mkdtempSync, writeFileSync, symlinkSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { io as ioClient } from "socket.io-client";

import * as S from "../lib/graphics/spec.mjs";
import * as V from "../lib/graphics/view.mjs";
import { textWidth, wrapText, TYPE } from "../lib/graphics/measure.mjs";
import { evidenceFor, groundingProblem, toolResults, clockTimes } from "../lib/graphics/trace.mjs";
import { createGraphicsDesk } from "../lib/graphics/desk.mjs";
import { graphicTool } from "../lib/graphics/tool.mjs";
import { graphicsHoldReason } from "../lib/graphics/scene-hold.mjs";
import { createDirector } from "../lib/show-runner/director.mjs";
import { parseTarget, planGraphicPoint, AVOID_ALWAYS } from "../lib/overlays/crew-point.mjs";
import { crewPoint } from "../lib/show-runner/crew-point.mjs";
import { overlayList, overlayStage } from "../lib/show-runner/overlays.mjs";
import { HOME, GALE_X, CREW_SIZE } from "../lib/overlays/crew.mjs";
import { contrastRatio, nwsColor } from "../lib/overlays/format.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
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
    console.log(`  \u2717 ${name}${detail !== undefined ? ` -- ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 700)}` : ""}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Fixtures: a session's tool results (eve ctx.messages, AI SDK ModelMessage[]).
const toolMsg = (toolName, value, type = "json") => ({ role: "tool", content: [{ type: "tool-result", toolCallId: `c-${toolName}-${Math.random()}`, toolName, output: { type, value } }] });
// Sunday 2026-12-27 (CST, UTC-6): reports read at 4:15 PM CT.
const NOW = Date.parse("2026-12-27T22:20:00Z");
const RAIN = {
  ok: true,
  source: "api.weather.gov",
  productCode: "PNS",
  office: "Lubbock TX",
  issuanceTime: "2026-12-27T22:15:00Z",
  periodStart: "2026-12-27T13:00:00Z",
  reports: [
    { place: "Lubbock, TX", inches: 2.41 },
    { place: "Amarillo, TX", inches: 1.87 },
    { place: "Midland, TX", inches: 0.95 },
  ],
};
const GUST = { ok: true, source: "SPC storm reports", reports: [{ type: "wind", speedMph: 72, location: "Lubbock", state: "TX", time: "2026-12-27T21:42:00Z" }], fetchedAt: "2026-12-27T22:15:00Z" };
const OUTLOOK = { ok: true, source: "SPC Day 1 Convective Outlook", issued: "2026-12-27T17:30:00Z", categories: [{ label: "SLGT", name: "Slight" }], text: "Damaging gusts are possible after 2026-12-28T02:00:00Z across north Texas. Large hail with the strongest storms. Isolated tornadoes cannot be ruled out near Wichita Falls." };
const messages = [
  { role: "user", content: "Brief Gale on the rain totals." },
  toolMsg("nws_product", RAIN),
  toolMsg("spc_storm_reports", GUST),
  toolMsg("spc_outlook", OUTLOOK),
  toolMsg("graphic", { ok: true, note: "Lubbock 9.99" }),
];

const rainSpec = {
  slot: "right",
  kicker: "Rainfall totals",
  title: "Since 7 AM CT Sunday",
  blocks: [{ type: "bars", unit: "in", items: [{ label: "Lubbock, TX", value: "2.41" }, { label: "Amarillo, TX", value: "1.87" }, { label: "Midland, TX", value: "0.95" }] }],
  source: "NWS Lubbock rainfall reports",
  asOf: "4:15 PM CT",
  timeZone: "America/Chicago",
};
const statSpec = {
  slot: "right",
  kicker: "Peak gust",
  blocks: [{ type: "stat", value: "72", unit: "mph", label: "Lubbock, TX at 3:42 PM CT", backdrop: "forest" }],
  title: "Strongest wind so far",
  source: "SPC storm reports, preliminary",
  asOf: "4:15 PM CT",
  timeZone: "America/Chicago",
};
const watchSpec = {
  slot: "left",
  kicker: "What to watch",
  title: "Tonight in north Texas",
  blocks: [{ type: "list", items: [{ icon: "severe/damaging-wind", text: "Damaging gusts after 8 PM CT" }, { icon: "precipitation/hail", text: "Large hail with the strongest storms" }, { icon: "basics/tornado", text: "Isolated tornadoes near Wichita Falls" }] }],
  source: "SPC Day 1 Outlook",
  asOf: "11:30 AM CT",
  timeZone: "America/Chicago",
};
const clone = (x) => JSON.parse(JSON.stringify(x));

// ---------------------------------------------------------------------------
console.log("1. Spec schema and design rules");
{
  check("the rainfall totals spec is valid", S.specProblem(rainSpec) === null, S.specProblem(rainSpec));
  check("the single-stat spec is valid", S.specProblem(statSpec) === null, S.specProblem(statSpec));
  check("the what-to-watch spec is valid", S.specProblem(watchSpec) === null, S.specProblem(watchSpec));
  const bad = (mut, re, name) => {
    const s = clone(rainSpec);
    mut(s);
    const p = S.specProblem(s);
    check(name, p && re.test(p), p);
  };
  bad((s) => (s.html = "<b>x</b>"), /unknown fields \(html\)/, "unknown fields (html, css, colours) are refused");
  bad((s) => (s.color = "#FF0000"), /Colours, sizes and positions come from the design system/, "a colour field is refused: tokens only");
  bad((s) => (s.blocks[0].color = "#FF0000"), /unknown fields \(color\)/, "a block colour field is refused");
  bad((s) => (s.title = "<script>alert(1)</script>"), /markup/, "markup in text is refused");
  bad((s) => (s.title = "Storms 🌩️ tonight"), /emoji/, "emoji are refused");
  bad((s) => (s.slot = "center"), /slot "center"/, "an unknown slot is refused");
  bad((s) => delete s.source, /source is required/, "source is required");
  bad((s) => delete s.asOf, /asOf is required/, "asOf is required");
  bad((s) => (s.asOf = "4:15 PM"), /with its zone/, "asOf needs its zone");
  bad((s) => (s.timeZone = "CST"), /IANA zone/, "timeZone must be an IANA zone");
  bad((s) => (s.durationSeconds = 900), /10 to 600/, "auto-clear is at most 10 minutes");
  bad((s) => (s.blocks[0].items = Array.from({ length: 7 }, (_, i) => ({ label: `P${i}`, value: String(9 - i) }))), /at most 6/, "more than 6 rows is refused");
  bad((s) => (s.blocks = [{ type: "table", columns: ["a", "b", "c", "d", "e", "f"], rows: [["1", "2", "3", "4", "5", "6"]] }]), /at most 5/, "more than 5 table columns is refused");
  bad((s) => (s.blocks[0].items = [{ label: "A", value: "1" }, { label: "B", value: "2" }]), /ranked, highest first/, "bars must be ranked highest first");
  bad((s) => (s.blocks[0].items[0].value = "about 2"), /must be a number/, "a bar value is a number exactly as the source gives it");
  bad((s) => (s.blocks = [{ type: "stat", value: "1" }, { type: "stat", value: "2" }]), /One big number/, "one stat per graphic");
  bad((s) => (s.blocks = [{ type: "list", items: [{ text: "x", icon: "weather/sun" }] }]), /icon set/, "icons only from the Derecho set");
  bad((s) => (s.blocks = [{ type: "alert", event: "Severe Storm Warning" }]), /exact NWS alert name/, "a non-NWS alert name is refused (alert pill)");
  bad((s) => (s.title = "New Severe Storm Warning"), /not an exact NWS alert name/, "a non-NWS alert name is refused (in words)");
  bad((s) => (s.title = "Updated Tornado Warning (Expired)"), /status|exact/, "a status added to an NWS name is refused");
  bad((s) => (s.title = "An Elevated Risk tonight"), /not SPC's wording/, "a non-SPC category name is refused");
  bad((s) => (s.blocks = [{ type: "legend", items: [{ category: "Elevated" }] }]), /not an SPC category/, "legend categories are SPC's names");
  bad((s) => (s.blocks = [{ type: "stat", value: "72", backdrop: "alert" }]), /alertEvent/, "an alert backdrop needs the exact NWS name");
  bad((s) => (s.slot = "band"), /lower band holds one row/, "the band takes only one-row blocks");
  bad((s) => (s.blocks = [{ type: "timeline", items: [{ time: "17:00", text: "a" }, { time: "6 PM", text: "b" }] }]), /local clock time/, "timeline times are local clock times");
  bad((s) => (s.blocks = [{ type: "map", view: "satellite" }]), /view must be/, "map views: radar, warnings, outlook");
  check("SPC category colours are SPC's own fills (TSTM..MDT as in the SPC files, HIGH #EE99EE)", V.SPC_CATEGORIES.Marginal === "#66A366" && V.SPC_CATEGORIES.Slight === "#FFE066" && V.SPC_CATEGORIES.Enhanced === "#FFA366" && V.SPC_CATEGORIES.Moderate === "#E06666" && V.SPC_CATEGORIES.High === "#EE99EE");
  const spcFile = readFileSync(join(ROOT, "test/fixtures/weather/spc_day1otlk_cat.json"), "utf8");
  check("... and the SPC fixture's fills include them", ["#66A366", "#FFE066", "#FFA366", "#E06666", "#C1E9C1"].every((x) => spcFile.includes(x)) || ["#66A366", "#FFE066"].every((x) => readdirSync(join(ROOT, "test/fixtures/weather")).some((f) => readFileSync(join(ROOT, "test/fixtures/weather", f), "utf8").includes(x))));
  check("text tokens pass 4.5:1 on the card (primary, muted, mint; muted on a chip)", S.contrastPairs().every((p) => p.ratio >= 4.5), S.contrastPairs());
  check("tokens: card #0F1513, border #1D2522 (the 2026-12-18 border decision), radius 12, padding 24", V.TOKENS.surface === "#0F1513" && V.TOKENS.border === "#1D2522" && V.TOKENS.radiusCard === 12 && V.TOKENS.padding === 24);
  check("type floor: every on-air style is 20 px or more (chips 18)", Object.entries(TYPE).every(([k, t]) => t.size >= (k === "chip" ? 18 : 20)));
  check("motion: 420 ms enter / 320 ms exit with the enter and exit eases, 18 px rise", V.MOTION.enterMs === 420 && V.MOTION.exitMs === 320 && V.MOTION.rise === 18 && V.MOTION.enter === "cubic-bezier(0, 0, 0.2, 1)" && V.MOTION.exit === "cubic-bezier(0.4, 0, 1, 1)");
}

// ---------------------------------------------------------------------------
console.log("\n2. Layout, overflow refusal and the fixed zones");
{
  const scenes = ["Radar Wide", "Warning Focus", "Quiet Weather", "Outlook", "Split View", "Multi-Cam", null];
  const r = S.layoutGraphic(rainSpec, { scene: "Radar Wide" });
  check("rainfall card lays out in the right column (x 1364, top 118, 460 wide)", r.ok && r.layout.rect.x === 1364 && r.layout.rect.y === 118 && r.layout.rect.w === 460, r);
  check("its title steps down to H2 when H1 does not fit one line", r.ok && r.layout.parts.find((p) => p.part === "title").style === "h2", r.layout?.parts);
  check("times stay on one line (7 AM CT never split)", r.ok && r.layout.parts.find((p) => p.part === "title").lines.every((l) => !/^(AM|PM|CT)/.test(l.replace(/\u00A0/g, " ").trim())), r.layout?.parts);
  check("footer is 'Source: … · as of 4:15 PM CT' (Body 20, muted)", r.ok && r.layout.footer.lines.join(" ").replace(/\u00A0/g, " ").includes("Source: NWS Lubbock rainfall reports") && /4:15 PM CT/.test(r.layout.footer.lines.join(" ").replace(/\u00A0/g, " ")));
  {
    // A footer that wraps keeps the source's last word, "·" and "as of <time>" together.
    const sources = ["NWS Exampleville rainfall reports", "SPC Day 1 Convective Outlook", "SPC Mesoscale Discussion", "NWS Lubbock rainfall reports", "NWS"];
    const bad = [];
    for (const source of sources) for (const w of [300, 360, 412, 520]) {
      const lines = (S.footerLines({ source, asOf: "11:30 AM CT" }, w) ?? []).map((l) => l.replace(/\u00A0/g, " "));
      if (lines.some((l, i) => (i > 0 && /^(·|as of)/.test(l)) || /·$/.test(l)) || (lines.length && !/[A-Za-z0-9] · as of 11:30 AM CT$/.test(lines.at(-1)))) bad.push({ source, w, lines });
    }
    check("a wrapped footer never starts a line with '· as of' or ends one with '·' (source and as-of stay together)", bad.length === 0, bad);
  }
  const q = S.layoutGraphic(rainSpec, { scene: "Quiet Weather" });
  check("on Quiet Weather the right card sits under the next-risk card (top 302)", q.ok && q.layout.rect.y === 302, q);
  const longTitle = { ...clone(rainSpec), title: "Rainfall totals across the Panhandle and the South Plains" };
  const lt = S.layoutGraphic(longTitle, {});
  check("a title that needs 3 lines at H2 is refused, never shrunk", !lt.ok && /does not fit/.test(lt.error), lt);
  const longItem = { ...clone(watchSpec), blocks: [{ type: "list", items: [{ text: "Damaging gusts with the line of storms crossing north Texas after dark" }] }] };
  const li = S.layoutGraphic(longItem, {});
  check("a list row that does not fit one line is refused", !li.ok && /wider than its row/.test(li.error), li);
  const tall = { ...clone(rainSpec), blocks: [{ type: "kv", rows: Array.from({ length: 6 }, (_, i) => ({ label: `Row ${i}`, value: `${i}` })) }, { type: "list", items: Array.from({ length: 6 }, (_, i) => ({ text: `Item ${i}` })) }, { type: "legend", items: [{ category: "Slight" }, { category: "Marginal" }] }] };
  const tr = S.layoutGraphic(tall, {});
  check("a card taller than its slot is refused (ends above the crew at y 712)", !tr.ok && /slot has \d+ px/.test(tr.error), tr);
  const wideTable = { ...clone(rainSpec), blocks: [{ type: "table", columns: ["Warning", "Counties", "Until", "Office", "Tag"], rows: [["Severe Thunderstorm Warning", "Lubbock, Crosby, Garza", "4:45 PM CT", "Lubbock", "Radar indicated"]] }] };
  const wt = S.layoutGraphic(wideTable, {});
  check("a table wider than the card is refused", !wt.ok && /table needs/.test(wt.error), wt);
  const bandWide = { slot: "band", kicker: "Next hours", blocks: [{ type: "timeline", items: [{ time: "5 PM", text: "Storms reach Lubbock and the caprock" }, { time: "7 PM", text: "Line crosses into the Rolling Plains" }, { time: "9 PM", text: "Storms weaken east of Abilene" }] }], source: "SPC Day 1 Outlook", asOf: "4:15 PM CT", timeZone: "America/Chicago" };
  const bw = S.layoutGraphic(bandWide, {});
  check("a lower band wider than its row is refused", !bw.ok && /one row of 1280 px/.test(bw.error), bw);
  // Every slot, every scene, many specs: never outside title safe, never over a fixed zone.
  const specs = [rainSpec, statSpec, watchSpec, { ...clone(watchSpec), slot: "right" }, { ...clone(rainSpec), slot: "left" }, { ...clone(statSpec), slot: "full" }, { ...clone(rainSpec), slot: "full", blocks: [...clone(rainSpec).blocks, { type: "kv", rows: [{ label: "Wettest", value: "2.41 in" }] }] }, { slot: "band", kicker: "Watch", blocks: [{ type: "chips", items: [{ text: "Damaging gusts", icon: "severe/damaging-wind" }, { text: "Large hail", icon: "precipitation/hail" }] }], source: "SPC Day 1 Outlook", asOf: "11:30 AM CT", timeZone: "America/Chicago" }];
  const bad = [];
  let laid = 0;
  for (const sp of specs) {
    for (const scene of scenes) {
      for (const cameraLive of [false, true]) {
        if (!V.slotAllowed(sp.slot, scene)) continue;
        const L = S.layoutGraphic(sp, { scene, cameraLive });
        if (!L.ok) continue;
        laid++;
        const rect = L.layout.rect;
        if (!V.inside(rect, V.SAFE)) bad.push(`${sp.slot}@${scene}: outside title safe`);
        const z = V.zonesFor(scene, { cameraLive, slot: sp.slot }).find((zz) => V.overlaps(rect, zz));
        if (z) bad.push(`${sp.slot}@${scene}${cameraLive ? "+camera" : ""}: covers ${z.id}`);
      }
    }
  }
  check(`slot collisions: ${laid} layouts on every scene never leave title safe or cover the counter, alert box, bug, lower third, crew, credits, camera or scene cards`, laid > 20 && bad.length === 0, bad);
  check("fixed zones include the counter, alert box, bug, lower third, crew and both credits", ["alert-counter", "alert-box", "bug", "lower-third", "crew", "radar-updated-label", "map-credit"].every((id) => V.FIXED_ZONES.some((z) => z.id === id)));
  const cam = S.layoutGraphic(rainSpec, { scene: "Radar Wide", cameraLive: true });
  check("the right card is refused while the camera is live (it would cover the camera)", !cam.ok && /camera/.test(cam.error), cam);
  const placed = S.layoutGraphic(rainSpec, { scene: "Radar Wide" }).layout;
  check("a right card already on air hides (not moved) when the camera comes up", V.visibleOn({ slot: "right", layout: placed }, "Radar Wide", { cameraLive: true }).visible === false && V.visibleOn({ slot: "right", layout: placed }, "Radar Wide", {}).visible === true);
  check("slots per scene: right not on Outlook (SPC cards) or Split View; band everywhere but Standby; full only Quiet/Outlook or no warning", !V.slotAllowed("right", "Outlook") && !V.slotAllowed("right", "Split View") && V.slotAllowed("band", "Split View") && !V.slotAllowed("band", "Standby") && V.slotAllowed("full", "Quiet Weather", { warningsInEffect: true }) && !V.slotAllowed("full", "Radar Wide", { warningsInEffect: true }) && V.slotAllowed("full", "Radar Wide", { warningsInEffect: false }));
  const left = S.layoutGraphic({ ...clone(watchSpec), blocks: [{ type: "list", items: Array.from({ length: 6 }, (_, i) => ({ text: `Item ${i}` })) }, { type: "kv", rows: [{ label: "Row", value: "1" }] }] }, {});
  const band = S.layoutGraphic(specs[7], { others: left.ok ? [{ slot: "left", layout: left.layout }] : [] });
  check("a band under a tall left card is refused (graphics never overlap)", left.ok && !band.ok && /overlap the left graphic/.test(band.error), { left: left.ok && left.layout.rect, band });
  check("measure: Geist widths are known for ASCII and the on-air symbols", textWidth("Lubbock, TX · 2.41 in °F", TYPE.h3) > 150 && wrapText("one two", TYPE.h3, 10) === null);
}

// ---------------------------------------------------------------------------
console.log("\n3. Grounding: numbers, places and times from this session's tool results");
{
  check("tool results are read from the session messages (the graphic tool's own result is not a source)", toolResults(messages).length === 4 && !evidenceFor(messages, { sources: ["graphic"] }).ok);
  const ev = evidenceFor(messages, { sources: ["nws_product"] });
  check("evidence: only the cited tools", ev.ok && ev.text.includes("2.41") && !ev.text.includes("72"));
  check("rainfall totals trace (2.41/1.87/0.95, Lubbock/Amarillo/Midland, 7 AM and 4:15 PM CT)", groundingProblem(rainSpec, { evidence: ev.text, now: NOW }) === null, groundingProblem(rainSpec, { evidence: ev.text, now: NOW }));
  const g = (spec, sources, extra = {}) => {
    const e = evidenceFor(messages, { sources, mode: extra.mode ?? "live" });
    return e.ok ? groundingProblem(spec, { evidence: e.text, now: NOW, alerts: extra.alerts ?? [] }) : e.error;
  };
  const invented = clone(rainSpec);
  invented.blocks[0].items[0].value = "2.5";
  check("refuses an untraceable number (2.5 is in no result)", /"25" is not in your cited tool results/.test(g(invented, ["nws_product"]) ?? ""), g(invented, ["nws_product"]));
  const rounded = clone(rainSpec);
  rounded.blocks[0].items[2].value = "1.0";
  check("refuses a rounded number (0.95 shown as 1.0)", /not in your cited/.test(g(rounded, ["nws_product"]) ?? ""));
  check("refuses a number from a tool that is not cited (72 mph from storm reports, citing only the PNS)", /"72"/.test(g(statSpec, ["nws_product"]) ?? ""), g(statSpec, ["nws_product"]));
  check("the stat traces when its tool is cited", g(statSpec, ["spc_storm_reports"]) === null, g(statSpec, ["spc_storm_reports"]));
  check("refuses a tool that was not called this session", /No result from nws_observations/.test(g(rainSpec, ["nws_observations"]) ?? ""));
  const place = clone(rainSpec);
  place.blocks[0].items[1].label = "Plainview, TX";
  check("refuses a place not in the results", /"Plainview" is not in your cited/.test(g(place, ["nws_product"]) ?? ""), g(place, ["nws_product"]));
  const noZone = clone(rainSpec);
  noZone.title = "Since 7 AM Sunday";
  check("refuses a time without its zone", /needs its zone/.test(g(noZone, ["nws_product"]) ?? ""), g(noZone, ["nws_product"]));
  const otherZone = clone(rainSpec);
  otherZone.title = "Since 8 AM ET Sunday";
  check("refuses a time in another zone than the graphic's", /in ET; this graphic's times are CT/.test(g(otherZone, ["nws_product"]) ?? ""), g(otherZone, ["nws_product"]));
  const wrongTime = clone(rainSpec);
  wrongTime.asOf = "4:20 PM CT";
  check("refuses an as-of time that is in no result", /"4:20 PM CT" is not in your cited/.test(g(wrongTime, ["nws_product"]) ?? ""), g(wrongTime, ["nws_product"]));
  const nyZone = { ...clone(rainSpec), timeZone: "America/New_York", asOf: "5:15 PM ET", title: "Since 8 AM ET Sunday" };
  check("zones: a state split across zones (TX) is never guessed: the zone given is used, and its times must still trace (8 AM ET = 13:00Z)", g(nyZone, ["nws_product"]) === null, g(nyZone, ["nws_product"]));
  const okSpec = { ...clone(rainSpec), timeZone: "America/New_York", asOf: "5:15 PM ET", title: "Since 8 AM ET Sunday", blocks: [{ type: "bars", unit: "in", items: [{ label: "Norman, OK", value: "2.41" }] }] };
  const okMsgs = [toolMsg("nws_product", { ...RAIN, reports: [{ place: "Norman, OK", inches: 2.41 }] })];
  const okEv = evidenceFor(okMsgs, { sources: ["nws_product"] });
  check("zones: an Oklahoma place with timeZone America/New_York is refused (the place's own zone)", /are in America\/Chicago, but timeZone is America\/New_York/.test(groundingProblem(okSpec, { evidence: okEv.text, now: NOW }) ?? ""), groundingProblem(okSpec, { evidence: okEv.text, now: NOW }));
  const wrongAbbr = { ...clone(rainSpec), asOf: "4:15 PM ET" };
  check("zones: asOf zone must be the timeZone's zone now (CT in December)", /asOf says ET/.test(groundingProblem(wrongAbbr, { evidence: ev.text, now: NOW }) ?? ""));
  check("the what-to-watch list traces to the SPC outlook (8 PM CT from 02:00Z, Wichita Falls, as of its 11:30 AM CT issue time)", g(watchSpec, ["spc_outlook"]) === null, g(watchSpec, ["spc_outlook"]));
  const lies = clone(watchSpec);
  lies.blocks[0].items[2].text = "Isolated tornadoes near Abilene";
  check("refuses a place the outlook does not name", /"Abilene"/.test(g(lies, ["spc_outlook"]) ?? ""), g(lies, ["spc_outlook"]));
  check("clockTimes reads '8 PM CT', '4:15\u00A0PM\u00A0CT' and '11:30 AM'", clockTimes("after 8 PM CT").length === 1 && clockTimes("4:15\u00A0PM\u00A0CT")[0].zone === "CT" && clockTimes("11:30 AM")[0].zone === null);
  // Replay isolation
  const replayMsgs = [toolMsg("nws_product", { ...RAIN, mode: "replay", replay: "REPLAY rehearsal" }), toolMsg("spc_storm_reports", GUST)];
  check("replay: a live result is not evidence in a replay", /replay rehearsal/.test(evidenceFor(replayMsgs, { sources: ["spc_storm_reports"], mode: "replay" }).error ?? ""));
  check("replay: replay results are", evidenceFor(replayMsgs, { sources: ["nws_product"], mode: "replay" }).ok);
  check("live: replay results are never evidence on a live show", /replay data, but the show is live/.test(evidenceFor(replayMsgs, { sources: ["nws_product"], mode: "live" }).error ?? ""));
}

// ---------------------------------------------------------------------------
console.log("\n4. The hub desk: ownership, pace, timers, stale data, warnings, replay");
{
  let t = 1_000_000;
  const alerts = new Map();
  const emits = [];
  const desk = createGraphicsDesk({ now: () => t, emit: (s, c) => emits.push(c), alertState: (id) => alerts.get(id) ?? null, minIntervalMs: 20_000 });
  desk.setContext({ mode: "live", scene: "Radar Wide", warningsInEffect: false, cameraLive: false });
  check("no warning in effect: graphics are Gale's meteorologist's", desk.owner() === "gale-meteorologist");
  const cRef = desk.set({ by: "cheif-meteorologist", spec: rainSpec });
  check("Cheif's meteorologist is refused while no warning is in effect", !cRef.ok && cRef.status === 409 && /Gale's meteorologist's/.test(cRef.error), cRef);
  const s1 = desk.set({ by: "gale-meteorologist", spec: rainSpec, sources: ["nws_product"] });
  check("Gale's meteorologist sets the right card; it is on air with a 90 s timer", s1.ok && s1.expiresInSeconds === 90 && desk.snapshot().graphics.length === 1, s1);
  check("one graphic per slot: a second set in the same slot is refused (use update)", /already on air/.test(desk.set({ by: "gale-meteorologist", spec: rainSpec }).error ?? ""));
  t += 5_000;
  const up = desk.set({ by: "gale-meteorologist", spec: { ...clone(rainSpec), title: "Since 7 AM CT" }, update: true });
  check("pace: an update 5 s later is refused (one change per 20 s per slot)", !up.ok && up.status === 429 && up.retryAfterMs > 0, up);
  t += 16_000;
  const up2 = desk.set({ by: "gale-meteorologist", spec: { ...clone(rainSpec), title: "Since 7 AM CT", durationSeconds: 30 }, update: true });
  check("an update after 20 s goes, keeps its id and resets the timer", up2.ok && up2.id === s1.id && up2.expiresInSeconds === 30, up2);
  const lft = desk.set({ by: "gale-meteorologist", spec: watchSpec });
  check("another slot is not held by the right card's pace", lft.ok, lft);
  const third = desk.set({ by: "gale-meteorologist", spec: { slot: "band", blocks: [{ type: "chips", items: [{ text: "Hail" }] }], source: "SPC", asOf: "4:15 PM CT", timeZone: "America/Chicago" } });
  check("at most two graphics on screen", !third.ok && /At most 2/.test(third.error), third);
  const full = desk.set({ by: "gale-meteorologist", spec: { ...clone(statSpec), slot: "full" } });
  check("the full panel stands alone (refused while cards are up)", !full.ok && /stands alone/.test(full.error), full);
  t += 31_000;
  desk.tick();
  check("auto-clear: the right card goes when its timer ends; the left one stays", !desk.snapshot().graphics.some((g) => g.slot === "right") && desk.snapshot().graphics.some((g) => g.slot === "left"), desk.snapshot().graphics.map((g) => g.slot));
  check("the clear says why (timer)", emits.some((c) => c.type === "clear" && c.slot === "right" && c.reason === "timer"));
  check("a clear by its author goes at once (never held back)", desk.clear({ by: "gale-meteorologist", slot: "left" }).ok && desk.snapshot().graphics.length === 0);
  // Warnings: Cheif's meteorologist owns graphics; stale data clears; a new warning clears the full panel.
  alerts.set("tor-1", { id: "tor-1", event: "Tornado Warning", state: "active", areas: ["Coffee, AL"] });
  desk.setContext({ warningsInEffect: true });
  check("a warning in effect: graphics are Cheif's meteorologist's", desk.owner() === "cheif-meteorologist" && /Cheif's meteorologist's/.test(desk.set({ by: "gale-meteorologist", spec: rainSpec }).error ?? ""));
  const warnSpec = { slot: "right", kicker: "In effect now", title: "Warnings in Alabama", blocks: [{ type: "alert", event: "Tornado Warning", detail: "Until 4:45 PM CT" }], source: "NWS Tallahassee", asOf: "4:15 PM CT", timeZone: "America/Chicago" };
  const nameless = desk.set({ by: "cheif-meteorologist", spec: warnSpec });
  check("an alert pill without its alert cited is refused", !nameless.ok && /no cited alert/.test(nameless.error), nameless);
  t += 25_000;
  const w1 = desk.set({ by: "cheif-meteorologist", spec: warnSpec, alertIds: ["tor-1"] });
  check("Cheif's meteorologist puts the warning graphic up with its alert cited", w1.ok, w1);
  alerts.set("svr-gone", { id: "svr-gone", event: "Severe Thunderstorm Warning", state: "expired" });
  check("an alert that ended cannot be cited", /not in effect/.test(desk.set({ by: "cheif-meteorologist", spec: { ...warnSpec, slot: "left", blocks: [{ type: "alert", event: "Severe Thunderstorm Warning" }] }, alertIds: ["svr-gone"] }).error ?? ""));
  alerts.set("tor-1", { ...alerts.get("tor-1"), state: "cancelled" });
  desk.tick();
  check("stale clear: the graphic goes when its cited alert ends", desk.snapshot().graphics.length === 0 && emits.some((c) => c.type === "clear" && /alert tor-1 cancelled/.test(c.reason)));
  desk.setContext({ warningsInEffect: false, scene: "Quiet Weather" });
  t += 25_000;
  const f1 = desk.set({ by: "gale-meteorologist", spec: { ...clone(statSpec), slot: "full" } });
  check("the full panel goes up on Quiet Weather with no warning", f1.ok, f1);
  desk.newWarning({ event: "Tornado Warning" });
  check("a new warning clears the full panel (it yields)", desk.snapshot().graphics.length === 0 && emits.some((c) => /new warning/.test(c.reason ?? "")));
  desk.setContext({ warningsInEffect: true, scene: "Radar Wide" });
  check("full panel refused on a map scene while a warning is in effect", /full-screen panel shows only/.test(desk.set({ by: "cheif-meteorologist", spec: { ...clone(statSpec), slot: "full" } }).error ?? ""));
  desk.setContext({ scene: "Outlook" });
  check("right card refused on Outlook (the SPC cards hold the right column)", /SPC cards/.test(desk.set({ by: "cheif-meteorologist", spec: rainSpec }).error ?? ""));
  desk.setContext({ scene: "Split View" });
  check("Split View: only the lower band", /use the lower band/.test(desk.set({ by: "cheif-meteorologist", spec: rainSpec }).error ?? ""));
  // Replay isolation
  desk.setContext({ scene: "Radar Wide", warningsInEffect: false });
  t += 25_000;
  const r1 = desk.set({ by: "gale-meteorologist", spec: rainSpec });
  desk.setContext({ mode: "replay" });
  check("replay isolation: switching to a replay clears live graphics", r1.ok && desk.snapshot().graphics.length === 0 && desk.snapshot().mode === "replay");
  t += 25_000;
  const r2 = desk.set({ by: "gale-meteorologist", spec: rainSpec });
  check("a graphic made in the replay is marked replay", r2.ok && desk.snapshot().graphics[0].mode === "replay");
  desk.setContext({ mode: "live" });
  check("... and goes when the show is live again", desk.snapshot().graphics.length === 0);
  check("only the meteorologists may set or clear", !desk.set({ by: "cheif-presenter", spec: rainSpec }).ok && !desk.clear({ by: "gale-presenter" }).ok);
  // Authors may clear their own after ownership moves
  t += 25_000;
  desk.set({ by: "gale-meteorologist", spec: rainSpec });
  desk.setContext({ warningsInEffect: true });
  check("after a warning starts, Gale's meteorologist may still clear its own graphic", desk.clear({ by: "gale-meteorologist", slot: "right" }).ok && desk.snapshot().graphics.length === 0);
}

// ---------------------------------------------------------------------------
console.log("\n5. The graphic tool (meteorologists) against a mock hub");
{
  let t = NOW;
  const alerts = new Map();
  const desk = createGraphicsDesk({ now: () => t, alertState: (id) => alerts.get(id) ?? null, minIntervalMs: 20_000 });
  desk.setContext({ mode: "live", scene: "Radar Wide" });
  let mode = "live";
  const command = async (c, a = {}) => {
    if (c === "alerts.clock") return { ok: true, status: 200, body: { mode, syncClock: new Date(t).toISOString() } };
    if (c === "graphics.list") return { ok: true, status: 200, body: desk.snapshot() };
    if (c === "graphics.set") {
      const r = desk.set(a);
      return { ok: r.ok, status: r.status ?? 200, body: r };
    }
    if (c === "graphics.clear") {
      const r = desk.clear(a);
      return { ok: r.ok, status: r.status ?? 200, body: r };
    }
    if (c === "alerts.fact") {
      const x = alerts.get(a.id);
      return x ? { ok: true, status: 200, body: { state: x.state, factSheet: { event: x.event, counties: x.areas.map((l) => ({ label: l })), expires: { at: x.until } } } } : { ok: false, status: 404, body: { error: "not found" } };
    }
    if (c === "alerts.recap") return { ok: true, status: 200, body: { active: [], inEffect: [] } };
    return { ok: false, status: 400, body: { error: "unknown" } };
  };
  const gale = { met: "gale", command, messages, now: () => t };
  const set = await graphicTool(gale, { action: "set", spec: rainSpec, sources: ["nws_product"] });
  check("set: the rainfall totals card goes on air", set.ok && set.slot === "right" && set.expiresInSeconds === 90, set);
  const bad = await graphicTool(gale, { action: "set", spec: { ...clone(statSpec), slot: "left", blocks: [{ type: "stat", value: "75", unit: "mph", label: "Lubbock, TX at 3:42 PM CT" }] }, sources: ["spc_storm_reports"] });
  check("refusal: an untraceable number, with a short reason and 'keep talking'", !bad.ok && bad.refused && /"75"/.test(bad.error) && /^Keep talking/.test(bad.next), bad);
  check("refusal: no sources cited", /sources is required/.test((await graphicTool(gale, { action: "set", spec: statSpec })).error));
  const list = await graphicTool(gale, { action: "list" });
  check("list: what is on air and whose turn it is", list.ok && list.yours && list.onAir.length === 1 && list.onAir[0].slot === "right", list);
  const pace = await graphicTool(gale, { action: "update", spec: { ...clone(rainSpec), durationSeconds: 60 }, sources: ["nws_product"] });
  check("pace through the tool: an update inside 20 s is refused with retryAfterMs", !pace.ok && pace.status === 429 && pace.retryAfterMs > 0, pace);
  const cheif = { met: "cheif", command, messages, now: () => t };
  check("ownership through the tool: Cheif's meteorologist refused with no warning in effect", /Gale's meteorologist's/.test((await graphicTool(cheif, { action: "set", spec: statSpec, sources: ["spc_storm_reports"] })).error ?? ""));
  const clr = await graphicTool(gale, { action: "clear", slot: "right" });
  check("clear: never held back by the pace", clr.ok && clr.cleared?.includes("right"), clr);
  // Warning summary table, cited alerts
  alerts.set("svr-1", { id: "svr-1", event: "Severe Thunderstorm Warning", state: "active", areas: ["Lubbock, TX", "Crosby, TX"], until: "2026-12-27T22:45:00Z" });
  alerts.set("svr-2", { id: "svr-2", event: "Severe Thunderstorm Warning", state: "active", areas: ["Garza, TX"], until: "2026-12-27T23:00:00Z" });
  desk.setContext({ warningsInEffect: true });
  const warnMsgs = [...messages, toolMsg("nws_active_alerts", { ok: true, alerts: [{ id: "svr-1", event: "Severe Thunderstorm Warning", areaDesc: "Lubbock, TX; Crosby, TX", until: "2026-12-27T22:45:00Z" }, { id: "svr-2", event: "Severe Thunderstorm Warning", areaDesc: "Garza, TX", until: "2026-12-27T23:00:00Z" }], fetchedAt: "2026-12-27T22:15:00Z" })];
  const table = { slot: "right", kicker: "In effect now", title: "Warnings near Lubbock", blocks: [{ type: "alert", event: "Severe Thunderstorm Warning", detail: "2 in effect" }, { type: "table", columns: ["Counties", "Until"], rows: [["Lubbock, Crosby", "4:45 PM CT"], ["Garza", "5:00 PM CT"]] }], source: "NWS Lubbock", asOf: "4:15 PM CT", timeZone: "America/Chicago" };
  t += 30_000;
  const cw = await graphicTool({ met: "cheif", command, messages: warnMsgs, now: () => t }, { action: "set", spec: table, sources: ["nws_active_alerts"], alertIds: ["svr-1", "svr-2"] });
  check("warning summary table: Cheif's meteorologist, exact NWS name, cited alerts, local times", cw.ok, cw);
  const noCite = await graphicTool({ met: "cheif", command, messages: warnMsgs, now: () => t }, { action: "set", spec: { ...table, slot: "left" }, sources: ["nws_active_alerts"] });
  check("an alert name on a graphic without alertIds is refused", !noCite.ok && /cite that alert/.test(noCite.error), noCite);
  // Replay through the tool
  mode = "replay";
  desk.setContext({ mode: "replay", warningsInEffect: false });
  t += 30_000;
  const rp = await graphicTool(gale, { action: "set", spec: rainSpec, sources: ["nws_product"] });
  check("replay through the tool: live tool results are refused in a replay rehearsal", !rp.ok && /replay rehearsal/.test(rp.error), rp);
  const rp2 = await graphicTool({ ...gale, messages: [toolMsg("nws_product", { ...RAIN, mode: "replay" })] }, { action: "set", spec: rainSpec, sources: ["nws_product"] });
  check("... replay results are accepted and the graphic is a replay graphic", rp2.ok && desk.snapshot().graphics[0]?.mode === "replay", rp2);
}

// ---------------------------------------------------------------------------
console.log("\n6. Presenters: see graphics, point at them; the runner's scene hold");
{
  const layout = S.layoutGraphic(rainSpec, { scene: "Radar Wide" }).layout;
  const g = { slot: "right", layout, visible: true, title: "Since 7 AM CT Sunday", secondsLeft: 60 };
  check("crew_point target graphic:<slot> parses; a bad slot is refused", parseTarget("graphic:right").kind === "graphic" && parseTarget("graphic:middle").kind === "invalid");
  const plan = planGraphicPoint({ id: "p", who: "cheif", slot: "right", graphics: [g], home: HOME });
  const box = plan.ok ? { x: plan.req.spot.x, y: plan.req.spot.y, w: CREW_SIZE, h: CREW_SIZE } : null;
  check("Cheif points at the right card from beside it, never covering it or the fixed graphics", plan.ok && !V.overlaps(box, layout.rect) && !AVOID_ALWAYS.some((z) => V.overlaps(box, z)), plan);
  check("pointing at a slot with no graphic is refused", !planGraphicPoint({ id: "p", who: "gale", slot: "left", graphics: [g], home: { x: GALE_X, y: HOME.y } }).ok);
  check("pointing at a hidden graphic is refused", !planGraphicPoint({ id: "p", who: "cheif", slot: "right", graphics: [{ ...g, visible: false }], home: HOME }).ok);
  // crewPoint tool path with a mock hub
  const calls = [];
  const hub = async (c) => {
    calls.push(c);
    if (c === "voice.status") return { ok: true, status: 200, body: { onAir: "gale" } };
    if (c === "obs.program") return { ok: true, status: 200, body: { scene: "Quiet Weather" } };
    if (c === "graphics.list") return { ok: true, status: 200, body: { scene: "Quiet Weather", cameraLive: false, warningsInEffect: false, graphics: [{ ...g, layout: S.layoutGraphic(rainSpec, { scene: "Quiet Weather" }).layout }] } };
    if (c === "state.get") return { ok: true, status: 200, body: { live: [{ id: "crew" }], liveOverlayProps: { crew: {} }, tabs: { red: { overlays: ["crew"], explicitOff: [], overlayProps: {} } } } };
    if (c === "tab.stage" || c === "tab.go") return { ok: true, status: 200, body: {} };
    return { ok: false, status: 400, body: {} };
  };
  const cp = await crewPoint({ speaker: "gale", command: hub, newId: () => "pt-1" }, { target: "graphic:right", tab: "red" });
  check("crew_point graphic:right works on Quiet Weather (no map needed) and stages the crew point", cp.ok && cp.pointed && calls.includes("tab.go") && /right graphic/.test(cp.note), cp);
  const ol = await overlayList({ speaker: "gale", command: async (c) => (c === "graphics.list" ? hub(c) : c === "overlays.list" ? { ok: true, status: 200, body: { overlays: [{ id: "graphics", kind: "editorial", props: [] }, { id: "lower-third", kind: "editorial", props: [] }, { id: "camera", kind: "editorial", props: [] }] } } : hub(c)) });
  check("overlay_list shows presenters the graphics on air (read-only, with their point target)", ol.ok && ol.graphics?.[0]?.pointTarget === "graphic:right" && ol.meteorologistOverlays?.includes("graphics") && !ol.editorial.some((o) => o.id === "graphics"), ol);
  const st = await overlayStage({ speaker: "gale", command: async (c) => (c === "overlays.list" ? { ok: true, status: 200, body: { overlays: [{ id: "graphics", kind: "editorial", props: [] }] } } : hub(c)) }, { tab: "red", overlayId: "graphics", props: {} });
  check("presenters cannot stage the graphics layer (the meteorologists run it)", !st.ok && /on-air graphics/.test(st.error), st);
  // Scene hold
  const snap = { scene: "Radar Wide", cameraLive: false, warningsInEffect: false, graphics: [{ slot: "right", title: "Totals", secondsLeft: 40, layout }] };
  check("scene hold: Radar Wide -> Outlook would hide the right card, so the switch waits", /right graphic/.test(graphicsHoldReason(snap, "Outlook") ?? ""));
  check("scene hold: Radar Wide -> Warning Focus keeps it on screen, no hold", graphicsHoldReason(snap, "Warning Focus") === null);
  check("scene hold: nothing on air, no hold", graphicsHoldReason({ ...snap, graphics: [] }, "Outlook") === null);
  // The director's shot plan, live: a quiet line on Radar Wide would cut to Quiet Weather, where the right card would sit
  // under the next-risk card; it waits. A warning read cuts in anyway.
  let program = "Radar Wide";
  const scenesAsked = [];
  let recap = { mode: "live", syncClock: new Date(NOW).toISOString(), active: [] };
  const dhub = async (c, a) => {
    if (c === "obs.program") return { ok: true, status: 200, body: { scene: program } };
    if (c === "obs.scene") {
      scenesAsked.push(a.name);
      program = a.name;
      return { ok: true, status: 200, body: {} };
    }
    if (c === "graphics.list") return { ok: true, status: 200, body: { ...snap, scene: program } };
    if (c === "view.get") return { ok: true, status: 200, body: {} };
    if (c === "view.match") return { ok: true, status: 200, body: { targets: [] } };
    if (c === "cameras.queue") return { ok: true, status: 200, body: { entries: [] } };
    if (c === "radar.view") return { ok: true, status: 200, body: {} };
    return { ok: false, status: 400, body: {} };
  };
  let dt = 1_000_000;
  const director = createDirector({ hub: dhub, recap: async () => recap, now: () => dt, cfg: { sceneMinMs: 0 } });
  await director.onLineStart({ speaker: "gale", text: "A quiet evening across the country.", id: "l1" });
  check("shot plan: the cut that would hide the live right card waits (no scene change)", !scenesAsked.length && program === "Radar Wide", scenesAsked);
  dt += 30_000;
  recap = { ...recap, active: [{ id: "tor-9", key: "k9", event: "Tornado Warning", state: "active", counties: ["Coffee, AL"] }] };
  await director.onLineStart({ speaker: "cheif", text: "A Tornado Warning for Coffee County.", id: "l2", alertId: "tor-9" });
  check("shot plan: a warning read still cuts to Warning Focus (warnings win)", scenesAsked.includes("Warning Focus"), scenesAsked);
  const dsrc = readFileSync(join(ROOT, "lib/show-runner/director.mjs"), "utf8");
  const rsrc = readFileSync(join(ROOT, "lib/show-runner/runner.mjs"), "utf8");
  check("the director's shot plans and the scene policy both ask for the hold; a warning (force) skips it", /if \(!force\) \{[\s\S]*graphicsSceneHold\(admin, name\)/.test(dsrc) && /force \? null : await graphicsSceneHold\(hub, d\.scene\)/.test(rsrc));
}

// ---------------------------------------------------------------------------
console.log("\n7. Server render of every component");
{
  const tmp = mkdtempSync(join(tmpdir(), "derecho-graphics-"));
  const entry = join(tmp, "entry.tsx");
  writeFileSync(entry, `export { GraphicView, visibleGraphics } from "@/user/overlays/graphics/GraphicsOverlay";\nexport { overlays } from "@/user/overlays/registry";\n`);
  const outfile = join(tmp, "bundle.mjs");
  await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "node", outfile, jsx: "automatic", logLevel: "error", alias: { "@": ROOT }, loader: { ".css": "empty", ".json": "json" }, external: ["react", "react-dom", "react/jsx-runtime", "framer-motion", "socket.io-client", "us-atlas/*", "topojson-client"], nodePaths: [join(ROOT, "node_modules")] });
  writeFileSync(join(tmp, "package.json"), JSON.stringify({ type: "module" }));
  symlinkSync(join(ROOT, "node_modules"), join(tmp, "node_modules"), "dir");
  const M = await import(pathToFileURL(outfile).href);
  const reg = M.overlays.find((o) => o.id === "graphics");
  check("registry: graphics is editorial, on by default, self-animated, no props (drawn from the hub's record)", reg && reg.kind === "editorial" && reg.defaultLive === true && reg.selfAnimated === true && (reg.props ?? []).length === 0, reg);
  const all = {
    slot: "full",
    kicker: "Sample",
    title: "Every component",
    blocks: [
      { type: "stat", value: "72", unit: "mph", label: "Lubbock, TX", backdrop: "forest" },
      { type: "legend", items: [{ alertEvent: "Tornado Warning", count: "2" }, { category: "Slight" }] },
      { type: "chips", items: [{ text: "Reported", icon: "broadcast/hourly" }, { text: "Preliminary" }] },
      { type: "timeline", items: [{ time: "5 PM", text: "Storms reach Lubbock" }, { time: "7 PM", text: "Line moves east" }] },
    ],
    source: "SPC storm reports",
    asOf: "4:15 PM CT",
    timeZone: "America/Chicago",
  };
  const cards = [all, rainSpec, statSpec, watchSpec, { ...clone(rainSpec), blocks: [{ type: "table", columns: ["Counties", "Until"], rows: [["Lubbock", "4:45 PM CT"]] }, { type: "kv", rows: [{ label: "Peak gust", value: "72 mph" }] }, { type: "alert", event: "Flash Flood Warning", detail: "Until 4:45 PM CT" }] }, { slot: "band", kicker: "Watch for", blocks: [{ type: "chips", items: [{ text: "Damaging gusts", icon: "severe/damaging-wind" }] }], source: "SPC", asOf: "4:15 PM CT", timeZone: "America/Chicago" }];
  const html = [];
  for (const sp of cards) {
    const L = S.layoutGraphic(sp, { scene: sp.slot === "full" ? "Quiet Weather" : "Radar Wide" });
    if (!L.ok) {
      check(`layout for render (${sp.title ?? sp.kicker})`, false, L.error);
      continue;
    }
    html.push(renderToStaticMarkup(h(M.GraphicView, { entry: { id: "x", slot: sp.slot, spec: sp, layout: L.layout }, accent: true })));
  }
  const out = html.join("\n");
  check("every block type renders", ["stat", "legend", "chips", "timeline", "bars", "list", "table", "kv", "alert"].every((t) => out.includes(`data-block="${t}"`)), [...new Set([...out.matchAll(/data-block="(\w+)"/g)].map((m) => m[1]))]);
  check("the number backdrop is the dot matrix, tinted Forest", /data-part="number-backdrop" data-tint="forest"/.test(out) && out.includes('data-part="dot-matrix"'));
  check("the kicker carries the mint accent", out.includes("color:#4ADB94"));
  check("the alert pill is the official NWS colour with the exact name and textOn text", out.includes(`background:${nwsColor("Flash Flood Warning")}`) && /Flash Flood Warning/.test(out) && contrastRatio("#FFFFFF", nwsColor("Flash Flood Warning")) >= 4.5 && out.includes("color:#FFFFFF"));
  check("timeline times carry the zone", /5\s?PM\s?CT|5\u00A0PM\u00A0CT/.test(out));
  check("no drop shadow, gradient or glow on a graphic", !/box-shadow|linear-gradient|radial-gradient|drop-shadow/.test(out));
  check("text is drawn as text (markup in a string is escaped)", !renderToStaticMarkup(h(M.GraphicView, { entry: { id: "x", slot: "right", spec: rainSpec, layout: { ...S.layoutGraphic(rainSpec, {}).layout, parts: [{ part: "kicker", y: 24, text: "<b>x</b>" }] } } })).includes("<b>x</b>"));
  const muted = renderToStaticMarkup(h(M.GraphicView, { entry: { id: "x", slot: "right", spec: rainSpec, layout: S.layoutGraphic(rainSpec, {}).layout }, accent: false }));
  check("a second graphic's kicker is muted (one accent per view)", !muted.includes("color:#4ADB94") && muted.includes("color:#9EA7A4"));
  const sample = renderToStaticMarkup(h(M.GraphicView, { entry: { id: "x", slot: "right", spec: rainSpec, layout: S.layoutGraphic(rainSpec, {}).layout }, sample: true }));
  check("test and preview renders say Sample", sample.includes('data-part="sample"') && sample.includes(">Sample<"));
  {
    const band = { slot: "band", kicker: "Watch for", blocks: [{ type: "chips", items: [{ text: "Damaging gusts", icon: "severe/damaging-wind" }, { text: "Large hail", icon: "precipitation/hail" }, { text: "Isolated tornadoes", icon: "basics/tornado" }] }], source: "SPC Day 1 Outlook", asOf: "11:30 AM CT", timeZone: "America/Chicago" };
    const bl = S.layoutGraphic(band, { scene: "Split View" });
    const bandHtml = bl.ok ? renderToStaticMarkup(h(M.GraphicView, { entry: { id: "b", slot: "band", spec: band, layout: bl.layout }, sample: true })) : "";
    check("a band's Sample chip sits above the band's right end, never over its items or source line", bl.ok && /data-part="sample" style="position:absolute;right:-1px;top:-45px/.test(bandHtml), bandHtml.slice(0, 200));
  }
  const L = S.layoutGraphic(rainSpec, {}).layout;
  const snap = { scene: "Radar Wide", cameraLive: false, warningsInEffect: false, graphics: [{ id: "a", slot: "right", layout: L, spec: rainSpec }] };
  check("pages agree: every output decides visibility from the same snapshot (Radar Wide shows it, Outlook and Split View do not, /streamout follows the program scene)", M.visibleGraphics(snap, "Radar Wide").length === 1 && M.visibleGraphics(snap, "Outlook").length === 0 && M.visibleGraphics(snap, "Split View").length === 0 && M.visibleGraphics(snap, null).length === 1);
}

// ---------------------------------------------------------------------------
console.log("\n8. The real hub: graphics.set/list/clear and graphics:update to every page");
{
  const freePort = () => new Promise((r) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => r(p));
    });
  });
  const hubPort = await freePort();
  const dead = await freePort();
  const HUB = `http://127.0.0.1:${hubPort}`;
  let outs = "";
  const p = spawn(process.execPath, ["socket-server.mjs"], { cwd: ROOT, env: { PATH: process.env.PATH, SOCKET_PORT: String(hubPort), AGENT_API_KEY: "k", AGENT_ADMIN_KEY: "a", ALERT_SYNC_KEY: "sync", AGENT_MODE_ON_START: "on", CAMERAS_AUTO: "off", OBS_URL: `ws://127.0.0.1:${dead}`, VMIX_URL: `http://127.0.0.1:${dead}/api`, NEXT_PUBLIC_APP_URL: `http://127.0.0.1:${dead}`, VOICE_MODE: "off", GRAPHICS_MIN_INTERVAL_MS: "20000" }, stdio: ["ignore", "pipe", "pipe"] });
  p.stdout.on("data", (d) => (outs += d));
  p.stderr.on("data", (d) => (outs += d));
  const sockets = [];
  try {
    for (let i = 0; i < 100 && !outs.includes("Hub running"); i++) await sleep(100);
    const cmd = async (command, args = {}, key = "k") => {
      const r = await fetch(`${HUB}/agent/command`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ command, args }) });
      const body = await r.json().catch(() => ({}));
      return { ok: r.ok && body.ok !== false, status: r.status, body };
    };
    const page = (name) =>
      new Promise((resolve) => {
        const s = ioClient(HUB, { transports: ["websocket"], reconnection: false });
        sockets.push(s);
        const got = [];
        s.on("graphics:update", (x) => got.push(x));
        s.on("connect", () => resolve({ s, got, name }));
      });
    const p7 = await page("/7");
    const pStream = await page("/streamout");
    await sleep(300);
    check("pages get the graphics snapshot on connect (empty)", p7.got.length >= 1 && p7.got.at(-1).graphics.length === 0 && pStream.got.at(-1).graphics.length === 0, p7.got.at(-1));
    const r = await cmd("graphics.set", { by: "gale-meteorologist", spec: rainSpec, sources: ["nws_product"] });
    await sleep(300);
    const a = p7.got.at(-1);
    const b = pStream.got.at(-1);
    check("graphics.set on the real hub: on air, and /7 and /streamout receive it", r.ok && a.graphics.length === 1 && a.graphics[0].slot === "right", { r, a });
    check("every page gets the identical record (spec and layout)", JSON.stringify(a.graphics) === JSON.stringify(b.graphics));
    const late = await page("/3");
    await sleep(300);
    check("a page that connects later starts with what is on air", late.got.at(-1)?.graphics?.[0]?.id === a.graphics[0].id);
    const lst = await cmd("graphics.list");
    check("graphics.list answers the same record", lst.ok && lst.body.graphics[0].id === a.graphics[0].id && lst.body.owner === "gale-meteorologist");
    const pace = await cmd("graphics.set", { by: "gale-meteorologist", spec: { ...clone(rainSpec), durationSeconds: 30 }, update: true });
    check("the hub enforces the pace (429)", !pace.ok && pace.status === 429, pace);
    const ill = await cmd("graphics.set", { by: "gale-meteorologist", spec: { ...clone(rainSpec), slot: "left", html: "<div/>" } });
    check("the hub re-checks the spec (raw HTML refused even if the tool is bypassed)", !ill.ok && ill.status === 400 && /unknown fields/.test(ill.body.error), ill);
    // A warning arrives through the alert sync: Cheif's meteorologist owns graphics now; the full panel yields.
    await cmd("graphics.clear", { by: "gale-meteorologist", slot: "right" });
    await sleep(200);
    const okFull = await cmd("graphics.set", { by: "gale-meteorologist", spec: { ...clone(statSpec), slot: "full" } });
    await sleep(200);
    check("the full panel goes up while no warning is in effect", okFull.ok && p7.got.at(-1).graphics[0]?.slot === "full", okFull);
    const data = ioClient(`${HUB}/data`, { auth: { token: "sync" }, transports: ["websocket"], reconnection: false });
    sockets.push(data);
    await new Promise((res) => data.on("connect", res));
    const sheet = { key: "LUB.TO.W.0042", id: "tor-42", event: "Tornado Warning", state: "active", counties: [{ label: "Lubbock, TX", area: "Lubbock, TX" }] };
    data.emit("data:alert.new", { type: "alert.new", id: "tor-42", event: "Tornado Warning", factSheet: sheet });
    await sleep(1500);
    check("a new warning on the real hub clears the full panel on every page", p7.got.at(-1).graphics.length === 0 && pStream.got.at(-1).graphics.length === 0 && late.got.at(-1).graphics.length === 0, p7.got.at(-1).graphics);
    const own = await cmd("graphics.list");
    check("... and graphics are Cheif's meteorologist's while it is in effect", own.body.owner === "cheif-meteorologist" && own.body.warningsInEffect === true, own.body);
    const wSpec = { slot: "right", kicker: "In effect now", title: "Tornado Warning for Lubbock", blocks: [{ type: "alert", event: "Tornado Warning" }], source: "NWS Lubbock", asOf: "4:15 PM CT", timeZone: "America/Chicago" };
    const wset = await cmd("graphics.set", { by: "cheif-meteorologist", spec: wSpec, alertIds: ["tor-42"] });
    await sleep(200);
    check("Cheif's meteorologist puts the warning graphic up, citing the warning", wset.ok && p7.got.at(-1).graphics[0]?.alertIds?.includes("tor-42"), wset);
    data.emit("data:alert.end", { type: "alert.end", id: "tor-42", event: "Tornado Warning", reason: "expired", factSheet: { ...sheet, state: "expired", status: "expire" } });
    await sleep(1500);
    check("stale clear on the real hub: the warning ended, the graphic is gone from every page", p7.got.at(-1).graphics.length === 0 && pStream.got.at(-1).graphics.length === 0, p7.got.at(-1).graphics);
  } finally {
    for (const s of sockets) s.close();
    p.kill();
  }
}

// ---------------------------------------------------------------------------
console.log("\n9. Agents: the meteorologists have graphic; instructions and skills teach it");
{
  const tools = (a) => readdirSync(join(ROOT, "agents", a, "agent", "tools"));
  check("both meteorologists have the graphic tool; presenters do not", ["cheif-meteorologist", "gale-meteorologist"].every((a) => tools(a).includes("graphic.ts")) && ["cheif-presenter", "gale-presenter"].every((a) => !tools(a).includes("graphic.ts")));
  const src = ["cheif", "gale"].map((m) => readFileSync(join(ROOT, `agents/${m}-meteorologist/agent/tools/graphic.ts`), "utf8"));
  check("each graphic tool is fixed to its own meteorologist and passes the session messages", /MET = "cheif"/.test(src[0]) && /MET = "gale"/.test(src[1]) && src.every((s) => /ctx\?\.messages/.test(s)));
  const ins = ["cheif", "gale"].map((m) => readFileSync(join(ROOT, `agents/${m}-meteorologist/agent/instructions.md`), "utf8"));
  check("instructions: the lower third and the graphic tool only", ins.every((s) => /Never drive any overlay but the lower third and your graphic tool/.test(s) && !/Never drive any overlay but the lower third, and never contact viewers/.test(s)));
  const sk = ["cheif", "gale"].map((m) => readFileSync(join(ROOT, `agents/${m}-meteorologist/agent/skills/briefing-writing/SKILL.md`), "utf8"));
  check("briefing-writing teaches the graphic tool (slots, limits, examples reference)", sk.every((s) => /`graphic`/.test(s) && /references\/on-air-graphics\.md/.test(s)));
  const ex = ["cheif", "gale"].map((m) => readFileSync(join(ROOT, `agents/${m}-meteorologist/agent/skills/briefing-writing/references/on-air-graphics.md`), "utf8"));
  check("4 worked examples: rainfall ranked list, what to watch, single stat, warning summary table", ex.every((s) => /Rainfall totals/.test(s) && /What to watch/.test(s) && /Single stat/.test(s) && /Warning summary table/.test(s)));
  // The worked examples' specs are valid and lay out.
  const specs = ex[0].match(/```json\n([\s\S]*?)```/g)?.map((b) => JSON.parse(b.replace(/```json\n|```/g, ""))) ?? [];
  check(`the ${specs.length} worked example specs are valid and fit their slots`, specs.length >= 4 && specs.every((x) => S.specProblem(x.spec) === null && S.layoutGraphic(x.spec, {}).ok), specs.map((x) => S.specProblem(x.spec) ?? (S.layoutGraphic(x.spec, {}).ok ? "ok" : S.layoutGraphic(x.spec, {}).error)));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log("Failures:\n" + failures.map((f) => `  - ${f}`).join("\n"));
  process.exit(1);
}
process.exit(0);
