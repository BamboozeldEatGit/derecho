import { parseVisual, defaultVisual, forPresenter } from "../lib/broadcast/visual.mjs";
import { setTimeout as delay } from "node:timers/promises";
import { synthesize as synthKokoro } from "../lib/voice/kokoro.mjs";
import { synthesize as synthElevenLabs } from "../lib/voice/elevenlabs.mjs";
import { hubCommand, hubUrlFromEnv } from "../lib/show-runner/hub.mjs";
import { segmentWriterPrompt } from "../lib/show-runner/writer-prompt.mjs";
import { validateBankLine } from "../lib/show-runner/segment-bank.mjs";
import { normalizeForSpeech, splitSentences } from "../lib/voice/normalize.mjs";
import { spcOutlookSummary, spcDiscussionsSummary } from "../lib/presenters/tools.mjs";

const env = process.env;
const log = (s) => console.log(s);
if ((env.SEGMENT_BANK || "on").toLowerCase() === "off") {
  log("[bank] SEGMENT_BANK=off: segment writer idle");
  await new Promise(() => {});
}
const key = env.AGENT_API_KEY || "";
if (!key) { log("[bank] AGENT_API_KEY is not set: segment writer idle"); await new Promise(() => {}); }
const hubUrl = hubUrlFromEnv(env);
const runnerUrl = (env.SHOW_RUNNER_URL || "http://127.0.0.1:3003").replace(/\/$/, "");
const runnerHeaders = { "content-type": "application/json", authorization: `Bearer ${key}` };
const kinds = ["recap", "radar", "watches", "outlook", "discussions", "safety", "next-risk", "next-hour", "handoff", "about"];
const lastKindAt = new Map();
// Banked segments are Gale's: Cheif only reads warnings, live (lib/show-runner/segment-bank.mjs refuses his).
const alternation = ["gale"];
let speakerIndex = 0;
let mode = null;
let writing = false;
let synthJobs = 0;
let underMinimumWarned = false;

async function command(name, args = {}) { return hubCommand({ url: hubUrl, key, command: name, args }); }
async function publish(segment) {
  const r = await fetch(`${runnerUrl}/segment`, { method: "POST", headers: runnerHeaders, body: JSON.stringify(segment) });
  if (!r.ok) throw new Error(`runner rejected segment (${r.status})`);
}
async function bankStatus() {
  const r = await fetch(`${runnerUrl}/status`, { headers: runnerHeaders, signal: AbortSignal.timeout(1500) });
  if (!r.ok) throw new Error(`runner status HTTP ${r.status}`);
  return (await r.json()).bank ?? { seconds: 0 };
}
async function makeOne() {
  const recapR = await command("alerts.recap", { endedWithinMinutes: 30 });
  if (!recapR?.ok) throw new Error("alerts.recap unavailable");
  const recap = recapR.body;
  const currentMode = recap.mode === "replay" ? "replay" : "live";
  const [radarR, camerasR, outlookR, discussionsR] = await Promise.all([
    currentMode === "live" ? command("radar.status") : Promise.resolve(null),
    currentMode === "live" ? command("cameras.queue") : Promise.resolve(null),
    spcOutlookSummary({}, { command, speaker: "gale" }).catch(() => null),
    spcDiscussionsSummary({}, { command, speaker: "gale" }).catch(() => null),
  ]);
  let nextRisk = null;
  if (currentMode === "live") {
    const app = (env.SHOW_RUNNER_APP_URL || "http://localhost:3001").replace(/\/$/, "");
    try { const r = await fetch(`${app}/api/scenes/next-risk`, { signal: AbortSignal.timeout(8000) }); if (r.ok) nextRisk = await r.json(); } catch {}
  }
  const sourceData = {
    alerts: recap,
    radar: currentMode === "live" && radarR?.ok ? radarR.body : null,
    cameras: currentMode === "live" && camerasR?.ok ? camerasR.body : null,
    spcOutlook: outlookR?.ok ? outlookR : null,
    spcDiscussions: discussionsR?.ok ? discussionsR : null,
    nextRisk,
  };
  if (mode && mode !== currentMode) { lastKindAt.clear(); speakerIndex = 0; }
  mode = currentMode;
  const now = Date.now();
  const eligible = kinds.filter((k) => now - (lastKindAt.get(k) ?? -Infinity) >= 15 * 60_000);
  if (!eligible.length) throw new Error("all segment kinds are inside the 15 minute rotation window");
  const kind = eligible[0];
  lastKindAt.set(kind, now);
  const speaker = alternation[speakerIndex++ % alternation.length];
  const prompt = segmentWriterPrompt({ mode, speaker, kind, data: sourceData, seconds: 58 });
  const response = await fetch(env.WRITER_API_URL || "https://integrate.api.nvidia.com/v1/chat/completions", {
    method: "POST", headers: { authorization: `Bearer ${env.NVIDIA_API_KEY || ""}`, "content-type": "application/json" },
    body: JSON.stringify({ model: env.WRITER_MODEL || "nvidia/nemotron-3.5-lightning-30b-a3b", temperature: 0.25, messages: [{ role: "user", content: prompt }], response_format: { type: "json_object" } }),
  });
  if (!response.ok) throw new Error(`writer model HTTP ${response.status}`);
  const result = await response.json();
  let parsed;
  try { parsed = JSON.parse(result.choices?.[0]?.message?.content ?? "{}"); } catch { throw new Error("writer returned invalid JSON"); }
  if (!Array.isArray(parsed.lines) || !parsed.lines.length) throw new Error("writer returned no lines");
  const alertIds = (recap.active ?? []).map((a) => a.id).filter(Boolean);
  const lines = [];
  for (const item of parsed.lines) {
    // Each line is {text, visual} (writer-prompt.mjs); a missing or bad visual gets the default for this kind.
    const raw = typeof item === "string" ? item : String(item?.text ?? "");
    if (!raw.trim()) continue;
    const pv = parseVisual(typeof item === "object" ? item?.visual : undefined);
    const lineVisual = forPresenter(pv.ok ? pv.cue : defaultVisual(kind, { warningsInEffect: (recap.active ?? []).some((a) => /(Warning|Emergency)$/.test(a.event ?? "")) }));
    if (!pv.ok) log(`[bank] line without a usable visual: default ${kind} cue (${pv.error.split(".")[0]})`);
    const sentences = splitSentences(normalizeForSpeech(raw).spoken);
    for (const [si, text] of sentences.entries()) {
      const bankCheck = validateBankLine({ text: raw, speaker, data: sourceData });
      if (!bankCheck.ok) throw new Error(`bank validation rejected line: ${bankCheck.reason}`);
      const checked = await command("voice.guard", { speaker, text, alertIds });
      if (!checked?.ok || !checked.body?.guard?.ok) throw new Error(`guard rejected line: ${(checked?.body?.guard?.blocks ?? []).map((b) => b.rule).join(", ") || checked?.body?.error || "unknown"}`);
      while (synthJobs >= 2) await delay(100);
      synthJobs++;
      try {
        const clip = await (env.VOICE_ENGINE === "elevenlabs" ? synthElevenLabs : synthKokoro)({ speaker, text, env });
        const audio = Buffer.isBuffer(clip) ? { audio: clip, mime: "audio/mpeg", durationMs: Math.round(clip.length / 16) } : clip;
        lines.push({ text, visual: si === 0 ? lineVisual : { same: true }, audio: { audioBase64: audio.audio.toString("base64"), mime: audio.mime, durationMs: audio.durationMs }, durationMs: audio.durationMs });
      } finally { synthJobs--; }
    }
  }
  const dataStamp = JSON.stringify({ mode, syncClock: recap.syncClock, counts: recap.counts, alerts: recap.active, radarAt: sourceData.radar?.capturedAt ?? sourceData.radar?.updatedAt ?? null, spcIssued: sourceData.spcOutlook?.issued ?? null, discussionsAt: sourceData.spcDiscussions?.issued ?? null, nextRisk: sourceData.nextRisk?.valid ?? null });
  await publish({ speaker, kind, lines, dataStamp, alertIds, mode });
  log(`[bank] fill ${(await bankStatus()).seconds ?? "?"}s`);
}

log(`[bank] writer online (${env.WRITER_MODEL || "nvidia/nemotron-3.5-lightning-30b-a3b"})`);
while (true) {
  if (!writing) {
    writing = true;
    try {
      const status = await bankStatus();
      if ((Number(status.seconds) || 0) < (Number(env.BANK_MIN_SECONDS) || 120)) {
        if (!underMinimumWarned) log(`[bank] warning: under BANK_MIN_SECONDS (${Math.round(Number(status.seconds) || 0)}s)`);
        underMinimumWarned = true;
      } else underMinimumWarned = false;
      if ((Number(status.seconds) || 0) < (Number(env.BANK_TARGET_SECONDS) || 480)) await makeOne();
      else await delay(Number(env.BANK_WRITER_INTERVAL_MS) || 1500);
    }
    catch (e) { log(`[bank] write failed: ${e?.message ?? e}`); }
    finally { writing = false; }
  }
  await delay(Number(env.BANK_WRITER_INTERVAL_MS) || 1500);
}
