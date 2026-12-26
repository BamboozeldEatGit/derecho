// Derecho speech service: one speaker at a time, FIFO, urgent pre-emption at a
// sentence end, text normalising, usage guard, dry-run, and error events.
// Started by the hub (socket-server.mjs); transport-agnostic so the tests can
// drive it with a fake player and fake TTS.

import { SPEAKERS } from "./voices.mjs";
import { normalizeForSpeech, splitSentences } from "./normalize.mjs";

const MAX_TEXT = 2000;

/** A short silent WAV (8 kHz mono 16-bit), base64. */
export function silentWav(ms) {
  const rate = 8000;
  const samples = Math.max(1, Math.round((rate * ms) / 1000));
  const data = samples * 2;
  const b = Buffer.alloc(44 + data);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + data, 4);
  b.write("WAVE", 8);
  b.write("fmt ", 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(data, 40);
  return b.toString("base64");
}

/**
 * @param {{
 *   mode: "off" | "dry-run" | "live",
 *   emit: (event: string, payload: any) => void,
 *   play: (clip: any, signal: AbortSignal) => Promise<void>,
 *   synthesize?: (o: { speaker: string, text: string, signal: AbortSignal }) => Promise<Buffer | { audio: Buffer, mime: string, durationMs: number }>,
 *   engine?: "kokoro" | "elevenlabs",
 *   prefetch?: boolean,
 *   usage: ReturnType<import("./usage.mjs").createUsageGuard>,
 *   log?: (msg: string) => void,
 *   dryRunMsPerWord?: number,
 * }} o
 */
export function createVoiceService(o) {
  let mode = o.mode;
  let modeReason = null;
  const log = o.log ?? ((m) => console.log(`[voice] ${m}`));
  const msPerWord = o.dryRunMsPerWord ?? 400; // about 150 words a minute
  // Speech-length estimate for the show runner's look-ahead buffer (docs/SHOW-RUNNER.md, "Continuous talk").
  const estMsPerWord = o.estMsPerWord ?? msPerWord;
  const wordsOf = (t) => String(t ?? "").split(/\s+/).filter(Boolean).length;
  const estMsOf = (t) => Math.max(estMsPerWord, wordsOf(t) * estMsPerWord);
  /** @type {any[]} */
  const queue = [];
  /** @type {any | null} */
  let current = null;
  let running = false;
  /** Locked sequences (docs/SHOW-RUNNER.md, "Locked sequences"): their own FIFO beside the line queue. */
  const seqQueue = [];
  /** @type {any | null} the sequence on air */
  let currentSeq = null;
  let synthActive = 0;
  let order = 0; // arrival order of lines and sequences (sequence gates)
  const synthWaiters = [];
  let warned = false;
  let seq = 0;

  function emit(ev, payload) {
    try {
      o.emit(ev, payload);
    } catch {
      /* listeners never break the queue */
    }
  }

  function setMode(m, reason) {
    if (m === mode) return;
    mode = m;
    modeReason = reason ?? null;
    log(`mode → ${m}${reason ? ` (${reason})` : ""}`);
    emit("voice.mode", { mode, reason: modeReason });
  }

  function checkUsage() {
    const s = o.usage.status();
    if (s.warn && !s.blocked && !warned) {
      warned = true;
      log(`usage at ${Math.round(s.ratio * 100)}% of ${s.limit} characters this month`);
      emit("voice.warning", { type: "usage", ratio: s.ratio, characters: s.characters, limit: s.limit });
    }
    if (s.blocked && mode === "live") {
      setMode("dry-run", `monthly character limit reached (${s.characters}/${s.limit})`);
    }
    return s;
  }

  function status() {
    return {
      mode,
      modeReason,
      engine: o.engine ?? "elevenlabs",
      current: current ? { id: current.id, speaker: current.speaker, priority: current.priority, sentence: current.index + 1, sentences: current.sentences.length, alertId: current.alertId } : null,
      queue: queue.map((q) => ({ id: q.id, speaker: q.speaker, priority: q.priority, chars: q.spoken.length, alertId: q.alertId, rank: q.rank })),
      sequence: currentSeq ? { id: currentSeq.id, kind: currentSeq.kind } : null,
      sequences: seqQueue.map((x) => ({ id: x.id, kind: x.kind, state: x.state, lines: x.items.length })),
      usage: o.usage.status(),
    };
  }

  /**
   * Queue a line. Returns { ok, ... } or { ok: false, status, error }.
   * @param {{ speaker: string, text: string, priority?: string, id?: string }} req
   */
  function speak(req) {
    const speaker = String(req?.speaker ?? "");
    const priority = req?.priority ?? "normal";
    const text = typeof req?.text === "string" ? req.text.trim() : "";
    if (!SPEAKERS.includes(speaker)) return { ok: false, status: 400, error: `speaker must be one of ${SPEAKERS.join(", ")}` };
    if (priority !== "normal" && priority !== "urgent") return { ok: false, status: 400, error: 'priority must be "normal" or "urgent"' };
    if (!text) return { ok: false, status: 400, error: "Missing text" };
    if (text.length > MAX_TEXT) return { ok: false, status: 400, error: `text is over ${MAX_TEXT} characters` };
    if (req?.preSynthesized) {
      const clip = req.preSynthesized;
      if (typeof clip.audioBase64 !== "string" || clip.audioBase64.length > 8_000_000 || !/^(audio\/wav|audio\/mpeg)$/.test(clip.mime ?? "audio/wav") || !Number.isFinite(Number(clip.durationMs)) || Number(clip.durationMs) <= 0 || Number(clip.durationMs) > 60_000) {
        return { ok: false, status: 400, error: "Invalid pre-synthesized audio" };
      }
    }
    if (priority === "urgent" && speaker !== "cheif") {
      return { ok: false, status: 403, error: "Only Cheif reads warnings: urgent lines must come from Cheif. Hand the warning to Cheif." };
    }
    if (mode === "off") return { ok: false, status: 503, error: "Voice is off (VOICE_MODE=off)" };

    const id = req.id ? String(req.id) : `v${Date.now().toString(36)}-${++seq}`;
    const { original, spoken } = normalizeForSpeech(text);
    log(`queued ${id} ${speaker}/${priority} (${spoken.length} chars)\n  original: ${original}\n  spoken:   ${spoken}`);
    const alertId = req.alertId ? String(req.alertId) : null;
    const alertKey = req.alertKey ? String(req.alertKey) : null;
    const rank = Number.isFinite(req.rank) ? Number(req.rank) : null;
    const alertIds = Array.isArray(req.alertIds) ? [...new Set(req.alertIds.filter((x) => typeof x === "string" && x))] : null;
    const item = { order: ++order, id, speaker, priority, original, spoken, sentences: splitSentences(spoken), index: 0, cut: false, alertId, alertKey, rank, front: !!req.front, template: !!req.template, ...(alertIds?.length > 1 ? { alertIds } : {}) };

    if (req?.preSynthesized && typeof req.preSynthesized.audioBase64 === "string") {
      // One clip for the whole line (a banked line): play it as one piece.
      if (mode === "live") {
        item.sentences = [spoken];
        item.clips = [{ audioBase64: req.preSynthesized.audioBase64, mime: req.preSynthesized.mime || "audio/wav", durationMs: Number(req.preSynthesized.durationMs) }];
      }
    }
    // A newer line about the same alert replaces an older one that has not started.
    if (alertKey) {
      for (let i = queue.length - 1; i >= 0; i--) {
        const q = queue[i];
        if (q.alertKey === alertKey && q.speaker === speaker) {
          queue.splice(i, 1);
          log(`dropped ${q.id}: superseded by ${id} (same alert)`);
          emit("voice.dropped", { id: q.id, speaker: q.speaker, reason: "superseded", by: id, alertId: q.alertId });
        }
      }
    }
    const rankOf = (q) => (q.rank == null ? Number.MAX_SAFE_INTEGER : q.rank);
    if (item.front) {
      // A handoff line: right after any urgent lines and any earlier handoff line (Gale's
      // "Cheif has a new warning." then Cheif's "Thanks, Gale." bridge, in that order),
      // cutting a normal line at its sentence end. Never inside a locked sequence.
      const firstNormal = queue.findIndex((q) => q.priority !== "urgent" && !q.front);
      if (firstNormal === -1) queue.push(item);
      else queue.splice(firstNormal, 0, item);
      if (current && current.priority !== "urgent" && !current.seqId) current.cut = true;
    } else if (priority === "urgent") {
      // Urgent lines go ahead of every normal line, most severe first
      // (tornado emergency > tornado warning > severe thunderstorm warning),
      // then in arrival order.
      const at = queue.findIndex((q) => q.priority !== "urgent" || rankOf(q) > rankOf(item));
      if (at === -1) queue.push(item);
      else queue.splice(at, 0, item);
      if (current && current.priority !== "urgent" && !(current.seqId && currentSeq?.gate)) current.cut = true; // cut at the next sentence end
      // Only a new warning breaks a locked sequence: the rest of it is dropped after this sentence.
      if (currentSeq && !currentSeq.gate && current?.seqId === currentSeq.id && current.priority !== "urgent") currentSeq.cutBy = item.alertId ?? item.id;
    } else {
      queue.push(item);
    }
    emit("voice.queued", { id, speaker, priority, position: queue.indexOf(item) + (current ? 1 : 0), alertId, alertKey, rank, template: item.template, words: wordsOf(spoken), estMs: estMsOf(spoken), ...(item.alertIds ? { alertIds: item.alertIds } : {}) });
    run();
    return { ok: true, id, speaker, priority, mode, chars: spoken.length, original, spoken, position: queue.indexOf(item) + (current ? 1 : 0) };
  }


  // ------------------------------------------------------------ locked sequences
  // A sequence is an ordered list of lines (one or more speakers) written
  // together. It starts only when every line is voiced (at most 2 synth jobs
  // at once), so locking it never adds silence; until then the normal queue
  // keeps the air full. While it plays nothing is inserted between its lines.
  // Only a new urgent (warning) line breaks it: at the end of the current
  // sentence the rest is dropped (voice.seq cut-by-warning) and never resumed.
  const SEQ_READY_MS = o.seqReadyMs ?? 30_000;
  const SEQ_MAX_MS = o.seqMaxMs ?? 90_000;
  const SEQ_MAX_LINES = 12;
  const SEQ_KINDS = ["handoff", "handback", "list", "qa", "warning", "recap", "reentry", "bank", "custom"];

  async function withSynthSlot(fn) {
    if (synthActive >= 2) await new Promise((r) => synthWaiters.push(r));
    synthActive++;
    try {
      return await fn();
    } finally {
      synthActive--;
      synthWaiters.shift()?.();
    }
  }

  function seqEvent(seq, state, extra = {}) {
    emit("voice.seq", { id: seq.id, kind: seq.kind, state, lines: seq.items.length, speakers: [...new Set(seq.items.map((i) => i.speaker))], lineIds: seq.items.map((i) => i.id), lineSpeakers: seq.items.map((i) => i.speaker), alertIds: seq.alertIds, owner: seq.owner ?? null, ...extra });
  }

  function dropSeq(seq, reason) {
    const i = seqQueue.indexOf(seq);
    if (i >= 0) seqQueue.splice(i, 1);
    if (seq.state === "dropped") return;
    seq.state = "dropped";
    clearTimeout(seq.timer);
    seq.abort?.abort();
    log(`sequence ${seq.id} dropped: ${reason}`);
    seqEvent(seq, "dropped", { reason });
  }

  /**
   * Queue a locked sequence.
   * @param {{ id?: string, kind?: string, owner?: string, alertIds?: string[], lines: { speaker: string, text: string, priority?: string, alertId?: string | null, alertKey?: string | null, rank?: number | null, preSynthesized?: any }[] }} req
   */
  function speakSequence(req) {
    const lines = Array.isArray(req?.lines) ? req.lines : [];
    if (lines.length < 1) return { ok: false, status: 400, error: "A sequence needs lines" };
    if (lines.length > SEQ_MAX_LINES) return { ok: false, status: 400, error: `A sequence has at most ${SEQ_MAX_LINES} lines` };
    if (mode === "off") return { ok: false, status: 503, error: "Voice is off (VOICE_MODE=off)" };
    const kind = SEQ_KINDS.includes(req.kind) ? req.kind : "custom";
    const id = req.id ? String(req.id) : `s${Date.now().toString(36)}-${++seq}`;
    const items = [];
    for (const [k, l] of lines.entries()) {
      const speaker = String(l?.speaker ?? "");
      const text = typeof l?.text === "string" ? l.text.trim() : "";
      const priority = l?.priority === "urgent" ? "urgent" : "normal";
      if (!SPEAKERS.includes(speaker)) return { ok: false, status: 400, error: `line ${k + 1}: speaker must be one of ${SPEAKERS.join(", ")}` };
      if (!text) return { ok: false, status: 400, error: `line ${k + 1}: missing text` };
      if (text.length > MAX_TEXT) return { ok: false, status: 400, error: `line ${k + 1}: text is over ${MAX_TEXT} characters` };
      if (priority === "urgent" && speaker !== "cheif") return { ok: false, status: 403, error: "Only Cheif reads warnings: urgent lines must come from Cheif." };
      const { original, spoken } = normalizeForSpeech(text);
      const item = {
        id: `${id}.${k + 1}`, speaker, priority, original, spoken, sentences: splitSentences(spoken), index: 0, cut: false,
        alertId: l.alertId ? String(l.alertId) : null, alertKey: l.alertKey ? String(l.alertKey) : null, rank: Number.isFinite(l.rank) ? Number(l.rank) : null,
        ...(Array.isArray(l.alertIds) && l.alertIds.length > 1 ? { alertIds: l.alertIds.map(String).slice(0, 20) } : {}),
        front: false, template: false, seqId: id, seqIndex: k, seqLen: lines.length, seqKind: kind, clips: null,
      };
      if (l.preSynthesized && typeof l.preSynthesized.audioBase64 === "string" && mode === "live") {
        item.sentences = [spoken];
        item.clips = [{ audioBase64: l.preSynthesized.audioBase64, mime: l.preSynthesized.mime || "audio/wav", durationMs: Number(l.preSynthesized.durationMs) || estMsOf(spoken) }];
      }
      items.push(item);
    }
    const estTotal = items.reduce((n, i) => n + (i.clips ? i.clips.reduce((m, c) => m + c.durationMs, 0) : estMsOf(i.spoken)), 0);
    if (estTotal > SEQ_MAX_MS) return { ok: false, status: 400, error: `Sequence is about ${Math.round(estTotal / 1000)} s; the cap is ${SEQ_MAX_MS / 1000} s. Split it.` };
    const s = { order: ++order, gate: req.gate === "all" || req.gate === "normal" ? req.gate : null, id, kind, owner: req.owner ?? null, items, alertIds: [...new Set([...(req.alertIds ?? []), ...items.map((i) => i.alertId)].filter(Boolean))], state: "voicing", createdAt: Date.now(), abort: new AbortController(), timer: null };
    seqQueue.push(s);
    log(`sequence ${id} kind=${kind} lines=${items.length} queued (${items.map((i) => `${i.speaker}: ${i.spoken}`).join(" | ")})`);
    seqEvent(s, "queued", { estMs: estTotal });
    s.timer = setTimeout(() => {
      if (s.state === "voicing") dropSeq(s, `not voiced within ${Math.round(SEQ_READY_MS / 1000)} s`);
    }, SEQ_READY_MS);
    s.timer?.unref?.();
    void voiceSequence(s);
    return { ok: true, id, kind, lines: items.map((i) => ({ id: i.id, speaker: i.speaker, spoken: i.spoken })), estMs: estTotal, position: seqQueue.indexOf(s) };
  }

  async function voiceSequence(s) {
    try {
      const jobs = [];
      for (const item of s.items) {
        if (item.clips) continue;
        item.clips = new Array(item.sentences.length).fill(null);
        item.sentences.forEach((sentence, k) => {
          jobs.push(
            (async () => {
              if (mode === "live" && o.synthesize) {
                if (!o.usage.allows(sentence.length)) throw new Error("monthly character limit reached");
                const out = await withSynthSlot(() => {
                  if (s.state !== "voicing") throw new Error("sequence dropped");
                  return o.synthesize({ speaker: item.speaker, text: sentence, signal: s.abort.signal });
                });
                const audio = Buffer.isBuffer(out) ? out : out.audio;
                const mime = Buffer.isBuffer(out) ? "audio/mpeg" : out.mime || "audio/wav";
                const durationMs = Buffer.isBuffer(out) ? Math.round(audio.length / 16) : out.durationMs || Math.round(audio.length / 48);
                o.usage.record(sentence.length);
                item.clips[k] = { mime, audioBase64: audio.toString("base64"), durationMs };
              } else {
                const words = sentence.split(/\s+/).filter(Boolean).length;
                const durationMs = Math.min(15_000, Math.max(msPerWord, words * msPerWord));
                item.clips[k] = { mime: "audio/wav", audioBase64: silentWav(Math.min(durationMs, 2000)), durationMs, dryRun: true, chars: sentence.length };
              }
            })(),
          );
        });
      }
      await Promise.all(jobs);
      if (s.state !== "voicing") return;
      const total = s.items.reduce((n, i) => n + i.clips.reduce((m, c) => m + (Number(c?.durationMs) || 0), 0), 0);
      if (total > SEQ_MAX_MS) return dropSeq(s, `voiced length ${Math.round(total / 1000)} s is over the ${SEQ_MAX_MS / 1000} s cap`);
      s.state = "ready";
      s.durationMs = total;
      clearTimeout(s.timer);
      log(`sequence ${s.id} ready (${Math.round(total / 100) / 10} s)`);
      seqEvent(s, "ready", { durationMs: total });
      run();
    } catch (e) {
      if (s.state === "voicing") {
        emit("voice.error", { id: s.id, speaker: s.items[0]?.speaker ?? null, status: e?.status ?? null, error: `sequence: ${e?.message ?? e}` });
        dropSeq(s, `voicing failed: ${e?.message ?? e}`);
      }
    }
  }

  async function playSequence(s) {
    // Stale before it starts (an alert it cites ended or changed): dropped, never aired.
    if (o.beforeSequence) {
      let r = null;
      try {
        r = await o.beforeSequence(s);
      } catch {
        r = null;
      }
      if (r?.drop) return dropSeq(s, r.reason ?? "stale");
    }
    s.state = "playing";
    currentSeq = s;
    seqEvent(s, "start", { durationMs: s.durationMs });
    let played = 0;
    for (const item of s.items) {
      if (s.cutBy) break;
      await playItem(item, { skipBeforePlay: true });
      played++;
      if (item.cut && item.index < item.sentences.length) break;
    }
    currentSeq = null;
    if (s.cutBy) {
      s.state = "cut";
      const rest = s.items.slice(played).map((i) => i.id);
      log(`sequence ${s.id} cut by warning ${s.cutBy}: ${rest.length} line(s) dropped`);
      seqEvent(s, "cut-by-warning", { by: s.cutBy, playedLines: played, droppedLines: rest });
    } else {
      s.state = "done";
      seqEvent(s, "end", { playedLines: played });
    }
  }

  /**
   * What plays next: urgent lines first, then a ready sequence, then the line
   * queue. A gated sequence (the runner's handoffs) holds back lines queued
   * after it ("normal": normal lines; "all": warnings too) until it has played,
   * so a toss is never answered before it is said.
   */
  function nextUp() {
    const head = seqQueue[0] ?? null;
    // Any gated sequence still waiting (not only the head) holds lines queued after it: a slow
    // handback at the head must not let the next warning read jump its own handoff (rehearsal r6).
    const holds = (q) => seqQueue.some((s) => !!s.gate && q.order > s.order && (s.gate === "all" || q.priority !== "urgent"));
    if (queue.length && queue[0].priority === "urgent" && !holds(queue[0])) return { item: queue.shift() };
    // FIFO: a sequence never overtakes an earlier one still being voiced.
    if (head?.state === "ready") {
      // A handback ("Gale, back to you.") never overtakes the outgoing speaker's own lines queued
      // before it: Cheif's read plays first, then the toss back (never "back to you" before the read).
      if (head.kind === "handback") {
        const outgoing = head.items[0]?.speaker;
        const i = queue.findIndex((q) => q.order < head.order && q.speaker === outgoing);
        if (i >= 0) return { item: queue.splice(i, 1)[0] };
      }
      return { seq: seqQueue.shift() };
    }
    const i = queue.findIndex((q) => !holds(q));
    if (i >= 0) return { item: queue.splice(i, 1)[0] };
    return null;
  }

  /** Stop everything now (admin). */
  let abort = null;
  let itemAbort = null; // one controller per line: stop() aborts its playback and any prefetch
  function stop() {
    const dropped = queue.splice(0).map((q) => q.id);
    for (const x of [...seqQueue]) dropSeq(x, "voice stopped");
    if (currentSeq) currentSeq.cutBy = "stop";
    if (current) current.cut = true;
    abort?.abort();
    emit("voice.stopped", { current: current?.id ?? null, dropped });
    return { ok: true, stopped: current?.id ?? null, dropped };
  }

  async function playItem(item, { skipBeforePlay = false } = {}) {
    current = item;
    // Last check before air (the hub re-runs the speak guard on the sync clock).
    // Sequence lines were checked together when the sequence started.
    if (o.beforePlay && !skipBeforePlay) {
      let r = null;
      try {
        r = await o.beforePlay(item);
      } catch {
        r = null;
      }
      if (r?.drop) {
        log(`dropped ${item.id} at air time: ${r.reason ?? ""}`);
        emit("voice.dropped", { id: item.id, speaker: item.speaker, reason: r.reason ?? "air-time check", alertId: item.alertId });
        current = null;
        return;
      }
      if (typeof r?.text === "string" && r.text.trim()) {
        const { original, spoken } = normalizeForSpeech(r.text.trim());
        log(`replaced ${item.id} at air time (${r.reason ?? ""})\n  original: ${original}\n  spoken:   ${spoken}`);
        Object.assign(item, { original, spoken, sentences: splitSentences(spoken), template: true });
        emit("voice.replaced", { id: item.id, speaker: item.speaker, reason: r.reason ?? null, original, spoken, alertId: item.alertId });
      }
    }
    emit("voice.started", { id: item.id, speaker: item.speaker, priority: item.priority, alertId: item.alertId, template: item.template, text: item.spoken, ...(item.alertIds?.length ? { alertIds: item.alertIds } : {}), ...(item.seqId ? { seqId: item.seqId, seqIndex: item.seqIndex, seqLen: item.seqLen, seqKind: item.seqKind ?? null } : {}) });
    // With prefetch on (Kokoro: local CPU, a few seconds a sentence), the next
    // sentence is made while this one plays, so there is no gap between
    // sentences. ElevenLabs keeps prefetch off, so it is never billed for a
    // sentence a cut drops.
    let pre = null; // { index, promise } for the next sentence
    const startSynth = (index, signal) => {
      const sentence = item.sentences[index];
      const promise = o
        .synthesize({ speaker: item.speaker, text: sentence, signal })
        .then((out) => ({ out }), (error) => ({ error }));
      return { index, promise };
    };
    for (item.index = 0; item.index < item.sentences.length; item.index++) {
      if (item.cut) break;
      const sentence = item.sentences[item.index];
      const s = checkUsage();
      const ac = itemAbort ?? new AbortController();
      itemAbort = ac;
      abort = ac;
      let clip;
      const ready = item.clips?.[item.index];
      if (ready) {
        // Pre-voiced (a locked sequence or a banked line): no synthesis at air time, no gap.
        clip = { id: item.id, speaker: item.speaker, seq: item.index, last: item.index === item.sentences.length - 1, mime: ready.mime || "audio/wav", audioBase64: ready.audioBase64, durationMs: Math.max(1, Number(ready.durationMs) || estMsOf(sentence)), dryRun: !!ready.dryRun, ...(ready.chars ? { chars: ready.chars } : {}) };
        emit("voice.audio", clip);
        emit("voice.sentence", { id: item.id, speaker: item.speaker, index: item.index, of: item.sentences.length, durationMs: clip.durationMs, restEstMs: item.sentences.slice(item.index + 1).reduce((n, x, k) => n + (Number(item.clips?.[item.index + 1 + k]?.durationMs) || estMsOf(x)), 0), ...(item.seqId ? { seqId: item.seqId } : {}) });
        try {
          await o.play(clip, ac.signal);
        } catch {
          /* player went away; carry on */
        }
        continue;
      }
      if (mode === "live" && o.synthesize) {
        if (!o.usage.allows(sentence.length)) {
          checkUsage();
          setMode("dry-run", `monthly character limit reached (${s.characters}/${s.limit})`);
        }
      }
      if (mode === "live" && o.synthesize) {
        const job = pre && pre.index === item.index ? pre : startSynth(item.index, ac.signal);
        pre = null;
        const r = await job.promise;
        if (r.error) {
          const e = r.error;
          const status = e?.status ?? null;
          log(`error on ${item.id}: ${e?.message ?? e} — line dropped`);
          emit("voice.error", { id: item.id, speaker: item.speaker, status, error: String(e?.message ?? e) });
          break; // drop the rest of this line; no retry, no voice switch
        }
        // ElevenLabs returns an MP3 Buffer (128 kbps: 16 bytes a ms); Kokoro
        // returns { audio, mime: "audio/wav", durationMs }.
        const out = r.out;
        const audio = Buffer.isBuffer(out) ? out : out.audio;
        const mime = Buffer.isBuffer(out) ? "audio/mpeg" : out.mime || "audio/wav";
        const durationMs = Buffer.isBuffer(out) ? Math.round(audio.length / 16) : out.durationMs || Math.round(audio.length / 48);
        o.usage.record(sentence.length);
        checkUsage();
        clip = {
          id: item.id, speaker: item.speaker, seq: item.index, last: item.index === item.sentences.length - 1,
          mime, audioBase64: audio.toString("base64"), durationMs, dryRun: false,
        };
        if (o.prefetch && !item.cut && item.index + 1 < item.sentences.length) pre = startSynth(item.index + 1, ac.signal);
      } else {
        const words = sentence.split(/\s+/).filter(Boolean).length;
        const durationMs = Math.min(15_000, Math.max(msPerWord, words * msPerWord));
        log(`dry-run ${item.id} [${item.index + 1}/${item.sentences.length}] ${sentence.length} chars: ${sentence}`);
        clip = {
          id: item.id, speaker: item.speaker, seq: item.index, last: item.index === item.sentences.length - 1,
          mime: "audio/wav", audioBase64: silentWav(Math.min(durationMs, 2000)), durationMs, dryRun: true, chars: sentence.length,
        };
      }
      emit("voice.audio", clip);
      // How much of this line is left: this sentence's real length, plus an estimate for the rest.
      emit("voice.sentence", { id: item.id, speaker: item.speaker, index: item.index, of: item.sentences.length, durationMs: clip.durationMs, restEstMs: item.sentences.slice(item.index + 1).reduce((n, x) => n + estMsOf(x), 0) });
      try {
        await o.play(clip, ac.signal);
      } catch {
        /* player went away; carry on */
      }
    }
    if (pre) pre.promise.catch(() => {}); // a cut line's prefetched sentence is simply not played
    itemAbort = null;
    const wasCut = item.cut && item.index < item.sentences.length;
    if (wasCut) emit("voice.cut", { id: item.id, speaker: item.speaker, atSentence: item.index, dropped: item.sentences.slice(item.index) });
    emit("voice.done", { id: item.id, speaker: item.speaker, cut: wasCut, ...(item.seqId ? { seqId: item.seqId, seqIndex: item.seqIndex, seqLen: item.seqLen } : {}) });
    current = null;
    abort = null;
  }

  async function run() {
    if (running) return;
    running = true;
    try {
      for (let next = nextUp(); next; next = nextUp()) {
        if (next.seq) await playSequence(next.seq);
        else await playItem(next.item);
      }
    } finally {
      running = false;
    }
  }

  /** Forward a level reading from the /voice page (0-1). */
  function level(speaker, value) {
    if (!SPEAKERS.includes(speaker)) return null;
    const v = Math.max(0, Math.min(1, Number(value) || 0));
    const payload = { speaker, level: Math.round(v * 1000) / 1000, at: Date.now() };
    emit("voice.level", payload);
    return payload;
  }

  /** Read real usage at startup (live only). */
  async function initRemoteUsage(fetchSub) {
    if (mode !== "live") return null;
    try {
      const sub = await fetchSub();
      o.usage.setRemote(sub);
      log(`ElevenLabs usage: ${sub.characterCount}/${sub.characterLimit} characters (${sub.tier})`);
      if (sub.characterLimit != null && sub.characterCount >= sub.characterLimit) setMode("dry-run", "ElevenLabs subscription characters used up");
      checkUsage();
      return sub;
    } catch (e) {
      log(`could not read ElevenLabs usage: ${e?.message ?? e}`);
      emit("voice.error", { id: null, speaker: null, status: e?.status ?? null, error: `subscription: ${e?.message ?? e}` });
      return null;
    }
  }

  checkUsage();
  return {
    speak, speakSequence, stop, status, level, initRemoteUsage,
    getMode: () => mode,
    idle: () => !running && !current && queue.length === 0 && seqQueue.length === 0,
    /** Is a locked sequence playing now? */
    inSequence: () => !!currentSeq,
    /** Is this line queued and not yet started? */
    pending: (id) => queue.some((q) => q.id === id),
    /** Does this speaker have a line playing or queued? */
    busy: (speaker) => (current && current.speaker === speaker) || queue.some((q) => q.speaker === speaker) || seqQueue.some((x) => x.items.some((i) => i.speaker === speaker)),
  };
}
