// Kokoro-82M speech over the local Kokoro service (voice/kokoro/server.py,
// docker compose service "kokoro", http://127.0.0.1:8880 by default).
// Free, CPU only, no API key. Returns WAV (16-bit PCM mono, 24 kHz).

import { KOKORO_VOICES, kokoroUrl } from "./voices.mjs";
import { VoiceApiError } from "./elevenlabs.mjs";

const TIMEOUT_MS = 60_000; // a long sentence on a slow CPU; the hub never waits forever

/** Length of a PCM WAV in ms, from its header (0 if it is not one). */
export function wavDurationMs(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") return 0;
  let off = 12;
  let byteRate = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === "fmt ") byteRate = buf.readUInt32LE(off + 16);
    if (id === "data") {
      const bytes = Math.min(size, buf.length - off - 8);
      return byteRate ? Math.round((bytes / byteRate) * 1000) : 0;
    }
    off += 8 + size + (size % 2);
  }
  return 0;
}

function withTimeout(signal, ms) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error(`Kokoro took over ${ms / 1000}s`)), ms);
  signal?.addEventListener("abort", () => ac.abort(signal.reason), { once: true });
  return { signal: ac.signal, clear: () => clearTimeout(timer) };
}

/**
 * Speak one sentence with Kokoro. Resolves { audio, mime, durationMs }.
 * The text is already normalised (normalizeForSpeech says "Chief", not "Cheif").
 */
export async function synthesize({ speaker, text, env = process.env, fetchImpl = fetch, signal }) {
  const v = KOKORO_VOICES[speaker];
  if (!v) throw new VoiceApiError(`Unknown speaker ${speaker}`, 400);
  const t = withTimeout(signal, TIMEOUT_MS);
  let res;
  try {
    res = await fetchImpl(`${kokoroUrl(env)}/synthesize`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "audio/wav" },
      body: JSON.stringify({ text, voice: v.voice, speed: v.speed, lang: v.lang }),
      signal: t.signal,
    });
  } catch (e) {
    t.clear();
    if (signal?.aborted) throw e;
    throw new VoiceApiError(`Kokoro service unreachable at ${kokoroUrl(env)} (${e?.message ?? e}). Start it: docker compose up -d kokoro`, 503);
  }
  try {
    if (!res.ok) {
      let detail = "";
      try {
        detail = (await res.json())?.error ?? "";
      } catch {
        /* not JSON */
      }
      throw new VoiceApiError(`Kokoro HTTP ${res.status}${detail ? `: ${detail}` : ""}`, res.status);
    }
    const audio = Buffer.from(await res.arrayBuffer());
    const durationMs = wavDurationMs(audio) || Math.round(Number(res.headers?.get?.("x-audio-seconds") || 0) * 1000);
    return { audio, mime: "audio/wav", durationMs };
  } finally {
    t.clear();
  }
}

/** GET /health → { ok, model, voices }; throws if the service is down. */
export async function health({ env = process.env, fetchImpl = fetch, timeoutMs = 3000 } = {}) {
  const t = withTimeout(null, timeoutMs);
  try {
    const res = await fetchImpl(`${kokoroUrl(env)}/health`, { signal: t.signal });
    if (!res.ok) throw new VoiceApiError(`Kokoro HTTP ${res.status}`, res.status);
    return await res.json();
  } catch (e) {
    if (e instanceof VoiceApiError) throw e;
    throw new VoiceApiError(`Kokoro service unreachable at ${kokoroUrl(env)} (${e?.message ?? e})`, 503);
  } finally {
    t.clear();
  }
}
