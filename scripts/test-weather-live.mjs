// test:weather:live — calls each NWS, SPC and NHC endpoint once and checks the
// shape. Network problems are reported, not failed (exit 0), so CI never
// breaks on an outage. Needs NWS_USER_AGENT (falls back to a test agent here).

import {
  createWeatherClient,
  nwsActiveAlerts,
  nwsAlert,
  nwsPoint,
  nwsForecast,
  nwsObservations,
  nwsProduct,
  spcOutlook,
  spcMesoscaleDiscussions,
  spcStormReports,
  nhcActiveStorms,
} from "../lib/weather/index.mjs";

const env = { ...process.env };
if (!env.NWS_USER_AGENT) {
  env.NWS_USER_AGENT = "Derecho live smoke test (github.com/BamboozeldEatGit/derecho)";
  console.log("(NWS_USER_AGENT not set; using a test User-Agent for this run)");
}
const client = createWeatherClient({ env });
const DFW = { lat: 32.8998, lon: -97.0403 };

const results = [];
async function check(name, fn, shape) {
  const t = Date.now();
  let r;
  try {
    r = await fn();
  } catch (e) {
    r = { ok: false, error: String(e?.message ?? e) };
  }
  const ms = Date.now() - t;
  if (!r.ok) {
    const network = /Timed out|Network error|HTTP 5\d\d/.test(r.error ?? "");
    results.push({ name, status: network ? "network" : "fail", detail: r.error });
    console.log(`  ${network ? "⚠" : "✗"} ${name}: ${r.error} (${ms} ms)`);
    return r;
  }
  const missing = ["source", "fetchedAt", "dataTime", "ageSeconds", "stale", ...shape].filter((k) => !(k in r));
  if (missing.length) {
    results.push({ name, status: "fail", detail: `missing ${missing.join(", ")}` });
    console.log(`  ✗ ${name}: missing ${missing.join(", ")}`);
  } else {
    results.push({ name, status: "ok" });
    console.log(`  ✓ ${name} (${ms} ms, dataTime ${r.dataTime ?? "—"}, stale ${r.stale})`);
  }
  return r;
}

console.log("Live smoke test");
const alerts = await check("nws_active_alerts", () => nwsActiveAlerts({}, { client }), ["alerts", "count"]);
if (alerts.ok && alerts.alerts[0]) {
  await check("nws_alert", () => nwsAlert({ id: alerts.alerts[0].id }, { client }), ["alert"]);
} else {
  results.push({ name: "nws_alert", status: "network", detail: "no active alert to fetch" });
}
await check("nws_point", () => nwsPoint(DFW, { client }), ["point"]);
await check("nws_forecast", () => nwsForecast(DFW, { client }), ["periods", "updateTime"]);
await check("nws_forecast hourly", () => nwsForecast({ ...DFW, hourly: true }, { client }), ["periods"]);
await check("nws_observations", () => nwsObservations({ station: "KDFW" }, { client }), ["values", "station"]);
await check("nws_product", () => nwsProduct({ type: "AFD", office: "FWD" }, { client }), ["productText", "issuanceTime"]);
await check("spc_outlook day 1 categorical", () => spcOutlook({ day: 1, kind: "categorical", point: DFW }, { client }), ["features", "issued", "atPoint"]);
await check("spc_outlook day 2 tornado", () => spcOutlook({ day: 2, kind: "tornado" }, { client }), ["features"]);
await check("spc_outlook day 3 hail", () => spcOutlook({ day: 3, kind: "hail" }, { client }), ["features", "note"]);
await check("spc_mesoscale_discussions", () => spcMesoscaleDiscussions({}, { client }), ["discussions"]);
await check("spc_storm_reports", () => spcStormReports({ day: "yesterday" }, { client }), ["reports", "counts"]);
await check("nhc_active_storms", () => nhcActiveStorms({}, { client }), ["storms"]);

const ok = results.filter((r) => r.status === "ok").length;
const net = results.filter((r) => r.status === "network").length;
const bad = results.filter((r) => r.status === "fail").length;
console.log(`\n${ok} ok, ${net} network problems (not failed), ${bad} shape failures`);
process.exit(bad > 0 ? 1 : 0);
