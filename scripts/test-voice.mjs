// test:voice — the Derecho voice pipeline, entirely in dry-run. ElevenLabs is
// never called: fetch to api.elevenlabs.io throws, and "live" paths use a fake
// synthesizer.

import { spawn } from "child_process";
import { mkdtempSync, readFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { io as socketIo } from "socket.io-client";
import { createVoiceService, silentWav } from "../lib/voice/service.mjs";
import { createUsageGuard } from "../lib/voice/usage.mjs";
import { normalizeForSpeech, splitSentences } from "../lib/voice/normalize.mjs";
import { VOICES, DEFAULT_MODEL_ID, voiceMode } from "../lib/voice/voices.mjs";
import { guardLine, properPhraseList } from "../lib/voice/guard.mjs";
import { createSpeakDesk } from "../lib/voice/speak-desk.mjs";
import { createAlertRegistry } from "../lib/alerts/registry.mjs";
import { buildFactSheet, templateRead, refreshFactSheet } from "../lib/alerts/fact-sheet.mjs";
import { mapAlert } from "../lib/weather/alerts.mjs";
import { factSourceOf } from "../lib/alerts/diff.mjs";
import { gunzipSync } from "zlib";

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
function harness({ mode = "dry-run", limit = 10_000, synthesize, playMs = 15, usageFile } = {}) {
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

  const g = await cmd("voice.speak", { speaker: "gale", text: "Hi, I'm Gale." });
  assert(g.status === 409 && /not on air/.test(g.body.error), "Gale not on air → 409");
  const gu = await cmd("voice.speak", { speaker: "gale", text: "Warning!", priority: "urgent" });
  assert(gu.status === 403 && /Only Cheif reads warnings/.test(gu.body.error), "Gale urgent → refused with a clear error");
  const c = await cmd("voice.speak", { speaker: "cheif", text: "You're watching Derecho. Highs near 55°F." });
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
  await cmd("voice.speak", { speaker: "cheif", text: "One. Two. Three. Four. Five." });
  const stop = await cmd("voice.stop", {}, ADMIN);
  assert(stop.status === 200 && stop.body.ok, "voice.stop with the admin key");

  const onAir = await new Promise((r) => operator.emit("voice:set-on-air", "gale", r));
  assert(onAir.ok && onAir.onAir === "gale", "operator hands the air to Gale");
  const g2 = await cmd("voice.speak", { speaker: "gale", text: "Thanks, Cheif." });
  const c2 = await cmd("voice.speak", { speaker: "cheif", text: "Back to me." });
  assert(g2.status === 200 && c2.status === 409, "now Gale may speak and Cheif gets 409");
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

console.log("\n7. Presenter speak tool");
for (const a of ["cheif", "gale"]) {
  const src = readFileSync(`agents/${a}-presenter/agent/tools/speak.ts`, "utf8");
  assert(src.includes(`const SPEAKER = "${a}"`) && !/speaker:\s*z\./.test(src), `${a}'s speak tool fixes the speaker (not an input)`);
  assert(/endsTurn: true/.test(src), `${a}'s speak tool ends the turn: no unheard text reply`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
