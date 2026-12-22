// voice:say — manual LIVE speech test, run on your own PC (never in CI):
//   npm run voice:say -- --speaker cheif "Testing one two three"
// VOICE_ENGINE=kokoro (default): calls the local Kokoro service
// (docker compose up -d kokoro), saves logs/voice-say-<speaker>.wav and prints
// the synth time and real-time factor. Free, no key.
// VOICE_ENGINE=elevenlabs: checks the monthly usage guard and your real
// subscription usage, streams the speech and saves logs/voice-say-<speaker>.mp3.
// Uses ELEVENLABS_API_KEY from .env (never printed).

import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { synthesize, fetchSubscription } from "../lib/voice/elevenlabs.mjs";
import { normalizeForSpeech } from "../lib/voice/normalize.mjs";
import { createUsageGuard } from "../lib/voice/usage.mjs";
import { synthesize as kokoroSynthesize, health as kokoroHealth } from "../lib/voice/kokoro.mjs";
import { SPEAKERS, KOKORO_VOICES, kokoroUrl, modelId, monthlyCharLimit, voiceEngine } from "../lib/voice/voices.mjs";

const args = process.argv.slice(2);
let speaker = "cheif";
const words = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--speaker") speaker = args[++i];
  else words.push(args[i]);
}
const text = words.join(" ").trim();
if (!SPEAKERS.includes(speaker) || !text) {
  console.error('Usage: npm run voice:say -- --speaker cheif|gale "Text to say"');
  process.exit(2);
}
if (voiceEngine() === "kokoro") {
  const { original, spoken } = normalizeForSpeech(text);
  const v = KOKORO_VOICES[speaker];
  console.log(`engine:   kokoro at ${kokoroUrl()}\nspeaker:  ${speaker} (${v.voice}, speed ${v.speed}, ${v.lang})\noriginal: ${original}\nspoken:   ${spoken}`);
  try {
    const h = await kokoroHealth();
    console.log(`service:  ok (${h.model}, ${h.voices} voices)`);
    const t0 = Date.now();
    const { audio, durationMs } = await kokoroSynthesize({ speaker, text: spoken });
    const took = Date.now() - t0;
    mkdirSync("logs", { recursive: true });
    const out = join("logs", `voice-say-${speaker}.wav`);
    writeFileSync(out, audio);
    const rtf = durationMs ? took / durationMs : NaN;
    console.log(`ok: ${(durationMs / 1000).toFixed(2)} s of audio in ${(took / 1000).toFixed(2)} s (RTF ${rtf.toFixed(2)}; under 1.0 keeps up live) → ${out}`);
    if (rtf > 0.9) console.log("warning: this CPU is close to too slow for live speech; close other programs or use x264 veryfast / QSV in OBS.");
    process.exit(0);
  } catch (e) {
    console.error(`Kokoro error${e.status ? ` (${e.status})` : ""}: ${e.message}`);
    process.exit(1);
  }
}

if (!process.env.ELEVENLABS_API_KEY) {
  console.error("ELEVENLABS_API_KEY is not set (put it in .env).");
  process.exit(2);
}

const { original, spoken } = normalizeForSpeech(text);
console.log(`speaker:  ${speaker}\nmodel:    ${modelId()}\noriginal: ${original}\nspoken:   ${spoken}\nchars:    ${spoken.length}`);

const usage = createUsageGuard({ file: join(process.cwd(), ".voice-usage.json"), limit: monthlyCharLimit() });
try {
  const sub = await fetchSubscription();
  usage.setRemote(sub);
  console.log(`ElevenLabs: ${sub.characterCount}/${sub.characterLimit} characters used (${sub.tier})`);
} catch (e) {
  console.error(`Could not read subscription usage: ${e.message}`);
}
if (!usage.allows(spoken.length)) {
  const s = usage.status();
  console.error(`Refusing: the monthly guard is at ${s.characters}/${s.limit} characters.`);
  process.exit(1);
}

const t0 = Date.now();
let first = null;
try {
  const audio = await synthesize({ speaker, text: spoken, onChunk: () => (first ??= Date.now() - t0) });
  const s = usage.record(spoken.length);
  mkdirSync("logs", { recursive: true });
  const out = join("logs", `voice-say-${speaker}.mp3`);
  writeFileSync(out, audio);
  console.log(`ok: ${audio.length} bytes, first audio after ${first} ms, total ${Date.now() - t0} ms → ${out}`);
  console.log(`local monthly count: ${s.characters}/${s.limit}`);
} catch (e) {
  console.error(`ElevenLabs error${e.status ? ` (${e.status})` : ""}: ${e.message}`);
  process.exit(1);
}
