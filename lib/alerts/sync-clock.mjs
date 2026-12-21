// The alert sync's clock for the agents' NWS tools. In a replay the sync runs
// on the replay clock (14 Dec 2026 in the bundled set), so an alert's age and
// whether it has ended must be measured on that clock, never on today's.
// The hub publishes it (Agent Mode alerts.clock); the alert's current state
// (active, cancelled, expired) comes from the hub's alert registry
// (alerts.fact), which follows the sync's own NWS messages.
//
// Live: the sync clock is the real clock, and the tools behave as before.

import { hubCommand, hubUrlFromEnv } from "../show-runner/hub-command.mjs";
import { nwsAlert, nwsActiveAlerts, presenterAlert } from "../weather/nws.mjs";

const hub = (command, args) => hubCommand({ url: hubUrlFromEnv(), key: process.env.AGENT_API_KEY || "", command, args });

const cache = new WeakMap(); // command fn -> { at, value }

/** { mode: "live" | "replay", nowMs, iso } from the hub, or null when the hub cannot say. */
export async function syncClock({ command = hub, now = () => Date.now() } = {}) {
  const c = cache.get(command);
  if (c && now() - c.at < 1000) return { ...c.value, nowMs: c.value.nowMs + (now() - c.at) * c.value.rate, iso: new Date(c.value.nowMs + (now() - c.at) * c.value.rate).toISOString() };
  const r = await command("alerts.clock", {});
  if (!r.ok || !r.body?.syncClock) return null;
  const value = { mode: r.body.mode ?? "live", nowMs: Date.parse(r.body.syncClock), iso: r.body.syncClock, rate: r.body.rate ?? 1 };
  cache.set(command, { at: now(), value });
  return value;
}

/** nws_alert on the sync clock. */
export async function nwsAlertOnSyncClock(input, { command = hub, client, presenter = false } = {}) {
  const clk = await syncClock({ command });
  if (!clk || clk.mode !== "replay") {
    const r = await nwsAlert(input, client ? { client } : {});
    return clk ? r : { ...r, clockNote: "The alert sync clock was not available; ageSeconds and stale use the real clock." };
  }
  const [r, fact] = await Promise.all([nwsAlert(input, { ...(client ? { client } : {}), nowMs: clk.nowMs }), command("alerts.fact", { id: input.id })]);
  const state = fact.ok ? fact.body.state : null;
  const replay = {
    mode: "replay",
    replay: "REPLAY rehearsal: ageSeconds and stale are measured on the replay clock, and syncState is the alert's state in the replay. Not live.",
    syncClock: clk.iso,
    ...(state ? { syncState: state, superseded: !!fact.body.superseded, latestId: fact.body.latestId } : {}),
  };
  if (r.ok) {
    return { ...r, ...replay, stale: r.stale || (state != null && state !== "active" && state !== "expiring") };
  }
  if (fact.ok) {
    const sheet = fact.body.factSheet;
    const sentMs = Date.parse(sheet.sent ?? "");
    return {
      ok: true,
      source: "alert sync (replay set, verbatim NWS messages)",
      ...replay,
      dataTime: sheet.sent ?? null,
      ageSeconds: Number.isFinite(sentMs) ? Math.max(0, Math.round((clk.nowMs - sentMs) / 1000)) : null,
      stale: state !== "active" && state !== "expiring",
      factSheet: sheet,
      note: `api.weather.gov did not return this alert (${r.error ?? "error"}); this is the alert sync's fact sheet.`,
    };
  }
  return { ...r, ...replay };
}

/** nws_active_alerts on the sync clock. In a replay: the replay's active alerts (from the alert sync), not today's. */
export async function nwsActiveAlertsOnSyncClock(input = {}, { command = hub, client, presenter = false } = {}) {
  const clk = await syncClock({ command });
  if (!clk || clk.mode !== "replay") {
    const opts = client ? { client } : {};
    const r = await nwsActiveAlerts(input, opts);
    if (!r.ok || !presenter) return r;
    const { alerts, ...rest } = r;
    return { ...rest, alerts: alerts.map(presenterAlert) };
  }
  const recap = await command("alerts.recap", { endedWithinMinutes: 0 });
  if (!recap.ok) return { ok: false, error: `Replay: the alert sync's alerts are not available (${recap.body?.error ?? recap.status})`, mode: "replay" };
  let alerts = recap.body.active ?? [];
  // Alerts in effect before the hub saw them announced have no fact sheet in "active": add them
  // from the sync's own list (the on-screen ticker), so a replay never looks emptier than the screen.
  const have = new Set(alerts.map((a) => a.id));
  for (const x of recap.body.inEffect ?? []) {
    if (have.has(x.id)) continue;
    alerts.push({ id: x.id, event: x.event, state: "active", counties: x.areas ?? [], until: x.until ?? null, note: "in effect before the show started (no fact sheet); the on-screen ticker's entry" });
  }
  if (input.event?.length) alerts = alerts.filter((a) => input.event.includes(a.event));
  if (input.area) alerts = alerts.filter((a) => a.counties.some((c) => c.toLowerCase().endsWith(String(input.area).toLowerCase()) || c.includes(`, ${input.area.toUpperCase()}`)));
  return {
    ok: true,
    mode: "replay",
    replay: "REPLAY rehearsal: these are the replay's active alerts on the replay clock, from the alert sync. Not live.",
    source: "alert sync (replay set, verbatim NWS messages)",
    syncClock: clk.iso,
    dataTime: clk.iso,
    ageSeconds: 0,
    stale: false,
    count: alerts.length,
    alerts,
    note: "Use nws_alert (or alert_facts) with an id for the full text.",
  };
}
