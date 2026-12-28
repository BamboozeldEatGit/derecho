import { parseVisual } from "../broadcast/visual.mjs";
import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export const BANK_TARGET_SECONDS = 480;
export const BANK_MIN_SECONDS = 120;
export const SEGMENT_TTL_MS = 10 * 60_000;

export function validateBankLine({ text, speaker, data }) {
  if (speaker === "cheif") return { ok: false, reason: "Cheif only reads warnings, live; banked segments are Gale's" };
  const source = JSON.stringify(data ?? {});
  const events = (data?.active ?? data?.alerts?.active ?? []).map((a) => a?.event).filter((x) => typeof x === "string");
  const mentionsAlert = /\b(?:warning|emergency|watch|advisory|statement)\b/i.test(text);
  const exactEvent = events.some((event) => text.includes(event));
  if (mentionsAlert && !exactEvent) return { ok: false, reason: "mangled or unsupported alert name" };
  if (speaker === "gale" && events.some((event) => /Warning$|Emergency$/.test(event)) && /\b(?:warning|emergency)\b/i.test(text)) return { ok: false, reason: "Gale cannot read warning content" };
  const invented = [...String(text).matchAll(/\b\d+(?::\d+)?\b/g)].map((m) => m[0]).find((n) => !source.includes(n));
  if (invented) return { ok: false, reason: `number ${invented} is absent from cited data` };
  return { ok: true };
}

export function createSegmentFileStore(file) {
  let writeTail = Promise.resolve();
  return {
    async load() {
      try { return JSON.parse(await readFile(file, "utf8")); } catch (e) { if (e?.code === "ENOENT") return []; throw e; }
    },
    async save(items) {
      const data = JSON.stringify(items);
      writeTail = writeTail.catch(() => {}).then(async () => {
        const tmp = join(dirname(file), `${basename(file)}.tmp-${Date.now()}-${Math.random().toString(16).slice(2)}`);
        await writeFile(tmp, data, "utf8");
        await rename(tmp, file);
      });
      return writeTail;
    },
  };
}

/** In-memory segment queue with optional persistence and strict mode isolation. */
export function createSegmentBank({ now = Date.now, targetSeconds = BANK_TARGET_SECONDS, minSeconds = BANK_MIN_SECONDS, ttlMs = SEGMENT_TTL_MS, store = null, onLog = () => {} } = {}) {
  let segments = [];
  const duration = (s) => Math.max(0, Number(s.durationMs) || (s.lines ?? []).reduce((n, l) => n + (Number(l.durationMs) || 0), 0));
  const seconds = (mode = null) => segments.filter((s) => s.expiresAt > now() && (!mode || s.mode === mode)).reduce((n, s) => n + duration(s), 0) / 1000;
  const persist = () => { void Promise.resolve(store?.save?.(segments)).catch((e) => onLog(`[bank] persistence error: ${e?.message ?? e}`)); };
  const drop = (s, reason) => { segments = segments.filter((x) => x.id !== s.id); onLog(`[bank] drop ${s.id}: ${reason}`); return true; };
  function prune(mode, stampFor) {
    let changed = false;
    for (const s of [...segments]) {
      if (s.expiresAt <= now()) changed = drop(s, "expired") || changed;
      else if (mode && s.mode !== mode) continue;
      else if (stampFor && stampFor(s) !== s.dataStamp) changed = drop(s, "data changed") || changed;
    }
    if (changed) persist();
  }
  function add(input) {
    if (input?.speaker === "cheif") throw new TypeError("Cheif only reads warnings, live: banked segments are Gale's");
    if (!input || !["cheif", "gale"].includes(input.speaker) || !Array.isArray(input.lines) || !input.lines.length || !["live", "replay"].includes(input.mode)) throw new TypeError("invalid bank segment");
    if (input.lines.some((l) => !l || typeof l.text !== "string" || !l.text.trim() || !l.audio)) throw new TypeError("every banked line needs text and synthesized audio");
    // Every queued line carries its visual (lib/broadcast/visual.mjs).
    for (const [k, l] of input.lines.entries()) {
      const pv = parseVisual(l.visual, { path: `lines[${k}].visual` });
      if (!pv.ok) throw new TypeError(`every banked line needs a visual: ${pv.error}`);
    }
    const item = { ...input, id: input.id ?? randomUUID(), writtenAt: input.writtenAt ?? new Date(now()).toISOString(), alertIds: [...new Set(input.alertIds ?? [])], lines: input.lines.map((l) => ({ ...l })), durationMs: duration(input), expiresAt: input.expiresAt ?? now() + ttlMs };
    if (item.durationMs < 20_000 || item.durationMs > 60_000) throw new RangeError("segment duration must be 20 to 60 seconds");
    // A bank can contain only one mode at a time.
    if (segments.some((s) => s.mode !== item.mode)) for (const s of [...segments]) drop(s, "mode changed");
    segments.push(item);
    onLog(`[bank] write ${item.id} ${item.speaker}/${item.kind} ${Math.round(item.durationMs / 1000)}s ${item.mode}`);
    persist();
    return item;
  }
  function take(mode, stampFor) {
    prune(mode, stampFor);
    const i = segments.findIndex((s) => s.mode === mode && s.expiresAt > now());
    if (i < 0) return null;
    const [s] = segments.splice(i, 1);
    onLog(`[bank] play ${s.id} ${s.speaker}/${s.kind} ${Math.round(s.durationMs / 1000)}s`);
    persist();
    return s;
  }
  function invalidateAlert(id, reason = "cited alert changed") {
    let changed = false;
    for (const s of [...segments]) if ((s.alertIds ?? []).includes(id)) changed = drop(s, reason) || changed;
    if (changed) persist();
  }
  function invalidateAll(reason = "data changed") { const changed = segments.length > 0; for (const s of [...segments]) drop(s, reason); if (changed) persist(); }
  function invalidateMode(mode, reason = "data changed") { let changed = false; for (const s of [...segments]) if (s.mode === mode) changed = drop(s, reason) || changed; if (changed) persist(); }
  function load(items = []) {
    segments = [];
    for (const s of items) if (s && ["live", "replay"].includes(s.mode) && Array.isArray(s.lines) && s.lines.every((l) => l?.text && l?.audio && parseVisual(l.visual).ok)) segments.push(s);
    prune(null);
  }
  return { add, take, prune, load, invalidateAlert, invalidateAll, invalidateMode, list: () => [...segments], seconds, needsFill: (mode) => seconds(mode) < targetSeconds, underMinimum: (mode) => seconds(mode) < minSeconds, targetSeconds, minSeconds };
}
