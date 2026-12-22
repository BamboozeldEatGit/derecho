// The operator page's view model (/controls): pure helpers that turn the hub's
// state (OBS scenes, voice status, the alert sync's data) into what the page
// shows. No React, no sockets, so test:controls checks them in Node.

import { DERECHO_SCENES, STANDBY_SCENE } from "../scenes/obs-scenes.mjs";

const SPEAKER_NAMES = { cheif: "Cheif", gale: "Gale" };

/** "Cheif", "Gale", or "Nobody". */
export function speakerName(id) {
  if (!id) return "Nobody";
  return SPEAKER_NAMES[id] ?? String(id);
}

/**
 * The seven Derecho scenes as buttons, in OBS's UI order (Radar Wide first,
 * Standby last), matched by name against OBS's live scene list. A scene OBS
 * doesn't have stays in the list as `missing` so the operator sees the gap;
 * other OBS scenes follow as `extra`.
 * @param {{ sceneName: string, sceneUuid: string }[]} obsScenes
 * @param {string | null} programUuid
 * @param {string | null} previewUuid
 */
export function sceneButtons(obsScenes, programUuid, previewUuid) {
  const list = Array.isArray(obsScenes) ? obsScenes : [];
  const byName = new Map(list.map((s) => [s.sceneName, s]));
  const known = new Set(DERECHO_SCENES.map((s) => s.name));
  const out = DERECHO_SCENES.map((d) => {
    const s = byName.get(d.name) ?? null;
    return {
      name: d.name,
      number: d.number,
      uuid: s?.sceneUuid ?? null,
      missing: !s,
      extra: false,
      standby: d.name === STANDBY_SCENE,
      program: !!s && s.sceneUuid === programUuid,
      preview: !!s && s.sceneUuid === previewUuid,
    };
  });
  for (const s of list) {
    if (known.has(s.sceneName)) continue;
    out.push({
      name: s.sceneName,
      number: null,
      uuid: s.sceneUuid,
      missing: false,
      extra: true,
      standby: false,
      program: s.sceneUuid === programUuid,
      preview: s.sceneUuid === previewUuid,
    });
  }
  return out;
}

/** OBS's Standby scene, or null. */
export function standbyScene(obsScenes) {
  return (Array.isArray(obsScenes) ? obsScenes : []).find((s) => s.sceneName === STANDBY_SCENE) ?? null;
}

// The alert sync publishes at least every poll (about a minute); a hub that
// heard nothing for this long means the sync process is down.
export const SYNC_SILENT_MS = 3 * 60_000;

/**
 * The alert sync's health for the status strip.
 * @param {any} data the hub's data:update payload (AlertOverlayData) or null
 * @param {number} receivedAtMs when this page got it (0 = never)
 * @param {number} nowMs
 */
export function alertSyncSummary(data, receivedAtMs, nowMs) {
  if (!data || !receivedAtMs) {
    return { state: "waiting", mode: null, active: null, lastSuccessAt: null, receivedAgoS: null, error: null, failures: 0, hubSilent: false, rate: 1 };
  }
  const st = data.status ?? {};
  const receivedAgoS = Math.max(0, Math.round((nowMs - receivedAtMs) / 1000));
  const hubSilent = nowMs - receivedAtMs > SYNC_SILENT_MS;
  let state = st.state === "ok" ? "ok" : st.state === "stale" ? "stale" : st.state === "error" ? "error" : st.state === "starting" ? "waiting" : "stale";
  if (st.stale && state === "ok") state = "stale";
  if (hubSilent && state === "ok") state = "stale";
  return {
    state,
    mode: data.mode === "replay" ? "replay" : "live",
    active: typeof st.activeCount === "number" ? st.activeCount : null,
    lastSuccessAt: st.lastSuccessAt ?? null,
    receivedAgoS,
    error: st.error ?? null,
    failures: Number(st.consecutiveFailures) || 0,
    hubSilent,
    rate: Number(data.bug?.rate) || 1,
  };
}

/**
 * Voice status for the status strip (hub voice:get-status payload).
 * Muted = nobody is on air, so no presenter may speak.
 */
export function voiceSummary(status) {
  const s = status ?? {};
  const cur = s.current ?? null;
  return {
    speaking: cur ? speakerName(cur.speaker) : null,
    speakingId: cur?.speaker ?? null,
    urgent: cur?.priority === "urgent",
    sentence: cur ? `${cur.sentence}/${cur.sentences}` : null,
    queued: Array.isArray(s.queue) ? s.queue.length : 0,
    onAir: s.onAir ?? null,
    muted: s.onAir === null,
    mode: s.mode ?? null,
    dryRun: s.mode === "dry-run",
    off: s.mode === "off",
    engine: s.engine ?? null,
  };
}
