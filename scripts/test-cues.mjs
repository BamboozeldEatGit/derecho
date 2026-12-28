#!/usr/bin/env node
// Broadcast cues and the on-air state (lib/broadcast/, socket-server.mjs).
//
//  1. visual: shape, defaults by line type, presenter-only cues
//  2. the show state merge (the props bug): a page's older copy never overwrites a newer change
//  3. the cue desk: "same" keeps the picture, refusals, ownership, scene hold, warning hold
//  4. end to end through the real hub, an OBS stand-in and a page client that draws the way
//     app/[inputNumber] does (lib/overlays/output.mjs) and reports what it drew:
//     lines without a visual are refused on every path; a cue applies when its line STARTS,
//     not when it is queued; a locked sequence switches per line; a refused cue still airs
//     the line and is reported; a props edit changes the rendered overlay; the on-air state
//     matches what the page drew.
//
// Usage: npm run test:cues

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
import { io as ioClient } from "socket.io-client";
import { WebSocketServer } from "ws";
import { parseVisual, defaultVisual, forPresenter, describeVisual } from "../lib/broadcast/visual.mjs";
import { createCueDesk } from "../lib/broadcast/cue-desk.mjs";
import { buildOnAir, diffOnAir, formatOnAir } from "../lib/broadcast/onair.mjs";
import { mergeBrowserState, isOutputPath } from "../lib/hub-state.mjs";
import { effectiveOutput, compareRendered, renderReport } from "../lib/overlays/output.mjs";
import { speakLine } from "../lib/presenters/speak.mjs";
import { briefPresenter } from "../lib/broadcast/brief.mjs";
import { createSegmentBank } from "../lib/show-runner/segment-bank.mjs";
import { defaultSceneRules, effectiveSceneRules, checkSceneRule, focusWarning, focusValues, resolveRequired, enforceRule, ruleProblem, ruleStatus, forbiddenIds, stashOf, restoreStash, describeRule } from "../lib/scenes/scene-rules.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const AGENT_KEY = "k";
const ADMIN_KEY = "a";
const SYNC_KEY = "sync";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
    console.log(`  \u2717 ${name}${detail !== undefined ? ` -- ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 900)}` : ""}`);
  }
}
async function throwsWith(fn, re) {
  try {
    await fn();
    return false;
  } catch (e) {
    return re.test(String(e?.message ?? e));
  }
}
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// ---------------------------------------------------------------------------
console.log("\n1. visual: shape and defaults");
{
  check("missing visual is a schema error with a short reason", /visual: missing/.test(parseVisual(undefined).error ?? ""));
  check("empty visual is refused", !parseVisual({}).ok);
  check("unknown fields are refused", /unknown field "colour"/.test(parseVisual({ colour: "red" }).error ?? ""));
  check('"same" cannot go with changes', !parseVisual({ same: true, scene: "Outlook" }).ok);
  check('"same" (or {same:true}) is a valid cue that changes nothing', parseVisual("same").ok && parseVisual({ same: true }).cue.same === true);
  check("a scene must be a Derecho scene", !parseVisual({ scene: "Weather Wall" }).ok && parseVisual({ scene: "Warning Focus" }).ok);
  check("overlays take on/off only", !parseVisual({ overlays: { bug: "maybe" } }).ok && parseVisual({ overlays: { bug: "off", crew: "on" } }).cue.overlays.bug === "off");
  check("props are per overlay objects", !parseVisual({ props: { bug: "white" } }).ok && parseVisual({ props: { bug: { variant: "white" } } }).ok);
  check("a lower third over 48 characters is refused", !parseVisual({ lowerThird: "x".repeat(49) }).ok);
  check("spc shorthands: day2, md:<n>, clear", parseVisual({ spc: "day2" }).cue.spc.layer === "day2" && parseVisual({ spc: "md:1234" }).cue.spc.focus === "md:1234" && parseVisual({ spc: "clear" }).cue.spc.action === "clear");
  const w = defaultVisual("warning", { alertId: "urn:tw1", event: "Tornado Warning", place: "Coffee County" });
  check("warning default: Warning Focus on that alert + alert box pinned + lower third", w.scene === "Warning Focus" && w.radar === "warning:urn:tw1" && w.overlays["alert-box"] === "on" && w.props["alert-box"].alertId === "urn:tw1" && w.lowerThird.headline === "Tornado Warning for Coffee County");
  check("count / recap default: Radar Wide + counter", defaultVisual("counts").scene === "Radar Wide" && defaultVisual("recap").overlays["alert-counter"] === "on");
  check("SPC default: Outlook", defaultVisual("outlook").scene === "Outlook" && defaultVisual("next-risk", { nextRiskDay: 3 }).spc.layer === "day3");
  check("handoff default: crew", defaultVisual("handoff").overlays.crew === "on");
  check("quiet default: Quiet Weather (same while warnings are in effect)", defaultVisual("about").scene === "Quiet Weather" && defaultVisual("about", { warningsInEffect: true }).same === true);
  check("forPresenter drops the meteorologists' parts", !forPresenter(w).lowerThird && forPresenter(w).scene === "Warning Focus");
  check("every default parses", ["warning", "counts", "recap", "radar", "watches", "outlook", "discussions", "next-risk", "handoff", "reentry", "about", "safety", "forecast", "line"].every((k) => parseVisual(defaultVisual(k, { alertId: "x" })).ok));
  check("describeVisual is plain words", describeVisual(w).includes("scene Warning Focus") && describeVisual({ same: true }) === "same picture");
}

// ---------------------------------------------------------------------------
console.log("\n2. Show state merge (the props bug)");
{
  check("output pages are recognised (they never push state)", ["/7", "/1", "/streamout", "/scene/split", "/voice"].every(isOutputPath) && !["/", "/controls", "/settings"].some(isOutputPath));
  const base = { hubRev: 5, live: [{ id: "lower-third", enabled: true }], liveOverlayProps: { "lower-third": { headline: "Old" }, bug: { variant: "default" } }, previewTabs: { green: { overlays: [] } }, obsActiveSceneUuid: "a" };
  const hub = { ...base, hubRev: 6, liveOverlayProps: { ...base.liveOverlayProps, "lower-third": { headline: "New from the hub" } } };
  // a page's copy based on rev 5, which only changed its scene field
  const page = { ...base, obsActiveSceneUuid: "b" };
  const m = mergeBrowserState(hub, page, (r) => (r === 5 ? base : null));
  check("a browser update based on an older rev keeps the hub's newer props (the lost edit)", m.mode === "merged" && m.state.liveOverlayProps["lower-third"].headline === "New from the hub" && m.state.obsActiveSceneUuid === "b");
  const op = { ...base, liveOverlayProps: { ...base.liveOverlayProps, bug: { variant: "white" } } };
  const m2 = mergeBrowserState(hub, op, (r) => (r === 5 ? base : null));
  check("what that browser did change is taken, per overlay (operator's bug edit + hub's lower third)", m2.state.liveOverlayProps.bug.variant === "white" && m2.state.liveOverlayProps["lower-third"].headline === "New from the hub");
  const m3 = mergeBrowserState(hub, { ...page, hubRev: 1 }, () => null);
  check("too old to merge: the hub keeps the show", m3.mode === "stale" && m3.state.liveOverlayProps["lower-third"].headline === "New from the hub");
  const m4 = mergeBrowserState(hub, { ...op, hubRev: 6 }, () => null);
  check("a browser on the current rev is taken as it is", m4.mode === "current" && m4.state.liveOverlayProps.bug.variant === "white");
}

// ---------------------------------------------------------------------------
console.log("\n3. Cue desk (unit)");
{
  let t = 1_000_000;
  const log = [];
  let program = "Radar Wide";
  const live = { on: new Set(["radar", "bug", "crew"]), props: {} };
  const mk = () =>
    createCueDesk({
      now: () => t,
      sceneMinMs: 20_000,
      programScene: () => program,
      setScene: async (n) => ((program = n), log.push(["scene", n]), { ok: true }),
      setRadar: async (target) => (log.push(["radar", target]), target === "warning:gone" ? { ok: false, error: "No warning in effect" } : { ok: true }),
      setSpc: async (a) => (log.push(["spc", a.layer]), { ok: true }),
      checkLive: ({ id, props }) => (id === "nope" ? `Unknown overlay "${id}"` : props?.bogus ? `Unknown prop key "bogus" for overlay ${id}` : null),
      applyLive: (c) => {
        for (const id of c.on) live.on.add(id);
        for (const id of c.off) live.on.delete(id);
        for (const [id, p] of Object.entries(c.props)) live.props[id] = { ...(live.props[id] ?? {}), ...p };
        log.push(["live", c]);
        return { ok: true };
      },
      lowerThird: async (lt) => (log.push(["lt", lt.headline]), { ok: true }),
      graphic: async () => ({ ok: true, slot: "right" }),
    });
  const d = mk();
  const before = log.length;
  const r0 = await d.apply({ same: true }, { by: "gale", lineId: "x" });
  check('"same" changes nothing at all', r0.same && log.length === before && r0.applied.length === 0);
  d.register("l1", { scene: "Outlook", spc: { action: "layer", layer: "day1" } }, { by: "gale", speaker: "gale" });
  check("registering a cue changes nothing yet (not at queue time)", program === "Radar Wide" && log.length === before && d.pendingCount() === 1);
  t += 30_000;
  const r1 = await d.onLineStart({ id: "l1", priority: "normal" });
  check("at the line's start: scene and Outlook layer applied", program === "Outlook" && r1.applied.includes("scene Outlook") && r1.applied.includes("spc day1"), r1);
  t += 5_000;
  const r2 = await d.apply({ scene: "Radar Wide", props: { nope: { a: 1 }, bug: { bogus: 1 } }, overlays: { "alert-counter": "on" } }, { by: "gale", lineId: "l2" });
  check("scene hold: a switch 5 s after the last is refused with the wait", program === "Outlook" && r2.refused.some((x) => x.part === "scene" && /Scene hold/.test(x.reason)), r2.refused);
  check("unknown overlay and unknown prop refused; the rest (counter on) still applied", r2.refused.some((x) => /Unknown overlay/.test(x.reason)) && r2.refused.some((x) => /Unknown prop key "bogus"/.test(x.reason)) && live.on.has("alert-counter"));
  const refusals = d.refusalsFor("gale-presenter");
  check("the speaker gets the refusals once (refusedCues), then they are cleared", refusals.length === 3 && d.refusalsFor("gale-presenter").length === 0, refusals);
  const P = (v) => parseVisual(v).cue;
  const r3 = await d.apply(P({ lowerThird: "Heavy rain moving over Orlando", props: { "lower-third": { headline: "x" } }, graphic: "clear" }), { by: "gale", lineId: "l3" });
  check("presenters: lower third and graphics refused (the meteorologists own them)", r3.refused.filter((x) => /meteorologists/.test(x.reason)).length === 3, r3.refused);
  const r4 = await d.apply(P({ lowerThird: "Heavy rain moving over Orlando" }), { by: "gale-meteorologist", lineId: "l4" });
  check("a meteorologist's cue sets the lower third", r4.applied.some((a) => /lower third "Heavy rain/.test(a)), r4);
  // a warning holds the screen
  t += 60_000;
  await d.onLineStart({ id: "w1", priority: "urgent" });
  const r5 = await d.apply({ scene: "Quiet Weather" }, { by: "gale", lineId: "g1" });
  check("while a warning is read, a presenter's cue cannot take the screen off it", r5.refused.some((x) => x.part === "scene" && /warning is being read/.test(x.reason)), r5.refused);
  d.onLineEnd({ id: "w1" });
  const r6 = await d.apply({ scene: "Warning Focus", radar: "warning:gone" }, { by: "cheif", priority: "urgent", lineId: "w2" });
  check("an urgent line forces Warning Focus past the hold; a radar target that ended is refused", r6.applied.includes("scene Warning Focus") && r6.refused.some((x) => x.part === "radar"), r6);
  // brief refs
  const reg = d.registerBrief({ scene: "Outlook", lowerThird: "Storms building over Kansas" }, "gale-meteorologist");
  check("a meteorologist's briefing cue is registered with a ref", reg.ok && /^b/.test(reg.ref));
  check("only meteorologists register briefing cues", !d.registerBrief({ scene: "Outlook" }, "gale").ok);
  t += 30_000;
  const r7 = await d.apply({ brief: reg.ref }, { by: "gale", lineId: "b1" });
  check("a presenter's {brief: ref} applies the briefing's cue with the meteorologist's authority (lower third allowed)", r7.applied.some((a) => /lower third "Storms building/.test(a)) && program === "Outlook", r7);
  const r8 = await d.apply({ brief: reg.ref }, { by: "gale", lineId: "b2" });
  check("the next line with the same ref keeps the picture (applied once)", r8.same === true);
  const r9 = await d.apply({ brief: "nope" }, { by: "gale", lineId: "b3" });
  check("an unknown ref is refused (the line still airs)", r9.refused.some((x) => x.part === "brief"));
  d.register("dropme", { scene: "Standby" }, { by: "gale" });
  d.drop("dropme");
  check("a dropped line's cue never applies", (await d.onLineStart({ id: "dropme" })) === null);
}

// ---------------------------------------------------------------------------
console.log("\n4. On-air state (unit)");
{
  const state = { live: [{ id: "lower-third", enabled: true }, { id: "crew", enabled: true }], liveOverlayProps: { "lower-third": { headline: "Damaging winds pushing into Lubbock", details: "Lubbock County, TX" }, crew: { cheifExpression: "determined" } } };
  const schema = [{ id: "lower-third", kind: "editorial", props: [] }, { id: "crew", kind: "editorial", props: [] }, { id: "bug", kind: "data", props: [] }];
  const a = buildOnAir({ state, schema, program: "Radar Wide", obsConnected: true, sceneForMs: 40_000, alertData: null, graphics: { graphics: [] }, view: {}, voice: { onAir: "cheif" }, rendered: null, renderedAt: null, pendingCues: 0, nowMs: Date.now(), rev: 3 });
  check("lists the scene, every overlay on/off with props, the lower third text", a.scene.program === "Radar Wide" && a.overlays.bug.on === false && a.overlays.crew.props.cheifExpression === "determined" && a.lowerThird.headline === "Damaging winds pushing into Lubbock");
  const b = buildOnAir({ state: { ...state, live: [...state.live, { id: "bug", enabled: true }], liveOverlayProps: { ...state.liveOverlayProps, "lower-third": { headline: "Hail over Amarillo" } } }, schema, program: "Warning Focus", obsConnected: true, sceneForMs: 1000, alertData: null, graphics: { graphics: [] }, view: {}, voice: {}, rendered: null, renderedAt: null, pendingCues: 0, nowMs: Date.now(), rev: 4 });
  const ch = diffOnAir(a, b);
  check("what changed since the last look, in short lines", ch.includes("scene Radar Wide -> Warning Focus") && ch.includes("bug came on") && ch.some((c) => /lowerThird .*Hail over Amarillo/.test(c)), ch);
  const txt = formatOnAir(b, { changes: ch, refused: [{ part: "scene", reason: "Scene hold" }] });
  check("the runner's message block names the screen, the changes and the refused cues", /\[On air now\] scene Warning Focus/.test(txt) && /Changed since your last look/.test(txt) && /Cues refused/.test(txt));
  const rep = renderReport({ path: "/6", inputKey: "u", active: true, overlays: [{ id: "lower-third", props: { headline: "Hail over Amarillo" } }] });
  const cmp = compareRendered({ live: [{ id: "lower-third", enabled: true }], liveOverlayProps: { "lower-third": { headline: "Hail over Amarillo" } } }, rep);
  const bad = compareRendered({ live: [{ id: "lower-third", enabled: true }], liveOverlayProps: { "lower-third": { headline: "Something else" } } }, rep);
  check("rendered vs master: match and mismatch are told apart", cmp.matches && !bad.matches && bad.propsDiffer.includes("lower-third"));
}

// ---------------------------------------------------------------------------
console.log("\n5. Every queued line needs a visual (tool and runner paths)");
{
  const sent = [];
  const command = async (c, a) => (sent.push([c, a]), { ok: true, status: 200, body: { ok: true, id: "v1" } });
  check("speak (presenters) without visual: refused before anything is sent, with the reason", await throwsWith(() => speakLine({ speaker: "gale", command }, { text: "Hello." }), /visual: missing.*Call speak again once/) && sent.length === 0);
  check("speak lines[] item without visual: refused", await throwsWith(() => speakLine({ speaker: "gale", command }, { text: "One.", visual: { same: true }, lines: [{ text: "Two." }] }), /lines\[0\]\.visual: missing/) && !sent.some((x) => x[0] === "voice.sequence"));
  check("brief_presenter (meteorologists) without visual: refused", await throwsWith(() => briefPresenter({ met: "gale", command, send: async () => ({ ok: true }) }, { text: "x", priority: "queued" }), /visual: missing.*brief_presenter again once/));
  const bank = createSegmentBank({ minSeconds: 1, targetSeconds: 10 });
  let bankErr = null;
  try {
    bank.add({ speaker: "gale", mode: "live", kind: "recap", lines: [{ text: "x", audio: { audioBase64: "eA==" }, durationMs: 1000 }] });
  } catch (e) {
    bankErr = e.message;
  }
  check("segment bank (the writer's lines) refuses a line without a visual", /needs a visual/.test(bankErr ?? ""));
  const tools = ["cheif-presenter", "gale-presenter"].map((a) => readFileSync(join(ROOT, `agents/${a}/agent/tools/speak.ts`), "utf8"));
  check("both speak tools require visual on the line and on each lines[] item (zod)", tools.every((s) => (s.match(/visual: visualSchema/g) ?? []).length === 2));
  const briefs = ["cheif-meteorologist", "gale-meteorologist"].map((a) => readFileSync(join(ROOT, `agents/${a}/agent/tools/brief_presenter.ts`), "utf8"));
  check("both brief_presenter tools require visual (zod)", briefs.every((s) => /visual: visualSchema,/.test(s)));
  const crew = ["cheif-presenter", "gale-presenter", "cheif-meteorologist", "gale-meteorologist"];
  check("all four crew agents have on_air_state", crew.every((a) => /onAirFor\(agentHubCommand, AGENT\)/.test(readFileSync(join(ROOT, `agents/${a}/agent/tools/on_air_state.ts`), "utf8"))));
  check("all four crew agents have the broadcast skill and a pointer to it in instructions.md", crew.every((a) => readFileSync(join(ROOT, `agents/${a}/agent/skills/broadcast/SKILL.md`), "utf8").length > 500 && /skill broadcast/i.test(readFileSync(join(ROOT, `agents/${a}/agent/instructions.md`), "utf8"))));
}

// ---------------------------------------------------------------------------
// End to end: hub + OBS stand-in + a page client
// ---------------------------------------------------------------------------
console.log("\n4b. Scene rules (unit): required / forbidden components per scene");
{
  const SR_SCHEMA = [
    { id: "radar", props: [{ key: "view", type: "select", options: [{ value: "national" }] }, { key: "focusAlert", type: "string" }] },
    { id: "bug", props: [{ key: "variant", type: "select", options: ["default", "white"].map((value) => ({ value })) }] },
    { id: "alert-counter", props: [] },
    { id: "alert-box", props: [{ key: "alertId", type: "string" }] },
    { id: "lower-third", props: [{ key: "headline", type: "string" }, { key: "details", type: "string" }, { key: "alertType", type: "select", options: [{ value: "none" }, { value: "Tornado Warning" }] }, { key: "timeZone", type: "select", options: [{ value: "auto" }, { value: "America/Chicago" }] }, { key: "showTime", type: "boolean" }] },
    { id: "graphics", props: [] },
    { id: "camera", props: [{ key: "sourceId", type: "string" }, { key: "cameraId", type: "string" }] },
    { id: "crew", props: [] },
  ];
  const defs = defaultSceneRules();
  check("every Derecho scene has a rule; the defaults are the ones asked for", Object.keys(defs).length === 7 && defs["Radar Wide"].required.map((e) => e.id).join() === "bug,alert-counter" && defs["Warning Focus"].required.map((e) => e.id).join() === "bug,alert-counter,alert-box,lower-third" && defs["Split View"].required.map((e) => e.id).join() === "bug,lower-third,crew" && defs["Multi-Cam"].required.map((e) => e.id).join() === "bug,lower-third" && defs["Outlook"].required.map((e) => e.id).join() === "bug" && defs["Quiet Weather"].required.map((e) => e.id).join() === "bug,crew" && defs.Standby.forbidden[0] === "*");
  check("Warning Focus pins the alert box and the lower third to the focused warning (bindings, not values)", defs["Warning Focus"].required.find((e) => e.id === "alert-box").props.alertId === "$focus.alertId" && defs["Warning Focus"].required.find((e) => e.id === "lower-third").props.headline === "$focus.nameUntil");
  const eff = effectiveSceneRules({}, SR_SCHEMA);
  check("the defaults pass the registry check", eff.problems.length === 0, eff.problems);
  check("a rule naming an unknown overlay is refused with the reason", /not an overlay/.test(checkSceneRule("Outlook", { required: [{ id: "legend" }] }, SR_SCHEMA).problems?.[0] ?? ""));
  check("an unknown prop, a bad literal and an unknown binding are refused", !checkSceneRule("Outlook", { required: [{ id: "bug", props: { colour: "x" } }] }, SR_SCHEMA).ok && !checkSceneRule("Outlook", { required: [{ id: "bug", props: { variant: "pink" } }] }, SR_SCHEMA).ok && !checkSceneRule("Outlook", { required: [{ id: "alert-box", props: { alertId: "$focus.colour" } }] }, SR_SCHEMA).ok);
  check("required + forbidden on one overlay is refused; a component hidden on the scene's output cannot be required", !checkSceneRule("Outlook", { required: [{ id: "bug" }], forbidden: ["bug"] }, SR_SCHEMA).ok && /hidden on this scene's output/.test(checkSceneRule("Multi-Cam", { required: [{ id: "camera" }] }, SR_SCHEMA).problems?.[0] ?? ""));
  check("a saved rule with problems is not used: the default stays, the problem is said", (() => {
    const e = effectiveSceneRules({ Outlook: { required: [{ id: "nope" }] } }, SR_SCHEMA);
    return e.rules.Outlook.required[0].id === "bug" && e.problems.some((p) => /nope/.test(p));
  })());
  const until = Date.now() + 3600_000;
  const data = {
    mode: "live",
    status: { state: "ok", mode: "live", lastSuccessAt: new Date().toISOString() },
    counter: { items: [] },
    bug: { time: new Date().toISOString(), rate: 1 },
    ticker: { items: [{ id: "urn:tw1", key: "KTAE.TO.W.0001", event: "Tornado Warning", areas: ["Coffee, AL"], place: "Coffee, AL", until: new Date(until).toISOString() }] },
    box: { queue: [] },
    warnings: { items: [{ id: "urn:tw1", key: "KTAE.TO.W.0001", event: "Tornado Warning", tier: "short-fused-warning", severity: "Extreme", until: new Date(until).toISOString(), polygons: [[[-86, 31.2], [-85.8, 31.2], [-85.8, 31.4], [-86, 31.2]]] }] },
  };
  const fw = focusWarning({ alertData: data, alertDataAt: Date.now(), nowMs: Date.now() });
  const fv = focusValues(fw.warning, data);
  const localEnd = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(until));
  check("the focused warning's values come from the data: exact NWS name + county-local end time", fv.values.alertId === "urn:tw1" && fv.values.nameUntil === `Tornado Warning until ${localEnd} CT` && fv.values.place === "Coffee, AL" && fv.values.timeZone === "America/Chicago" && fv.values.alertType === "Tornado Warning", fv);
  const rule = eff.rules["Warning Focus"];
  const res = resolveRequired(rule, fv);
  const st0 = { live: [{ id: "radar", enabled: true }], liveOverlayProps: { radar: {} } };
  const e1 = enforceRule(st0, rule, res, { schema: SR_SCHEMA, defaultsOf: () => ({}) });
  check("enforce: Warning Focus turns on bug, counter, alert box (pinned) and lower third (filled) in one change", e1.changed && ["bug", "alert-counter", "alert-box", "lower-third"].every((id) => e1.state.live.some((x) => x.id === id && x.enabled)) && e1.state.liveOverlayProps["alert-box"].alertId === "urn:tw1" && e1.state.liveOverlayProps["lower-third"].headline === fv.values.nameUntil && e1.empty.length === 0, e1);
  check("enforce is idempotent (no change the second time)", !enforceRule(e1.state, rule, res, { schema: SR_SCHEMA, defaultsOf: () => ({}), filled: e1.filled }).changed);
  check("ruleProblem: turning a required component off, a forbidden one on, or a locked prop is refused", /requires alert-counter/.test(ruleProblem("Warning Focus", rule, res, { id: "alert-counter", on: false }, SR_SCHEMA) ?? "") && /holds lower-third headline/.test(ruleProblem("Warning Focus", rule, res, { id: "lower-third", props: { headline: "Something else" } }, SR_SCHEMA) ?? "") && /forbids it/.test(ruleProblem("Standby", eff.rules.Standby, [], { id: "bug", on: true }, SR_SCHEMA) ?? "") && ruleProblem("Warning Focus", rule, res, { id: "camera", on: true }, SR_SCHEMA) === null);
  const st = ruleStatus(rule, SR_SCHEMA);
  check("ruleStatus: required / forbidden / free per overlay", st.bug === "required" && st["lower-third"] === "required" && st.camera === "free" && ruleStatus(eff.rules.Standby, SR_SCHEMA).crew === "forbidden");
  // the warning ends: nothing invented, what we filled comes back off
  const fv0 = focusValues(null, data);
  const res0 = resolveRequired(rule, fv0);
  const e2 = enforceRule(e1.state, rule, res0, { schema: SR_SCHEMA, defaultsOf: () => ({ headline: "", alertId: "" }), filled: e1.filled });
  check("no focused warning: lower third required-but-empty and our stale fill comes off; the box goes back to its queue", !e2.state.live.some((x) => x.id === "lower-third") && e2.state.liveOverlayProps["alert-box"].alertId === "" && e2.empty.some((x) => x.id === "lower-third" && !x.partial) && e2.empty.some((x) => x.id === "alert-box" && x.partial), e2);
  check("an incomplete fill locks nothing (a meteorologist's own lower third is allowed)", res0.find((r) => r.id === "lower-third").locked.length === 0 && ruleProblem("Warning Focus", rule, res0, { id: "lower-third", props: { headline: "Hail near Enterprise" } }, SR_SCHEMA) === null);
  // Split View: fills only when the meteorologists have none
  const sv = eff.rules["Split View"];
  const resSv = resolveRequired(sv, fv);
  const e3 = enforceRule({ live: [{ id: "lower-third", enabled: true }], liveOverlayProps: { "lower-third": { headline: "Hail near Enterprise" } } }, sv, resSv, { schema: SR_SCHEMA, defaultsOf: () => ({}) });
  check("Split View (fill if-empty): the meteorologist's lower third is kept, not overwritten", e3.state.liveOverlayProps["lower-third"].headline === "Hail near Enterprise" && resSv.find((r) => r.id === "lower-third").locked.length === 0);
  // Standby: everything off, and the show comes back after
  const live0 = { live: ["radar", "bug", "crew", "lower-third"].map((id) => ({ id, enabled: true })), liveOverlayProps: { bug: { variant: "white" }, "lower-third": { headline: "x" } } };
  const stash = stashOf(live0, forbiddenIds(eff.rules.Standby, SR_SCHEMA));
  const e4 = enforceRule(live0, eff.rules.Standby, [], { schema: SR_SCHEMA, defaultsOf: () => ({}) });
  const back = restoreStash(e4.state, stash, eff.rules["Radar Wide"], SR_SCHEMA);
  check("Standby forbids every overlay; leaving it brings the data overlays and crew back (not the lower third)", e4.state.live.length === 0 && back.restored.join() === "radar,bug,crew" && back.state.liveOverlayProps.bug.variant === "white" && !back.state.live.some((x) => x.id === "lower-third"));
  check("describeRule is plain words", /requires bug, alert-counter/.test(describeRule(eff.rules["Radar Wide"])) && /every overlay/.test(describeRule(eff.rules.Standby)));
  const fmt = formatOnAir(buildOnAir({ state: e1.state, schema: SR_SCHEMA, program: "Warning Focus", obsConnected: true, sceneForMs: 1000, alertData: null, graphics: {}, view: {}, voice: {}, rendered: null, renderedAt: null, pendingCues: 0, nowMs: Date.now(), rev: 1, sceneRules: { program: "Warning Focus", overlayRules: st, required: res.map((r) => ({ id: r.id, props: r.props, locked: r.locked })), forbidden: [], empty: [], refused: [] } }));
  check("the runner's on-air block names the scene's required components", /Scene Warning Focus requires bug, alert-counter, alert-box, lower-third \(don't cue them off\)/.test(fmt), fmt);
}

// ---------------------------------------------------------------------------
const SCENES_TOP_DOWN = ["Radar Wide", "Warning Focus", "Split View", "Multi-Cam", "Outlook", "Quiet Weather", "Standby"];
const uuidOf = (n) => "obs-" + n.toLowerCase().replace(/[^a-z]+/g, "-");
function startObsStub(port) {
  let program = "Radar Wide";
  const clients = new Set();
  const server = createServer((_q, s) => (s.writeHead(404), s.end()));
  const wss = new WebSocketServer({ server, handleProtocols: (p) => (p.has("obswebsocket.json") ? "obswebsocket.json" : false) });
  const emit = (eventType, eventData) => {
    for (const c of clients) if (c.identified) c.send(JSON.stringify({ op: 5, d: { eventType, eventIntent: 0xffff, eventData } }));
  };
  const handle = ({ requestType: t, requestData: d = {} }) => {
    const ok = (responseData = {}) => ({ requestStatus: { result: true, code: 100 }, responseData });
    if (t === "GetSceneList") return ok({ currentProgramSceneName: program, currentProgramSceneUuid: uuidOf(program), scenes: [...SCENES_TOP_DOWN].reverse().map((n, i) => ({ sceneIndex: i, sceneName: n, sceneUuid: uuidOf(n) })) });
    if (t === "GetCurrentProgramScene" || t === "GetCurrentPreviewScene") return ok({ sceneName: program, sceneUuid: uuidOf(program), currentProgramSceneName: program, currentProgramSceneUuid: uuidOf(program) });
    if (t === "SetCurrentProgramScene") {
      if (!SCENES_TOP_DOWN.includes(d.sceneName)) return { requestStatus: { result: false, code: 600, comment: "No scene" } };
      program = d.sceneName;
      emit("CurrentProgramSceneChanged", { sceneName: program, sceneUuid: uuidOf(program) });
      return ok();
    }
    if (/^(Start|Stop|Toggle)/.test(t)) return { requestStatus: { result: false, code: 500, comment: "stub" } };
    return ok({ inputs: [], sceneItems: [] });
  };
  wss.on("connection", (ws) => {
    clients.add(ws);
    ws.send(JSON.stringify({ op: 0, d: { obsWebSocketVersion: "5.5.0", rpcVersion: 1 } }));
    ws.on("message", (raw) => {
      let m;
      try {
        m = JSON.parse(raw);
      } catch {
        return;
      }
      if (m.op === 1 || m.op === 3) {
        ws.identified = true;
        ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }));
      } else if (m.op === 6) ws.send(JSON.stringify({ op: 7, d: { requestType: m.d.requestType, requestId: m.d.requestId, ...handle(m.d) } }));
      else if (m.op === 8) ws.send(JSON.stringify({ op: 9, d: { requestId: m.d.requestId, results: (m.d.requests || []).map((q) => ({ requestType: q.requestType, requestId: q.requestId, ...handle(q) })) } }));
    });
    ws.on("close", () => clients.delete(ws));
  });
  // setProgram: a switch made in OBS itself (the hub hears it as CurrentProgramSceneChanged)
  const setProgram = (name) => {
    program = name;
    emit("CurrentProgramSceneChanged", { sceneName: program, sceneUuid: uuidOf(program) });
  };
  return new Promise((r) => server.listen(port, "127.0.0.1", () => r({ close: () => new Promise((x) => (wss.close(), server.close(() => x()))), program: () => program, setProgram })));
}

// The overlays as the registry has them (ids, kinds and the props cues use; user/overlays/registry.ts).
const SCHEMA = {
  overlays: [
    { id: "radar", kind: "data", animation: { enter: 0, leave: 0 }, props: [{ key: "view", type: "select", default: "national", options: ["national", "southeast", "south-plains"].map((value) => ({ value })) }, { key: "focusAlert", type: "string", default: "" }] },
    { id: "bug", kind: "data", animation: { enter: 0, leave: 0 }, props: [{ key: "variant", type: "select", default: "default", options: ["default", "white", "ink", "mark"].map((value) => ({ value })) }] },
    { id: "alert-counter", kind: "data", animation: { enter: 0, leave: 0 }, props: [] },
    { id: "alert-box", kind: "data", animation: { enter: 0, leave: 0 }, props: [{ key: "alertId", type: "string", default: "" }] },
    { id: "lower-third", kind: "editorial", animation: { enter: 0, leave: 0 }, props: [{ key: "headline", type: "string", default: "" }, { key: "details", type: "string", default: "" }, { key: "alertType", type: "select", default: "none", options: [{ value: "none" }, { value: "Tornado Warning" }] }, { key: "icon", type: "select", default: "auto", options: [{ value: "auto" }] }, { key: "timeZone", type: "select", default: "auto", options: [{ value: "auto" }] }, { key: "showTime", type: "boolean", default: true }] },
    { id: "graphics", kind: "editorial", animation: { enter: 0, leave: 0 }, props: [] },
    { id: "crew", kind: "editorial", animation: { enter: 0, leave: 0 }, props: [{ key: "cheifExpression", type: "select", default: "auto", options: ["auto", "neutral", "determined", "worried"].map((value) => ({ value })) }, { key: "galeExpression", type: "select", default: "auto", options: ["auto", "neutral", "determined", "worried"].map((value) => ({ value })) }] },
  ],
};
{
  // keep this schema honest: every id and prop key above is in the real registry
  const reg = readFileSync(join(ROOT, "user/overlays/registry.ts"), "utf8");
  check("the test schema's overlay ids and prop keys are the registry's", SCHEMA.overlays.every((o) => reg.includes(`id: "${o.id}"`) && o.props.every((p) => reg.includes(`key: "${p.key}"`))));
}

const ALERT_DATA = () => ({
  version: 1,
  mode: "live",
  generatedAt: new Date().toISOString(),
  status: { state: "ok", lastSuccessAt: new Date().toISOString(), stale: false },
  counter: { visible: true, items: [{ event: "Tornado Warning", label: "Tornado Warnings", count: 2, tier: "short-fused-warning" }, { event: "Flood Warning", label: "Flood Warnings", count: 5, tier: "warning" }] },
  ticker: { items: [{ id: "urn:tw1", key: "KTAE.TO.W.0001", event: "Tornado Warning", tier: "short-fused-warning", areas: ["Coffee, AL"], until: new Date(Date.now() + 3600_000).toISOString(), untilLabel: "Until 5:15 PM CST" }] },
  box: { queue: [] },
  bug: { label: "4:12 PM", zone: "CT" },
  warnings: { items: [] },
  watches: { items: [] },
});

const BASE_LOOK = {
  preview: [],
  live: ["radar", "bug", "alert-counter", "alert-box", "graphics", "crew"].map((id) => ({ id, enabled: true, offsetX: 0, offsetY: 0 })),
  keybinds: {},
  previewOverlayProps: {},
  liveOverlayProps: { radar: { view: "national", focusAlert: "" }, bug: { variant: "default" }, crew: { cheifExpression: "auto", galeExpression: "auto" } },
  inputOverlayConfigs: {},
  broadcastMode: "obs",
  previewTabs: Object.fromEntries(["green", "yellow", "blue", "purple", "red"].map((id) => [id, { id, name: id, overlays: [], overlayProps: {}, nextSourceKey: null }])),
  activePreviewTab: "green",
};

async function main() {
  const mockPort = await freePort();
  const mock = createServer((req, res) => {
    if (req.url === "/api/overlays/schema") return res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(SCHEMA));
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => mock.listen(mockPort, "127.0.0.1", r));
  const obsPort = await freePort();
  const obs = await startObsStub(obsPort);
  const hubPort = await freePort();
  const HUB = `http://127.0.0.1:${hubPort}`;
  let out = "";
  const hub = spawn(process.execPath, ["socket-server.mjs"], {
    cwd: ROOT,
    env: {
      ...process.env,
      SOCKET_PORT: String(hubPort),
      AGENT_API_KEY: AGENT_KEY,
      AGENT_ADMIN_KEY: ADMIN_KEY,
      ALERT_SYNC_KEY: SYNC_KEY,
      AGENT_ALLOWED_SCENES: "Radar Wide,Warning Focus,Split View,Outlook,Quiet Weather",
      AGENT_LIVE_PATCH_ALLOW: "{}",
      AGENT_MODE_ON_START: "on",
      NEXT_PUBLIC_APP_URL: `http://127.0.0.1:${mockPort}`,
      OBS_URL: `ws://127.0.0.1:${obsPort}`,
      OBS_PASSWORD: "",
      VMIX_URL: `http://127.0.0.1:${await freePort()}/api`,
      VOICE_MODE: "dry-run",
      VOICE_ON_AIR: "gale",
      VOICE_DRY_RUN_MS_PER_WORD: "120",
      SCENE_MIN_SECONDS: "2",
      LOWER_THIRD_STATE_FILE: "off",
      LOWER_THIRD_MIN_INTERVAL_MS: "0",
      SCENE_MULTICAM_GUARD: "on",
      ELEVENLABS_API_KEY: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  hub.stdout.on("data", (d) => (out += d));
  hub.stderr.on("data", (d) => (out += d));
  const sockets = [];
  try {
    const t0 = Date.now();
    while (!out.includes("Hub running") && Date.now() - t0 < 10_000) await sleep(100);
    if (!out.includes("Hub running")) throw new Error(`hub did not start:\n${out}`);
    const cmd = (key, command, args = {}) =>
      fetch(`${HUB}/agent/command`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ command, args }) }).then(async (r) => ({ status: r.status, ok: r.ok, body: await r.json() }));
    // the agents' command function (lib/show-runner/tool-client agentHubCommand, pointed at this hub)
    const agentCommand = async (command, args) => {
      const r = await cmd(AGENT_KEY, command, args);
      return { ok: r.ok && r.body.ok !== false, status: r.status, body: r.body };
    };

    const events = [];
    const agentSock = ioClient(`${HUB}/agent`, { auth: { token: AGENT_KEY }, transports: ["websocket"], reconnection: false });
    sockets.push(agentSock);
    agentSock.on("agent.event", (e) => events.push({ ...e, at: Date.now() }));
    // alert data, as the alert sync publishes it
    const dataSock = ioClient(`${HUB}/data`, { auth: { token: SYNC_KEY }, transports: ["websocket"], reconnection: false });
    sockets.push(dataSock);
    await new Promise((r) => dataSock.once("connect", r));
    dataSock.emit("data:publish", ALERT_DATA());
    // the operator's page gives the hub its state once (docs/STREAM-OUTPUT.md), then closes
    const op = ioClient(HUB, { transports: ["websocket"], reconnection: false });
    sockets.push(op);
    await new Promise((r) => op.once("connect", r));
    op.emit("state:update", BASE_LOOK);
    await sleep(300);

    // The program page: draws like app/[inputNumber] (lib/overlays/output.mjs) for the OBS program scene and reports it.
    let pageState = null;
    let program = null;
    const page = ioClient(HUB, { transports: ["websocket"], reconnection: false });
    sockets.push(page);
    const drawn = () => {
      const key = program ? uuidOf(program) : null;
      return effectiveOutput(pageState ?? {}, key, { isActive: true });
    };
    const report = () => {
      if (!pageState || !program) return;
      const o = drawn();
      page.emit("render:report", { path: "/7", inputKey: uuidOf(program), active: true, hubRev: pageState.hubRev ?? null, overlays: o.live.map((x) => ({ id: x.id, phase: "entered", props: o.props[x.id] })) });
    };
    page.on("state:update", (s) => ((pageState = s), report()));
    page.on("obs:state", (s) => ((program = s?.programSceneName ?? program), report()));
    const tP = Date.now();
    while ((!pageState || !program) && Date.now() - tP < 8000) await sleep(100);
    check("hub, OBS stand-in and page client are up (program scene known)", !!pageState && program === "Radar Wide", { program, out: out.slice(-600) });

    const onAir = async (agent = "gale-presenter", o = {}) => {
      const r0 = await cmd(AGENT_KEY, "onair.state", { for: agent, ...o });
      if (!r0.body.onAir) throw new Error(`onair.state failed: ${JSON.stringify(r0.body)}`);
      return r0.body.onAir;
    };
    const waitFor = async (fn, ms = 8000) => {
      const t = Date.now();
      while (Date.now() - t < ms) {
        if (await fn()) return true;
        await sleep(100);
      }
      return false;
    };
    const startedAt = (id) => events.find((e) => e.type === "voice.started" && e.id === id)?.at ?? null;
    const appliedFor = (id) => events.find((e) => e.type === "cue.applied" && e.lineId === id) ?? null;

    // ---------------------------------------------------------------
    console.log("\n6. Hub: lines without a visual are refused on every path");
    let r = await cmd(AGENT_KEY, "voice.speak", { speaker: "gale", text: "No visual here." });
    check("voice.speak (agent) without visual -> 400 with the reason", r.status === 400 && r.body.schema === "visual" && /visual: missing/.test(r.body.error), r.body);
    r = await cmd(ADMIN_KEY, "voice.speak", { speaker: "gale", text: "Runner line, no visual." });
    check("voice.speak (runner, admin key) without visual -> 400", r.status === 400 && r.body.schema === "visual");
    r = await cmd(AGENT_KEY, "voice.sequence", { owner: "gale", lines: [{ speaker: "gale", text: "One.", visual: { same: true } }, { speaker: "gale", text: "Two." }] });
    check("voice.sequence with one line missing its visual -> 400 naming the line", r.status === 400 && r.body.line === 2 && /lines\[1\]\.visual/.test(r.body.error), r.body);
    r = await cmd(AGENT_KEY, "voice.speak", { speaker: "gale", text: "Bad visual.", visual: { colour: "red" } });
    check("a malformed visual -> 400", r.status === 400 && /unknown field/.test(r.body.error));
    check("nothing from the refused lines was queued", !events.some((e) => e.type === "voice.queued" && /No visual|Runner line|Bad visual/.test(e.text ?? "")));

    // ---------------------------------------------------------------
    console.log("\n7. A cue applies when its line STARTS, not when it is queued; \"same\" keeps state");
    const s0 = await onAir();
    const l1 = await speakLine({ speaker: "gale", command: agentCommand, cueWait: { waitMs: 0 } }, { text: `Filler before the cue ${"one two three four five six seven eight ".repeat(3)}end.`, visual: { same: true } });
    const l2 = await speakLine({ speaker: "gale", command: agentCommand, cueWait: { waitMs: 0 } }, { text: "Here is the outlook for tomorrow.", visual: { scene: "Outlook", spc: "day1", overlays: { "alert-counter": "off" } } });
    check("speak result: the cue is described and waits for its line, with the on-air state now", l2.ok && /scene Outlook/.test(l2.cue?.description ?? "") && l2.cue.appliesWhen === "this line starts" && l2.onAir?.scene?.program === "Radar Wide", l2);
    await sleep(400);
    let s1 = await onAir();
    check("queued but not started: nothing on screen changed yet", s1.scene.program === "Radar Wide" && s1.overlays["alert-counter"].on === true && obs.program() === "Radar Wide", { scene: s1.scene, counter: s1.overlays["alert-counter"] });
    const sameOk = await waitFor(async () => !!startedAt(l1.id));
    const s1b = await onAir();
    check('the "same" line started and changed nothing', sameOk && s1b.scene.program === "Radar Wide" && JSON.stringify(s1b.overlays) === JSON.stringify(s0.overlays) && appliedFor(l1.id)?.same === true);
    const got2 = await waitFor(async () => !!appliedFor(l2.id), 20_000);
    const ap2 = appliedFor(l2.id);
    check("the cue applied at its line's start (cue.applied after voice.started of that line)", got2 && startedAt(l2.id) && ap2.at >= startedAt(l2.id) && ap2.at >= startedAt(l1.id), { started: startedAt(l2.id), applied: ap2?.at });
    await waitFor(async () => (await onAir("gale-presenter", { look: false, consume: false })).scene.program === "Outlook", 3000);
    const s2 = await onAir();
    check("then the screen changed: OBS program Outlook, counter off, Outlook layer day1", obs.program() === "Outlook" && s2.scene.program === "Outlook" && s2.overlays["alert-counter"].on === false && s2.outlook?.layer === "day1", { obs: obs.program(), s: s2.scene, ol: s2.outlook });
    check("on-air state says what changed since the last look", (s2.changesSinceLastLook ?? []).some((c) => /scene Radar Wide -> Outlook/.test(c)) && s2.changesSinceLastLook.some((c) => /alert-counter went off/.test(c)), s2.changesSinceLastLook);

    // ---------------------------------------------------------------
    console.log("\n8. A props edit changes the rendered overlay (hub -> page), and the on-air state matches the page");
    await sleep(2100); // scene hold (SCENE_MIN_SECONDS=2 here)
    const l3 = await speakLine({ speaker: "gale", command: agentCommand, cueWait: { waitMs: 6000 } }, { text: "Two Tornado Warnings are in effect.", visual: { scene: "Radar Wide", overlays: { "alert-counter": "on" }, props: { bug: { variant: "white" }, crew: { galeExpression: "worried" }, "alert-box": { alertId: "urn:tw1" } } } });
    check("speak result after the line started: the cue's parts were applied", l3.cue?.status === "applied" && l3.cue.applied.some((a) => /bug props variant/.test(a)) && l3.cue.applied.some((a) => /alert-box props alertId/.test(a)), l3.cue);
    await waitFor(async () => drawn().props.bug?.variant === "white", 3000);
    const pd = drawn();
    check("the page draws the new props (bug white, Gale worried, alert box pinned to the warning)", pd.props.bug?.variant === "white" && pd.props.crew?.galeExpression === "worried" && pd.props["alert-box"]?.alertId === "urn:tw1", pd.props);
    await waitFor(async () => (await onAir("gale-presenter", { look: false, consume: false })).rendered?.matchesHub === true, 4000);
    const s3 = await onAir();
    check("on-air state = the page's drawing: rendered.matchesHub, same props", s3.rendered?.matchesHub === true && s3.overlays.bug.props.variant === pd.props.bug.variant && s3.crew.galeExpression === pd.props.crew.galeExpression, s3.rendered);
    check("on-air state names the alert the box shows and the counter values", s3.alertBox.on && s3.alertBox.showing?.alertId === "urn:tw1" && s3.alertBox.showing.name === "Tornado Warning" && s3.alertCounter.chips.some((c) => c.count === 2 && /Tornado/.test(c.label)), { box: s3.alertBox, counter: s3.alertCounter });
    // the race that lost edits: a page's older copy arrives right after the cue
    const stale = { ...pageState, hubRev: (pageState.hubRev ?? 1) - 3, liveOverlayProps: { ...pageState.liveOverlayProps, bug: { variant: "default" } }, sceneTransitionVideoEndedAt: Date.now() };
    const before = await onAir();
    const staleSock = ioClient(HUB, { transports: ["websocket"], reconnection: false });
    sockets.push(staleSock);
    await new Promise((r2) => staleSock.once("connect", r2));
    const baseOfStale = { ...stale, liveOverlayProps: { ...stale.liveOverlayProps } }; // what that page last saw (not the edit)
    void baseOfStale;
    // A copy based on an older rev that never saw the bug edit: it still has variant default and did not change it.
    staleSock.emit("state:update", { ...stale, liveOverlayProps: { ...stale.liveOverlayProps } });
    await sleep(500);
    const after = await onAir();
    check("a stale state:update from a browser does not undo the cue's props edit (the props bug)", before.overlays.bug.props.variant === "white" && after.overlays.bug.props.variant === "white" && drawn().props.bug?.variant === "white", { before: before.overlays.bug, after: after.overlays.bug });

    // ---------------------------------------------------------------
    console.log("\n9. A locked sequence switches per line");
    await sleep(2100);
    const seq = await speakLine({ speaker: "gale", command: agentCommand, cueWait: { waitMs: 0 } }, {
      text: "Three things to watch tonight.",
      visual: { scene: "Outlook", spc: "day1" },
      lines: [
        { text: "One, the warning on the map now.", visual: { scene: "Warning Focus", radar: "warning:urn:tw1" } },
        { text: "Two, the rain on the radar.", visual: { props: { crew: { galeExpression: "neutral" } } } },
        { text: "Three, the counter on screen.", visual: { same: true } },
      ],
      sequenceKind: "list",
    });
    check("sequence queued with one cue per line", seq.ok && seq.cues?.length === 4, seq);
    const ids = (seq.lines ?? []).map((l) => l.id);
    const seen = [];
    const tS = Date.now();
    let lastIdx = -1;
    while (Date.now() - tS < 40_000 && lastIdx < 3) {
      const idx = ids.findIndex((id, k) => k > lastIdx && appliedFor(id));
      if (idx > lastIdx) {
        lastIdx = idx;
        await sleep(150);
        const st = await onAir();
        seen.push({ line: idx + 1, scene: st.scene.program, expr: st.crew.galeExpression, started: startedAt(ids[idx]), applied: appliedFor(ids[idx])?.at });
      } else await sleep(80);
    }
    check("line 1 started: Outlook", seen[0]?.scene === "Outlook", seen);
    check("line 2 started: Warning Focus (its own cue, at its own start; the urgent read holds no scene here)", seen[1]?.scene === "Warning Focus" || appliedFor(ids[1])?.refused?.some((x) => x.part === "scene"), { seen, ap: appliedFor(ids[1]) });
    check("line 3 started: Gale's expression changed with it", seen[2]?.expr === "neutral", seen);
    check("line 4 (same) changed nothing", appliedFor(ids[3])?.same === true);
    check("each line's cue applied after that line started, in order", seen.every((x) => x.applied >= x.started) && seen.every((x, k) => k === 0 || x.started >= seen[k - 1].started), seen);

    // ---------------------------------------------------------------
    console.log("\n10. A refused cue still airs the line, logs it and the speaker gets the reason");
    await sleep(2100);
    const lr = await speakLine({ speaker: "gale", command: agentCommand, cueWait: { waitMs: 8000 } }, { text: "Here is the camera view.", visual: { scene: "Multi-Cam", props: { bug: { bogus: true } }, lowerThird: "Gale writes a lower third" } });
    const aired = await waitFor(async () => !!startedAt(lr.id), 10_000);
    const apr = appliedFor(lr.id);
    check("the line aired even though its cue was refused", aired && lr.ok, lr);
    check("refused: Multi-Cam not allowed, unknown prop, the lower third is the meteorologists'", apr?.refused?.some((x) => x.part === "scene") && apr.refused.some((x) => /Unknown prop key "bogus"/.test(x.reason)) && apr.refused.some((x) => x.part === "lowerThird"), apr?.refused);
    check("speak's precheck already warned about the lower third", (lr.cue?.willBeRefused ?? []).some((x) => x.part === "lowerThird"), lr.cue);
    check("the hub logged each refusal", /\[cue\] .*refused scene/.test(out) && /refused lowerThird/.test(out));
    // speak's own result (lr.onAir) is the speaker's next look, so it consumed the refusals.
    const sR = await onAir();
    check("the speaker's next on-air state carries the reasons (refusedCues), once", (lr.onAir?.refusedCues ?? []).length >= 3 && (sR.refusedCues ?? []).length === 0, { first: lr.onAir?.refusedCues, after: sR.refusedCues });
    check("and the screen kept what it had (no Multi-Cam, no lower third)", sR.scene.program !== "Multi-Cam" && !sR.lowerThird.on);

    // ---------------------------------------------------------------
    console.log("\n11. A meteorologist's briefing cue, shown by the presenter's line ({brief: ref})");
    const reg = await cmd(ADMIN_KEY, "cue.register", { visual: { lowerThird: { headline: "Storms building over Coffee County", details: "Coffee County, AL" } }, by: "gale-meteorologist" });
    check("the runner registers the briefing's cue at the hub (ref)", reg.status === 200 && /^b/.test(reg.body.ref ?? ""), reg.body);
    const lb = await speakLine({ speaker: "gale", command: agentCommand, cueWait: { waitMs: 8000 } }, { text: "Storms are building on the radar.", visual: { brief: reg.body.ref } });
    await waitFor(async () => drawn().props["lower-third"]?.headline === "Storms building over Coffee County", 4000);
    const sB = await onAir();
    check("the briefing's lower third went on air with the line (the meteorologist's authority)", lb.cue?.status === "applied" && sB.lowerThird.on && sB.lowerThird.headline === "Storms building over Coffee County" && drawn().props["lower-third"]?.headline === "Storms building over Coffee County", { cue: lb.cue, lt: sB.lowerThird });
    await waitFor(async () => (await onAir("gale-presenter", { look: false, consume: false })).rendered?.matchesHub === true, 4000);
    check("on-air state still matches the page after the lower third edit", (await onAir()).rendered?.matchesHub === true);

    // ---------------------------------------------------------------
    console.log("\n12. The runner's lines and cue.apply");
    await sleep(2100);
    const rr = await cmd(ADMIN_KEY, "voice.speak", { speaker: "gale", text: "On the alert counter right now: 2 Tornado Warnings.", visual: defaultVisual("counts") });
    check("a runner line with its default cue is queued (cue by runner)", rr.status === 200 && /scene Radar Wide/.test(rr.body.cue?.description ?? ""), rr.body);
    const ca = await cmd(ADMIN_KEY, "cue.apply", { visual: { props: { bug: { variant: "ink" } } }, by: "operator" });
    await waitFor(async () => drawn().props.bug?.variant === "ink", 3000);
    check("cue.apply (operator/runner) answers with the state after it, matching the page", ca.status === 200 && ca.body.applied.some((a) => /bug props/.test(a)) && ca.body.onAir.overlays.bug.props.variant === "ink" && drawn().props.bug?.variant === "ink", ca.body.applied);
    r = await cmd(AGENT_KEY, "cue.apply", { visual: { scene: "Outlook" } });
    check("agents cannot apply a cue outside a line (403)", r.status === 403);

    // ---------------------------------------------------------------
    console.log("\n13. Scene rules: a scene brings its required components and holds them while it is on air");
    await waitFor(async () => !!appliedFor(rr.body.id), 20_000);
    const WF_UNTIL = Date.now() + 3600_000;
    const WARN_DATA = () => {
      const d = ALERT_DATA();
      d.ticker.items[0] = { ...d.ticker.items[0], place: "Coffee, AL", until: new Date(WF_UNTIL).toISOString() };
      d.warnings = { items: [{ id: "urn:tw1", key: "KTAE.TO.W.0001", event: "Tornado Warning", tier: "short-fused-warning", severity: "Extreme", until: new Date(WF_UNTIL).toISOString(), polygons: [[[-86, 31.2], [-85.8, 31.2], [-85.8, 31.4], [-86, 31.2]]] }] };
      return d;
    };
    dataSock.emit("data:publish", WARN_DATA());
    await sleep(300);
    let srq = await cmd(AGENT_KEY, "scene.rules");
    check("scene.rules lists every scene's rule (defaults) and the program scene's status", srq.status === 200 && Object.keys(srq.body.rules).length === 7 && srq.body.program === "Radar Wide" && srq.body.overlayRules.bug === "required" && srq.body.overlayRules.crew === "free", { program: srq.body.program, st: srq.body.overlayRules });
    const sOn = await onAir("gale-presenter", { consume: false });
    check("on_air_state: each overlay says required / forbidden / free, plus the scene's rules", sOn.overlays.bug.rule === "required" && sOn.overlays["alert-counter"].rule === "required" && sOn.overlays.crew.rule === "free" && sOn.sceneRules?.scene === "Radar Wide" && sOn.sceneRules.required.map((x) => x.id).join() === "bug,alert-counter", sOn.sceneRules);
    // the scene and its components in ONE state change
    const statesq = [];
    const spyq = ioClient(HUB, { transports: ["websocket"], reconnection: false });
    sockets.push(spyq);
    spyq.on("state:update", (s) => statesq.push(s));
    await new Promise((r) => spyq.once("connect", r));
    await sleep(2100);
    const apq = await cmd(ADMIN_KEY, "cue.apply", { visual: { scene: "Warning Focus" }, by: "runner" });
    await waitFor(async () => statesq.some((s) => s.obsActiveSceneUuid === uuidOf("Warning Focus")), 4000);
    const firstq = statesq.find((s) => s.obsActiveSceneUuid === uuidOf("Warning Focus"));
    const onIds = (s) => (s?.live ?? []).filter((o) => o.enabled !== false).map((o) => o.id);
    const localEnd = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(WF_UNTIL));
    check("Warning Focus goes up with bug, counter, alert box pinned and the lower third, in the same state change", apq.status === 200 && !!firstq && ["bug", "alert-counter", "alert-box", "lower-third"].every((id) => onIds(firstq).includes(id)) && firstq.liveOverlayProps["alert-box"]?.alertId === "urn:tw1", { apq: apq.body.applied, on: onIds(firstq) });
    check("the lower third carries the alert's exact NWS name and its county-local end time (from the data)", firstq?.liveOverlayProps["lower-third"]?.headline === `Tornado Warning until ${localEnd} CT` && firstq.liveOverlayProps["lower-third"].details === "Coffee, AL" && firstq.liveOverlayProps["lower-third"].alertType === "Tornado Warning", firstq?.liveOverlayProps["lower-third"]);
    await waitFor(async () => drawn().live.some((x) => x.id === "lower-third"), 3000);
    check("the program page draws them", ["bug", "alert-counter", "alert-box", "lower-third"].every((id) => drawn().live.some((x) => x.id === id)), drawn().live.map((x) => x.id));
    // a cue that would undo them: refused with the reason, the line still airs
    const lrq = await speakLine({ speaker: "gale", command: agentCommand, cueWait: { waitMs: 6000 } }, { text: "Let's take the counter down for a moment.", visual: { overlays: { "alert-counter": "off", "alert-box": "off" } } });
    const sRef = await onAir("gale-presenter");
    check("a cue turning required components off is refused, the line airs, the reason lands in refusedCues", lrq.ok && !!startedAt(lrq.id) && sRef.overlays["alert-counter"].on && sRef.overlays["alert-box"].on && [...(lrq.cue?.refused ?? []), ...(sRef.refusedCues ?? [])].some((x) => /requires alert-counter/.test(x.reason)) && [...(lrq.cue?.refused ?? []), ...(sRef.refusedCues ?? [])].some((x) => /requires alert-box/.test(x.reason)), { cue: lrq.cue, refused: sRef.refusedCues });
    const lkq = await cmd(ADMIN_KEY, "cue.apply", { visual: { props: { "lower-third": { headline: "Something else entirely" } } }, by: "runner" });
    check("the locked lower third (bound to the focused warning) refuses another headline", lkq.body.refused?.some((x) => /holds lower-third headline/.test(x.reason)) && lkq.body.onAir.lowerThird.headline === `Tornado Warning until ${localEnd} CT`, lkq.body);
    r = await cmd(AGENT_KEY, "live.hide", { overlayId: "lower-third" });
    check("live.hide of a required component -> 409 with the reason (the lower_third tool's clear)", r.status === 409 && /Warning Focus requires lower-third/.test(r.body.error), r.body);
    // a manualq toggle (an operator page's state): put back, and said
    const manualq = JSON.parse(JSON.stringify(statesq.at(-1)));
    manualq.live = manualq.live.filter((o) => o.id !== "bug");
    op.emit("state:update", manualq);
    await waitFor(async () => (await cmd(AGENT_KEY, "scene.rules")).body.refused.some((x) => x.by === "operator" && /requires bug/.test(x.reason)), 3000);
    const sMan = await onAir("gale-presenter", { consume: false });
    check("an operator toggle that turns a required component off is refused: it stays on, the reason is in on_air_state", sMan.overlays.bug.on && sMan.sceneRules.refused.some((x) => x.by === "operator" && /requires bug/.test(x.reason)), sMan.sceneRules);
    // the warning ends: nothing invented
    const noWarn = ALERT_DATA();
    noWarn.ticker.items = [];
    dataSock.emit("data:publish", noWarn);
    await waitFor(async () => !(await onAir("gale-presenter", { consume: false, look: false })).overlays["lower-third"].on, 3000);
    const sEmpty = await onAir("gale-presenter", { consume: false });
    check("no focused warning: the lower third is required-but-empty (not invented), our stale fill came off, the box unpinned", !sEmpty.overlays["lower-third"].on && /no active warning/.test(sEmpty.overlays["lower-third"].requiredEmpty ?? "") && sEmpty.sceneRules.requiredButEmpty.some((x) => x.id === "lower-third" && !x.partial) && sEmpty.overlays["alert-box"].on && (sEmpty.overlays["alert-box"].props.alertId ?? "") === "", { lt: sEmpty.overlays["lower-third"], box: sEmpty.overlays["alert-box"], srq: sEmpty.sceneRules });
    dataSock.emit("data:publish", WARN_DATA());
    await waitFor(async () => (await onAir("gale-presenter", { consume: false, look: false })).overlays["lower-third"].on, 3000);
    check("the warning back in the data: the lower third fills again", (await onAir("gale-presenter", { consume: false })).lowerThird.headline === `Tornado Warning until ${localEnd} CT`);
    // a switch made in OBS (reported back): Standby forbids everything, and the show comes back after
    obs.setProgram("Standby");
    await waitFor(async () => (await onAir("gale-presenter", { consume: false, look: false })).scene.program === "Standby", 3000);
    await waitFor(async () => Object.values((await onAir("gale-presenter", { consume: false, look: false })).overlays).every((o) => !o.on), 3000);
    const sSb = await onAir("gale-presenter");
    check("OBS switched to Standby (reported back): every overlay forced off, each one forbidden", Object.values(sSb.overlays).every((o) => !o.on && o.rule === "forbidden"), Object.fromEntries(Object.entries(sSb.overlays).map(([k, v]) => [k, [v.on, v.rule]])));
    const cOn = await cmd(ADMIN_KEY, "cue.apply", { visual: { overlays: { crew: "on" } }, by: "runner" });
    check("a cue turning a forbidden overlay on during Standby is refused", cOn.body.refused?.some((x) => /forbids it/.test(x.reason)) && !cOn.body.onAir.overlays.crew.on, cOn.body);
    obs.setProgram("Radar Wide");
    await waitFor(async () => (await onAir("gale-presenter", { consume: false, look: false })).overlays.radar.on, 3000);
    const sBack = await onAir("gale-presenter", { consume: false });
    check("back to Radar Wide: radar, crew and graphics come back, bug + counter required again, the lower third does not (its words aged)", ["radar", "bug", "alert-counter", "crew", "graphics"].every((id) => sBack.overlays[id].on) && !sBack.overlays["lower-third"].on && sBack.sceneRules.scene === "Radar Wide", Object.fromEntries(Object.entries(sBack.overlays).map(([k, v]) => [k, v.on])));
    // the editor (/controls): persists in the show state like a scene config
    const edSock = ioClient(HUB, { transports: ["websocket"], reconnection: false });
    sockets.push(edSock);
    await new Promise((r2) => edSock.once("connect", r2));
    const ask = (msg) => new Promise((r2) => edSock.emit("scene-rules:set", msg, r2));
    const badq = await ask({ scene: "Radar Wide", rule: { required: [{ id: "legend" }] } });
    check("the editor refuses a rule naming a component that does not exist, with the reason", badq.ok === false && /not an overlay/.test(badq.error), badq);
    const goodq = await ask({ scene: "Radar Wide", rule: { required: [{ id: "bug", props: { variant: "white" } }, { id: "crew" }], forbidden: ["alert-counter"] } });
    await waitFor(async () => pageState?.sceneRules?.["Radar Wide"]?.forbidden?.includes("alert-counter"), 3000);
    const sEd = await onAir("gale-presenter", { consume: false });
    check("a saved rule applies at once to the scene on air and is in the show state (stored with it)", goodq.ok && goodq.custom.includes("Radar Wide") && !sEd.overlays["alert-counter"].on && sEd.overlays["alert-counter"].rule === "forbidden" && sEd.overlays.bug.props.variant === "white" && pageState.sceneRules["Radar Wide"].required.some((x) => x.id === "crew"), { goodq, srq: sEd.sceneRules });
    r = await cmd(AGENT_KEY, "scene.rules.set", { scene: "Radar Wide", rule: null });
    check("agents cannot change scene rules (403)", r.status === 403);
    const resetq = await ask({ scene: "Radar Wide", rule: null });
    await waitFor(async () => (await onAir("gale-presenter", { consume: false, look: false })).overlays["alert-counter"].on, 3000);
    check("reset to the default: the counter is required again and back on", resetq.ok && !resetq.custom.includes("Radar Wide") && (await onAir("gale-presenter", { consume: false })).overlays["alert-counter"].on);
  } finally {
    for (const s of sockets) {
      try {
        s.close();
      } catch {}
    }
    hub.kill("SIGTERM");
    await Promise.race([new Promise((r) => hub.once("exit", r)), sleep(2000)]);
    if (hub.exitCode === null) hub.kill("SIGKILL");
    await obs.close().catch(() => {});
    await new Promise((r) => mock.close(() => r()));
  }
}

await main().catch((e) => {
  failed++;
  failures.push(`crashed: ${e?.message ?? e}`);
  console.log(`  \u2717 crashed: ${e?.stack ?? e}`);
});
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log("Failures:\n" + failures.map((f) => `  - ${f}`).join("\n"));
  process.exit(1);
}
process.exit(0);
