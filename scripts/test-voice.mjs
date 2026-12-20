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
console.log("\n7. Presenter speak tool");
for (const a of ["cheif", "gale"]) {
  const src = readFileSync(`agents/${a}-presenter/agent/tools/speak.ts`, "utf8");
  assert(src.includes(`const SPEAKER = "${a}"`) && !/speaker:\s*z\./.test(src), `${a}'s speak tool fixes the speaker (not an input)`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
