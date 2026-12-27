// Voice clip clean-up: trim the edges, and shorten long pauses inside a clip.

/** Trim Kokoro's leading/trailing silence so the measured gaps are the real gaps. */
export function trimSilence(pcm, sampleRate, { threshold = 300, padMs = 30 } = {}) {
  const s = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
  let a = 0;
  let b = s.length - 1;
  while (a < s.length && Math.abs(s[a]) < threshold) a++;
  while (b > a && Math.abs(s[b]) < threshold) b--;
  const pad = Math.round((padMs / 1000) * sampleRate);
  a = Math.max(0, a - pad);
  b = Math.min(s.length - 1, b + pad);
  return Buffer.from(s.slice(a, b + 1).buffer);
}

/**
 * Shorten pauses inside a clip (Kokoro leaves 400-460 ms between sentences) so no silence in
 * the voice track reaches 400 ms. A run below the threshold (-45 dBFS) longer than maxMs keeps
 * its first and last maxMs/2; speech itself is never touched.
 */
export function capPauses(pcm, sampleRate, { maxMs = 280, threshold = 184 } = {}) {
  const s = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
  const max = Math.round((maxMs / 1000) * sampleRate);
  const half = Math.floor(max / 2);
  const keep = [];
  let i = 0;
  let from = 0;
  while (i < s.length) {
    if (Math.abs(s[i]) >= threshold) { i++; continue; }
    let j = i;
    while (j < s.length && Math.abs(s[j]) < threshold) j++;
    if (j - i > max && i > 0 && j < s.length) {
      keep.push(s.subarray(from, i + half));
      from = j - half;
    }
    i = j;
  }
  keep.push(s.subarray(from));
  const out = new Int16Array(keep.reduce((n, k) => n + k.length, 0));
  let o = 0;
  for (const k of keep) { out.set(k, o); o += k.length; }
  return Buffer.from(out.buffer);
}
