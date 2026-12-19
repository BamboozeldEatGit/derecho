// ElevenLabs HTTP calls: text-to-speech stream and subscription usage.
// Docs: https://elevenlabs.io/docs/api-reference/text-to-speech/stream and
// https://elevenlabs.io/docs/api-reference/user/subscription/get
// The API key is read from ELEVENLABS_API_KEY and never logged.

import { ELEVENLABS_API, OUTPUT_FORMAT, VOICES, VOICE_SETTINGS, modelId } from "./voices.mjs";

export class VoiceApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "VoiceApiError";
    this.status = status ?? null;
  }
}

function apiKey(env) {
  const k = (env.ELEVENLABS_API_KEY || "").trim();
  if (!k) throw new VoiceApiError("ELEVENLABS_API_KEY is not set", 401);
  return k;
}

/**
 * Stream speech for one sentence; resolves with the whole MP3 as a Buffer.
 * Chunks are passed to onChunk as they arrive.
 */
export async function synthesize({ speaker, text, env = process.env, fetchImpl = fetch, onChunk, signal }) {
  const voice = VOICES[speaker];
  if (!voice) throw new VoiceApiError(`Unknown speaker ${speaker}`, 400);
  const url = `${ELEVENLABS_API}/v1/text-to-speech/${voice.voiceId}/stream?output_format=${OUTPUT_FORMAT}`;
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "xi-api-key": apiKey(env), "content-type": "application/json", accept: "audio/mpeg" },
    body: JSON.stringify({ text, model_id: modelId(env), voice_settings: VOICE_SETTINGS[speaker] }),
    signal,
  });
  if (!res.ok) {
    let detail = "";
    try {
      const j = await res.json();
      detail = j?.detail?.message || j?.detail?.status || (typeof j?.detail === "string" ? j.detail : "");
    } catch {
      /* not JSON */
    }
    throw new VoiceApiError(`ElevenLabs HTTP ${res.status}${detail ? `: ${detail}` : ""}`, res.status);
  }
  const chunks = [];
  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const b = Buffer.from(value);
      chunks.push(b);
      onChunk?.(b);
    }
  } else {
    chunks.push(Buffer.from(await res.arrayBuffer()));
  }
  return Buffer.concat(chunks);
}

/** GET /v1/user/subscription → { characterCount, characterLimit, nextResetUnix, tier }. */
export async function fetchSubscription({ env = process.env, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`${ELEVENLABS_API}/v1/user/subscription`, { headers: { "xi-api-key": apiKey(env) } });
  if (!res.ok) throw new VoiceApiError(`ElevenLabs HTTP ${res.status}`, res.status);
  const j = await res.json();
  return {
    tier: j.tier ?? null,
    characterCount: j.character_count ?? null,
    characterLimit: j.character_limit ?? null,
    nextResetUnix: j.next_character_count_reset_unix ?? null,
  };
}
