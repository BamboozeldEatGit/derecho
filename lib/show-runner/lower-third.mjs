// The meteorologists' lower_third tool: the lower third is theirs, not the
// presenters'. It summarizes what is happening right now ("Damaging winds
// pushing into Lubbock"), grounded in the alerts the meteorologist cites, and
// goes on air through Agent Mode with the agent key:
//   set:   tab.clear + tab.stage (lower third only) + tab.go on the
//          meteorologists' own tab (LOWER_THIRD_TAB, default purple), so no
//          other overlay in any tab moves.
//   clear: live.hide lower-third.
//
// Who edits when (one owner at a time, so the two never fight):
//   - Warnings and emergencies are Cheif's meteorologist's: a lower third whose
//     alertType is a Warning or an Emergency, and anything while one is live.
//   - Otherwise the meteorologist whose presenter is on air (voice.status).
// Pace: one change per LOWER_THIRD_MIN_INTERVAL_MS (default 20 s) across both
// meteorologists, unless the change is a new warning (a Warning or Emergency
// alertType citing an alert id the last change did not). An update identical
// to what is live is skipped. A clear is never held back (a stale lower third
// is a false statement on screen).
//
// The last change is kept in a small JSON file (LOWER_THIRD_STATE_FILE,
// default .lower-third-state.json, gitignored) so both meteorologist processes
// share the pace; with LOWER_THIRD_STATE_FILE=off it is in memory only.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { alertNamesIn, headlineProblem, LOWER_THIRD_ID } from "./overlays.mjs";
import { LOWER_THIRD_ALERT_TYPES } from "../overlays/format.mjs";

export const LOWER_THIRD_TAB = () => process.env.LOWER_THIRD_TAB || "purple";
export const MIN_INTERVAL_MS = () => Math.max(0, Number(process.env.LOWER_THIRD_MIN_INTERVAL_MS ?? 20_000));
export const DETAILS_MAX_CHARS = 40;

const MET = { cheif: "cheif-meteorologist", gale: "gale-meteorologist" };
const isWarningType = (t) => typeof t === "string" && /(Warning|Emergency)$/.test(t);

/** A file-backed (or in-memory) store for the last change: { at, by, alertIds, sig }. */
export function createLowerThirdStore(file = process.env.LOWER_THIRD_STATE_FILE ?? ".lower-third-state.json") {
  let mem = null;
  const off = !file || file === "off";
  return {
    load() {
      if (off) return mem;
      try {
        return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : mem;
      } catch {
        return mem;
      }
    },
    save(v) {
      mem = v;
      if (off) return;
      try {
        const tmp = `${file}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(v));
        renameSync(tmp, file);
      } catch {
        /* the pace falls back to this process's memory */
      }
    },
  };
}

const defaultStore = createLowerThirdStore();

function refuse(error, extra = {}) {
  return { ok: false, refused: true, error, ...extra };
}

/**
 * Which meteorologist owns the lower third now.
 * @param {{ onAir: string | null, liveAlertType?: string | null, requestedAlertType?: string | null }} s
 * @returns {"cheif" | "gale" | null}
 */
export function lowerThirdOwner({ onAir, liveAlertType = null, requestedAlertType = null }) {
  if (isWarningType(liveAlertType) || isWarningType(requestedAlertType)) return "cheif";
  return onAir === "cheif" || onAir === "gale" ? onAir : null;
}

/** What is live now: { live, props } for the lower third, from state.get. */
async function liveLowerThird(command) {
  const st = await command("state.get");
  if (!st.ok) return { error: `state.get failed (${st.status}: ${st.body?.error ?? "hub error"})` };
  const live = (st.body.live ?? []).some((o) => o.id === LOWER_THIRD_ID);
  return { live, props: live ? st.body.liveOverlayProps?.[LOWER_THIRD_ID] ?? {} : null };
}

/** One cited alert: { id, event, emergencyLabel, state, facts } from the hub's alert sync, or { id, error }. */
async function lookupAlert(command, id) {
  const r = await command("alerts.fact", { id });
  if (r.ok) {
    const sheet = r.body.factSheet ?? {};
    return { id, event: sheet.event ?? null, emergencyLabel: sheet.emergencyLabel ?? null, state: r.body.state ?? sheet.state ?? null, facts: JSON.stringify(sheet) };
  }
  const recap = await command("alerts.recap", { endedWithinMinutes: 0 });
  const hit = recap.ok ? (recap.body.inEffect ?? []).find((x) => x.id === id) ?? (recap.body.active ?? []).find((x) => x.id === id) : null;
  if (hit) return { id, event: hit.event ?? null, emergencyLabel: null, state: "active", facts: JSON.stringify(hit) };
  return { id, error: r.body?.error ?? `alert ${id} not found in the alert sync` };
}

const SIG_KEYS = ["headline", "details", "alertType", "showTime", "icon"];
const sigOf = (p) => JSON.stringify(SIG_KEYS.map((k) => p?.[k] ?? null));

/**
 * The checks on a lower third before anything is sent: the headline rule,
 * details, and grounding in the cited alerts. Exported for tests.
 * @returns {Promise<{ problem: string | null, alerts: any[] }>}
 */
export async function lowerThirdProblem(command, { headline, details = "", alertType = "none", alertIds = [] }) {
  if (typeof headline !== "string" || !headline.trim()) return { problem: "A lower third needs a headline: a short summary of what is happening right now.", alerts: [] };
  if (details && details.length > DETAILS_MAX_CHARS) return { problem: `details is ${details.length} characters; keep the place to ${DETAILS_MAX_CHARS} (for example "Lubbock County, TX").`, alerts: [] };
  if (alertType !== "none" && !LOWER_THIRD_ALERT_TYPES.includes(alertType)) return { problem: `alertType "${alertType}" is not one the lower third colours (${LOWER_THIRD_ALERT_TYPES.join(", ")}); use "none" and name the alert in the headline if it matters.`, alerts: [] };
  const alerts = [];
  for (const id of [...new Set(alertIds)]) {
    const a = await lookupAlert(command, id);
    if (a.error) return { problem: `Cited alert ${id}: ${a.error}. Cite only alerts in effect (nws_active_alerts).`, alerts };
    if (a.state !== "active" && a.state !== "expiring") return { problem: `Cited alert ${id} (${a.event}) is ${a.state}, not in effect. Clear the lower third or summarize what is in effect now.`, alerts };
    alerts.push(a);
  }
  const names = new Set(alerts.flatMap((a) => [a.event, a.emergencyLabel].filter(Boolean)));
  const hp = headlineProblem({ headline }, { facts: alerts.map((a) => a.facts).join("\n") });
  if (hp) return { problem: hp, alerts };
  for (const n of alertNamesIn(headline.trim()).names) {
    if (!names.has(n.name)) return { problem: `The headline names "${n.name}" but no cited alert (alertIds) is a ${n.name} in effect. Cite it, or leave the name out.`, alerts };
  }
  if (alertType !== "none" && !names.has(alertType)) return { problem: `alertType "${alertType}" needs a cited alert of that type in effect (alertIds).`, alerts };
  return { problem: null, alerts };
}

/**
 * lower_third: set (or update) and take it live, or clear it.
 * @param {{ met: "cheif" | "gale", command: (command: string, args?: any, idempotencyKey?: string) => Promise<{ ok: boolean, status: number, body: any }>, store?: ReturnType<typeof createLowerThirdStore>, now?: () => number, sleep?: (ms: number) => Promise<void> }} ctx
 * @param {{ action: "set" | "clear", headline?: string, details?: string, alertType?: string, alertIds?: string[], showTime?: boolean, icon?: string }} input
 */
export async function lowerThird(ctx, input) {
  const { met, command } = ctx;
  const store = ctx.store ?? defaultStore;
  const now = ctx.now ?? Date.now;
  const sleep = ctx.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const action = input.action ?? "set";

  const vs = await command("voice.status");
  if (!vs.ok) return refuse(`Cannot check who is on air (${vs.status}: ${vs.body?.error ?? "hub error"}). Nothing sent.`, { status: vs.status });
  const onAir = vs.body?.onAir ?? null;
  const cur = await liveLowerThird(command);
  if (cur.error) return { ok: false, status: 502, error: `${cur.error}. Nothing sent.` };
  const liveAlertType = cur.live ? cur.props?.alertType ?? null : null;

  if (action === "clear") {
    const owner = lowerThirdOwner({ onAir, liveAlertType });
    if (owner !== met) return refuse(ownerMessage(owner, onAir, liveAlertType), { status: 409, owner: owner ? MET[owner] : null });
    if (!cur.live) return { ok: true, unchanged: true, note: "No lower third is on air; nothing to clear." };
    const r = await command("live.hide", { overlayId: LOWER_THIRD_ID });
    if (!r.ok) return { ok: false, status: r.status, error: r.body?.error ?? "live.hide failed" };
    store.save({ at: now(), by: MET[met], alertIds: [], sig: null });
    return { ok: true, cleared: true };
  }

  const props = {
    headline: String(input.headline ?? "").trim(),
    details: String(input.details ?? "").trim(),
    alertType: input.alertType ?? "none",
    showTime: input.showTime ?? true,
    icon: input.icon ?? "auto",
  };
  const alertIds = (input.alertIds ?? []).map(String);
  const owner = lowerThirdOwner({ onAir, liveAlertType, requestedAlertType: props.alertType });
  if (owner !== met) return refuse(ownerMessage(owner, onAir, liveAlertType, props.alertType), { status: 409, owner: owner ? MET[owner] : null });

  const { problem } = await lowerThirdProblem(command, { ...props, alertIds });
  if (problem) return refuse(problem, { status: 400 });

  if (cur.live && sigOf(cur.props) === sigOf(props)) return { ok: true, unchanged: true, note: "That lower third is already on air; nothing sent." };

  const last = store.load();
  const newWarning = isWarningType(props.alertType) && alertIds.some((id) => !(last?.alertIds ?? []).includes(id));
  const wait = last?.at != null ? last.at + MIN_INTERVAL_MS() - now() : 0;
  if (wait > 0 && !newWarning) return refuse(`The lower third changed ${Math.round((now() - last.at) / 1000)} s ago; one change per ${Math.round(MIN_INTERVAL_MS() / 1000)} s unless it is a new warning. Try again in ${Math.ceil(wait / 1000)} s if it still needs changing.`, { status: 429, retryAfterMs: wait });

  const tab = LOWER_THIRD_TAB();
  const c = await command("tab.clear", { tab });
  if (!c.ok) return { ok: false, status: c.status, error: `tab.clear ${tab} failed: ${c.body?.error ?? c.status}` };
  const s = await command("tab.stage", { tab, overlayId: LOWER_THIRD_ID, props, enabled: true });
  if (!s.ok) return { ok: false, status: s.status, error: `tab.stage failed: ${s.body?.error ?? s.status}` };
  let g = await command("tab.go", { tab, animate: true });
  if (!g.ok && g.status === 429 && (g.body?.retryAfterMs ?? 0) <= 2500) {
    await sleep((g.body?.retryAfterMs ?? 2000) + 50);
    g = await command("tab.go", { tab, animate: true });
  }
  if (!g.ok) return { ok: false, status: g.status, error: `tab.go failed: ${g.body?.error ?? g.status}`, ...(g.body?.retryAfterMs ? { retryAfterMs: g.body.retryAfterMs } : {}) };
  store.save({ at: now(), by: MET[met], alertIds, sig: sigOf(props) });
  return { ok: true, live: true, tab, props, ...(newWarning && wait > 0 ? { note: "New warning: taken at once." } : {}) };
}

function ownerMessage(owner, onAir, liveAlertType, requested = null) {
  if (owner === "cheif") {
    const why = isWarningType(requested) ? `a ${requested} lower third` : `the ${liveAlertType} lower third on air`;
    return `Warnings are Cheif's meteorologist's: ${why} is cheif-meteorologist's to set, update or clear. Brief them if it needs changing.`;
  }
  if (owner === "gale") return `Gale is on air, so the lower third is gale-meteorologist's right now. Brief them if it needs changing.`;
  return `Nobody is on air (on air: ${onAir ?? "nobody"}); the lower third is not changed.`;
}
