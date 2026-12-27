// WAV helpers for the pre-recorded forecast voice track. Kokoro returns
// 16-bit PCM mono 24 kHz WAVs; the timeline places each line at its scheduled
// start sample so the audio and the 30 fps video can never drift or overlap.

const TARGET_RATE = 24_000;

/** Parse a PCM16 WAV into { sampleRate, channels, bitsPerSample, pcm }. */
export function parsePcm16Wav(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("Not a RIFF/WAVE file");
  }
  let off = 12;
  let fmt = null;
  let data = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const start = off + 8;
    if (id === "fmt " && start + 16 <= buf.length) {
      fmt = {
        format: buf.readUInt16LE(start),
        channels: buf.readUInt16LE(start + 2),
        sampleRate: buf.readUInt32LE(start + 4),
        bitsPerSample: buf.readUInt16LE(start + 14),
      };
    } else if (id === "data") {
      data = buf.subarray(start, Math.min(start + size, buf.length));
    }
    off = start + size + (size % 2);
  }
  if (!fmt || !data) throw new Error("WAV is missing fmt or data");
  if (fmt.format !== 1 || fmt.bitsPerSample !== 16) {
    throw new Error(`Expected 16-bit PCM WAV, got format ${fmt.format} / ${fmt.bitsPerSample}-bit`);
  }
  if (fmt.channels !== 1) throw new Error(`Expected mono WAV, got ${fmt.channels} channels`);
  return {
    sampleRate: fmt.sampleRate,
    channels: fmt.channels,
    bitsPerSample: fmt.bitsPerSample,
    pcm: data,
    durationMs: (data.length / 2 / fmt.sampleRate) * 1000,
  };
}

export function encodePcm16Wav(pcm, sampleRate = TARGET_RATE, channels = 1) {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * channels * 2;
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export function pcmDurationMs(pcm, sampleRate = TARGET_RATE) {
  return Math.round((pcm.length / 2 / sampleRate) * 1000);
}

/**
 * Place WAV clips on one continuous mono track. Throws if any clip starts
 * before the previous clip ends, if a clip extends past the timeline, or if a
 * WAV is not 24 kHz mono PCM16. This is the hard no-voice-overlap guard.
 */
export function mixScheduledWavs({ clips, totalDurationMs, sampleRate = TARGET_RATE }) {
  const totalSamples = Math.round((Number(totalDurationMs) / 1000) * sampleRate);
  if (!Number.isFinite(totalSamples) || totalSamples <= 0) throw new Error("Invalid voice track duration");
  const placed = clips
    .map((clip, index) => {
      const parsed = parsePcm16Wav(clip.wav);
      if (parsed.sampleRate !== sampleRate) {
        throw new Error(`Voice clip ${index + 1} is ${parsed.sampleRate} Hz, expected ${sampleRate} Hz`);
      }
      const startSample = Math.round((Number(clip.startMs) / 1000) * sampleRate);
      return { ...clip, index, parsed, startSample, endSample: startSample + parsed.pcm.length / 2 };
    })
    .sort((a, b) => a.startSample - b.startSample);

  for (let i = 0; i < placed.length; i++) {
    const clip = placed[i];
    if (clip.startSample < 0) throw new Error(`Voice clip ${clip.index + 1} starts before 0`);
    if (clip.endSample > totalSamples) throw new Error(`Voice clip ${clip.index + 1} extends past the timeline`);
    if (i > 0) {
      const prev = placed[i - 1];
      if (clip.startSample < prev.endSample) {
        const overlapMs = ((prev.endSample - clip.startSample) / sampleRate) * 1000;
        throw new Error(`Voice overlap detected between clips ${prev.index + 1} and ${clip.index + 1} (${overlapMs.toFixed(1)} ms)`);
      }
    }
  }

  const pcm = Buffer.alloc(totalSamples * 2);
  for (const clip of placed) {
    clip.parsed.pcm.copy(pcm, clip.startSample * 2);
  }
  return {
    wav: encodePcm16Wav(pcm, sampleRate, 1),
    pcm,
    sampleRate,
    totalSamples,
    durationMs: (totalSamples / sampleRate) * 1000,
  };
}
