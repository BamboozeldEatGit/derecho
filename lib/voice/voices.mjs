// Derecho voices and ElevenLabs settings. One place for voice ids, the model
// and voice settings. Plain JS (ESM): the hub (socket-server.mjs), the scripts
// and the app all read it.

export const VOICES = {
  cheif: { voiceId: "TYucshyLklU84kAI7dX5", label: "Cheif" },
  gale: { voiceId: "I4Pai6dY4ob1YdhWpAac", label: "Gale" },
};

export const SPEAKERS = Object.keys(VOICES);

// ElevenLabs' lowest-latency text-to-speech model (Flash v2.5, ~100 ms median,
// per https://elevenlabs.io/docs/models, checked 2026-12-19). Override with
// ELEVENLABS_MODEL_ID if ElevenLabs renames it.
export const DEFAULT_MODEL_ID = "eleven_flash_v2_5";

export const OUTPUT_FORMAT = "mp3_44100_128";

export const VOICE_SETTINGS = {
  cheif: { stability: 0.6, similarity_boost: 0.8, style: 0, use_speaker_boost: true, speed: 1.0 },
  gale: { stability: 0.5, similarity_boost: 0.8, style: 0.1, use_speaker_boost: true, speed: 1.0 },
};

export const ELEVENLABS_API = "https://api.elevenlabs.io";

export const DEFAULT_MONTHLY_CHAR_LIMIT = 10_000;

/** VOICE_MODE=off|dry-run|live, default dry-run. */
export function voiceMode(env = process.env) {
  const m = String(env.VOICE_MODE || "dry-run").toLowerCase();
  return m === "off" || m === "live" ? m : "dry-run";
}

export function modelId(env = process.env) {
  return env.ELEVENLABS_MODEL_ID || DEFAULT_MODEL_ID;
}

export function monthlyCharLimit(env = process.env) {
  const n = Number(env.ELEVENLABS_MONTHLY_CHAR_LIMIT);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MONTHLY_CHAR_LIMIT;
}
