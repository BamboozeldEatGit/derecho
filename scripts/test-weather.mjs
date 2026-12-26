// test:weather — the NWS, SPC and NHC data tools, against recorded fixtures
// (real responses saved under test/fixtures/weather/). No network.

import { readFileSync } from "fs";
import {
  createWeatherClient,
  userAgent,
  convertQuantity,
  parseVtec,
  dedupeAndRank,
  mapAlert,
  untilOf,
  activeAlertsUrl,
  nwsActiveAlerts,
  nwsActiveAlertsForPresenter,
  nwsAlert,
  nwsPoint,
  nwsForecast,
  nwsObservations,
  nwsProduct,
  spcOutlook,
  outlookUrls,
  spcMesoscaleDiscussions,
  parseMdPage,
  spcStormReports,
  parseReportsCsv,
  nhcActiveStorms,
  envelope,
} from "../lib/weather/index.mjs";
import { nwsAlertOnSyncClock, nwsActiveAlertsOnSyncClock } from "../lib/alerts/sync-clock.mjs";
import { day1IssuanceAt, parseOutlookText, spcOutlookSummary, radarWalkthrough } from "../lib/presenters/tools.mjs";
import { gunzipSync } from "zlib";

const FX = "test/fixtures/weather/";
const fx = (f) => readFileSync(FX + f, "utf8");
const fxJson = (f) => JSON.parse(fx(f));

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${msg}`);
  } else {
    failed++;
    console.error(`  ✗ ${msg}`);
  }
}
function assertEq(a, b, msg) {
  assert(JSON.stringify(a) === JSON.stringify(b), `${msg} (got ${JSON.stringify(a)}, expected ${JSON.stringify(b)})`);
}

const ENV = { NWS_USER_AGENT: "Derecho test (test@example.com)" };

/** A fake fetch that serves fixtures by URL and records every request. */
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, headers: init.headers });
    const r = typeof routes === "function" ? routes(url, calls.length) : routes[url];
    if (r instanceof Error) throw r;
    if (r === "hang") {
      return new Promise((_, rej) => init.signal?.addEventListener("abort", () => rej(new Error("aborted"))));
    }
    if (!r) return new Response(JSON.stringify({ title: "Not Found", detail: `no route for ${url}` }), { status: 404 });
    const [status, body, headers] = Array.isArray(r) ? r : [200, r, {}];
    return new Response(body, { status, headers });
  };
  fn.calls = calls;
  return fn;
}

const client = (routes, nowIso, extra = {}) =>
  createWeatherClient({ fetch: fakeFetch(routes), env: ENV, now: () => Date.parse(nowIso), retryDelayMs: 0, ...extra });

// ---------------------------------------------------------------------------
console.log("1. Fetch client");
{
  let threw = null;
  try {
    userAgent({});
  } catch (e) {
    threw = e;
  }
  assert(threw && /NWS_USER_AGENT is not set/.test(threw.message), "missing NWS_USER_AGENT → clear error");

  const noUa = createWeatherClient({ fetch: fakeFetch({}), env: {}, retryDelayMs: 0 });
  const r = await nwsPoint({ lat: 32.9, lon: -97.04 }, { client: noUa });
  assert(r.ok === false && /NWS_USER_AGENT/.test(r.error) && r.source?.includes("/points/"), "tool returns { ok:false, error, source } without a User-Agent");

  const f = fakeFetch({ "https://api.weather.gov/points/32.8998,-97.0403": fx("points.json") });
  const c = createWeatherClient({ fetch: f, env: ENV, retryDelayMs: 0 });
  await nwsPoint({ lat: 32.8998, lon: -97.0403 }, { client: c });
  await nwsPoint({ lat: 32.8998, lon: -97.0403 }, { client: c });
  assert(f.calls[0].headers["User-Agent"] === ENV.NWS_USER_AGENT, "sends User-Agent from NWS_USER_AGENT");
  assert(f.calls.length === 1, "second call served from the in-memory cache");

  // 500 → one retry, then the error shape
  const f500 = fakeFetch(() => [500, "oops"]);
  const c500 = createWeatherClient({ fetch: f500, env: ENV, retryDelayMs: 0 });
  const r500 = await nwsPoint({ lat: 1, lon: 2 }, { client: c500 });
  assert(f500.calls.length === 2, "5xx retried exactly once");
  assert(r500.ok === false && r500.status === 500 && r500.source === "https://api.weather.gov/points/1,2", "500 → { ok:false, error, source, status }");

  // 500 then 200 → succeeds on the retry
  const flaky = fakeFetch((u, n) => (n === 1 ? [503, "busy"] : fx("points.json")));
  const rFlaky = await nwsPoint({ lat: 1, lon: 2 }, { client: createWeatherClient({ fetch: flaky, env: ENV, retryDelayMs: 0 }) });
  assert(rFlaky.ok === true && flaky.calls.length === 2, "5xx then 200 → ok on retry");

  // 404 → no retry
  const f404 = fakeFetch(() => [404, fx("alert_404.json")]);
  const r404 = await nwsAlert({ id: "NOTREAL-404" }, { client: createWeatherClient({ fetch: f404, env: ENV, retryDelayMs: 0 }) });
  assert(f404.calls.length === 1, "4xx never retried");
  assert(r404.ok === false && r404.status === 404 && /404/.test(r404.error) && r404.source.endsWith("/alerts/NOTREAL-404"), "404 → error shape with the API's detail");
  assert(!("alert" in r404), "no values filled in on failure");

  // timeout → one retry, then a timeout error
  const fh = fakeFetch(() => "hang");
  const ch = createWeatherClient({ fetch: fh, env: ENV, retryDelayMs: 0, timeoutMs: 50 });
  const rt = await nwsPoint({ lat: 1, lon: 2 }, { client: ch });
  assert(fh.calls.length === 2 && rt.ok === false && /Timed out/.test(rt.error), "timeout → retried once, then { ok:false, error: Timed out }");

  // network error → retried once
  const fn = fakeFetch(() => new TypeError("fetch failed"));
  const rn = await nwsPoint({ lat: 1, lon: 2 }, { client: createWeatherClient({ fetch: fn, env: ENV, retryDelayMs: 0 }) });
  assert(fn.calls.length === 2 && rn.ok === false && /Network error/.test(rn.error), "network error → retried once");
}

// ---------------------------------------------------------------------------
console.log("\n2. Units");
{
  assertEq(convertQuantity({ value: 13.3, unitCode: "wmoUnit:degC" }).converted, { value: 55.9, unit: "°F" }, "13.3 °C → 55.9 °F");
  assertEq(convertQuantity({ value: 29.5, unitCode: "wmoUnit:km_h-1" }).converted, { value: 18.3, unit: "mph" }, "29.5 km/h → 18.3 mph");
  assertEq(convertQuantity({ value: 101590, unitCode: "wmoUnit:Pa" }).converted, { value: 30, unit: "inHg" }, "101590 Pa → 30.00 inHg");
  assertEq(convertQuantity({ value: 16090, unitCode: "wmoUnit:m" }).converted, { value: 10, unit: "mi" }, "16090 m visibility → 10 mi");
  assertEq(convertQuantity({ value: 25.4, unitCode: "wmoUnit:mm" }).converted, { value: 1, unit: "in" }, "25.4 mm → 1 in");
  assertEq(convertQuantity({ value: 50, unitCode: "wmoUnit:kn" }).converted, { value: 57.5, unit: "mph" }, "50 kt → 57.5 mph");
  const nul = convertQuantity({ value: null, unitCode: "wmoUnit:degC" });
  assert(nul.value === null && nul.converted.value === null, "null stays null (never filled in)");
  const orig = convertQuantity({ value: 20, unitCode: "wmoUnit:degC" });
  assert(orig.value === 20 && orig.unitCode === "wmoUnit:degC" && orig.converted.value === 68, "keeps the original value and unitCode");
}

// ---------------------------------------------------------------------------
console.log("\n3. VTEC");
{
  const v = parseVtec("/O.NEW.KMFL.TO.W.0007.261215T1012Z-261215T1045Z/");
  assertEq(
    [v.productClass, v.action, v.office, v.phenomenon, v.significance, v.etn, v.begin, v.end, v.eventKey],
    ["O", "NEW", "KMFL", "TO", "W", "0007", "2026-12-15T10:12:00.000Z", "2026-12-15T10:45:00.000Z", "KMFL.TO.W.0007"],
    "parses every part",
  );
  const c = parseVtec("/O.CON.KHUN.TO.W.0023.000000T0000Z-261215T0145Z/");
  assert(c.begin === null && c.end === "2026-12-15T01:45:00.000Z", "000000T0000Z begin → already in effect (null)");
  assert(parseVtec("/O.CON.TJSJ.RP.S.0031.000000T0000Z-000000T0000Z/").untilFurtherNotice === true, "zero end → until further notice");
  assert(parseVtec("not vtec") === null, "garbage → null");
}

// ---------------------------------------------------------------------------
console.log("\n4. Alerts: mapping, until, dedupe, ranking");
const sample = fxJson("alerts_sample.json");
{
  const a = mapAlert(sample.features[0]);
  for (const k of ["id", "event", "headline", "areaDesc", "severity", "urgency", "certainty", "sent", "onset", "ends", "expires", "messageType", "status", "vtec", "impactTags", "instruction", "bbox", "url"]) {
    assert(k in a, `alert has ${k}`);
  }
  assert(a.impactTags.tornadoDetection === "OBSERVED", "impact tag tornadoDetection read from parameters");
  assert(Array.isArray(a.bbox) && a.bbox.length === 4 && a.bbox[0] < a.bbox[2], "bbox from the warning polygon");

  assertEq(untilOf({ ends: "2026-12-20T16:00:00-08:00", expires: "x" }, []), { until: "2026-12-20T16:00:00-08:00", untilSource: "ends" }, "until uses ends");
  const sps = sample.features.find((f) => f.properties.event === "Special Weather Statement");
  const spsA = mapAlert(sps);
  assert(spsA.ends === null && spsA.until === sps.properties.expires && spsA.untilSource === "expires", "ends null, no VTEC → falls back to expires, labelled");
  const vt = untilOf({ ends: null, expires: "2026-12-15T01:00:00Z" }, [parseVtec("/O.CON.KHUN.TO.W.0023.000000T0000Z-261215T0145Z/")]);
  assert(vt.untilSource === "vtec_end" && vt.until === "2026-12-15T01:45:00.000Z", "ends null with VTEC → VTEC end, labelled");

  const ranked = dedupeAndRank(sample.features); // no clock: keep past events so ranking can be checked
  const ids = ranked.map((r) => r.id);
  assert(!ranked.some((r) => r.messageType === "Cancel"), "Cancel messages dropped");
  assert(!ranked.some((r) => r.vtec.some((v) => v.eventKey === "KMFL.TO.W.0007")), "event cancelled by a newer CAN is dropped");
  assert(!ranked.some((r) => r.vtec.some((v) => v.action === "EXP")), "EXP dropped");
  assert(ranked.filter((r) => r.event === "Tornado Watch").length === 2, "Tornado Watch land and marine segments kept separately");
  const dup = JSON.parse(JSON.stringify(sample.features[0]));
  dup.properties.id += "-copy";
  assert(dedupeAndRank([sample.features[0], dup]).length === 1, "an identical message for the same event and area deduped to one");
  assert(ranked.filter((r) => r.event === "Winter Storm Warning").length === 2, "different segments of one event kept separately");
  assert(new Set(ids).size === ids.length, "no duplicate ids");

  const order = ranked.map((r) => r.event);
  const idx = (e) => order.indexOf(e);
  const lastIdx = (e) => order.lastIndexOf(e);
  assert(ranked[0].impactTags.thunderstormDamageThreat === "CONSIDERABLE", "a CONSIDERABLE warning ranks first (strongest tag wins)");
  const considerable = ranked.findIndex((r) => r.impactTags.thunderstormDamageThreat === "CONSIDERABLE");
  const radarTor = ranked.findIndex((r) => r.impactTags.tornadoDetection === "RADAR INDICATED");
  const observedTor = ranked.findIndex((r) => r.impactTags.tornadoDetection === "OBSERVED");
  assert(considerable > -1 && considerable < observedTor && observedTor < radarTor, "CONSIDERABLE above OBSERVED above RADAR INDICATED");
  assert(lastIdx("Flash Flood Warning") < idx("Winter Storm Warning"), "short-fused warnings above other warnings");
  assert(lastIdx("Winter Storm Warning") < idx("Tornado Watch"), "warnings above watches");
  assert(idx("Tornado Watch") < idx("Winter Weather Advisory"), "watches above advisories");
  assert(lastIdx("Small Craft Advisory") < idx("Rip Current Statement"), "advisories above statements");

  // An emergency (CATASTROPHIC tag) ranks first: same real alert with the tag added.
  const emerg = JSON.parse(JSON.stringify(sample.features[3]));
  emerg.properties.parameters.tornadoDamageThreat = ["CATASTROPHIC"];
  emerg.properties.id += "-emergency-test";
  emerg.properties.parameters.VTEC = ["/O.NEW.KXXX.TO.W.9999.261215T0100Z-261215T0200Z/"];
  assert(dedupeAndRank([...sample.features, emerg])[0].id === emerg.properties.id, "CATASTROPHIC (emergency) ranks above everything");

  const nowRanked = dedupeAndRank(sample.features, { nowMs: Date.parse("2026-12-19T23:00:00Z") });
  assert(!nowRanked.some((r) => r.event === "Tornado Warning"), "with the clock, alerts past their end are dropped");
  const test = JSON.parse(JSON.stringify(sample.features[2]));
  test.properties.status = "Test";
  assert(dedupeAndRank([test]).length === 0, "status other than Actual left out");
}

{
  const url = activeAlertsUrl({ area: "tx", event: ["Tornado Warning"], severity: ["Extreme", "Severe"] });
  assert(url === "https://api.weather.gov/alerts/active?status=actual&area=TX&event=Tornado+Warning&severity=Extreme%2CSevere", `filters in the URL (${url})`);
  const u2 = activeAlertsUrl({ point: { lat: 32.89981, lon: -97.04031 } });
  assert(u2.endsWith("point=32.8998%2C-97.0403"), "point filter at 4 decimals");

  const now = "2026-12-19T23:00:00Z";
  const routes = { "https://api.weather.gov/alerts/active?status=actual": fx("alerts_sample.json") };
  const r = await nwsActiveAlerts({}, { client: client(routes, now) });
  assert(r.ok && r.source === "https://api.weather.gov/alerts/active?status=actual", "nws_active_alerts ok with exact source");
  assert(r.fetchedAt === "2026-12-19T23:00:00.000Z" && r.dataTime && typeof r.ageSeconds === "number", "fetchedAt, dataTime, ageSeconds present");
  assert(r.alerts.every((a) => a.status === "Actual"), "only Actual");
  const p = await nwsActiveAlertsForPresenter({}, { client: client(routes, now) });
  assertEq(Object.keys(p.alerts[0]).sort(), ["areaDesc", "ends", "event", "headline", "id", "impactTags", "until", "untilSource"], "presenter alerts carry only the small field set");

  const one = fxJson("alert_one.json");
  const ar = await nwsAlert({ id: one.properties.id }, { client: client({ [`https://api.weather.gov/alerts/${encodeURIComponent(one.properties.id)}`]: fx("alert_one.json") }, now) });
  assert(ar.ok && ar.alert.description === one.properties.description && ar.alert.instruction === one.properties.instruction, "nws_alert: description and instruction exactly as issued");
  assert(ar.stale === true, "an alert past its end is stale");
}

// ---------------------------------------------------------------------------
console.log("\n5. Points, forecast, observations, products");
{
  const pt = fxJson("points.json").properties;
  const routes = {
    "https://api.weather.gov/points/32.8998,-97.0403": fx("points.json"),
    [pt.forecast]: fx("forecast.json"),
    [pt.forecastHourly]: fx("forecast_hourly.json"),
    [`${pt.observationStations}?limit=1`]: fx("stations.json"),
    "https://api.weather.gov/stations/KDFW/observations/latest": fx("obs_latest.json"),
    "https://api.weather.gov/products/types/AFD/locations/FWD": fx("products_afd_list.json"),
  };
  const list = fxJson("products_afd_list.json")["@graph"][0];
  routes[list["@id"]] = fx("product_afd.json");

  const fcIssued = fxJson("forecast.json").properties.updateTime;
  const near = new Date(Date.parse(fcIssued) + 3600_000).toISOString();

  const p = await nwsPoint({ lat: 32.8998, lon: -97.0403 }, { client: client(routes, near) });
  assert(p.ok && p.point.office === pt.gridId && p.point.radarStation === pt.radarStation && p.point.timeZone === pt.timeZone, "nws_point maps office, radar station, time zone");
  assert(p.point.county === pt.county && p.point.forecastZone === pt.forecastZone && p.point.observationStations === pt.observationStations, "nws_point maps zones and stations URL");

  const f = await nwsForecast({ lat: 32.8998, lon: -97.0403 }, { client: client(routes, near) });
  assert(f.ok && f.periods.length === fxJson("forecast.json").properties.periods.length, "nws_forecast returns every period");
  assert(f.updateTime === fcIssued && f.dataTime === new Date(fcIssued).toISOString() && f.stale === false, "forecast dataTime is its updateTime, fresh");
  assert(Array.isArray(f.source) && f.source[1] === pt.forecast, "source lists the exact forecast URL");
  const later = await nwsForecast({ lat: 32.8998, lon: -97.0403 }, { client: client(routes, new Date(Date.parse(fcIssued) + 13 * 3600_000).toISOString()) });
  assert(later.stale === true, "forecast over 12 h old → stale");
  const h = await nwsForecast({ lat: 32.8998, lon: -97.0403, hourly: true }, { client: client(routes, near) });
  assert(h.ok && h.hourly && h.source[1] === pt.forecastHourly, "hourly forecast uses forecastHourly");

  const obs = fxJson("obs_latest.json").properties;
  const obsNow = new Date(Date.parse(obs.timestamp) + 30 * 60_000).toISOString();
  const o = await nwsObservations({ lat: 32.8998, lon: -97.0403 }, { client: client(routes, obsNow) });
  assert(o.ok && o.station === "KDFW", "nearest station from the point");
  assert(o.rawMetar === (obs.rawMessage || null), "raw METAR included when present (null when the API sends none)");
  assert(o.values.temperature.value === obs.temperature.value && o.values.temperature.unitCode === obs.temperature.unitCode, "temperature keeps the original value and unitCode");
  if (obs.temperature.value != null) {
    assert(Math.abs(o.values.temperature.converted.value - (obs.temperature.value * 9 / 5 + 32)) < 0.06, "temperature converted to °F");
  }
  assert(o.stale === false && o.ageSeconds === 1800, "30 min old observation → fresh, ageSeconds 1800");
  const o2 = await nwsObservations({ station: "kdfw" }, { client: client(routes, new Date(Date.parse(obs.timestamp) + 91 * 60_000).toISOString()) });
  assert(o2.ok && o2.stale === true, "observation over 90 min old → stale");
  const m = fxJson("obs_latest_metar.json").properties;
  const om = await nwsObservations({ station: "KMCI" }, { client: client({ "https://api.weather.gov/stations/KMCI/observations/latest": fx("obs_latest_metar.json") }, m.timestamp) });
  assert(om.ok && om.rawMetar === m.rawMessage && om.rawMetar.startsWith("KMCI "), "raw METAR returned as issued");
  assert(om.values.barometricPressure.converted?.unit === "inHg" || om.values.barometricPressure.value === null, "pressure converted to inHg");
  const o3 = await nwsObservations({}, { client: client(routes, obsNow) });
  assert(o3.ok === false && /station or a lat\/lon/.test(o3.error), "no station and no point → error shape");

  const prod = fxJson("product_afd.json");
  const pr = await nwsProduct({ type: "afd", office: "KFWD" }, { client: client(routes, new Date(Date.parse(prod.issuanceTime) + 600_000).toISOString()) });
  assert(pr.ok && pr.productText === prod.productText && pr.issuanceTime === prod.issuanceTime, "nws_product returns the latest text and its issuance time");
  assert(pr.ageSeconds === 600 && pr.stale === false, "product ageSeconds from issuanceTime");
}

// ---------------------------------------------------------------------------
console.log("\n6. SPC outlooks (2026 conditional intensity)");
{
  assertEq(outlookUrls(1, "tornado").main, "https://www.spc.noaa.gov/products/outlook/day1otlk_torn.nolyr.geojson", "day 1 tornado URL");
  assertEq(outlookUrls(3, "hail").main, "https://www.spc.noaa.gov/products/outlook/day3otlk_prob.nolyr.geojson", "day 3 uses the combined probability");
  const routes = {
    "https://www.spc.noaa.gov/products/outlook/day1otlk_cat.nolyr.geojson": fx("spc_20260518_day1_cat.json"),
    "https://www.spc.noaa.gov/products/outlook/day1otlk_torn.nolyr.geojson": fx("spc_20260518_day1_torn.json"),
    "https://www.spc.noaa.gov/products/outlook/day1otlk_cigtorn.nolyr.geojson": fx("spc_day1otlk_cigtorn.json"),
    "https://www.spc.noaa.gov/products/outlook/day3otlk_prob.nolyr.geojson": fx("spc_day3otlk_prob.json"),
    "https://www.spc.noaa.gov/products/outlook/day3otlk_cigprob.nolyr.geojson": fx("spc_day3otlk_cigprob.json"),
  };
  const now = "2026-05-18T18:00:00Z";
  const cat = await spcOutlook({ day: 1, kind: "categorical", point: { lat: 38.5, lon: -97.0 } }, { client: client(routes, now) });
  assert(cat.ok && cat.issued === "2026-05-18T16:30:00.000Z" || (cat.ok && cat.issued?.startsWith("2026-05-18")), "issue time parsed");
  assert(cat.valid && cat.expires && cat.forecaster, "valid, expiry and forecaster");
  assertEq(cat.features.map((f) => f.label), ["TSTM", "MRGL", "SLGT", "ENH", "MDT"], "each feature's label");
  assertEq(cat.atPoint.category, { label: "MDT", name: "Moderate", level: 4 }, "point lookup: Moderate risk at 38.5N 97.0W");
  assert(cat.stale === false, "not stale inside its valid period");

  const tor = await spcOutlook({ day: 1, kind: "tornado", point: { lat: 38.5, lon: -97.0 } }, { client: client(routes, now) });
  const types = new Set(tor.features.map((f) => f.type));
  assert(types.has("probability") && types.has("intensity"), "tornado outlook separates probabilities from CIG intensity levels");
  assert(tor.features.find((f) => f.label === "0.15")?.value === 15, "0.15 → 15%");
  assert(tor.features.find((f) => f.label === "CIG2")?.value === 2, "CIG2 → intensity level 2");
  assert(typeof tor.atPoint.probabilityPercent === "number", `tornado probability at the point (${tor.atPoint.probabilityPercent}%)`);
  assert("intensityLevel" in tor.atPoint && tor.intensityNote?.includes("not how likely"), "intensity level at the point, explained as conditional");

  const d3 = await spcOutlook({ day: 3, kind: "wind" }, { client: client(routes, "2026-12-19T23:00:00Z") });
  assert(d3.ok && d3.note?.includes("combined"), "day 3 wind → combined probability, with a note");
  assert(Array.isArray(d3.features) && d3.summary !== undefined, "empty outlook returns no features and SPC's own label");
  const late = await spcOutlook({ day: 1, kind: "categorical" }, { client: client(routes, "2026-05-20T00:00:00Z") });
  assert(late.stale === true, "past its expiry → stale");
  const bad = await spcOutlook({ day: 4, kind: "categorical" }, { client: client(routes, now) });
  assert(bad.ok === false, "day 4 refused");
}

// ---------------------------------------------------------------------------
console.log("\n7. SPC mesoscale discussions");
{
  const md = parseMdPage(fx("spc_md_page.html"), "https://www.spc.noaa.gov/products/md/2026/md0801.html");
  assert(Number.isInteger(md.number) && md.number === 801, `MD number (${md.number})`);
  assert(md.probabilityOfWatchPercent === 80, "probability of watch issuance 80%");
  assert(md.areasAffected && md.concerning && md.validUtc, `areas, concerning, valid (${md.areasAffected} / ${md.concerning} / ${md.validUtc})`);
  assert(md.text.includes("Mesoscale Discussion"), "full text kept");

  const routes = {
    "https://www.spc.noaa.gov/products/spcmdrss.xml": fx("spc_md_rss_empty.xml"),
  };
  const r = await spcMesoscaleDiscussions({}, { client: client(routes, "2026-12-19T23:00:00Z") });
  assert(r.ok && r.count === 0 && r.discussions.length === 0, "feed with no MDs in effect → empty list");
  assert(r.source === "https://www.spc.noaa.gov/products/spcmdrss.xml" && r.dataTime, "source and the feed's build time");

  const rss = `<rss><channel><lastBuildDate>Mon, 18 May 2026 20:00:00 +0000</lastBuildDate><item><link>https://www.spc.noaa.gov/products/md/md0801.html</link><title>SPC MD 801</title><pubDate>Mon, 18 May 2026 19:58:00 +0000</pubDate></item></channel></rss>`;
  const r2 = await spcMesoscaleDiscussions({}, {
    client: client({ "https://www.spc.noaa.gov/products/spcmdrss.xml": rss, "https://www.spc.noaa.gov/products/md/md0801.html": fx("spc_md_page.html") }, "2026-05-18T20:10:00Z"),
  });
  assert(r2.ok && r2.count === 1 && r2.discussions[0].probabilityOfWatchPercent === 80 && r2.ageSeconds === 720, "feed item → page fetched and parsed, ageSeconds from pubDate");
}

// ---------------------------------------------------------------------------
console.log("\n8. SPC storm reports");
{
  const start = Date.parse("2026-05-18T12:00:00Z");
  const torn = parseReportsCsv(fx("spc_260518_torn.csv"), "tornado", start);
  assert(torn.length > 0 && torn[0].timeUtc === "2026-05-18T15:25:00.000Z", "1525 → 2026-05-18T15:25Z");
  assert(torn.every((r) => r.preliminary === true), "every report labelled preliminary");
  const wind = parseReportsCsv(fx("spc_260518_wind.csv"), "wind", start);
  const early = wind.find((r) => +r.timeUtc.slice(11, 13) < 12);
  if (early) assert(early.timeUtc.startsWith("2026-05-19"), "times before 1200Z fall on the next calendar day");
  const hail = parseReportsCsv(fx("spc_260518_hail.csv"), "hail", start);
  assert(hail[0].sizeHundredthsInch === "100" && hail[0].county === "Coles" && hail[0].lat === 39.42, "hail fields mapped");

  const routes = {
    "https://www.spc.noaa.gov/climo/reports/today_torn.csv": [200, fx("spc_260518_torn.csv"), { "last-modified": "Tue, 19 May 2026 04:00:00 GMT" }],
    "https://www.spc.noaa.gov/climo/reports/today_wind.csv": fx("spc_260518_wind.csv"),
    "https://www.spc.noaa.gov/climo/reports/today_hail.csv": fx("spc_260518_hail.csv"),
  };
  const r = await spcStormReports({ day: "today" }, { client: client(routes, "2026-05-19T05:00:00Z") });
  assert(r.ok && r.reportDay.startUtc === "2026-05-18T12:00:00.000Z", "05Z belongs to the report day that began 12Z the day before");
  assert(r.counts.tornado === torn.length && r.label.includes("Preliminary"), "counts and preliminary label");
  assert(r.dataTime === "2026-05-19T04:00:00.000Z" && r.ageSeconds === 3600, "dataTime from Last-Modified");
}

// ---------------------------------------------------------------------------
console.log("\n9. NHC");
{
  const empty = await nhcActiveStorms({}, { client: client({ "https://www.nhc.noaa.gov/CurrentStorms.json": fx("nhc_current_empty.json") }, "2026-12-19T23:00:00Z") });
  assert(empty.ok && empty.count === 0, "no active storms → empty list");
  const raw = fxJson("nhc_current_active.json").activeStorms[0];
  const r = await nhcActiveStorms({}, { client: client({ "https://www.nhc.noaa.gov/CurrentStorms.json": fx("nhc_current_active.json") }, "2026-09-13T05:00:00Z") });
  const s = r.storms[0];
  assert(r.ok && s.name === raw.name && s.classificationName === "Tropical Storm", "name and classification");
  assert(s.intensity.value === Number(raw.intensity) && s.intensity.converted.unit === "mph", "intensity in kt plus mph");
  assert(s.movement.fromDirectionDeg === raw.movementDir && s.advisories.public.url === raw.publicAdvisory.url, "movement and advisory links");
  assert(r.dataTime === new Date(raw.lastUpdate).toISOString() && r.stale === false, "dataTime is the last update");
}

// ---------------------------------------------------------------------------
console.log("\n10. Staleness flag");
{
  const e = envelope({ source: "x", fetchedAt: "2026-12-19T23:00:00.000Z", dataTime: "2026-12-19T21:29:00Z", staleAfterSeconds: 90 * 60, nowMs: Date.parse("2026-12-19T23:00:00Z") });
  assert(e.ageSeconds === 5460 && e.stale === true, "91 min > 90 min limit → stale");
  const e2 = envelope({ source: "x", fetchedAt: "t", dataTime: null, staleAfterSeconds: 60, nowMs: 0 });
  assert(e2.ageSeconds === null && e2.stale === false && e2.dataTime === null, "no data time → ageSeconds null, never guessed");
}


// ---------------------------------------------------------------------------
console.log("\n11. nws_alert on the alert sync's clock (replay) and SPC products for the replay time");
{
  const replay = JSON.parse(gunzipSync(readFileSync("test/fixtures/alerts/replay-2026-12-14-southeast/alerts.json.gz")));
  const coffee = Object.values(replay).find((f) => JSON.stringify(f.properties.parameters.VTEC).includes("KTAE.TO.W.0066") && f.properties.messageType === "Alert");
  const url = `https://api.weather.gov/alerts/${encodeURIComponent(coffee.properties.id)}`;
  const realNow = "2026-12-20T23:40:00Z"; // the rehearsal's real clock, six days later
  const c = () => client({ [url]: JSON.stringify(coffee) }, realNow);
  const onReal = await nwsAlert({ id: coffee.properties.id }, { client: c() });
  assert(onReal.ok && onReal.stale === true && onReal.ageSeconds > 500_000, "on the real clock the replayed warning looks ended (the first rehearsal's bug)");
  const onSync = await nwsAlert({ id: coffee.properties.id }, { client: c(), nowMs: Date.parse("2026-12-14T21:40:00Z") });
  assert(onSync.ok && onSync.stale === false && onSync.ageSeconds === 480, "with the sync clock (replay 3:40 PM CST) it is 8 minutes old and in effect");
  const cmd = (state, mode = "replay", clock = "2026-12-14T21:40:00Z") => async (command) => {
    if (command === "alerts.clock") return { ok: true, status: 200, body: { mode, syncClock: clock, rate: 10 } };
    if (command === "alerts.fact") return state ? { ok: true, status: 200, body: { state, latestId: coffee.properties.id, superseded: false, factSheet: { id: coffee.properties.id, sent: coffee.properties.sent, event: "Tornado Warning" } } } : { ok: false, status: 404, body: { error: "no" } };
    if (command === "alerts.recap") return { ok: true, status: 200, body: { mode, active: [{ id: "a", event: "Tornado Warning", counties: ["Coffee County, Alabama"] }, { id: "b", event: "Tornado Watch", counties: ["Brevard County, Florida"] }] } };
    return { ok: false, status: 400, body: {} };
  };
  const t1 = await nwsAlertOnSyncClock({ id: coffee.properties.id }, { command: cmd("active"), client: c() });
  assert(t1.ok && t1.mode === "replay" && t1.stale === false && t1.ageSeconds === 480 && t1.syncState === "active" && /REPLAY/.test(t1.replay), "nws_alert tool in a replay: sync clock, replay marking, syncState active");
  const t2 = await nwsAlertOnSyncClock({ id: coffee.properties.id }, { command: cmd("cancelled", "replay", "2026-12-14T21:58:00Z"), client: c() });
  assert(t2.stale === true && t2.syncState === "cancelled", "after the NWS cancel in the replay: stale, syncState cancelled");
  const gone = client({ [url]: [404, fx("alert_404.json")] }, realNow);
  const t3 = await nwsAlertOnSyncClock({ id: coffee.properties.id }, { command: cmd("active"), client: gone });
  assert(t3.ok && t3.factSheet && t3.stale === false && /did not return/.test(t3.note), "api.weather.gov no longer has the alert: the sync's fact sheet, on the replay clock");
  const t4 = await nwsAlertOnSyncClock({ id: coffee.properties.id }, { command: cmd("active", "live", realNow), client: c() });
  assert(t4.ok && !t4.mode && t4.stale === true, "live: unchanged (real clock)");
  const t5 = await nwsAlertOnSyncClock({ id: coffee.properties.id }, { command: async () => ({ ok: false, status: 403, body: {} }), client: c() });
  assert(t5.ok && /not available/.test(t5.clockNote), "no hub clock: says the real clock was used");
  const aa = await nwsActiveAlertsOnSyncClock({ event: ["Tornado Watch"] }, { command: cmd("active") });
  assert(aa.ok && aa.mode === "replay" && aa.count === 1 && aa.alerts[0].event === "Tornado Watch", "nws_active_alerts in a replay: the replay's alerts from the sync, never today's");

  assertEq(day1IssuanceAt(Date.parse("Mon 2026-12-14 6:30 AM CST (UTC-06:00)")).stamp, "20261214_1200", "at 6:30 AM CST: the 06Z issuance, archived as _1200 (SPC has no _0600 file)");
  assertEq(day1IssuanceAt(Date.parse("2026-12-14T21:40:00Z")).stamp, "20261214_2000", "SPC Day 1 outlook current at replay 3:40 PM CST: the 2000Z issuance");
  assertEq(day1IssuanceAt(Date.parse("2026-12-15T00:30:00Z")).stamp, "20261214_2000", "at 6:30 PM CST: still the 2000Z issuance");
  assertEq(day1IssuanceAt(Date.parse("2026-12-15T01:30:00Z")).stamp, "20261215_0100", "at 7:30 PM CST: the 0100Z issuance");
  const page = "<pre>\n   SPC AC 141950\n\n   Day 1 Convective Outlook\n   NWS Storm Prediction Center Norman OK\n   0150 PM CST Mon Dec 14 2026\n\n   Valid 142000Z - 151200Z\n\n   ...THERE IS A SLIGHT RISK OF SEVERE THUNDERSTORMS ACROSS PARTS OF\n   THE CENTRAL FLORIDA PENINSULA...\n\n   ...SUMMARY...\n   Strong to severe thunderstorm development may impact portions of the\n   central Florida Peninsula today through tonight.\n\n   ...20z Update...\n</pre>";
  const po = parseOutlookText(page);
  assert(po.headlines[0] === "THERE IS A SLIGHT RISK OF SEVERE THUNDERSTORMS ACROSS PARTS OF THE CENTRAL FLORIDA PENINSULA." && /central Florida Peninsula today/.test(po.summary) && po.valid === "142000Z - 151200Z", "outlook text: headline and summary exactly as SPC wrote them");
  const asked = [];
  const ctxSaved = [];
  const spcClient = { getText: async (u) => (asked.push(u), { body: page, fetchedAt: "x" }), getJson: async (u) => (asked.push(u), { data: { features: [] } }) };
  const so = await spcOutlookSummary({}, { command: async (command, args) => (command === "guard.context" ? (ctxSaved.push(args), { ok: true, body: {} }) : cmd("active")(command)), client: spcClient });
  assert(so.ok && so.mode === "replay" && asked.includes("https://www.spc.noaa.gov/products/outlook/archive/2026/day1otlk_20261214_2000.html"), "spc_outlook_summary in a replay reads SPC's archive for the replay time, never today's outlook");
  assert(ctxSaved.length === 1 && /CENTRAL FLORIDA/.test(ctxSaved[0].text), "and tells the speak guard what it gave the presenter (guard.context)");
}

// ---------------------------------------------------------------------------
console.log("\n12. radar_walkthrough and nws_active_alerts use the alert sync's alerts in effect (v2 rehearsal: 'no active alerts' on air)");
{
  const synced = {
    known: true,
    totals: { warnings: 1, watches: 1, advisories: 0, statements: 0, all: 2 },
    counts: [{ label: "Flash Flood Warning", count: 1 }, { label: "Tornado Watch", count: 1 }],
    inEffect: [
      { id: "ffw", event: "Flash Flood Warning", warning: true, areas: ["Okaloosa, FL"], until: "until 4:15 PM CT", inView: true },
      { id: "toa", event: "Tornado Watch", warning: false, areas: ["Brevard, FL"], until: "until 1:00 AM ET", inView: null },
    ],
  };
  synced.inView = synced.inEffect.filter((a) => a.inView === true);
  synced.zoneBased = synced.inEffect.filter((a) => a.inView === null);
  const calls = [];
  const command = async (c, args) => {
    calls.push([c, args]);
    if (c === "radar.status") return { ok: true, status: 200, body: { meta: { product: "reflectivity", bounds: [-90, 28, -78, 37], warningsShown: true, radarMode: "replay" } } };
    if (c === "alerts.synced") return { ok: true, status: 200, body: synced };
    if (c === "alerts.recap") return { ok: true, status: 200, body: { active: [] } }; // the registry's (empty) list must not be used
    return { ok: false, status: 400, body: {} };
  };
  const rw = await radarWalkthrough({ view: "southeast" }, { command, fetchImpl: async () => ({ ok: false }) });
  assert(rw.ok && rw.activeAlerts.length === 1 && rw.activeAlerts[0].id === "ffw" && rw.zoneBasedAlerts[0].id === "toa", "radar_walkthrough: the sync's alerts, the polygon one in view, the watch zone-based");
  assert(/2 alerts in effect/.test(rw.alertsSummary) && /Never say there are no alerts/.test(rw.alertsSummary) && /Never say there are no alerts/.test(rw.plainWords), "radar_walkthrough says how many are in effect and never to say there are none");
  assert(calls.some(([c, a]) => c === "alerts.synced" && JSON.stringify(a.bounds) === "[-90,28,-78,37]") && !calls.some(([c]) => c === "alerts.recap"), "radar_walkthrough asks the sync for the view's bounds, not the registry recap");
  const none = await radarWalkthrough({ view: "southeast" }, { command: async (c) => (c === "alerts.synced" ? { ok: true, status: 200, body: { known: true, totals: { all: 0 }, counts: [], inEffect: [], inView: [], zoneBased: [] } } : command(c)), fetchImpl: async () => ({ ok: false }) });
  assert(/no alerts in effect/.test(none.alertsSummary) && none.activeAlerts.length === 0, "radar_walkthrough with nothing in effect says so");
  const unknown = await radarWalkthrough({ view: "southeast" }, { command: async (c) => (c === "alerts.synced" ? { ok: false, status: 500, body: {} } : command(c)), fetchImpl: async () => ({ ok: false }) });
  assert(/not known/.test(unknown.alertsSummary), "radar_walkthrough without the sync's data: unknown, never 'none'");
  const aaCmd = async (c) => {
    if (c === "alerts.clock") return { ok: true, status: 200, body: { mode: "replay", syncClock: "Mon 2026-12-14 5:05 PM CST (UTC-06:00)", rate: 10 } };
    if (c === "alerts.recap") return { ok: true, status: 200, body: { mode: "replay", active: [], inEffect: [{ id: "ffw", event: "Flash Flood Warning", areas: ["Okaloosa, FL"], until: "until 4:15 PM CT" }, { id: "toa", event: "Tornado Watch", areas: ["Brevard, FL"] }] } };
    return { ok: false, status: 400, body: {} };
  };
  const aa = await nwsActiveAlertsOnSyncClock({}, { command: aaCmd });
  assert(aa.ok && aa.count === 2 && aa.alerts.some((a) => a.id === "toa" && a.counties[0] === "Brevard, FL"), "nws_active_alerts in a replay includes alerts in effect before the show started (from the sync)");
  const aaFl = await nwsActiveAlertsOnSyncClock({ event: ["Tornado Watch"], area: "FL" }, { command: aaCmd });
  assert(aaFl.count === 1 && aaFl.alerts[0].id === "toa", "and its event and area filters still apply");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
