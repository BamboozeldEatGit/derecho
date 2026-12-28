// Scene rules: the components a scene brings with it (docs/SCENES.md).
//
// Each Derecho scene's config (lib/scenes/obs-scenes.mjs DERECHO_SCENES) can
// carry
//   required:  [{ id, props?, fill? }]  overlays forced ON while the scene is
//              on program, with any props they need
//   forbidden: [id] | ["*"]             overlays forced OFF while it is up
//
// The hub (socket-server.mjs) applies a scene's rules in the same state change
// as the scene itself, on every path (obs_scene, a line's visual cue, the
// runner, /controls, a switch made in OBS and reported back), and refuses a
// cue or a manual toggle that would turn a required component off (or a
// forbidden one on) while that scene is up. The line still airs.
//
// Props: a literal (validated against the overlay registry by the hub) or a
// binding, "$focus.<field>", filled from real data only: the warning the scene
// focuses on (the radar's hub target when it is a warning, else the one
// Warning Focus zooms on: lib/scenes/warnings.mjs pickFocus). A binding with no
// data behind it is never invented: the component is reported as
// required-but-empty in the on-air state.
//   fill "always"   (default) the bound props are set and LOCKED while the scene is up
//   fill "if-empty" the props fill only when the overlay has no content of its own
//                   (the meteorologists' lower third stays as they set it)
//
// Pure: the hub passes in its own state, schema and data.

import { DERECHO_SCENES } from "./obs-scenes.mjs";
import { sceneWarnings, pickFocus } from "./warnings.mjs";
import { boxKnows, LOWER_THIRD_ALERT_TYPES } from "../overlays/format.mjs";
import { headlineProblem, HEADLINE_MAX_CHARS } from "../show-runner/overlays.mjs";

export const FOCUS_FIELDS = ["alertId", "name", "nameUntil", "place", "alertType", "timeZone", "until"];
export const FILL_MODES = ["always", "if-empty"];
/** The prop(s) an overlay draws nothing without: required with these empty = required-but-empty. */
export const CONTENT_PROPS = { "lower-third": ["headline"], camera: ["sourceId", "cameraId"] };
/** The props that say WHAT an overlay shows: a fill missing one of these is incomplete (nothing of it is applied or locked). */
export const KEY_PROPS = { "lower-third": ["headline"], camera: ["sourceId", "cameraId"], "alert-box": ["alertId"] };
const DETAILS_MAX = 40;

const clone = (v) => JSON.parse(JSON.stringify(v ?? null));
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const isBinding = (v) => typeof v === "string" && /^\$focus\./.test(v);

/** The defaults, from the scene configs: { [sceneName]: { required, forbidden } }. */
export function defaultSceneRules() {
  const out = {};
  for (const s of DERECHO_SCENES) out[s.name] = { required: clone(s.required ?? []), forbidden: clone(s.forbidden ?? []) };
  return out;
}

/**
 * Check one scene's rule against the overlay registry. Returns the clean rule
 * or the problems (a rule with problems is not used).
 * @param {string} sceneName
 * @param {any} raw
 * @param {{ id: string, props?: { key: string, type: string, options?: { value: any }[] }[] }[]} schema
 */
export function checkSceneRule(sceneName, raw, schema) {
  const problems = [];
  const ids = new Set((schema ?? []).map((o) => o.id));
  const scene = DERECHO_SCENES.find((s) => s.name === sceneName);
  if (!scene) return { ok: false, problems: [`"${sceneName}" is not a Derecho scene`] };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, problems: [`${sceneName}: a rule is { required: [...], forbidden: [...] }`] };
  for (const k of Object.keys(raw)) if (k !== "required" && k !== "forbidden") problems.push(`${sceneName}: unknown field "${k}" (use required, forbidden)`);
  const required = [];
  const reqIds = new Set();
  for (const [i, e0] of (Array.isArray(raw.required) ? raw.required : raw.required == null ? [] : [null]).entries()) {
    const e = typeof e0 === "string" ? { id: e0 } : e0;
    if (!e || typeof e !== "object" || typeof e.id !== "string") {
      problems.push(`${sceneName}: required[${i}] needs an overlay id`);
      continue;
    }
    if (!ids.has(e.id)) {
      problems.push(`${sceneName}: required "${e.id}" is not an overlay (overlays: ${[...ids].join(", ")})`);
      continue;
    }
    if (reqIds.has(e.id)) {
      problems.push(`${sceneName}: "${e.id}" is required twice`);
      continue;
    }
    if ((scene.hide ?? []).includes(e.id)) {
      problems.push(`${sceneName}: "${e.id}" is hidden on this scene's output (its content page draws its own), so it cannot be required`);
      continue;
    }
    const fill = e.fill ?? "always";
    if (!FILL_MODES.includes(fill)) problems.push(`${sceneName}: required "${e.id}" fill must be ${FILL_MODES.join(" or ")}`);
    const def = schema.find((o) => o.id === e.id);
    const props = {};
    for (const [k, v] of Object.entries(e.props ?? {})) {
      const pd = (def.props ?? []).find((p) => p.key === k && p.type !== "button");
      if (!pd) {
        problems.push(`${sceneName}: "${e.id}" has no prop "${k}" (props: ${(def.props ?? []).map((p) => p.key).join(", ") || "none"})`);
        continue;
      }
      if (isBinding(v)) {
        const f = v.slice("$focus.".length);
        if (!FOCUS_FIELDS.includes(f)) {
          problems.push(`${sceneName}: "${e.id}.${k}": unknown binding ${v} (bindings: ${FOCUS_FIELDS.map((x) => `$focus.${x}`).join(", ")})`);
          continue;
        }
      } else if (typeof v === "string" && v.startsWith("$")) {
        problems.push(`${sceneName}: "${e.id}.${k}": unknown binding ${v}`);
        continue;
      } else if (!literalOk(pd, v)) {
        problems.push(`${sceneName}: "${e.id}.${k}" = ${JSON.stringify(v)} is not a valid ${pd.type}${pd.options ? ` (${pd.options.map((o) => o.value).join(", ")})` : ""}`);
        continue;
      }
      props[k] = v;
    }
    reqIds.add(e.id);
    required.push({ id: e.id, ...(Object.keys(props).length ? { props } : {}), ...(fill !== "always" ? { fill } : {}) });
  }
  let forbidden = [];
  const fb = raw.forbidden == null ? [] : raw.forbidden;
  if (!Array.isArray(fb)) problems.push(`${sceneName}: forbidden is a list of overlay ids, or ["*"] for every overlay`);
  else if (fb.includes("*")) forbidden = ["*"];
  else
    for (const id of fb) {
      if (!ids.has(id)) problems.push(`${sceneName}: forbidden "${id}" is not an overlay`);
      else if (reqIds.has(id)) problems.push(`${sceneName}: "${id}" cannot be both required and forbidden`);
      else if (!forbidden.includes(id)) forbidden.push(id);
    }
  if (forbidden[0] === "*" && required.length) problems.push(`${sceneName}: forbidden ["*"] (everything off) cannot go with required components`);
  return problems.length ? { ok: false, problems } : { ok: true, rule: { required, forbidden } };
}

function literalOk(pd, v) {
  switch (pd.type) {
    case "string":
    case "color":
      return typeof v === "string";
    case "number":
      return typeof v === "number" && Number.isFinite(v);
    case "boolean":
      return typeof v === "boolean";
    case "select":
      return (pd.options ?? []).some((o) => o.value === v);
    default:
      return false;
  }
}

/**
 * The rules in effect: the defaults, with each scene's saved rule (state.sceneRules) over them.
 * A saved rule with problems is not used (the default stays) and its problems are returned.
 */
export function effectiveSceneRules(saved, schema) {
  const defs = defaultSceneRules();
  const rules = {};
  const problems = [];
  const custom = [];
  for (const [name, d] of Object.entries(defs)) {
    const s = saved?.[name];
    if (s != null) {
      const c = checkSceneRule(name, s, schema);
      if (c.ok) {
        rules[name] = c.rule;
        custom.push(name);
        continue;
      }
      problems.push(...c.problems);
    }
    // defaults are checked too: a component the registry does not have is skipped (and said)
    const c = checkSceneRule(name, d, schema);
    if (c.ok) rules[name] = c.rule;
    else {
      problems.push(...c.problems.map((p) => `default ${p}`));
      const ids = new Set((schema ?? []).map((o) => o.id));
      rules[name] = { required: d.required.filter((e) => ids.has(e.id)), forbidden: d.forbidden.filter((x) => x === "*" || ids.has(x)) };
    }
  }
  return { rules, problems, custom };
}

/** The forbidden ids of a rule, with "*" expanded to every overlay. */
export function forbiddenIds(rule, schema) {
  const f = rule?.forbidden ?? [];
  return f.includes("*") ? (schema ?? []).map((o) => o.id) : [...f];
}

/**
 * The warning a scene focuses on, from real data only, or null.
 * @param {{ alertData: any, alertDataAt: number, nowMs: number, radarTarget?: { kind?: string, alertId?: string | null, key?: string } | null, focusAlert?: string }} ctx
 */
export function focusWarning(ctx) {
  const sw = sceneWarnings(ctx.alertData, ctx.alertDataAt, ctx.nowMs);
  if (!sw.warnings.length) return { warning: null, reason: sw.state === "unknown" ? "no alert data from the alert sync" : "no active warning with a polygon to focus on" };
  const t = ctx.radarTarget;
  let w = null;
  if (t && (t.kind === "warning" || /^warning:/.test(t.key ?? "")) && t.alertId) w = sw.warnings.find((x) => x.id === t.alertId || x.key === t.alertId) ?? null;
  if (!w) w = pickFocus(sw.warnings, ctx.focusAlert ?? "");
  return { warning: w, reason: w ? null : "no warning to focus on" };
}

/**
 * The $focus.* values for one warning. A field without real data is null (with why).
 * @returns {{ values: Record<string, any>, missing: Record<string, string> }}
 */
export function focusValues(w, alertData) {
  const values = {};
  const missing = {};
  if (!w) {
    for (const f of FOCUS_FIELDS) missing[f] = "no focused warning";
    return { values, missing };
  }
  const tick = (alertData?.ticker?.items ?? []).find((t) => t.key === w.key || t.id === w.id) ?? null;
  const name = tick?.emergencyLabel ?? w.event ?? null;
  values.name = name;
  values.alertId = boxKnows(alertData, w.id) ? w.id : boxKnows(alertData, w.key) ? w.key : null;
  if (!values.alertId) missing.alertId = `${name ?? "the warning"} is not in the alert sync's box or ticker`;
  values.alertType = name && LOWER_THIRD_ALERT_TYPES.includes(name) ? name : "none";
  values.timeZone = w.timeZone ?? null;
  if (!values.timeZone) missing.timeZone = "its counties span time zones (or none is known)";
  const until = w.untilText ? w.untilText.replace(/^Until\s+/, "") : null;
  values.until = until;
  if (!until) missing.until = w.until ? "its counties span time zones, so no county-local end time" : "NWS gives no end time";
  if (name && until) {
    const headline = `${name} until ${until}`;
    const hp = headline.length > HEADLINE_MAX_CHARS ? `too long (${headline.length} > ${HEADLINE_MAX_CHARS})` : headlineProblem({ headline }, { facts: w.untilText ?? "" });
    if (hp) missing.nameUntil = hp;
    else values.nameUntil = headline;
  } else missing.nameUntil = !name ? "no NWS name" : missing.until;
  const place = typeof w.place === "string" && w.place ? w.place : (w.areas ?? [])[0] ?? null;
  if (place && place.length <= DETAILS_MAX) values.place = place;
  else if ((w.areas ?? [])[0] && w.areas[0].length <= DETAILS_MAX) values.place = w.areas[0];
  else missing.place = "no county name short enough for the lower third";
  for (const f of FOCUS_FIELDS) if (values[f] == null && !missing[f]) missing[f] = "no data";
  return { values, missing, focus: { key: w.key, id: w.id, name } };
}

/**
 * Resolve a rule's required components against the data now.
 * @returns {{ id: string, props: Record<string, any>, locked: string[], fill: string, empty: string | null, unbound: string[] }[]}
 */
export function resolveRequired(rule, fv) {
  const out = [];
  for (const e of rule?.required ?? []) {
    const props = {};
    const unbound = [];
    const reasons = [];
    for (const [k, v] of Object.entries(e.props ?? {})) {
      if (!isBinding(v)) {
        props[k] = v;
        continue;
      }
      const f = v.slice("$focus.".length);
      if (fv.values[f] != null) props[k] = fv.values[f];
      else {
        unbound.push(k);
        reasons.push([k, fv.missing[f] ?? "no data"]);
      }
    }
    const fill = e.fill ?? "always";
    // complete: its key props (what it shows) came from real data. Only a complete fill is applied and locked;
    // an incomplete one applies nothing (no partial or literal-only props), so the overlay stays free to fill.
    const complete = !unbound.some((k) => (KEY_PROPS[e.id] ?? []).includes(k));
    // one line per distinct reason ("headline, details: no focused warning"), not one per prop
    const byReason = new Map();
    for (const [k, why] of reasons) byReason.set(why, [...(byReason.get(why) ?? []), k]);
    const empty = byReason.size ? [...byReason].map(([why, ks]) => `${ks.join(", ")}: ${why}`).join("; ") : null;
    out.push({ id: e.id, props: complete ? props : {}, locked: fill === "always" && complete ? Object.keys(props) : [], fill, complete, unbound, empty, bound: Object.keys(e.props ?? {}) });
  }
  return out;
}

const hasContent = (id, props) => (CONTENT_PROPS[id] ?? []).every((k) => props?.[k] !== undefined && props[k] !== null && String(props[k]).trim() !== "");

/**
 * Apply a scene's rule to the show state: required on (with their props),
 * forbidden off. `filled` is what the hub filled last time ({ id: props }),
 * so a fill whose data went away (the warning expired) is taken back instead
 * of left on screen. Pure: returns the next state and what changed.
 * @param {any} state the hub's show state
 * @param {any} rule
 * @param {ReturnType<typeof resolveRequired>} resolved
 * @param {{ schema: any[], defaultsOf: (id: string) => Record<string, any>, filled?: Record<string, any>, valid?: (id: string, props: any) => boolean }} o
 */
export function enforceRule(state, rule, resolved, o) {
  const live0 = (state?.live ?? []).map((x) => ({ ...x }));
  const props0 = { ...(state?.liveOverlayProps ?? {}) };
  let live = live0;
  const liveProps = { ...props0 };
  const on = [];
  const off = [];
  const propsSet = {};
  const empty = [];
  const filled = { ...(o.filled ?? {}) };
  const isOn = (id) => live.some((x) => x.id === id && x.enabled !== false);
  for (const r of resolved) {
    const cur = { ...(o.defaultsOf(r.id) ?? {}), ...(liveProps[r.id] ?? {}) };
    let want = { ...cur };
    const wasFill = filled[r.id];
    if (r.fill === "if-empty") {
      // fill only when the overlay has no content of its own (or it shows what we filled before)
      const ours = wasFill && Object.entries(wasFill).every(([k, v]) => same(cur[k], v));
      if (!isOn(r.id) || !hasContent(r.id, cur) || ours) want = { ...cur, ...r.props };
    } else want = { ...cur, ...r.props };
    // a bound prop whose data went away: take back what we filled, never leave it stale
    for (const k of r.unbound) {
      if (wasFill && wasFill[k] !== undefined && same(cur[k], wasFill[k])) want[k] = (o.defaultsOf(r.id) ?? {})[k] ?? "";
    }
    if (o.valid && !o.valid(r.id, pickKeys(want, Object.keys(r.props)))) {
      empty.push({ id: r.id, reason: "its required props did not pass the registry check" });
      continue;
    }
    const content = hasContent(r.id, want);
    if (!content) {
      empty.push({ id: r.id, reason: r.empty ?? `no ${CONTENT_PROPS[r.id].join("/")} to show` });
      // nothing real to show: it is not turned on (an empty bar is not drawn); a fill of ours whose data went away comes off
      const stale = wasFill && r.unbound.some((k) => wasFill[k] !== undefined && same(cur[k], wasFill[k]));
      if (isOn(r.id) && stale) {
        live = live.filter((x) => x.id !== r.id);
        delete liveProps[r.id];
        off.push(r.id);
      }
      delete filled[r.id];
      continue;
    }
    if (r.empty) empty.push({ id: r.id, reason: r.empty, partial: true });
    if (!same(want, cur) || liveProps[r.id] === undefined) {
      liveProps[r.id] = want;
      const changed = Object.keys(want).filter((k) => !same(want[k], props0[r.id]?.[k]));
      if (changed.length) propsSet[r.id] = changed;
    }
    const fillNow = pickKeys(want, r.bound.filter((k) => !r.unbound.includes(k)));
    if (Object.keys(fillNow).length) filled[r.id] = fillNow;
    else delete filled[r.id];
    if (!isOn(r.id)) {
      const x = live.find((y) => y.id === r.id);
      if (x) x.enabled = true;
      else live.push({ id: r.id, enabled: true, offsetX: 0, offsetY: 0 });
      on.push(r.id);
    }
  }
  for (const id of forbiddenIds(rule, o.schema)) {
    if (isOn(id)) off.push(id);
    if (live.some((x) => x.id === id)) live = live.filter((x) => x.id !== id);
    delete filled[id];
  }
  for (const id of off) if (!resolved.some((r) => r.id === id && on.includes(id))) delete liveProps[id];
  const changed = on.length > 0 || off.length > 0 || Object.keys(propsSet).length > 0 || !same(live, live0);
  return { state: changed ? { ...state, live, liveOverlayProps: liveProps } : state, changed, on, off, propsSet, empty, filled };
}

function pickKeys(o, keys) {
  return Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));
}

/**
 * Would this change break the scene's rule? A reason (refused) or null.
 * @param {{ id: string, on?: boolean, props?: Record<string, any> }} change
 */
export function ruleProblem(sceneName, rule, resolved, change, schema) {
  if (!sceneName || !rule) return null;
  const req = resolved.find((r) => r.id === change.id);
  if (req && change.on === false) return `${sceneName} requires ${change.id}: it stays on while ${sceneName} is on air (switching scene changes what is required).`;
  if (forbiddenIds(rule, schema).includes(change.id) && change.on !== false && (change.on === true || change.props)) return `${change.id} is off while ${sceneName} is on air (the scene forbids it).`;
  if (req && change.props) {
    const locked = Object.keys(change.props).filter((k) => req.locked.includes(k) && !same(change.props[k], req.props[k]));
    if (locked.length) return `${sceneName} holds ${change.id} ${locked.join(", ")} on the focused warning (${locked.map((k) => `${k} ${JSON.stringify(req.props[k])}`).join(", ")}) while it is on air.`;
  }
  return null;
}

/** Each overlay's status under the program scene's rule: required / forbidden / free. */
export function ruleStatus(rule, schema) {
  const out = {};
  const req = new Set((rule?.required ?? []).map((e) => e.id));
  const fb = new Set(forbiddenIds(rule, schema));
  for (const o of schema ?? []) out[o.id] = req.has(o.id) ? "required" : fb.has(o.id) ? "forbidden" : "free";
  return out;
}

/** Plain words for a rule ("bug, alert-counter, alert-box (alertId: $focus.alertId)"). */
export function describeRule(rule) {
  const req = (rule?.required ?? []).map((e) => `${e.id}${e.props ? ` (${Object.entries(e.props).map(([k, v]) => `${k}: ${v}`).join(", ")}${e.fill === "if-empty" ? "; only when empty" : ""})` : ""}`);
  const fb = rule?.forbidden ?? [];
  return [req.length ? `requires ${req.join(", ")}` : null, fb.length ? `forbids ${fb[0] === "*" ? "every overlay" : fb.join(", ")}` : null].filter(Boolean).join("; ") || "no rules (neutral)";
}

/** Overlays that come back after a forbidding scene (Standby) ends; editorial ones with words that age stay off. */
export const NO_RESTORE = ["lower-third", "camera"];

/** What a forbidding scene is about to turn off, kept so the show comes back when the scene ends. */
export function stashOf(state, ids) {
  const live = (state?.live ?? []).filter((x) => x.enabled !== false && ids.includes(x.id) && !NO_RESTORE.includes(x.id)).map((x) => ({ ...x }));
  const props = {};
  for (const x of live) if (state.liveOverlayProps?.[x.id] !== undefined) props[x.id] = clone(state.liveOverlayProps[x.id]);
  if (props["alert-box"]) props["alert-box"] = { ...props["alert-box"], alertId: "" }; // a pinned alert may be over by then
  return { live, props };
}

/** Put a stash back (overlays not on now and not forbidden by the next scene). */
export function restoreStash(state, stash, nextRule, schema) {
  if (!stash?.live?.length) return { state, restored: [] };
  const fb = new Set(forbiddenIds(nextRule, schema));
  const live = (state.live ?? []).map((x) => ({ ...x }));
  const liveProps = { ...(state.liveOverlayProps ?? {}) };
  const restored = [];
  for (const x of stash.live) {
    if (fb.has(x.id) || live.some((y) => y.id === x.id && y.enabled !== false)) continue;
    const cur = live.find((y) => y.id === x.id);
    if (cur) cur.enabled = true;
    else live.push({ ...x, enabled: true });
    if (stash.props[x.id] !== undefined && liveProps[x.id] === undefined) liveProps[x.id] = clone(stash.props[x.id]);
    restored.push(x.id);
  }
  return restored.length ? { state: { ...state, live, liveOverlayProps: liveProps }, restored } : { state, restored };
}
