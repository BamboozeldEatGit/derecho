// The on-air state the crew agents read (on_air_state, and every speak /
// brief_presenter / cue result and show-runner cue): what is on screen NOW, as
// the hub applied it and the program page reported drawing it, never what was
// asked for. Pure: the hub passes in its own records.

import { compareRendered } from "../overlays/output.mjs";
import { boxContent, counterChips, pinnedData, boxKnows } from "../overlays/format.mjs";
import { onAirProduct } from "../radar/products.mjs";

export { pinnedData, boxKnows };

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined && o?.[k] !== "").map((k) => [k, o[k]]));

/**
 * @param {{
 *   state: any, schema: any[], program: string | null, obsConnected: boolean, sceneForMs: number | null,
 *   alertData: any, graphics: any, view: any, voice: any, rendered: any | null, renderedAt: number | null,
 *   pendingCues: number, nowMs: number, rev: number,
 * }} h
 */
export function buildOnAir(h) {
  const st = h.state ?? {};
  const liveIds = new Set((st.live ?? []).filter((o) => o.enabled !== false).map((o) => o.id));
  const lp = st.liveOverlayProps ?? {};
  const overlays = {};
  // rule: the program scene's hold on it (scene rules): required (on while the scene is up), forbidden (off), or free
  const sr = h.sceneRules ?? null;
  const emptyOf = new Map((sr?.empty ?? []).map((e) => [e.id, e]));
  for (const o of h.schema ?? []) {
    const e = emptyOf.get(o.id);
    overlays[o.id] = { on: liveIds.has(o.id), kind: o.kind ?? "editorial", props: { ...(lp[o.id] ?? {}) }, rule: sr?.overlayRules?.[o.id] ?? "free", ...(e ? { requiredEmpty: e.partial ? `partly: ${e.reason}` : e.reason } : {}) };
  }
  for (const id of liveIds) if (!overlays[id]) overlays[id] = { on: true, kind: "unknown", props: { ...(lp[id] ?? {}) } };

  const lt = lp["lower-third"] ?? {};
  const pinned = lp["alert-box"]?.alertId || null;
  const box = h.alertData ? boxContent(pinned ? pinnedData(h.alertData, pinned) : h.alertData) : null;
  const chips = h.alertData ? counterChips(h.alertData) : [];
  const g = h.graphics ?? {};
  const view = h.view ?? {};
  const crew = lp.crew ?? {};
  const cam = lp.camera ?? {};
  const vs = h.voice ?? {};

  const rendered = h.rendered
    ? (() => {
        const cmp = compareRendered(st, h.rendered);
        return { page: h.rendered.path, ageSeconds: h.renderedAt ? Math.round((h.nowMs - h.renderedAt) / 1000) : null, drawn: h.rendered.overlays.filter((o) => o.phase !== "leaving").map((o) => o.id), matchesHub: cmp.matches, ...(cmp.matches ? {} : { missing: cmp.missing, extra: cmp.extra, propsDiffer: cmp.propsDiffer }) };
      })()
    : null;

  return {
    at: new Date(h.nowMs).toISOString(),
    rev: h.rev,
    scene: { program: h.program ?? null, obsConnected: !!h.obsConnected, forSeconds: h.sceneForMs != null ? Math.round(h.sceneForMs / 1000) : null },
    voice: { onAir: vs.onAir ?? null, speaking: vs.current ? { speaker: vs.current.speaker, lineId: vs.current.id, priority: vs.current.priority, alertId: vs.current.alertId ?? null } : null, queued: (vs.queue ?? []).length, sequence: vs.sequence ?? null },
    overlays,
    lowerThird: { on: liveIds.has("lower-third"), ...pick(lt, ["headline", "details", "alertType"]) },
    alertBox: { on: liveIds.has("alert-box"), pinned, showing: box ? { alertId: box.id, name: box.name, place: box.places?.[0] ?? null, until: box.until ?? null } : null },
    alertCounter: { on: liveIds.has("alert-counter"), chips: chips.map((c) => ({ label: c.label, count: c.count })) },
    bug: { on: liveIds.has("bug"), variant: lp.bug?.variant ?? "default", time: h.alertData?.bug?.label ? `${h.alertData.bug.label}${h.alertData.bug.zone ? ` ${h.alertData.bug.zone}` : ""}` : null },
    graphics: (g.graphics ?? []).map((x) => ({ slot: x.slot, by: x.by, kicker: x.spec?.kicker ?? null, title: x.spec?.title ?? null, blocks: (x.spec?.blocks ?? []).map((b) => b.type), source: x.spec?.source ?? null, asOf: x.spec?.asOf ?? null, secondsLeft: x.secondsLeft, visible: x.visible, ...(x.hiddenReason ? { hiddenReason: x.hiddenReason } : {}) })),
    crew: { on: liveIds.has("crew"), ...pick(crew, ["cheifExpression", "galeExpression"]), pointing: crew.pointTarget ? { who: crew.pointWho ?? "cheif", target: crew.pointTarget } : null },
    radar: {
      ...(view.radar ? { target: view.radar.target?.key ?? view.radar.target?.kind ?? null, label: view.radar.target?.label ?? null, setBy: view.radar.setBy ?? null, alertId: view.radar.target?.alertId ?? null } : {}),
      focusAlert: lp.radar?.focusAlert || null,
      view: lp.radar?.view ?? null,
      // the weather product: requested (hub) vs shown (what the program page drew), any fallback to the composite, site / model, run and valid time
      product: onAirProduct(view.product ?? null, view.rendered?.radar ?? null, h.nowMs),
    },
    split: view.split ? pick(view.split, ["layout", "setBy"]) : null,
    outlook: view.spc ? pick(view.spc, ["layer", "focus", "setBy"]) : null,
    camera: liveIds.has("camera") ? { on: true, sourceId: cam.sourceId ?? null, cameraId: cam.cameraId ?? null } : { on: false },
    rendered,
    pendingCues: h.pendingCues ?? 0,
    sceneRules: sr
      ? {
          scene: sr.program ?? null,
          required: (sr.required ?? []).map((r) => ({ id: r.id, on: liveIds.has(r.id), ...(r.locked?.length ? { locked: Object.fromEntries(r.locked.map((k) => [k, r.props[k]])) } : {}) })),
          forbidden: sr.forbidden ?? [],
          requiredButEmpty: (sr.empty ?? []).map((e) => ({ id: e.id, reason: e.reason, ...(e.partial ? { partial: true } : {}) })),
          refused: (sr.refused ?? []).slice(-5),
          note: sr.program && ((sr.required ?? []).length || (sr.forbidden ?? []).length) ? `Switching scene brings its required components; while ${sr.program} is up don't cue them off (refused).` : null,
        }
      : null,
  };
}

/** The facts an agent compares turn to turn (not timers or ages). */
function digest(s) {
  if (!s) return null;
  const on = Object.entries(s.overlays ?? {}).filter(([, v]) => v.on).map(([k]) => k).sort();
  return {
    scene: s.scene?.program ?? null,
    on,
    lowerThird: s.lowerThird?.on ? `"${s.lowerThird.headline ?? ""}"${s.lowerThird.details ? ` (${s.lowerThird.details})` : ""}` : null,
    alertBox: s.alertBox?.on && s.alertBox.showing ? `${s.alertBox.showing.name}${s.alertBox.showing.place ? `, ${s.alertBox.showing.place}` : ""}` : null,
    counter: s.alertCounter?.on ? s.alertCounter.chips.map((c) => `${c.count} ${c.label}`).join(", ") : null,
    graphics: (s.graphics ?? []).map((g) => `${g.slot}: ${g.title ?? g.kicker ?? g.blocks.join("+")}`).sort(),
    radar: s.radar?.label ?? s.radar?.target ?? null,
    product: s.radar?.product ? `${s.radar.product.shown}${s.radar.product.fallback ? ` (asked ${s.radar.product.requested}; ${s.radar.product.fallback})` : ""}` : null,
    outlook: s.outlook ? `${s.outlook.layer ?? ""}${s.outlook.focus ? ` ${s.outlook.focus}` : ""}` : null,
    crew: s.crew?.pointing ? `${s.crew.pointing.who} pointing at ${s.crew.pointing.target}` : s.crew?.on ? "home" : "off",
    camera: s.camera?.on ? `${s.camera.sourceId}/${s.camera.cameraId}` : null,
    props: Object.fromEntries(Object.entries(s.overlays ?? {}).filter(([, v]) => v.on).map(([k, v]) => [k, JSON.stringify(v.props)])),
  };
}

/** What changed between two on-air states, as short lines ("scene Radar Wide -> Warning Focus"). */
export function diffOnAir(prev, next) {
  const a = digest(prev);
  const b = digest(next);
  if (!b) return [];
  if (!a) return ["first look: everything above is new to you"];
  const out = [];
  if (a.scene !== b.scene) out.push(`scene ${a.scene ?? "none"} -> ${b.scene ?? "none"}`);
  for (const id of b.on.filter((x) => !a.on.includes(x))) out.push(`${id} came on`);
  for (const id of a.on.filter((x) => !b.on.includes(x))) out.push(`${id} went off`);
  for (const k of ["lowerThird", "alertBox", "counter", "radar", "product", "outlook", "crew", "camera"]) {
    if (a[k] !== b[k] && !(k === "lowerThird" && (!a.on.includes("lower-third") || !b.on.includes("lower-third")))) out.push(`${k} ${a[k] ?? "none"} -> ${b[k] ?? "none"}`);
  }
  const ga = new Set(a.graphics);
  const gb = new Set(b.graphics);
  for (const x of gb) if (!ga.has(x)) out.push(`graphic ${x} came on`);
  for (const x of ga) if (!gb.has(x)) out.push(`graphic ${x} went off`);
  for (const [id, p] of Object.entries(b.props)) {
    if (a.props[id] !== undefined && a.props[id] !== p && !["lower-third"].includes(id)) out.push(`${id} props changed`);
  }
  return out;
}

/** The on-air state as a few plain lines, for the show runner's messages to the crew. */
export function formatOnAir(s, { changes = [], refused = [] } = {}) {
  if (!s) return "[On air now] unknown (hub not answering): describe nothing on screen you have not seen.";
  const d = digest(s);
  const lines = [`[On air now] scene ${d.scene ?? "unknown (OBS not connected)"}${s.scene?.forSeconds != null ? ` (for ${s.scene.forSeconds} s)` : ""}; on: ${d.on.join(", ") || "nothing"}.`];
  lines.push(`Lower third: ${d.lowerThird ?? "off"}. Alert box: ${d.alertBox ?? (s.alertBox?.on ? "on, empty" : "off")}. Counter: ${d.counter || (s.alertCounter?.on ? "on, empty" : "off")}.`);
  lines.push(`Graphics: ${d.graphics.length ? d.graphics.join("; ") : "none"}. Radar: ${d.radar ?? "default"}${d.product && d.product !== "composite" ? ` showing ${d.product}${s.radar?.product?.label ? ` (${s.radar.product.label})` : ""}` : d.product?.startsWith("composite (") ? ` ${d.product}` : ""}${s.outlook?.layer ? `. Outlook layer: ${d.outlook}` : ""}. Crew: ${d.crew}${d.camera ? `. Camera: ${d.camera}` : ""}.`);
  if (s.rendered && !s.rendered.matchesHub) lines.push(`The program page has not drawn all of this yet (missing ${(s.rendered.missing ?? []).join(", ") || "-"}; props differ ${(s.rendered.propsDiffer ?? []).join(", ") || "-"}).`);
  if (changes.length) lines.push(`Changed since your last look: ${changes.join("; ")}.`);
  if (refused.length) lines.push(`Cues refused since your last turn: ${refused.map((r) => `${r.part}: ${r.reason}`).join(" | ")}`);
  const sr = s.sceneRules;
  if (sr?.scene && (sr.required?.length || sr.forbidden?.length)) {
    const parts = [sr.required?.length ? `requires ${sr.required.map((r) => r.id).join(", ")}` : null, sr.forbidden?.length ? `forbids ${sr.forbidden.length > 6 ? "every overlay" : sr.forbidden.join(", ")}` : null].filter(Boolean);
    const empty = (sr.requiredButEmpty ?? []).filter((e) => !e.partial);
    lines.push(`Scene ${sr.scene} ${parts.join("; ")} (don't cue them off)${empty.length ? `; required but empty: ${empty.map((e) => `${e.id} (${e.reason})`).join(", ")}` : ""}.`);
  }
  lines.push("Describe only what is on screen; every line still needs a visual.");
  return lines.join("\n");
}
