// test:voice — the Derecho voice pipeline. ElevenLabs is never called: fetch
// to api.elevenlabs.io throws, and "live" paths use a fake synthesizer or a
// mock Kokoro service. One optional real Kokoro synth (section 13) runs when a
// Kokoro service answers at KOKORO_URL.

import { spawn } from "child_process";
import { mkdtempSync, readFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { io as socketIo } from "socket.io-client";
import { createVoiceService, silentWav } from "../lib/voice/service.mjs";
import { createUsageGuard } from "../lib/voice/usage.mjs";
import { normalizeForSpeech, splitSentences } from "../lib/voice/normalize.mjs";
import { VOICES, DEFAULT_MODEL_ID, voiceMode } from "../lib/voice/voices.mjs";
import { guardLine, properPhraseList, countyStateLists, mdRegions, mdAreasFromContext } from "../lib/voice/guard.mjs";
import { createReplayFeed, loadReplaySet } from "../lib/alerts/feed.mjs";
import { createAlertSync } from "../lib/alerts/sync.mjs";
import { parseArea } from "../lib/alerts/area.mjs";
import { createSpeakDesk } from "../lib/voice/speak-desk.mjs";
import { createAlertRegistry } from "../lib/alerts/registry.mjs";
import { buildFactSheet, templateRead, refreshFactSheet } from "../lib/alerts/fact-sheet.mjs";
import { mapAlert } from "../lib/weather/alerts.mjs";
import { factSourceOf } from "../lib/alerts/diff.mjs";
import { gunzipSync } from "zlib";
import { syncedAlerts, syncSummary, bboxOverlap } from "../lib/alerts/in-view.mjs";

const realFetch = globalThis.fetch;
globalThis.fetch = (url, ...rest) => {
  if (String(url).includes("elevenlabs.io")) throw new Error("test:voice must never call ElevenLabs");
  return realFetch(url, ...rest);
};

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${msg}`);
  } else {
    failed++;
    console.error(`  ✗ ${msg}`);
  }
}
function assertEq(a, b, msg) {
  assert(JSON.stringify(a) === JSON.stringify(b), `${msg} (got ${JSON.stringify(a)}, expected ${JSON.stringify(b)})`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), "derecho-voice-"));

/** A service with a fake player that records what plays and checks overlap. */
function harness({ mode = "dry-run", limit = 10_000, synthesize, playMs = 15, usageFile, seqMaxMs } = {}) {
  const events = [];
  const played = [];
  let playing = 0;
  let maxConcurrent = 0;
  const usage = createUsageGuard({ file: usageFile ?? join(tmp, `u-${Math.random()}.json`), limit });
  const svc = createVoiceService({
    mode,
    emit: (ev, p) => events.push({ ev, ...p }),
    play: async (clip, signal) => {
      playing++;
      maxConcurrent = Math.max(maxConcurrent, playing);
      played.push(clip);
      await new Promise((r) => {
        const t = setTimeout(r, playMs);
        signal.addEventListener("abort", () => {
          clearTimeout(t);
          r();
        });
      });
      playing--;
    },
    synthesize,
    usage,
    log: () => {},
    dryRunMsPerWord: 1,
    ...(seqMaxMs !== undefined ? { seqMaxMs } : {}),
  });
  const until = async (fn, ms = 3000) => {
    const t = Date.now();
    while (!fn() && Date.now() - t < ms) await sleep(5);
    return fn();
  };
  return { svc, events, played, usage, until, maxConcurrent: () => maxConcurrent };
}

// ---------------------------------------------------------------------------
console.log("1. Config");
assertEq(VOICES.cheif.voiceId, "TYucshyLklU84kAI7dX5", "Cheif voice id");
assertEq(VOICES.gale.voiceId, "I4Pai6dY4ob1YdhWpAac", "Gale voice id");
assert(DEFAULT_MODEL_ID === "eleven_flash_v2_5", "default model is ElevenLabs' lowest-latency Flash v2.5");
assert(voiceMode({}) === "dry-run" && voiceMode({ VOICE_MODE: "live" }) === "live" && voiceMode({ VOICE_MODE: "off" }) === "off", "VOICE_MODE defaults to dry-run");
const envEx = readFileSync(".env.example", "utf8");
assert(/^ELEVENLABS_API_KEY=$/m.test(envEx), ".env.example lists ELEVENLABS_API_KEY empty");
assert(readFileSync(".gitignore", "utf8").split(/\r?\n/).map((l) => l.trim()).includes(".env"), ".env is git-ignored");

// ---------------------------------------------------------------------------
console.log("\n2. Normalising (units-and-times)");
const N = (t) => normalizeForSpeech(t).spoken;
assertEq(N("Until 4:45 PM CST."), "Until four forty-five PM Central.", "4:45 PM CST → four forty-five PM Central");
assertEq(N("Until 9:05 p.m. EDT"), "Until nine oh five PM Eastern", "9:05 p.m. EDT → nine oh five PM Eastern");
assertEq(N("Expires 12:00 AM CT"), "Expires midnight Central", "12:00 AM → midnight");
assertEq(N("Gusts to 70 mph"), "Gusts to seventy miles per hour", "mph → miles per hour");
assertEq(N("Winds 40-50 mph"), "Winds forty to fifty miles per hour", "ranges");
assertEq(N("A high near 55°F"), "A high near fifty-five degrees", "55°F → fifty-five degrees");
assertEq(N("Feels like -10°F"), "Feels like ten below", "-10°F → ten below");
assertEq(N("Hail up to 1.75 inches"), "Hail up to one and three-quarter inches", "1.75 inches → one and three-quarter inches");
assertEq(N("Ferris Co. and Pell Co., near Dunmore"), "Ferris County and Pell County, near Dunmore", "Co. → County");
assertEq(N("Moving NE at 35 mph"), "Moving northeast at thirty-five miles per hour", "NE → northeast");
assertEq(N("A 40% chance"), "A forty percent chance", "% → percent");
assertEq(N("The NWS says"), "The National Weather Service says", "NWS spelled out");
const both = normalizeForSpeech("Tornado Warning until 5:15 PM CDT.");
assert(both.original === "Tornado Warning until 5:15 PM CDT." && both.spoken.includes("five fifteen PM Central"), "keeps both versions");
assert(N("Tornado Warning for Cedar Hollow County").startsWith("Tornado Warning for Cedar Hollow County"), "names and words unchanged");
assertEq(splitSentences("One. Two! Three?"), ["One.", "Two!", "Three?"], "sentence split");

// ---------------------------------------------------------------------------
console.log("\n3. Queue: FIFO, one speaker at a time");
{
  const h = harness();
  h.svc.speak({ speaker: "cheif", text: "Line one. Still one.", id: "a" });
  h.svc.speak({ speaker: "gale", text: "Line two.", id: "b" });
  h.svc.speak({ speaker: "cheif", text: "Line three.", id: "c" });
  await h.until(() => h.svc.idle());
  assertEq(h.played.map((c) => `${c.id}${c.seq}`), ["a0", "a1", "b0", "c0"], "plays in order, sentence by sentence");
  assert(h.maxConcurrent() === 1, "never more than one clip playing (no overlap)");
  assert(h.played.every((c) => c.dryRun && c.mime === "audio/wav"), "dry-run plays a silent clip");
  const wav = Buffer.from(silentWav(100), "base64");
  assert(wav.toString("ascii", 0, 4) === "RIFF" && wav.length === 44 + 1600, "silent clip is a valid 100 ms WAV");
  assert(h.events.some((e) => e.ev === "voice.done" && e.id === "c"), "voice.done events");
}

// ---------------------------------------------------------------------------
console.log("\n4. Urgent pre-emption at a sentence end");
{
  const h = harness({ playMs: 40 });
  h.svc.speak({ speaker: "cheif", text: "First sentence. Second sentence. Third sentence.", id: "long" });
  h.svc.speak({ speaker: "gale", text: "Gale line.", id: "gale1" });
  await sleep(10); // inside "First sentence."
  const u = h.svc.speak({ speaker: "cheif", text: "A Tornado Warning is in effect. Get to your safe place now.", priority: "urgent", id: "warn" });
  assert(u.ok, "urgent accepted from Cheif");
  await h.until(() => h.svc.idle());
  const order = h.played.map((c) => `${c.id}${c.seq}`);
  assertEq(order, ["long0", "warn0", "warn1", "gale10"], "current line cut after its sentence, urgent goes first, queue resumes");
  const cut = h.events.find((e) => e.ev === "voice.cut");
  assert(cut && cut.id === "long" && cut.atSentence === 1 && cut.dropped.length === 2, "voice.cut says where it stopped");
  assert(h.maxConcurrent() === 1, "no overlap during pre-emption");

  const g = h.svc.speak({ speaker: "gale", text: "Tornado Warning!", priority: "urgent" });
  assert(g.ok === false && g.status === 403 && /Only Cheif reads warnings/.test(g.error), "urgent from Gale refused with a clear error");
}

// ---------------------------------------------------------------------------
console.log("\n5. Usage guard (90% / 100%) and the error path (fake live synth)");
{
  const fakeAudio = Buffer.alloc(1600, 1);
  const calls = [];
  const synth = async ({ speaker, text }) => {
    calls.push({ speaker, text });
    return fakeAudio;
  };
  const h = harness({ mode: "live", limit: 40, synthesize: synth });
  h.svc.speak({ speaker: "cheif", text: "Thirty seven characters in this one." }); // 36-37 chars
  await h.until(() => h.svc.idle());
  assert(calls.length === 1, "live path used the (fake) synthesizer");
  assert(h.events.some((e) => e.ev === "voice.warning" && e.type === "usage"), "warning at 90% of the monthly limit");
  assert(h.svc.getMode() === "live", "still live below 100%");
  h.svc.speak({ speaker: "cheif", text: "This would go over the limit." });
  await h.until(() => h.svc.idle());
  assert(calls.length === 1, "no TTS call that would pass 100%");
  const m = h.events.find((e) => e.ev === "voice.mode");
  assert(h.svc.getMode() === "dry-run" && m && /limit/.test(m.reason), "switches to dry-run at 100% and says why");
  assert(h.played[h.played.length - 1].dryRun === true, "the line still plays, as dry-run");
  const st = h.usage.status();
  assert(st.characters <= 40 && st.month.length === 7, `monthly count kept in the local file (${st.characters}/40)`);
  const saved = JSON.parse(readFileSync(h.usage.file, "utf8"));
  assert(saved.characters === st.characters, "usage file written");

  for (const status of [401, 429, 503]) {
    const err = harness({ mode: "live", synthesize: async () => { const e = new Error(`ElevenLabs HTTP ${status}`); e.status = status; throw e; } });
    err.svc.speak({ speaker: "gale", text: "One. Two. Three.", id: `e${status}` });
    err.svc.speak({ speaker: "cheif", text: "Next line.", id: "next" });
    await err.until(() => err.svc.idle());
    const ev = err.events.find((e) => e.ev === "voice.error");
    assert(ev && ev.status === status && ev.id === `e${status}`, `${status} → voice.error event`);
    assert(!err.played.some((c) => c.id === `e${status}`), `${status} → that line dropped, no retry`);
    assert(err.events.filter((e) => e.ev === "voice.error").length === 2 && err.svc.getMode() === "live", `${status} → next line tried once in the same voice, no loop, no switch`);
  }
}

// ---------------------------------------------------------------------------
console.log("\n6. Hub: on-air check, voice.status, voice.stop, voice.level");
{
  const HUB_PORT = 3097;
  const AGENT = "voice-test-agent";
  const ADMIN = "voice-test-admin";
  const hub = spawn("node", ["socket-server.mjs"], {
    env: {
      ...process.env,
      SOCKET_PORT: String(HUB_PORT),
      AGENT_API_KEY: AGENT,
      AGENT_ADMIN_KEY: ADMIN,
      VOICE_MODE: "dry-run",
      VOICE_ON_AIR: "cheif",
      VOICE_DRY_RUN_MS_PER_WORD: "5",
      ELEVENLABS_API_KEY: "",
      NEXT_PUBLIC_APP_URL: "http://localhost:1",
    },
    cwd: process.cwd(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let hubLog = "";
  hub.stdout.on("data", (d) => (hubLog += d));
  hub.stderr.on("data", (d) => (hubLog += d));
  const t0 = Date.now();
  while (!hubLog.includes("Hub running") && Date.now() - t0 < 10000) await sleep(50);
  assert(hubLog.includes("Hub running"), "hub started");

  const cmd = async (command, args, key = AGENT) => {
    const res = await realFetch(`http://localhost:${HUB_PORT}/agent/command`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ command, args }),
    });
    return { status: res.status, body: await res.json() };
  };

  const operator = socketIo(`http://localhost:${HUB_PORT}`, { transports: ["websocket"] });
  await new Promise((r) => operator.on("connect", r));
  await new Promise((r) => operator.emit("agent:set-enabled", true, r));
  const voicePage = socketIo(`http://localhost:${HUB_PORT}`, { transports: ["websocket"] });
  await new Promise((r) => voicePage.on("connect", r));
  const audio = [];
  voicePage.on("voice:audio", (clip) => {
    audio.push(clip);
    // Behave like the /voice page: report levels, then say it finished.
    voicePage.emit("voice:level", { speaker: clip.speaker, level: 0.6 });
    setTimeout(() => voicePage.emit("voice:played", { id: clip.id, seq: clip.seq }), 10);
  });
  const levels = [];
  operator.on("voice.level", (e) => levels.push(e));

  const g = await cmd("voice.speak", { visual: { same: true }, speaker: "gale", text: "Hi, I'm Gale." });
  assert(g.status === 409 && /not on air/.test(g.body.error), "Gale not on air → 409");
  const gu = await cmd("voice.speak", { visual: { same: true }, speaker: "gale", text: "Warning!", priority: "urgent" });
  assert(gu.status === 403 && /Only Cheif reads warnings/.test(gu.body.error), "Gale urgent → refused with a clear error");
  const c = await cmd("voice.speak", { visual: { same: true }, speaker: "cheif", text: "You're watching Derecho. Highs near 55°F." });
  assert(c.status === 200 && c.body.ok && c.body.mode === "dry-run" && c.body.spoken.includes("fifty-five degrees"), "Cheif on air → queued in dry-run, normalised");
  const st = await cmd("voice.status", {});
  assert(st.status === 200 && st.body.onAir === "cheif" && st.body.mode === "dry-run" && "usage" in st.body && "queue" in st.body, "voice.status: queue, current speaker, mode, usage");
  const t1 = Date.now();
  while (audio.length < 2 && Date.now() - t1 < 5000) await sleep(20);
  assert(audio.length === 2 && audio.every((a) => a.dryRun && a.speaker === "cheif"), "hub streams voice:audio clips to the /voice source");
  await sleep(100);
  assert(levels.length >= 2 && levels.every((l) => l.speaker === "cheif" && l.level === 0.6), "voice:level from the page → voice.level events for overlays");

  const stopAgent = await cmd("voice.stop", {});
  assert(stopAgent.status === 403, "voice.stop needs the admin key");
  await cmd("voice.speak", { visual: { same: true }, speaker: "cheif", text: "One. Two. Three. Four. Five." });
  const stop = await cmd("voice.stop", {}, ADMIN);
  assert(stop.status === 200 && stop.body.ok, "voice.stop with the admin key");

  const onAir = await new Promise((r) => operator.emit("voice:set-on-air", "gale", r));
  assert(onAir.ok && onAir.onAir === "gale", "operator hands the air to Gale");
  const g2 = await cmd("voice.speak", { visual: { same: true }, speaker: "gale", text: "Thanks, Cheif." });
  const c2 = await cmd("voice.speak", { visual: { same: true }, speaker: "cheif", text: "Back to me." });
  assert(g2.status === 200 && c2.status === 409, "now Gale may speak and Cheif gets 409");

  // The operator desk (/controls): stop now and mute, on the default namespace.
  await sleep(1100); // the hub allows 10 commands a second
  const stopped = new Promise((r) => operator.once("voice.stopped", r));
  await cmd("voice.speak", { visual: { same: true }, speaker: "gale", text: "One. Two. Three. Four. Five. Six." });
  const opStop = await new Promise((r) => operator.emit("voice:stop-all", r));
  const stopEvt = await Promise.race([stopped, sleep(2000).then(() => null)]);
  const afterStop = await cmd("voice.status", {});
  assert(opStop.ok && stopEvt && afterStop.body?.queue?.length === 0, "operator voice:stop-all stops the line and clears the queue (voice.stopped)");
  if (afterStop.body?.queue?.length !== 0) console.log("   voice.status after stop:", afterStop.status, JSON.stringify(afterStop.body).slice(0, 300));
  const mute = await new Promise((r) => operator.emit("voice:set-on-air", null, r));
  const gm = await cmd("voice.speak", { visual: { same: true }, speaker: "gale", text: "Muted?" });
  const cm = await cmd("voice.speak", { visual: { same: true }, speaker: "cheif", text: "Muted?" });
  assert(mute.ok && mute.onAir === null && gm.status === 409 && cm.status === 409, "operator mute (nobody on air): both presenters get 409");
  const opStatus = await new Promise((r) => operator.emit("voice:get-status", r));
  assert(opStatus.onAir === null && Array.isArray(opStatus.queue), "operator voice:get-status shows who is on air and the queue");
  await new Promise((r) => operator.emit("voice:set-on-air", "gale", r));
  assert(!hubLog.includes("ELEVENLABS") && !/xi-api-key/i.test(hubLog), "no key material in the hub log");

  operator.disconnect();
  voicePage.disconnect();
  hub.kill("SIGTERM");
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// The replay's NWS messages as fact sheets (the speak guard's ground truth).
const REPLAY = JSON.parse(gunzipSync(readFileSync("test/fixtures/alerts/replay-2026-12-14-southeast/alerts.json.gz")));
const ALL = Object.values(REPLAY).map((f) => ({ ...mapAlert(f), factSource: factSourceOf(f) }));
const vtecHas = (a, s) => JSON.stringify(a.factSource.parameters.VTEC ?? []).includes(s);
const pick = (pred) => ALL.find(pred);
const coffee = pick((a) => vtecHas(a, "KTAE.TO.W.0066") && a.messageType === "Alert");
const marion701 = pick((a) => vtecHas(a, "KMRX.TO.W.0012") && a.messageType === "Alert");
const marion706 = pick((a) => vtecHas(a, "KMRX.TO.W.0012") && Date.parse(a.sent) === Date.parse("2026-12-15T01:06:00Z"));
const jack23 = pick((a) => vtecHas(a, "KHUN.TO.W.0023") && a.messageType === "Alert");
const jack22upd = pick((a) => vtecHas(a, "KHUN.TO.W.0022") && Date.parse(a.sent) === Date.parse("2026-12-15T01:00:00Z"));
const watch728 = pick((a) => vtecHas(a, "KMLB.TO.A.0728") && a.messageType === "Alert" && a.areaDesc.startsWith("Brevard, FL; Lake"));
const sheetsAt = (iso, alerts) => alerts.map((a) => refreshFactSheet(buildFactSheet(a, { nowMs: Date.parse(iso) }), Date.parse(iso)));
const guard = (iso, alerts, text, alertId = null, speaker = "cheif") => guardLine({ text, alertId, speaker, sheets: sheetsAt(iso, alerts), nowMs: Date.parse(iso) });
const rules = (r) => r.blocks.map((b) => b.rule);

console.log("\n8. Speak guard: the first rehearsal's errors are blocked, true lines pass");
{
  assert(coffee && marion701 && marion706 && jack23 && jack22upd && watch728, "fixture alerts found");
  // Error 2 (L1): the issuing office's zone
  const l1 = guard("2026-12-14T21:35:00Z", [coffee], "Tornado Warning for Coffee, Alabama until 5:15 PM EST. This includes New Brockton and Goodman. Move to an interior room on the lowest floor.", coffee.id);
  assert(!l1.ok && rules(l1).includes("zone"), "L1: '5:15 PM EST' for Coffee County, AL (Central) is blocked: wrong zone");
  // Error 1 (L2): an active warning called expired
  const l2 = guard("2026-12-14T21:39:00Z", [coffee], "The Tornado Warning for Coffee County, Alabama has expired. That warning is now over, there is no live threat at this time.", coffee.id);
  assert(!l2.ok && rules(l2).includes("ended"), "L2: an active Tornado Warning called expired / over is blocked");
  // Error 3 (L5): invented places in a watch
  const l5 = guard("2026-12-14T23:45:00Z", [watch728], "A Tornado Watch is in effect for Brevard, Lake, Orange, Osceola, Seminole and Volusia counties until 1 AM Eastern. This includes the cities of Altamonte Springs, Apopka, Cocoa, Daytona Beach, Kissimmee, Orlando, Sanford and Tavernier.", watch728.id, "gale");
  const bad5 = l5.blocks.filter((b) => b.rule === "place").map((b) => b.detail.match(/"([^"]+)"/)[1]);
  assertEq(bad5.sort(), ["Cocoa", "Kissimmee", "Orlando", "Tavernier"], "L5: watch places not in NWS's list are blocked (only those)");
  // Error 4 (L14): text from a different alert
  const l14 = guard("2026-12-15T01:12:00Z", [marion706, jack23], "The Tornado Warning for Marion County, Tennessee continues until 7:45 PM Central. Tornadoes are difficult to observe at night.", marion706.id);
  assert(!l14.ok && rules(l14).includes("other"), "L14: a Jackson County sentence in the Marion warning is blocked");
  // Error 5 (L13): passed 'will be near' times and stale 'observed'
  const l13 = guard("2026-12-15T01:21:00Z", [marion706], "The tornado will be near Jasper, South Pittsburg and Kimball around 7:10 PM Central. It has been observed on the ground.", marion706.id);
  assert(rules(l13).includes("past-near"), "L13: a 'will be near' time that has passed (sync clock 7:21 PM CST) is blocked");
  assert(rules(l13).includes("detection"), "L13/L11: 'observed' when the current update says radar indicated is blocked");
  // Gale never reads a warning
  const gw = guard("2026-12-15T01:02:00Z", [marion701], "A Tornado Warning is in effect for Marion County, Tennessee until 7:45 PM Central. Take cover now.", marion701.id, "gale");
  assert(rules(gw).includes("gale-warning"), "Gale reading a warning (time, action) is blocked: only Cheif reads warnings");
  const gr = guard("2026-12-15T01:02:00Z", [marion701, jack23], "Right now there are two Tornado Warnings, in Marion County, Tennessee and Jackson County, Alabama. Cheif has the details.", null, "gale");
  assert(gr.ok, "Gale's recap with counts and county names passes");
  // An ended alert read as active
  const ended = refreshFactSheet(buildFactSheet(coffee, { nowMs: Date.parse("2026-12-14T21:58:00Z"), status: "cancel" }), Date.parse("2026-12-14T21:58:00Z"));
  const st = guardLine({ text: "A Tornado Warning is in effect for Coffee County, Alabama until 4:15 PM Central.", alertId: coffee.id, sheets: [ended], nowMs: Date.parse("2026-12-14T21:58:00Z") });
  assert(rules(st).includes("stale-active"), "reading a cancelled warning as in effect is blocked");
  const ok2 = guardLine({ text: "The National Weather Service has cancelled the Tornado Warning for Coffee County, Alabama.", alertId: coffee.id, sheets: [ended], nowMs: Date.parse("2026-12-14T21:58:00Z") });
  assert(ok2.ok, "saying the cancelled warning was cancelled passes");
  // True lines pass
  const good = guard("2026-12-15T01:02:00Z", [marion701, jack23], "Tornado Warning for southern Marion County, Tennessee, until 7:45 PM Central. A confirmed tornado was near South Pittsburg, moving northeast at 30 miles an hour. It will be near Jasper around 7:10 PM Central and Whitwell around 7:30 PM Central. Take cover now.", marion701.id);
  assert(good.ok, "a true warning read from the fact sheet passes");
  const notZone = guard("2026-12-14T21:35:00Z", [coffee], "Tornado Warning for southern Coffee County until 4:15 PM Central, in southeastern Alabama.", coffee.id);
  assert(notZone.ok, "'southeastern Alabama' (a direction) is not taken for a time zone");
  // Rehearsal r3: a misspelled event name in a warning read, and Cheif reading a summary
  const typo = guard("Mon 2026-12-14 3:35 PM CST (UTC-06:00)", [coffee], "Tornadic Warning for southern Coffee County, Alabama until 4:15 PM Central.", coffee.id);
  assert(rules(typo).includes("event-name") && /say "Tornado Warning" exactly/.test(typo.blocks.find((b) => b.rule === "event-name")?.detail ?? ""), "a misspelled NWS event name ('Tornadic Warning') is blocked with the exact name");
  const sum = guard("Mon 2026-12-14 7:02 PM CST (UTC-06:00)", [marion701, jack23, watch728], "Active on air: Tornado Warnings for Marion County, Tennessee and Jackson County, Alabama, and a Tornado Watch for Brevard County, Florida.", null, "cheif");
  assert(rules(sum).includes("cheif-summary"), "Cheif reading a summary (watches, several alerts, no alertId) is blocked: only Cheif reads warnings");
  const leak = guard("Mon 2026-12-14 7:02 PM CST (UTC-06:00)", [marion701, jack23], "Meteorologist briefing received. I'm handing this to Chief now for the active warnings.", null, "gale");
  assert(rules(leak).includes("backstage"), "rehearsal r6: Gale saying 'Meteorologist briefing received' (backstage talk) is blocked");
  const toss = guard("Mon 2026-12-14 7:02 PM CST (UTC-06:00)", [marion701, jack23], "Cheif has a new warning.", null, "gale");
  assert(!rules(toss).includes("backstage"), "a plain handoff line is not backstage talk");
  const tail = guard("Mon 2026-12-14 7:02 PM CST (UTC-06:00)", [marion701, jack23, watch728], "And we also have a Tornado Warning for Jackson County, Alabama, and a Tornado Watch for Brevard County, Florida.", marion701.id, "cheif");
  assert(rules(tail).includes("cheif-summary"), "rehearsal r7: Cheif's read (with its alertId) that goes on to other warnings and a watch is blocked as a summary");
  const own = guard("Mon 2026-12-14 7:02 PM CST (UTC-06:00)", [marion701, jack23, watch728], "Tornado Warning for southern Marion County, Tennessee, until 7:45 PM Central. Take cover now.", marion701.id, "cheif");
  assert(!rules(own).includes("cheif-summary"), "Cheif's own warning read is not a summary");
  assert(/Enterprise Municipal Airport/.test(normalizeForSpeech("Enterprise Municipal A/P and Lucile.").spoken), "NWS 'A/P' is spoken 'Airport'");
  const back = guard("Mon 2026-12-14 7:02 PM CST (UTC-06:00)", [marion701, jack23], "Gale, back to you.", null, "cheif");
  assert(back.ok, "Cheif's handback line passes");
  const galeSum = guard("Mon 2026-12-14 7:02 PM CST (UTC-06:00)", [marion701, jack23, watch728], "Two Tornado Warnings and one Tornado Watch are in effect.", null, "gale");
  assert(!rules(galeSum).includes("event-name") && !rules(galeSum).includes("cheif-summary"), "Gale's count line with exact names passes these rules");
  for (const [a, iso] of [[coffee, "2026-12-14T21:35:00Z"], [marion706, "2026-12-15T01:08:00Z"], [watch728, "2026-12-14T23:45:00Z"], [jack23, "2026-12-15T01:01:00Z"], [jack22upd, "2026-12-15T01:01:00Z"]]) {
    const sh = sheetsAt(iso, [a])[0];
    const r = guardLine({ text: templateRead(sh, Date.parse(iso)), alertId: a.id, sheets: [sh], nowMs: Date.parse(iso) });
    assert(r.ok, `the safe template for ${a.event} (${a.areaDesc.slice(0, 24)}) passes the guard`);
  }
  const quiet = guard("2026-12-15T01:02:00Z", [marion701], "You're watching Derecho. Highs near 55 degrees. One. Two. Three.", null, "gale");
  assert(quiet.ok, "a line about no alert with ordinary capitalised words passes");
  const pl = properPhraseList("The storm is near Haletown (guild) and Hicks Gap State Park. TAKE COVER NOW!");
  assertEq(pl.filter((p) => p.locative).map((p) => p.phrase), ["Haletown", "Hicks Gap State Park"], "place phrases: names after near/and, parentheticals kept, shouting ignored");
}

console.log("\n9. Voice queue: urgent lines by severity, superseded lines dropped, handoff lines first");
{
  const h = harness({ playMs: 40 });
  h.svc.speak({ speaker: "cheif", text: "Normal line one. Two." });
  await sleep(5);
  h.svc.speak({ speaker: "cheif", text: "Severe Thunderstorm Warning read.", priority: "urgent", rank: 131, alertKey: "SV1", alertId: "sv" });
  h.svc.speak({ speaker: "cheif", text: "Tornado Warning read.", priority: "urgent", rank: 130, alertKey: "TO1", alertId: "to" });
  h.svc.speak({ speaker: "cheif", text: "Tornado Emergency read.", priority: "urgent", rank: 0, alertKey: "TE1", alertId: "te" });
  const q = h.svc.status().queue.map((x) => x.alertId);
  assertEq(q.slice(0, 3), ["te", "to", "sv"], "urgent lines are ordered by severity (emergency > tornado > severe thunderstorm), not arrival");
  h.svc.speak({ speaker: "cheif", text: "Tornado Warning newer read.", priority: "urgent", rank: 130, alertKey: "TO1", alertId: "to2" });
  const q2 = h.svc.status().queue.map((x) => x.alertId);
  assert(!q2.includes("to") && q2.includes("to2"), "a newer line about the same alert replaces the older one that has not started");
  assert(h.events.some((e) => e.ev === "voice.dropped" && e.reason === "superseded"), "the replaced line is reported (voice.dropped)");
  const h2 = harness({ playMs: 40 });
  h2.svc.speak({ speaker: "gale", text: "Long segment one. Two. Three." });
  h2.svc.speak({ speaker: "gale", text: "Queued segment." });
  await sleep(5);
  h2.svc.speak({ speaker: "gale", text: "Cheif has a new warning.", front: true });
  assertEq(h2.svc.status().queue[0]?.chars, "Cheif has a new warning.".length, "a handoff line goes to the front and cuts the current line at its sentence end");
  const h3 = harness({ playMs: 5 });
  let replaced = 0;
  const svc3 = createVoiceService({ mode: "dry-run", emit: (ev, p) => h3.events.push({ ev, ...p }), play: async () => {}, usage: createUsageGuard({ file: join(tmp, "u3.json"), limit: 1000 }), log: () => {}, beforePlay: (item) => (item.alertId ? (replaced++, { text: "Safe template line." }) : null), dryRunMsPerWord: 1 });
  svc3.speak({ speaker: "cheif", text: "Stale line.", alertId: "x" });
  await sleep(50);
  assert(replaced === 1 && h3.events.some((e) => e.ev === "voice.replaced" && e.original === "Safe template line."), "a queued line that fails the air-time check is replaced before it plays");
}

console.log("\n10. Speak desk: block, one retry, then the safe template; every block logged");
{
  let clock = Date.parse("2026-12-14T21:35:00Z");
  const reg = createAlertRegistry({ now: () => clock });
  const sheet = buildFactSheet(coffee, { nowMs: clock, status: "new" });
  reg.ingest({ type: "alert.new", id: coffee.id, factSheet: sheet });
  const spoken = [];
  const logs = [];
  const desk = createSpeakDesk({ registry: reg, voice: { speak: (r) => (spoken.push(r), { ok: true, id: `v${spoken.length}` }) }, syncNow: () => clock, log: (e) => logs.push(e) });
  const r1 = desk.speak({ speaker: "cheif", text: "Tornado Warning for Coffee County, Alabama until 5:15 PM EST.", priority: "urgent", alertId: coffee.id });
  assert(!r1.ok && r1.status === 422 && r1.retry === "once" && r1.factSheet?.expires?.spoken === "4:15 PM Central" && spoken.length === 0, "first block: nothing aired; the reason and the fact sheet go back to the presenter");
  const r2 = desk.speak({ speaker: "cheif", text: "Tornado Warning for Coffee County, Alabama until 5:15 PM Eastern.", priority: "urgent", alertId: coffee.id });
  assert(r2.ok && r2.fallback && spoken.length === 1 && spoken[0].template && /4:15 PM Central/.test(spoken[0].text) && spoken[0].priority === "urgent", "the retry is blocked too: the safe template from the fact sheet is read instead");
  assert(logs.filter((l) => l.blocks?.length).length === 2 && logs.some((l) => l.stage === "template"), "both blocks and the template read are logged");
  const r3 = desk.speak({ speaker: "cheif", text: "Tornado Warning for Coffee County, Alabama until 4:15 PM Central.", priority: "urgent", alertId: coffee.id });
  assert(r3.ok && !r3.fallback && spoken.at(-1).alertKey === sheet.key && spoken.at(-1).rank === sheet.rank, "a true line passes and carries the alert's key and severity rank");
  const r4 = desk.speak({ speaker: "cheif", text: "A Tornado Warning is in effect for Coffee County, Alabama until 4:15 PM Central." });
  assert(r4.ok && spoken.at(-1).alertId === coffee.id, "a line without alertId is matched to the one alert it reads");
  clock = Date.parse("2026-12-14T21:58:00Z");
  reg.ingest({ type: "alert.end", id: coffee.id, key: sheet.key, reason: "cancelled", kind: "cancel", factSheet: buildFactSheet(coffee, { nowMs: clock, status: "cancel" }) });
  const bp = desk.beforePlay({ alertId: coffee.id, speaker: "cheif", original: "A Tornado Warning is in effect for Coffee County, Alabama until 4:15 PM Central." });
  assert(bp && /cancelled/.test(bp.text), "a queued line whose warning was cancelled before it aired is replaced by the cancellation");
  const g1 = desk.speak({ speaker: "gale", text: "A Tornado Warning is in effect for Coffee County until 4:15 PM Central. Take cover.", alertId: coffee.id });
  const g2 = desk.speak({ speaker: "gale", text: "A Tornado Warning is in effect for Coffee County until 4:15 PM Central. Take cover.", alertId: coffee.id });
  assert(!g1.ok && !g2.ok && g2.final && !spoken.some((x) => x.speaker === "gale"), "Gale's warning read is never aired, not even as a template");
}

console.log("\n11. Speak guard v2 rehearsal fixes: wrap-ups over several alerts, and no 'no alerts' while alerts are in effect");
{
  const giles = pick((a) => vtecHas(a, "KOHX.SV.W.0148") && a.messageType === "Alert");
  assert(!!giles, "fixture: Giles/Lawrence Severe Thunderstorm Warning found");
  const iso = "Mon 2026-12-14 3:45 PM CST (UTC-06:00)";
  const wrap = "That's the replay wrap: a Tornado Warning for Coffee County, Alabama until 4:15 PM Central, and a Severe Thunderstorm Warning for Giles and Lawrence Counties, Tennessee until 4:15 PM Central.";
  // (b) v2 rehearsal: this wrap-up was blocked because it carried one alertId (Coffee) and named Giles and Lawrence.
  const one = guardLine({ text: wrap, alertId: coffee.id, sheets: sheetsAt(iso, [coffee, giles]), nowMs: Date.parse(iso) });
  assert(!one.ok && rules(one).includes("place"), "with one alertId the wrap-up is blocked (the v2 rehearsal's block)");
  const both = guardLine({ text: wrap, alertId: coffee.id, alertIds: [coffee.id, giles.id], sheets: sheetsAt(iso, [coffee, giles]), nowMs: Date.parse(iso) });
  assert(both.ok, "with both alertIds the wrap-up passes: places checked against the combined fact sheets", both.blocks);
  assertEq(both.targets.length, 2, "the wrap-up targets both alerts");
  const onlyIds = guardLine({ text: wrap, alertIds: [coffee.id, giles.id], sheets: sheetsAt(iso, [coffee, giles]), nowMs: Date.parse(iso) });
  assert(onlyIds.ok, "alertIds alone (no alertId) works too");
  const badPlace = guardLine({ text: "Still in effect: a Tornado Warning for Coffee County, Alabama and a Severe Thunderstorm Warning for Giles and Maury Counties, Tennessee.", alertIds: [coffee.id, giles.id], sheets: sheetsAt(iso, [coffee, giles]), nowMs: Date.parse(iso) });
  assert(rules(badPlace).includes("place") && badPlace.blocks.some((b) => /Maury/.test(b.detail)), "a place in neither alert is still blocked in a wrap-up");
  const badZone = guardLine({ text: "A Tornado Warning for Coffee County, Alabama until 5:15 PM Eastern. A Severe Thunderstorm Warning for Giles and Lawrence Counties, Tennessee until 4:15 PM Central.", alertIds: [coffee.id, giles.id], sheets: sheetsAt(iso, [coffee, giles]), nowMs: Date.parse(iso) });
  assert(rules(badZone).includes("zone"), "each sentence of a wrap-up keeps its own county's zone (Coffee in Eastern is blocked)");
  const endedOne = guardLine({ text: "The Severe Thunderstorm Warning for Giles and Lawrence Counties, Tennessee has expired. The Tornado Warning for Coffee County, Alabama continues until 4:15 PM Central.", alertIds: [coffee.id, giles.id], sheets: sheetsAt(iso, [coffee, giles]), nowMs: Date.parse(iso) });
  assert(rules(endedOne).includes("ended"), "calling one active alert of a wrap-up expired is blocked");
  const okEnded = guardLine({ text: "The Tornado Warning for Coffee County, Alabama continues until 4:15 PM Central.", alertIds: [coffee.id, giles.id], sheets: sheetsAt(iso, [coffee, giles]), nowMs: Date.parse(iso) });
  assert(okEnded.ok, "a wrap-up that names only some of its alerts passes");

  // (a) v2 rehearsal: Gale's radar lines said there were no alerts while the sync had some in effect.
  const synced = { alerts: 2, warnings: 1, watches: 1, inView: 1, inViewWarnings: 1 };
  const quietIso = "Mon 2026-12-14 5:05 PM CST (UTC-06:00)";
  for (const line of ["No active alerts are displayed on screen.", "No alerts to report from this radar view.", "There aren't any warnings right now.", "All clear across the Southeast for now."]) {
    const r = guardLine({ text: line, speaker: "gale", sheets: [], nowMs: Date.parse(quietIso), synced });
    assert(!r.ok && rules(r).includes("no-alerts"), `blocked while the sync has alerts in effect: "${line}"`);
  }
  const nat = guardLine({ text: "No active alerts are displayed on screen.", speaker: "gale", sheets: [], nowMs: Date.parse(quietIso), synced: { alerts: 1, warnings: 0, watches: 1, inView: 0, inViewWarnings: 0 } });
  assert(rules(nat).includes("no-alerts"), "blocked when the only alert is elsewhere in the country (nationally)");
  const noneReally = guardLine({ text: "No active alerts right now.", speaker: "gale", sheets: [], nowMs: Date.parse(quietIso), synced: { alerts: 0, warnings: 0, watches: 0, inView: 0, inViewWarnings: 0 } });
  assert(noneReally.ok, "passes when the sync really has nothing in effect");
  const watchOnly = guardLine({ text: "No warnings are in effect, but a Tornado Watch continues.", speaker: "gale", sheets: [], nowMs: Date.parse(quietIso), synced: { alerts: 1, warnings: 0, watches: 1, inView: 0, inViewWarnings: 0 } });
  assert(!rules(watchOnly).includes("no-alerts"), "'no warnings' passes when only a watch is in effect");
  const fromSheets = guardLine({ text: "No alerts to report from this radar view.", speaker: "gale", sheets: sheetsAt("Mon 2026-12-14 3:35 PM CST (UTC-06:00)", [coffee]), nowMs: Date.parse("Mon 2026-12-14 3:35 PM CST (UTC-06:00)") });
  assert(rules(fromSheets).includes("no-alerts"), "blocked from the registry's active sheets when the sync summary is missing");
  for (const line of ["No new warnings in the last half hour.", "The warning is no longer in effect.", "Right now there is one Flash Flood Warning and one Tornado Watch."]) {
    const r = guardLine({ text: line, speaker: "gale", sheets: [], nowMs: Date.parse(quietIso), synced });
    assert(!rules(r).includes("no-alerts"), `not a 'no alerts' claim: "${line}"`);
  }

  // v2 rehearsal L72/L74: Gale's recap counts read from a stale active_recap (1 Tornado Warning, 3 Severe
  // Thunderstorm Warnings at 7:44 PM CST, when the sync had 2 Severe Thunderstorm Warnings and 1 Tornado Watch).
  const now744 = { alerts: 3, warnings: 2, watches: 1, inView: 0, inViewWarnings: 0, byEvent: { "Severe Thunderstorm Warning": 2, "Tornado Watch": 1 } };
  const c72 = guardLine({ text: "Right now there are one Tornado Warning, three Severe Thunderstorm Warnings, and one Tornado Watch.", speaker: "gale", sheets: [], nowMs: Date.parse(quietIso), synced: now744 });
  assertEq(c72.blocks.filter((b) => b.rule === "count").map((b) => b.detail.match(/"([^"]+)"/)[1]), ["one Tornado Warning", "three Severe Thunderstorm Warnings"], "L72: counts that are not the sync's current counts are blocked (only those)");
  const c73 = guardLine({ text: "Right now there are two Severe Thunderstorm Warnings and one Tornado Watch.", speaker: "gale", sheets: [], nowMs: Date.parse(quietIso), synced: now744 });
  assert(c73.ok, "L73: the right counts pass");
  const c74 = guardLine({ text: "There is one Severe Thunderstorm Warning active.", speaker: "gale", sheets: [], nowMs: Date.parse(quietIso), synced: now744 });
  assert(rules(c74).includes("count"), "L74: 'one Severe Thunderstorm Warning' while the sync has two is blocked");
  const cEnd = guardLine({ text: "Two Tornado Warnings have expired.", speaker: "gale", sheets: [], nowMs: Date.parse(quietIso), synced: now744 });
  assert(!rules(cEnd).includes("count"), "a count of warnings that ended is not checked against the counts in effect");
  const cRead = guardLine({ text: "A Severe Thunderstorm Warning is in effect until 8:15 PM Central.", speaker: "cheif", sheets: [], nowMs: Date.parse(quietIso), synced: now744 });
  assert(!rules(cRead).includes("count"), "'a Severe Thunderstorm Warning' (a read, not a count) is not checked");
  assert(guardLine({ text: "Right now there are 4 Flash Flood Warnings and 1 Tornado Watch.", speaker: "gale", sheets: [], nowMs: Date.parse(quietIso), synced: syncSummary({ counter: { items: [{ label: "Flash Flood Warnings", count: 4, event: "Flash Flood Warning" }, { label: "Tornado Watch", count: 1, event: "Tornado Watch" }], totals: { all: 5, warnings: 4, watches: 1 } }, ticker: { items: [] } }) }).ok, "counts read from the counter's labels and events pass (L1)");

  // The sync's data: in effect, in a view's bounds, zone-based apart.
  const data = {
    counter: { items: [{ label: "Flash Flood Warning", count: 1 }, { label: "Tornado Watch", count: 1 }], totals: { warnings: 1, watches: 1, advisories: 0, statements: 0, all: 2 } },
    ticker: { items: [
      { id: "ffw", key: "KMOB.FF.W.0062", event: "Flash Flood Warning", tier: "short-fused-warning", areas: ["Okaloosa, FL", "Santa Rosa, FL"], untilLabel: "until 4:15 PM CT" },
      { id: "toa", key: "KMLB.TO.A.0728", event: "Tornado Watch", tier: "watch", areas: ["Brevard, FL"], untilLabel: "until 1:00 AM ET" },
    ] },
    warnings: { items: [{ id: "ffw", key: "KMOB.FF.W.0062", event: "Flash Flood Warning", polygons: [[[-86.9, 30.4], [-86.5, 30.4], [-86.5, 30.9], [-86.9, 30.9]]] }] },
  };
  const se = syncedAlerts(data, { bounds: [-90, 28, -78, 37] });
  assert(se.known && se.inView.length === 1 && se.inView[0].id === "ffw" && se.zoneBased.length === 1 && se.zoneBased[0].id === "toa", "syncedAlerts: the polygon alert is in the southeast view, the watch is zone-based");
  const ne = syncedAlerts(data, { bounds: [-80, 38, -66, 48] });
  assert(ne.inView.length === 0 && ne.inEffect.find((a) => a.id === "ffw").inView === false, "syncedAlerts: not in a northeast view");
  assertEq(syncSummary(data, { bounds: [-90, 28, -78, 37] }), { alerts: 2, warnings: 1, watches: 1, inView: 1, inViewWarnings: 1, byEvent: { "Flash Flood Warning": 1, "Tornado Watch": 1 } }, "syncSummary counts nationally, in view and by event");
  assert(syncSummary(null) === null && !syncedAlerts(null).known, "no sync data: unknown, never 'none'");
  assert(bboxOverlap([0, 0, 1, 1], [1, 1, 2, 2]) && !bboxOverlap([0, 0, 1, 1], [1.1, 1.1, 2, 2]), "bboxOverlap");

  // Speak desk: alertIds through to the queue; the sync's data reaches the guard.
  let clock = Date.parse(iso);
  const reg = createAlertRegistry({ now: () => clock });
  for (const a of [coffee, giles]) reg.ingest({ type: "alert.new", id: a.id, factSheet: buildFactSheet(a, { nowMs: clock }) });
  const spoken = [];
  const desk = createSpeakDesk({ registry: reg, voice: { speak: (r) => (spoken.push(r), { ok: true, id: `v${spoken.length}` }) }, syncNow: () => clock, syncData: () => data });
  const w1 = desk.speak({ speaker: "cheif", text: wrap, alertId: coffee.id, alertIds: [coffee.id, giles.id] });
  assert(w1.ok && spoken.length === 1, "desk: the wrap-up with both ids is queued", w1);
  const q = spoken[0];
  assert(q.alertId === coffee.id && q.alertIds?.length === 2 && q.alertIds.includes(giles.id) && q.alertKey == null && q.rank === reg.get(coffee.id).rank, "desk: queued with every id, the most severe first (its rank), and no alertKey (it replaces no single read)");
  assert(desk.beforePlay({ alertId: coffee.id, alertIds: [coffee.id, giles.id], speaker: "cheif", original: wrap }) === null, "desk: the wrap-up still passes at air time");
  const n1 = desk.speak({ speaker: "gale", text: "No active alerts are displayed on screen." });
  assert(!n1.ok && n1.status === 422 && n1.reasons.some((b) => b.rule === "no-alerts"), "desk: Gale's 'no active alerts' is blocked from the sync's data");
  clock = Date.parse("Mon 2026-12-14 4:20 PM CST (UTC-06:00)");
  const late = desk.beforePlay({ alertId: coffee.id, alertIds: [coffee.id, giles.id], speaker: "cheif", original: wrap });
  assert(late && late.drop, "desk: a wrap-up whose times no longer hold is dropped at air time (no one template fits it)");

  // Voice queue carries alertIds on voice.queued; a wrap-up does not supersede a single read.
  const h = harness({ playMs: 40 });
  h.svc.speak({ speaker: "cheif", text: "Normal line.", priority: "normal" });
  h.svc.speak({ speaker: "cheif", text: "Coffee read.", priority: "urgent", rank: 130, alertKey: "TO1", alertId: "to" });
  h.svc.speak({ speaker: "cheif", text: "Wrap.", priority: "normal", rank: 130, alertId: "to", alertIds: ["to", "sv"] });
  const qd = h.events.filter((e) => e.ev === "voice.queued");
  assert(!h.events.some((e) => e.ev === "voice.dropped"), "a wrap-up does not drop the queued read of one of its alerts");
  assert(qd.some((e) => JSON.stringify(e.alertIds) === JSON.stringify(["to", "sv"])), "voice.queued carries alertIds");
  await h.until(() => h.events.filter((e) => e.ev === "voice.done").length >= 3);
}


console.log("\n12. Speak guard geography (v2 rehearsal): states, missing states, SPC MD areas, watch county lists");
{
  // Ground truth as the hub holds it: the real Dec 14 replay through the alert sync into the registry,
  // read at the replay time of each v2 line (test/fixtures/voice/rehearsal-v2-lines.json, every line passed to speak).
  const set = loadReplaySet("test/fixtures/alerts/replay-2026-12-14-southeast");
  let t = set.snapshots[0].ms;
  const feed = createReplayFeed({ set, clock: { now: () => t } });
  const events = [];
  const sync = createAlertSync({ feed, area: parseArea("CONUS"), now: () => t, publish: () => {}, emit: (e, p) => events.push({ e, ...JSON.parse(JSON.stringify(p)) }) });
  for (; t <= feed.endMs + 60_000; t += 30_000) await sync.tick();
  const V2 = JSON.parse(readFileSync("test/fixtures/voice/rehearsal-v2-lines.json", "utf8")).lines;
  // What spc_discussions_summary registers with guard.context (SPC's own "Areas affected" for MDs 2544-2546).
  const MD_CONTEXT = [
    "Mesoscale Discussion 2544 Areas affected...central into northern AL...southern Middle into southeast TN...far northwest GA\nConcerning...Severe potential...Watch possible",
    "Mesoscale Discussion 2545 Areas affected...Central Florida\nConcerning...Tornado Watch 727",
    "Mesoscale Discussion 2546 Areas affected...Southeast Alabama and adjacent portions of southwest Georgia and the Florida Panhandle\nConcerning...Severe potential...Watch unlikely",
  ];
  let now = 0;
  const reg = createAlertRegistry({ now: () => now });
  let ei = 0;
  const at = (ms) => {
    for (; ei < events.length && Date.parse(events[ei].at) <= ms; ei++) {
      now = Date.parse(events[ei].at);
      reg.ingest({ ...events[ei], type: events[ei].e });
    }
    now = ms;
  };
  const check = (L, text = L.text) => {
    at(L.replayTs * 1000);
    return guardLine({ text, speaker: L.speaker, alertId: L.alertId, alertIds: L.alertIds ?? [], sheets: reg.all({ includeEnded: true }), get: (id) => reg.get(id), context: /mesoscale/i.test(text) ? MD_CONTEXT : [], nowMs: L.replayTs * 1000 });
  };
  const NEW_BLOCKS = ["state", "no-state"];
  const NEW_FLAGS = ["md-area", "watch-subset"];
  const hits = {};
  for (const L of V2) {
    const r = check(L);
    const b = r.blocks.filter((x) => NEW_BLOCKS.includes(x.rule)).map((x) => x.rule);
    const f = r.flags.filter((x) => NEW_FLAGS.includes(x.rule)).map((x) => x.rule);
    if (b.length || f.length) hits[L.n] = { b, f, r };
  }
  const blocked = Object.keys(hits).filter((n) => hits[n].b.length).map(Number);
  assertEq(blocked, [64, 70, 77], "of all 80 v2 lines, the new geography rules block exactly L64, L70 and L77 (no false blocks)");
  assert(hits[64]?.r.blocks.some((x) => x.rule === "state" && /"Hillsborough" is in Florida/.test(x.detail) && /not Tennessee/.test(x.detail)) && !hits[64].r.blocks.some((x) => x.rule === "state" && /"Marion"/.test(x.detail)), "L64: 'Hillsborough and Marion Counties Tennessee' is blocked for Hillsborough (Florida) only", hits[64]?.r.blocks);
  assert(hits[70]?.r.blocks.some((x) => x.rule === "no-state" && /Bledsoe County, Tennessee/.test(x.detail)), "L70: Cheif's read of 'Bledsoe County' without Tennessee is blocked (alerts in effect in Tennessee and Florida)", hits[70]?.r.blocks);
  assert(hits[77]?.r.blocks.some((x) => x.rule === "no-state"), "L77: the Bledsoe expiry without its state is blocked");
  const mdFlagged = Object.keys(hits).filter((n) => hits[n].f.includes("md-area")).map(Number);
  assertEq(mdFlagged, [22, 26, 35], "the MD area flag fires on L22, L26 and L35 only");
  assert(hits[22].r.flags.some((x) => x.rule === "md-area" && /southeast Tennessee/.test(x.detail) && /2544/.test(x.detail)) && hits[22].r.flags.filter((x) => x.rule === "md-area").length === 1, "L22: flagged for leaving out southeast Tennessee (MD 2544); its Central Florida and Florida Panhandle sentences are not", hits[22].r.flags);
  assert(hits[22].r.ok && hits[26].r.ok && hits[35].r.ok, "MD lines are flagged, not blocked");
  const watchFlagged = Object.keys(hits).filter((n) => hits[n].f.includes("watch-subset")).map(Number);
  assert(watchFlagged.includes(80) && watchFlagged.includes(34) && watchFlagged.every((n) => [34, 45, 64, 80].includes(n)), "watch-subset flags L80 (and L34/L45/L64, which listed only NWS Melbourne's part), nothing else", watchFlagged);
  assert(hits[80].r.flags.some((x) => x.rule === "watch-subset" && /4 of the 12 counties/.test(x.detail) && /Hardee/.test(x.detail) && /Sarasota/.test(x.detail)) && hits[80].r.ok, "L80: 'Brevard, Orange, Osceola and Seminole' is 4 of Watch 728's 12 counties: flagged, naming the Tampa Bay ones", hits[80]?.r.flags);

  // The same lines said right pass the new rules.
  const byN = Object.fromEntries(V2.map((L) => [L.n, L]));
  const newRules = (r) => [...r.blocks.filter((x) => NEW_BLOCKS.includes(x.rule)), ...r.flags.filter((x) => NEW_FLAGS.includes(x.rule))];
  const fixes = [
    [64, "Tornado Warnings for Jackson County Alabama have expired and been cancelled. The Tornado Warning for Marion County Tennessee, Severe Thunderstorm Warnings for Hillsborough County Florida and Marion County Tennessee, and the Tornado Watch for 12 Florida counties remain in effect."],
    [64, "Severe Thunderstorm Warnings remain in effect for Hillsborough County, Florida and Marion County, Tennessee."],
    [70, "Severe Thunderstorm Warning for Bledsoe County, Tennessee. Until 8:15 PM Central. Melvine, Mount Crest, Fall Creek Falls State Park. Move to an interior room on the lowest floor."],
    [77, "The National Weather Service says the Severe Thunderstorm Warning for Bledsoe County, Tennessee will expire at 8:15 PM Central."],
    [22, "SPC mesoscale discussions: central into northern Alabama, southern Middle into southeast Tennessee and far northwest Georgia - severe potential, watch possible at 40% probability. Central Florida - some threat for severe winds and tornadoes persisting. Southeast Alabama, southwest Georgia and Florida Panhandle - severe potential but watch unlikely at 5% probability."],
    [80, "The active Tornado Watch covers Brevard, Orange, Osceola, Seminole, Hardee, Hillsborough, Manatee, Pasco, Pinellas, Polk, DeSoto and Sarasota Counties in Florida."],
    [80, "The Tornado Watch includes Brevard and Orange Counties in Florida, among others."],
  ];
  for (const [n, text] of fixes) {
    const r = check(byN[n], text);
    assert(newRules(r).length === 0, `correct form of L${n} passes: "${text.slice(0, 70)}..."`, newRules(r));
  }

  // Careful cases that must not block.
  const L70 = byN[70];
  assert(!newRules(check(L70, "Severe Thunderstorm Warning for Bledsoe County, Tennessee, until 8:15 PM Central. Bledsoe County, move indoors now.")).length, "the county again later in the line is fine once its state was said");
  assert(!check(L70, "Severe Thunderstorm Warning in Tennessee for Bledsoe County until 8:15 PM Central.").blocks.some((x) => x.rule === "no-state"), "the state anywhere in the line counts");
  at(Date.parse("Mon 2026-12-14 3:35 PM CST (UTC-06:00)"));
  const onlyAl = guardLine({ text: "Tornado Warning for Coffee County until 4:15 PM Central.", alertId: coffee.id, sheets: sheetsAt("Mon 2026-12-14 3:35 PM CST (UTC-06:00)", [coffee]), nowMs: Date.parse("Mon 2026-12-14 3:35 PM CST (UTC-06:00)") });
  assert(!onlyAl.blocks.some((x) => x.rule === "no-state"), "no state is fine when every alert in effect is in one state and the county name is in one state");
  const gale = guardLine({ text: "Storms are moving through Bledsoe County right now.", speaker: "gale", sheets: reg.all({ includeEnded: true }), get: (id) => reg.get(id), nowMs: L70.replayTs * 1000 });
  assert(!gale.blocks.some((x) => x.rule === "no-state"), "a line that reads no warning (no alertId) is not held to the state rule");
  const brief = guardLine({ text: "Radar shows a strong storm over Jackson County, Mississippi.", speaker: "gale", sheets: reg.all({ includeEnded: true }), get: (id) => reg.get(id), context: ["Strong storm over Jackson County, Mississippi, moving east."], nowMs: L70.replayTs * 1000 });
  assert(!brief.blocks.some((x) => x.rule === "state"), "a county named with another state in what the presenter was given is not blocked (Jackson County, Mississippi from a briefing)");

  // The parsers on their own.
  assertEq(mdRegions("central into northern AL...southern Middle into southeast TN...far northwest GA").map((r) => [r.state, [...r.dirs].sort()]), [["alabama", ["central", "north"]], ["tennessee", ["middle", "south", "southeast"]], ["georgia", ["northwest"]]], "mdRegions: MD 2544's areas by state with SPC's direction words");
  assertEq(mdRegions("Southeast Alabama and adjacent portions of southwest Georgia and the Florida Panhandle").map((r) => [r.state, [...r.dirs]]), [["alabama", ["southeast"]], ["georgia", ["southwest"]], ["florida", ["panhandle"]]], "mdRegions: MD 2546 ('and adjacent portions of', 'the Florida Panhandle')");
  assertEq(mdAreasFromContext(MD_CONTEXT).map((d) => d.number), [2544, 2545, 2546], "mdAreasFromContext reads the MDs the tool registered");
  const idx = new Map([["hillsborough", new Set(["florida"])], ["marion", new Set(["tennessee"])], ["van buren", new Set(["tennessee"])]]);
  assertEq(countyStateLists("Severe Thunderstorm Warnings for Hillsborough and Marion Counties Tennessee, and more.", idx).map((g) => [g.state, g.counties]), [["tennessee", ["hillsborough", "marion"]]], "countyStateLists: 'Hillsborough and Marion Counties Tennessee'");
  assertEq(countyStateLists("For Van Buren County, Tennessee and Hillsborough County in Florida.", idx).map((g) => [g.state, g.counties]), [["tennessee", ["van buren"]], ["florida", ["hillsborough"]]], "countyStateLists: multi-word names, 'in Florida'");
  assertEq(countyStateLists("Storms near Marion move toward Tennessee.", idx), [], "countyStateLists: a name not in a county list is not read as one");
}

console.log("\n7. Presenter speak tool");
for (const a of ["cheif", "gale"]) {
  const src = readFileSync(`agents/${a}-presenter/agent/tools/speak.ts`, "utf8");
  // The main speaker is fixed by the calling agent: no top-level speaker input. lines[] may name a speaker, but only cheif|gale.
  const top = src.replace(/lines:\s*z[\s\S]*?\.optional\(\)\s*\.describe\(/, "LINES(");
  assert(src.includes(`const SPEAKER = "${a}"`) && !/speaker:\s*z\./.test(top) && /speakLine\(\{ speaker: SPEAKER,/.test(src), `${a}'s speak tool fixes the speaker (not an input)`);
  const anySpk = src.match(/speaker:\s*z\./g) ?? [];
  const lineSpk = src.match(/speaker:\s*z\.enum\(\["cheif", "gale"\]\)(\.optional\(\))?[,\s]/g) ?? [];
  assert(anySpk.length === 1 && lineSpk.length === 1, `${a}'s lines[] speaker is exactly cheif | gale in the schema`);
  assert(/endsTurn: true/.test(src), `${a}'s speak tool ends the turn: no unheard text reply`);
}
{
  // lines[] speakers at run time: exactly cheif or gale, or left out (the caller); anything else is refused, not guessed.
  const { speakSequence } = await import("../lib/presenters/speak.mjs");
  const sent = [];
  const command = async (c, a) => { sent.push([c, a]); return { ok: true, status: 200, body: { id: "s1" } }; };
  const same = { same: true };
  const ok = await speakSequence({ speaker: "gale", command }, { text: "Over to Cheif.", visual: { overlays: { crew: "on" } }, lines: [{ text: "Thanks, Gale.", speaker: "cheif", visual: same }, { text: "And back.", visual: same }], sequenceKind: "handoff" });
  const seqSent = () => sent.filter((x) => x[0] === "voice.sequence");
  assert(ok.ok && seqSent().length === 1 && sent[0][1].lines.every((l) => l.visual) && sent[0][1].lines.map((l) => l.speaker).join() === "gale,cheif,gale" && sent[0][1].owner === "gale", "lines[] keeps per-line speakers; the first line and unnamed lines are the calling agent");
  for (const bad of ["Cheif", "chief", "narrator", "", null]) {
    const r = await speakSequence({ speaker: "gale", command }, { text: "Over to Cheif.", lines: [{ text: "Thanks.", speaker: bad }] });
    assert(r.ok === false && r.status === 400 && /exactly "cheif" or "gale"/.test(r.error), `lines[] speaker ${JSON.stringify(bad)} refused`);
  }
  assert(seqSent().length === 1, "a refused lines[] speaker never reaches the hub");
}

// ---------------------------------------------------------------------------
console.log("\n13. Kokoro engine (VOICE_ENGINE=kokoro, the default): mocked service, prefetch, hub without an ElevenLabs key");
{
  const { synthesize: kSynth, health: kHealth, wavDurationMs } = await import("../lib/voice/kokoro.mjs");
  const { voiceEngine, KOKORO_VOICES, kokoroUrl, DEFAULT_KOKORO_URL } = await import("../lib/voice/voices.mjs");
  const { createUnmeteredUsage } = await import("../lib/voice/usage.mjs");
  const { createServer } = await import("http");

  assert(voiceEngine({}) === "kokoro" && voiceEngine({ VOICE_ENGINE: "elevenlabs" }) === "elevenlabs" && voiceEngine({ VOICE_ENGINE: "nonsense" }) === "kokoro", "VOICE_ENGINE defaults to kokoro; elevenlabs only when asked");
  assertEq(KOKORO_VOICES.cheif, { voice: "am_michael", speed: 1.25, lang: "en-us" }, "Cheif = am_michael, speed 1.25, en-us");
  assertEq(KOKORO_VOICES.gale, { voice: "am_puck", speed: 0.95, lang: "en-us" }, "Gale = am_puck, speed 0.95, en-us (American, replaces bm_fable)");
  assert(kokoroUrl({}) === DEFAULT_KOKORO_URL && kokoroUrl({ KOKORO_URL: "http://x:1/" }) === "http://x:1", "KOKORO_URL default http://127.0.0.1:8880, trailing slash trimmed");
  const ch = normalizeForSpeech("Cheif here. Back to you, Cheif. CHEIF.");
  assert(ch.original === "Cheif here. Back to you, Cheif. CHEIF." && ch.spoken === "Chief here. Back to you, Chief. CHIEF.", "TTS text says 'Chief'; the original (on-screen) spelling stays 'Cheif'");
  assertEq(N("Cheif's update at 4:15 PM CST"), "Chief's update at four fifteen PM Central", "'Chief' alongside the rest of the normaliser");

  // A real 24 kHz 16-bit mono WAV of 0.5 s, like the service returns.
  const wav = (ms) => {
    const rate = 24000, n = Math.round((rate * ms) / 1000), b = Buffer.alloc(44 + n * 2);
    b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12); b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
    b.write("data", 36); b.writeUInt32LE(n * 2, 40);
    return b;
  };
  assert(wavDurationMs(wav(500)) === 500 && wavDurationMs(Buffer.from("not a wav")) === 0, "WAV length read from its header");

  // Mocked fetch: request shape, response, errors.
  const reqs = [];
  const okFetch = async (url, init) => {
    reqs.push({ url, body: JSON.parse(init.body) });
    return new Response(wav(750), { status: 200, headers: { "content-type": "audio/wav" } });
  };
  const r1 = await kSynth({ speaker: "cheif", text: "Chief here.", env: { KOKORO_URL: "http://kokoro.test:8880" }, fetchImpl: okFetch });
  assertEq(reqs[0], { url: "http://kokoro.test:8880/synthesize", body: { text: "Chief here.", voice: "am_michael", speed: 1.25, lang: "en-us" } }, "Cheif → POST /synthesize with am_michael 1.25 en-us");
  assert(r1.mime === "audio/wav" && r1.durationMs === 750 && Buffer.isBuffer(r1.audio), "returns { audio, mime: audio/wav, durationMs }");
  await kSynth({ speaker: "gale", text: "Gale here.", env: {}, fetchImpl: okFetch });
  assert(reqs[1].url === "http://127.0.0.1:8880/synthesize" && reqs[1].body.voice === "am_puck" && reqs[1].body.speed === 0.95, "Gale → am_puck 0.95 on the default URL");
  let e500 = null;
  try { await kSynth({ speaker: "cheif", text: "x", env: {}, fetchImpl: async () => new Response(JSON.stringify({ ok: false, error: "boom" }), { status: 500 }) }); } catch (e) { e500 = e; }
  assert(e500?.status === 500 && /Kokoro HTTP 500: boom/.test(e500.message), "service error → VoiceApiError with its status");
  let eDown = null;
  try { await kSynth({ speaker: "cheif", text: "x", env: {}, fetchImpl: async () => { throw new TypeError("fetch failed"); } }); } catch (e) { eDown = e; }
  assert(eDown?.status === 503 && /docker compose up -d kokoro/.test(eDown.message), "service down → 503 that says how to start it");
  let eSpk = null;
  try { await kSynth({ speaker: "nobody", text: "x", fetchImpl: okFetch }); } catch (e) { eSpk = e; }
  assert(eSpk?.status === 400, "unknown speaker refused before any request");

  // Unmetered usage: Kokoro is free, so no warning and never a switch to dry-run.
  const um = createUnmeteredUsage();
  um.record(1e9);
  assert(um.allows(1e9) && !um.status().warn && !um.status().blocked && um.status().unmetered, "Kokoro usage is counted but never warns or blocks");

  // Prefetch: sentence 2 is made while sentence 1 plays (no gap between sentences).
  const log2 = [];
  const pf = createVoiceService({
    mode: "live", engine: "kokoro", prefetch: true, usage: createUnmeteredUsage(), log: () => {},
    emit: () => {},
    synthesize: async ({ text }) => { log2.push(`synth:${text}`); await sleep(20); log2.push(`made:${text}`); return { audio: wav(60), mime: "audio/wav", durationMs: 60 }; },
    play: async (clip) => { log2.push(`play:${clip.seq}`); await sleep(60); log2.push(`end:${clip.seq}`); },
  });
  pf.speak({ speaker: "cheif", text: "One. Two. Three." });
  const t2 = Date.now();
  while (!pf.idle() && Date.now() - t2 < 3000) await sleep(5);
  assert(log2.indexOf("synth:Two.") < log2.indexOf("end:0") && log2.indexOf("synth:Three.") < log2.indexOf("end:1"), "prefetch: the next sentence is synthesised while the current one plays");
  assert(log2.filter((x) => x.startsWith("play:")).length === 3, "all three sentences played once");
  assert(pf.status().engine === "kokoro", "voice.status says the engine");

  // Prefetch + urgent cut: the prefetched sentence of the cut line is never played.
  const played3 = [];
  const pc = createVoiceService({
    mode: "live", engine: "kokoro", prefetch: true, usage: createUnmeteredUsage(), log: () => {}, emit: () => {},
    synthesize: async ({ text }) => { await sleep(5); return { audio: wav(40), mime: "audio/wav", durationMs: 40 }; },
    play: async (clip) => { played3.push(`${clip.id}:${clip.seq}`); await sleep(40); },
  });
  pc.speak({ speaker: "cheif", text: "Routine one. Routine two. Routine three.", id: "n" });
  await sleep(15);
  pc.speak({ speaker: "cheif", text: "Tornado Warning.", priority: "urgent", id: "u" });
  const t3 = Date.now();
  while (!pc.idle() && Date.now() - t3 < 3000) await sleep(5);
  assertEq(played3, ["n:0", "u:0"], "urgent cut at the sentence end; the cut line's prefetched sentence is dropped");

  // voice.stop during play aborts the prefetch too.
  let aborted = 0;
  const ps = createVoiceService({
    mode: "live", engine: "kokoro", prefetch: true, usage: createUnmeteredUsage(), log: () => {}, emit: () => {},
    synthesize: ({ text, signal }) => new Promise((res, rej) => {
      let settled = false;
      const t = setTimeout(() => { settled = true; res({ audio: wav(40), mime: "audio/wav", durationMs: 40 }); }, text.startsWith("A") ? 1 : 500);
      signal.addEventListener("abort", () => { if (settled) return; clearTimeout(t); aborted++; rej(new Error("aborted")); });
    }),
    play: (clip, signal) => new Promise((r) => { const t = setTimeout(r, 400); signal.addEventListener("abort", () => { clearTimeout(t); r(); }); }),
  });
  ps.speak({ speaker: "cheif", text: "A first. B second." });
  await sleep(50);
  ps.stop();
  const t4 = Date.now();
  while (!ps.idle() && Date.now() - t4 < 2000) await sleep(5);
  assert(aborted === 1 && ps.idle(), "voice.stop aborts the playing sentence and the prefetch");

  // ElevenLabs keeps prefetch off (never billed for a sentence a cut drops).
  const el = [];
  const ne = createVoiceService({
    mode: "live", usage: createUnmeteredUsage(), log: () => {}, emit: () => {},
    synthesize: async ({ text }) => { el.push(`synth:${text}`); return Buffer.alloc(160); },
    play: async (clip) => { el.push(`play:${clip.seq}:${clip.mime}`); await sleep(10); el.push(`end:${clip.seq}`); },
  });
  ne.speak({ speaker: "cheif", text: "One. Two." });
  const t5 = Date.now();
  while (!ne.idle() && Date.now() - t5 < 2000) await sleep(5);
  assertEq(el, ["synth:One.", "play:0:audio/mpeg", "end:0", "synth:Two.", "play:1:audio/mpeg", "end:1"], "ElevenLabs path unchanged: MP3 clips, no prefetch");

  // Hub in live mode with Kokoro and no ElevenLabs key, against a mock Kokoro service.
  const got = [];
  const mock = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ ok: true, model: "mock.onnx", voices: 54 })); }
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => { got.push(JSON.parse(body)); const w = wav(200); res.writeHead(200, { "content-type": "audio/wav", "content-length": w.length }); res.end(w); });
  });
  await new Promise((r) => mock.listen(0, "127.0.0.1", r));
  const MOCK_URL = `http://127.0.0.1:${mock.address().port}`;
  const HUB2 = 3096;
  const hub2 = spawn("node", ["socket-server.mjs"], {
    env: { ...process.env, SOCKET_PORT: String(HUB2), AGENT_API_KEY: "k", AGENT_ADMIN_KEY: "a", VOICE_MODE: "live", VOICE_ENGINE: "", ELEVENLABS_API_KEY: "", KOKORO_URL: MOCK_URL, VOICE_ON_AIR: "cheif", NEXT_PUBLIC_APP_URL: "http://localhost:1", NODE_USE_ENV_PROXY: "", AGENT_MODE_ON_START: "on" },
    cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"],
  });
  let log3 = "";
  hub2.stdout.on("data", (d) => (log3 += d));
  hub2.stderr.on("data", (d) => (log3 += d));
  const t6 = Date.now();
  while (!(log3.includes("Hub running") && log3.includes("Kokoro ready")) && Date.now() - t6 < 10000) await sleep(50);
  assert(log3.includes("engine kokoro, mode live") && log3.includes("Kokoro ready"), "hub: engine kokoro by default, live, checks the Kokoro service at start");
  const op = socketIo(`http://localhost:${HUB2}`, { transports: ["websocket"] });
  await new Promise((r) => op.on("connect", r));
  // No agent:set-enabled here: AGENT_MODE_ON_START=on starts the hub with Agent Mode on.
  const clips = [];
  op.on("voice:audio", (clip) => { clips.push(clip); setTimeout(() => op.emit("voice:played", { id: clip.id, seq: clip.seq }), 5); });
  const sp = await realFetch(`http://localhost:${HUB2}/agent/command`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer k" }, body: JSON.stringify({ command: "voice.speak", args: { speaker: "cheif", text: "Cheif here. Highs near 55°F.", visual: { same: true } } }) });
  const spb = await sp.json();
  assert(sp.status === 200 && spb.mode === "live", "live voice.speak accepted with no ElevenLabs key (Agent Mode on at start via AGENT_MODE_ON_START=on)");
  const t7 = Date.now();
  while (clips.length < 2 && Date.now() - t7 < 5000) await sleep(20);
  assert(clips.length === 2 && clips.every((c) => !c.dryRun && c.mime === "audio/wav" && c.durationMs === 200), "the /voice source gets real WAV clips (not dry-run) with their length");
  assertEq(got.map((g) => [g.text, g.voice, g.speed]), [["Chief here.", "am_michael", 1.25], ["Highs near fifty-five degrees.", "am_michael", 1.25]], "the Kokoro service got 'Chief' and the normalised text, sentence by sentence");
  const st2 = await (await realFetch(`http://localhost:${HUB2}/agent/command`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer k" }, body: JSON.stringify({ command: "voice.status", args: {} }) })).json();
  assert(st2.engine === "kokoro" && st2.usage.unmetered === true && st2.mode === "live", "voice.status: engine kokoro, unmetered usage, still live");
  assert(!/ELEVENLABS_API_KEY is not set|elevenlabs/i.test(log3.replace(/engine kokoro/g, "")), "no ElevenLabs call or key error with the kokoro engine");
  op.disconnect();
  hub2.kill("SIGTERM");
  mock.close();

  // Real Kokoro on CPU (smoke): runs when a Kokoro service answers at KOKORO_URL
  // (default http://127.0.0.1:8880). KOKORO_SMOKE=1 makes a missing service a failure.
  let up = null;
  try { up = await kHealth({ fetchImpl: realFetch }); } catch { up = null; }
  if (!up) {
    if (process.env.KOKORO_SMOKE === "1") assert(false, `real Kokoro smoke: no service at ${kokoroUrl()}`);
    else console.log(`  - real Kokoro smoke skipped: no service at ${kokoroUrl()} (docker compose up -d kokoro; KOKORO_SMOKE=1 to require it)`);
  } else {
    for (const sp of ["cheif", "gale"]) {
      const text = normalizeForSpeech(sp === "cheif" ? "Cheif here. Tornado Warning for Coffee Co. until 4:15 PM CST." : "Gale here with the outlook. Winds 40-50 mph tonight.").spoken;
      const t = Date.now();
      const out = await kSynth({ speaker: sp, text, fetchImpl: realFetch });
      const took = Date.now() - t;
      assert(out.durationMs > 1000 && out.audio.length > 44 && out.mime === "audio/wav", `real Kokoro (${up.model}): ${sp} ${(out.durationMs / 1000).toFixed(2)} s of audio in ${(took / 1000).toFixed(2)} s, RTF ${(took / out.durationMs).toFixed(2)}`);
    }
  }
}

// Pre-voiced bank audio goes straight through the existing single-speaker queue.
{
  let synthesized = 0;
  const h = harness({ mode: "live", synthesize: async () => { synthesized++; return { audio: Buffer.alloc(200), mime: "audio/wav", durationMs: 100 }; } });
  const audioBase64 = Buffer.from("prevoiced").toString("base64");
  const queued = h.svc.speak({ speaker: "cheif", text: "Cached line.", preSynthesized: { audioBase64, mime: "audio/wav", durationMs: 100 } });
  await h.until(() => h.events.some((e) => e.ev === "voice.done" && e.id === queued.id));
  assert(queued.ok && synthesized === 0 && h.played[0]?.audioBase64 === audioBase64, "banked pre-voiced audio plays without running TTS again");
  const dry = harness({ mode: "dry-run", synthesize: async () => { synthesized++; } });
  dry.svc.speak({ speaker: "gale", text: "Cached line.", preSynthesized: { audioBase64, mime: "audio/wav", durationMs: 100 } });
  await dry.until(() => dry.played.length > 0);
  assert(dry.played[0]?.dryRun === true, "dry-run mode never plays cached live audio");
}

// ---------------------------------------------------------------------------
console.log("\n14. Locked sequences: voiced first, back to back, gates, a warning cuts and never resumes");
{
  // A handoff as a sequence: Gale's toss and Cheif's answer, gate "all": Cheif's warning read waits for both.
  const h = harness({ playMs: 15 });
  h.svc.speak({ speaker: "gale", text: "Gale is mid segment. Still going.", id: "g0" });
  const seq = h.svc.speakSequence({ id: "hand", kind: "handoff", owner: "runner", gate: "all", lines: [{ speaker: "gale", text: "Cheif has a new warning." }, { speaker: "cheif", text: "Thanks, Gale." }] });
  const warn = h.svc.speak({ speaker: "cheif", text: "A Tornado Warning is in effect. Get to your safe place now.", priority: "urgent", id: "warn" });
  h.svc.speak({ speaker: "gale", text: "A later normal line.", id: "later" });
  assert(seq.ok && seq.kind === "handoff" && seq.lines.length === 2 && warn.ok, "handoff sequence queued (two speakers), then a warning read");
  await h.until(() => h.svc.idle());
  const ids = [...new Set(h.played.map((c) => c.id))];
  assertEq(ids, ["g0", "hand.1", "hand.2", "warn", "later"], "gate all: toss, answer, then the warning read (never answered before it is said), then the rest");
  const st = h.events.filter((e) => e.ev === "voice.seq" && e.id === "hand").map((e) => e.state);
  assertEq(st, ["queued", "ready", "start", "end"], "voice.seq: queued -> ready (all voiced before it starts) -> start -> end");
  const startedSeq = h.events.filter((e) => e.ev === "voice.started" && e.seqId === "hand");
  assert(startedSeq.length === 2 && startedSeq.every((e) => e.seqKind === "handoff") && startedSeq[0].seqIndex === 0 && startedSeq[1].seqIndex === 1, "voice.started carries seqId / seqIndex / seqKind (the director reads a handoff and moves nothing)");
  assert(h.maxConcurrent() === 1, "no overlap inside a sequence");
}
{
  // A handback never overtakes the outgoing speaker's lines queued before it (rehearsal r1: "Gale, back to you."
  // aired before Cheif's cancel read, which then played after Gale was back on air).
  const h = harness({ playMs: 15 });
  h.svc.speak({ speaker: "gale", text: "Gale is finishing a line.", id: "g0" });
  h.svc.speak({ speaker: "cheif", text: "The National Weather Service has cancelled the Tornado Warning for Coffee County, Alabama.", id: "read" });
  const hb = h.svc.speakSequence({ id: "back", kind: "handback", owner: "runner", gate: "normal", lines: [{ speaker: "cheif", text: "Gale, back to you." }, { speaker: "gale", text: "Thanks, Cheif." }] });
  h.svc.speak({ speaker: "gale", text: "Gale's next segment.", id: "g1" });
  await h.until(() => h.svc.idle());
  assertEq([...new Set(h.played.map((c) => c.id))], ["g0", "read", "back.1", "back.2", "g1"], "handback: Cheif's queued read first, then the toss back, then Gale's next line");
  assert(hb.ok && h.maxConcurrent() === 1, "handback queued; no overlap");
}
{
  // Rehearsal r6: a handback (gate normal) still being voiced at the head of the sequence queue,
  // then the next warning's handoff (gate all), then that warning's urgent read. The read waits
  // for its own handoff even though the head sequence's gate lets urgent lines through.
  const slow = async ({ text }) => { await new Promise((r) => setTimeout(r, /back to you|Thanks, Cheif/.test(text) ? 120 : 5)); return { audio: Buffer.alloc(200), mime: "audio/wav", durationMs: 10 }; };
  const h = harness({ mode: "live", synthesize: slow, playMs: 10 });
  h.svc.speakSequence({ id: "back", kind: "handback", owner: "runner", gate: "normal", lines: [{ speaker: "cheif", text: "Gale, back to you." }, { speaker: "gale", text: "Thanks, Cheif." }] });
  h.svc.speakSequence({ id: "hand", kind: "handoff", owner: "runner", gate: "all", lines: [{ speaker: "gale", text: "Cheif has a new warning." }, { speaker: "cheif", text: "Thanks, Gale. Here's the latest warning." }] });
  h.svc.speak({ speaker: "cheif", text: "Severe Thunderstorm Warning for Giles County, Tennessee.", priority: "urgent", id: "stw" });
  await h.until(() => h.svc.idle());
  assertEq([...new Set(h.played.map((c) => c.id))], ["back.1", "back.2", "hand.1", "hand.2", "stw"], "a warning read never airs before its own handoff, even behind a slow handback");
}
{
  // Back to back: nothing queued after it gets in between its lines.
  const h = harness({ playMs: 20 });
  const b = h.svc.speakSequence({ id: "bank-1", kind: "bank", owner: "runner", lines: [{ speaker: "gale", text: "Bank line one." }, { speaker: "gale", text: "Bank line two." }, { speaker: "gale", text: "Bank line three." }] });
  await h.until(() => h.events.some((e) => e.ev === "voice.seq" && e.id === "bank-1" && e.state === "start"));
  h.svc.speak({ speaker: "gale", text: "A presenter line queued mid-sequence.", id: "mid" });
  await h.until(() => h.svc.idle());
  assertEq([...new Set(h.played.map((c) => c.id))], ["bank-1.1", "bank-1.2", "bank-1.3", "mid"], "a banked segment airs as one sequence: nothing inserted between its lines");
  assert(b.ok && b.kind === "bank", "kind bank accepted");
}
{
  // A warning cuts it at the end of the current sentence; the rest is dropped and never resumed.
  const h = harness({ playMs: 40 });
  h.svc.speakSequence({ id: "list", kind: "list", owner: "gale", lines: [{ speaker: "gale", text: "First item. More on the first." }, { speaker: "gale", text: "Second item." }, { speaker: "gale", text: "Third item." }] });
  await h.until(() => h.events.some((e) => e.ev === "voice.started" && e.id === "list.1"));
  await sleep(10);
  h.svc.speak({ speaker: "cheif", text: "A Tornado Warning is in effect.", priority: "urgent", id: "warn", alertId: "w1" });
  await h.until(() => h.svc.idle());
  const ids = h.played.map((c) => `${c.id}${c.seq}`);
  assertEq(ids, ["list.10", "warn0"], "cut after its current sentence; the warning plays; nothing of the sequence resumes");
  const cut = h.events.find((e) => e.ev === "voice.seq" && e.id === "list" && e.state === "cut-by-warning");
  assert(cut && cut.playedLines === 1 && cut.droppedLines.length === 2 && cut.lineSpeakers.join() === "gale,gale,gale", "voice.seq cut-by-warning: lines played, dropped ids and speakers (the runner's re-entry reads them)");
}
{
  const h = harness();
  assert(h.svc.speakSequence({ lines: [{ speaker: "gale", text: "Tornado Warning!", priority: "urgent" }] }).status === 403, "an urgent line from Gale in a sequence is refused (only Cheif reads warnings)");
  assert(h.svc.speakSequence({ lines: Array.from({ length: 13 }, () => ({ speaker: "gale", text: "x." })) }).status === 400, "at most 12 lines");
  assert(h.svc.speakSequence({ lines: [] }).status === 400, "no lines -> refused");
  // The 90 s cap scaled down: this one service caps sequences at 50 ms (400 words at 1 ms/word is over it).
  const capped = harness({ seqMaxMs: 50 });
  const big = capped.svc.speakSequence({ lines: [{ speaker: "gale", text: Array.from({ length: 400 }, () => "word").join(" ") + "." }] });
  assert(big.ok === false && /cap/.test(big.error ?? ""), "over the 90 s cap -> refused, split it");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
