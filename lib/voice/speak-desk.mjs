// The hub's speak desk: every presenter line passes the speak guard
// (lib/voice/guard.mjs) before audio is made, on the sync clock.
//
// - A blocked line is not queued. The presenter gets the reasons and the
//   fact sheet and may say it again once. If the retry is blocked too, the
//   desk reads a safe template built from the fact sheet instead
//   (lib/alerts/fact-sheet.mjs templateRead), or, with no single alert to
//   read from, stays quiet. Every block is logged.
// - A queued line about an alert is checked again when it is about to air;
//   if it no longer passes (a "will be near" time passed, the alert ended),
//   the fresh template is read in its place.
// - Lines carry the alert's id, key and severity rank, so the voice queue
//   orders urgent lines by severity and drops a line superseded by a newer
//   one about the same alert.

import { guardLine, blockMessage } from "./guard.mjs";
import { templateRead, presenterSheet } from "../alerts/fact-sheet.mjs";
import { syncSummary } from "../alerts/in-view.mjs";

const isWarning = (s) => !!s && (/Warning$|Emergency$/.test(s.emergencyLabel ?? s.event ?? "") || ["emergency", "short-fused-warning", "life-threatening-warning", "warning"].includes(s.tier));

/**
 * @param {{
 *   registry: ReturnType<import("../alerts/registry.mjs").createAlertRegistry>,
 *   voice: { speak: (r: any) => any },
 *   syncNow: () => number,
 *   log?: (entry: any) => void,
 *   strikeMs?: number,
 *   wallNow?: () => number,
 *   syncData?: () => any,     // the alert sync's latest published data (for the guard's "no alerts" rule)
 * }} o
 */
export function createSpeakDesk({ registry, voice, syncNow, log = () => {}, strikeMs = 120_000, wallNow = () => Date.now(), syncData = () => null }) {
  /** speaker -> { at, alertId } : the last blocked line, waiting for its one retry */
  const strikes = new Map();

  function check({ text, speaker, alertId, alertIds = [] }) {
    return guardLine({
      text,
      speaker,
      alertId,
      alertIds,
      synced: syncSummary(syncData()),
      sheets: registry.all({ includeEnded: true }),
      get: (id) => registry.get(id),
      context: registry.contextTexts(speaker),
      nowMs: syncNow(),
    });
  }

  function targetOf(alertId, g) {
    if (alertId) return registry.get(alertId);
    if (g?.targets?.length === 1) return registry.get(g.targets[0]);
    return null;
  }

  function lineFields(sheet) {
    return sheet ? { alertId: sheet.latestId ?? sheet.id, alertKey: sheet.key, rank: sheet.rank } : {};
  }

  /** The ids a line names (alertId first, then alertIds), deduplicated. */
  const idsOf = (alertId, alertIds) => [...new Set([alertId, ...(Array.isArray(alertIds) ? alertIds : [])].filter((x) => typeof x === "string" && x))];

  /**
   * Queue fields for a line about several alerts (a wrap-up): ordered by the
   * most severe one, carrying every id (so the runner counts each as read),
   * and no alertKey (it neither replaces nor is replaced by one alert's read).
   */
  function multiFields(ids) {
    const sheets = ids.map((id) => registry.get(id)).filter(Boolean);
    if (!sheets.length) return {};
    const top = [...sheets].sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9))[0];
    return { alertId: top.latestId ?? top.id, alertIds: sheets.map((s) => s.latestId ?? s.id), rank: top.rank };
  }

  /** Speak a safe template read for one alert. */
  function speakTemplate({ sheet, speaker, reason, extra = {} }) {
    const text = templateRead(sheet, syncNow());
    const priority = speaker === "cheif" && isWarning(sheet) && sheet.state === "active" ? "urgent" : "normal";
    const r = voice.speak({ speaker, text, priority, template: true, ...lineFields(sheet) });
    log({ stage: "template", speaker, alertId: sheet.latestId ?? sheet.id, reason, text, ok: r.ok, id: r.id ?? null });
    return r.ok ? { ...r, fallback: true, spokenText: text, ...extra } : r;
  }

  /**
   * A voice.speak from a presenter (or the runner).
   * @param {{ speaker: string, text: string, priority?: string, id?: string, alertId?: string | null, alertIds?: string[], front?: boolean }} a
   */
  function speak(a) {
    const { speaker, text, priority = "normal", id, front = false, preSynthesized = null } = a;
    const ids = idsOf(a.alertId ?? null, a.alertIds);
    const alertId = ids[0] ?? null;
    const multi = ids.length > 1;
    const g = check({ text, speaker, alertId, alertIds: ids });
    if (!g.ok) {
      const sheet = multi ? null : targetOf(alertId, g);
      const s = strikes.get(speaker);
      const retry = !!s && wallNow() - s.at <= strikeMs;
      log({ stage: "speak", speaker, alertId, ...(multi ? { alertIds: ids } : {}), text, blocks: g.blocks, flags: g.flags, attempt: retry ? 2 : 1 });
      if (!retry) {
        strikes.set(speaker, { at: wallNow(), alertId });
        return {
          ok: false,
          status: 422,
          error: blockMessage(g),
          blocked: true,
          retry: "once",
          reasons: g.blocks,
          ...(sheet ? { factSheet: presenterSheet(sheet) } : {}),
        };
      }
      strikes.delete(speaker);
      if (sheet && (speaker === "cheif" || !isWarning(sheet))) return speakTemplate({ sheet, speaker, reason: "retry blocked", extra: { reasons: g.blocks } });
      return { ok: false, status: 422, error: `Not aired again: ${g.blocks.map((b) => b.detail).join("; ")}. Nothing was said; leave it.`, blocked: true, final: true, reasons: g.blocks };
    }
    strikes.delete(speaker);
    if (g.flags.length) log({ stage: "speak", speaker, alertId, ...(multi ? { alertIds: ids } : {}), text, flags: g.flags, blocks: [] });
    if (multi) return voice.speak({ speaker, text, priority, id, front, preSynthesized, ...multiFields(ids) });
    // The alert this line is about: the one named, or the one alert the guard found it reads.
    const sheet = alertId ? registry.get(alertId) : targetOf(null, g);
    return voice.speak({ speaker, text, priority, id, front, preSynthesized, ...lineFields(sheet) });
  }

  /** The runner's fallback: read the template for an alert that got no line. */
  function template({ alertId, speaker = "cheif", reason = "no line" }) {
    const sheet = registry.get(alertId);
    if (!sheet) return { ok: false, status: 404, error: `Unknown alert ${alertId}` };
    if (speaker !== "cheif" && isWarning(sheet)) return { ok: false, status: 403, error: "Only Cheif reads warnings" };
    return speakTemplate({ sheet, speaker, reason });
  }

  /** The voice service's last check before a queued line airs. */
  function beforePlay(item) {
    if (!item.alertId || item.template) return null;
    const ids = idsOf(item.alertId, item.alertIds);
    const g = check({ text: item.original, speaker: item.speaker, alertId: item.alertId, alertIds: ids });
    if (g.ok) return null;
    if (ids.length > 1) {
      // A wrap-up of several alerts that no longer holds: no one template fits it, so it is not aired.
      log({ stage: "air-time", speaker: item.speaker, alertId: item.alertId, alertIds: ids, id: item.id, text: item.original, blocks: g.blocks, flags: g.flags });
      return { drop: true, reason: g.blocks.map((b) => b.rule).join(",") };
    }
    const sheet = registry.get(item.alertId);
    log({ stage: "air-time", speaker: item.speaker, alertId: item.alertId, id: item.id, text: item.original, blocks: g.blocks, flags: g.flags });
    if (!sheet || (item.speaker !== "cheif" && isWarning(sheet))) return { drop: true, reason: g.blocks.map((b) => b.rule).join(",") };
    return { text: templateRead(sheet, syncNow()), reason: `air-time guard: ${g.blocks.map((b) => b.rule).join(",")}` };
  }

  /**
   * A locked sequence: every line passes the guard, or the whole sequence is
   * refused (a sequence that loses a line no longer makes sense). No strike or
   * template path: the writer is told why and writes it again.
   * @param {{ id?: string, kind?: string, owner?: string, lines: { speaker: string, text: string, priority?: string, alertId?: string | null, alertIds?: string[], preSynthesized?: any }[] }} a
   */
  function speakSequence(a) {
    const lines = Array.isArray(a?.lines) ? a.lines : [];
    if (!lines.length) return { ok: false, status: 400, error: "A sequence needs lines" };
    const out = [];
    const allIds = [];
    for (const [k, l] of lines.entries()) {
      const ids = idsOf(l?.alertId ?? null, l?.alertIds);
      const g = check({ text: String(l?.text ?? ""), speaker: String(l?.speaker ?? ""), alertId: ids[0] ?? null, alertIds: ids });
      if (!g.ok) {
        log({ stage: "sequence", speaker: l?.speaker, alertId: ids[0] ?? null, text: l?.text, blocks: g.blocks, flags: g.flags, line: k + 1 });
        return { ok: false, status: 422, blocked: true, line: k + 1, error: `Sequence not aired: line ${k + 1} (${l?.speaker}) ${blockMessage(g)}`, reasons: g.blocks };
      }
      const sheet = ids.length > 1 ? null : ids[0] ? registry.get(ids[0]) : targetOf(null, g);
      const fields = ids.length > 1 ? multiFields(ids) : lineFields(sheet);
      allIds.push(...(fields.alertIds ?? (fields.alertId ? [fields.alertId] : [])));
      out.push({ speaker: l.speaker, text: l.text, priority: l.priority === "urgent" ? "urgent" : "normal", alertId: fields.alertId ?? null, alertKey: fields.alertKey ?? null, rank: fields.rank ?? null, ...(l.preSynthesized ? { preSynthesized: l.preSynthesized } : {}) });
    }
    if (typeof voice.speakSequence !== "function") return { ok: false, status: 501, error: "Sequences are not supported by the voice service" };
    return voice.speakSequence({ id: a.id, kind: a.kind, owner: a.owner, gate: a.gate ?? null, alertIds: [...new Set(allIds)], lines: out });
  }

  /** Before a sequence airs: any line that no longer passes makes the whole sequence stale. */
  function beforeSequence(seq) {
    for (const item of seq.items ?? []) {
      if (!item.alertId) continue;
      const ids = idsOf(item.alertId, item.alertIds);
      const g = check({ text: item.original, speaker: item.speaker, alertId: item.alertId, alertIds: ids });
      if (!g.ok) {
        log({ stage: "air-time", speaker: item.speaker, alertId: item.alertId, id: item.id, text: item.original, blocks: g.blocks, flags: g.flags, sequence: seq.id });
        return { drop: true, reason: `stale: ${g.blocks.map((b) => b.rule).join(",")}` };
      }
    }
    return null;
  }

  return { speak, speakSequence, template, beforePlay, beforeSequence, check };
}
