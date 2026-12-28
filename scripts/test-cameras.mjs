#!/usr/bin/env node
// test:cameras — camera-scout's licence gate and camera tools, against
// fixtures under test/fixtures/cameras/ (terms pages: allowed, not allowed,
// ambiguous and mixed; camera lists in the USGS NIMS, GeoJSON and ArcGIS
// shapes; an NWS alert polygon; two JPEG frames). No network, no LLM.
//
// Usage: npm run test:cameras            (fixtures only)
//        npm run test:cameras -- --live  (also one live list call per usable cached source)

import { readFileSync, readdirSync, existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

import {
  distanceMi,
  bearingDeg,
  compass,
  polygonCentroid,
  htmlToText,
  termsLinks,
  quoteFound,
  restrictiveHits,
  fetchTermsPage,
  parseCameraTime,
  listCameras,
  clearListCache,
  feedProblems,
  recordSource,
  reviewSource,
  loadCache,
  saveCache,
  emptyCache,
  usability,
  usableSources,
  camerasNear,
  cameraSnapshot,
  cameraRecommend,
  cameraSearch,
  assertPublicUrl,
  NIMS_URL,
  clearRecheckMemo,
  recheckTerms,
  autoState,
  setAuto,
  onAirCheck,
  probeFrame,
  cameraView,
  cameraFrame,
  cameraViewModel,
  tavilyBody,
  TAVILY_URL,
} from "../lib/cameras/index.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FX = join(ROOT, "test/fixtures/cameras");
const fx = (f) => readFileSync(join(FX, f));
const fxText = (f) => fx(f).toString("utf8");
const LIVE = process.argv.includes("--live");

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  \u2713 ${name}`);
  } else {
    failed++;
    failures.push(name);
    console.log(`  \u2717 ${name}${detail !== undefined ? ` -- ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 600)}` : ""}`);
  }
}
async function throwsAsync(fn, re) {
  try {
    await fn();
    return false;
  } catch (e) {
    return re ? re.test(String(e?.message ?? e)) : true;
  }
}

// Fixed clock: 2026-12-19 22:00 UTC.
const NOW = Date.UTC(2026, 11, 19, 22, 0, 0);
const now = () => NOW;
const DAY = 86_400_000;

// URLs the fixtures stand for.
const U = {
  usgsTerms: "https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits",
  ncTerms: "https://www.ncdot.gov/about-us/how-we-operate/policy-process/Pages/terms-use.aspx",
  mnTerms: "https://www.dot.state.mn.us/information/disclaimer.html",
  flTerms: "https://www.fl511.com/privacy",
  nims: NIMS_URL,
  geojson: "https://data.example-dot.gov/cameras.geojson",
  arcgis: "https://gis.example-city.gov/arcgis/rest/services/Cameras/FeatureServer/0",
  alert: "https://api.weather.gov/alerts/urn%3Aoid%3A2.49.0.1.840.0.test.1",
  alertNoPoly: "https://api.weather.gov/alerts/urn%3Aoid%3A2.49.0.1.840.0.test.2",
  runner: "http://127.0.0.1:3999",
};

/** A fake fetch that serves fixtures by URL (prefix match for queries) and records every request. */
function fakeFetch(extra = {}) {
  const calls = [];
  const routes = {
    [U.usgsTerms]: { body: fx("terms-allowed.html"), type: "text/html" },
    [U.ncTerms]: { body: fx("terms-not-allowed.html"), type: "text/html" },
    [U.mnTerms]: { body: fx("terms-ambiguous.html"), type: "text/html" },
    [U.flTerms]: { body: fx("terms-mixed.html"), type: "text/html" },
    [U.nims]: { body: fx("nims-cameras.json"), type: "application/json" },
    [U.geojson]: { body: fx("geojson-restricted.json"), type: "application/geo+json" },
    [U.arcgis]: { body: fx("arcgis-ambiguous.json"), type: "application/json" },
    [U.alert]: { body: fx("alert-polygon.json"), type: "application/geo+json" },
    [U.alertNoPoly]: { body: fx("alert-no-polygon.json"), type: "application/geo+json" },
    ...extra,
  };
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? "GET", headers: init.headers, body: init.body });
    let r = routes[url];
    if (!r) {
      const key = Object.keys(routes).find((k) => String(url).startsWith(k + "/query") || String(url).startsWith(k + "?"));
      r = key ? routes[key] : null;
    }
    if (typeof r === "function") r = await r(url, init);
    if (!r) return new Response("not found", { status: 404 });
    if (r instanceof Error) throw r;
    return new Response(r.body, { status: r.status ?? 200, headers: { "content-type": r.type ?? "application/octet-stream", ...(r.headers ?? {}) } });
  };
  fn.calls = calls;
  return fn;
}

const tmp = mkdtempSync(join(tmpdir(), "camera-scout-"));
const cachePath = join(tmp, "camera-sources.json");
const env = { CAMERA_SOURCES_PATH: cachePath, NWS_USER_AGENT: "Derecho test (test@example.com)" };
const NIMS_FEED = { type: "usgs-nims" };
const QUOTE_USGS = "USGS-authored or produced data and information are considered to be in the U.S. Public Domain.";

try {
  // -------------------------------------------------------------------------
  console.log("\n1. Distance and bearing");
  {
    const oneDegMi = (Math.PI / 180) * 3958.7613;
    check("1 degree of latitude is 69.09 mi", Math.abs(distanceMi(0, 0, 1, 0) - oneDegMi) < 1e-6, distanceMi(0, 0, 1, 0));
    check("north is 0°, east is 90° at the equator", Math.round(bearingDeg(0, 0, 1, 0)) === 0 && Math.round(bearingDeg(0, 0, 0, 1)) === 90);
    check("south is 180°, west is 270°", Math.round(bearingDeg(0, 0, -1, 0)) === 180 && Math.round(bearingDeg(0, 0, 0, -1)) === 270);
    check("compass points", compass(0) === "N" && compass(359) === "N" && compass(45) === "NE" && compass(202.5) === "SSW" && compass(270) === "W");
    // A quarter of a great circle (equator to pole) is pi/2 * R.
    check("equator to pole is a quarter circle (6,218 mi)", Math.abs(distanceMi(0, -97, 90, -97) - (Math.PI / 2) * 3958.7613) < 1e-6);
    check("distance is symmetric", Math.abs(distanceMi(35, -97, 36.2, -95.9) - distanceMi(36.2, -95.9, 35, -97)) < 1e-9);
    const c = polygonCentroid({ type: "Polygon", coordinates: [[[-97.2, 34.9], [-96.8, 34.9], [-96.8, 35.1], [-97.2, 35.1], [-97.2, 34.9]]] });
    check("polygon centroid", Math.abs(c.lat - 35.0) < 1e-9 && Math.abs(c.lon + 97.0) < 1e-9, c);
  }

  // -------------------------------------------------------------------------
  console.log("\n2. Terms pages");
  {
    const text = htmlToText(fxText("terms-allowed.html"));
    check("HTML to text keeps the licence sentence", text.includes("USGS-authored or produced data and information are considered to be in the U.S. Public Domain."));
    check("scripts are dropped", !text.includes("tracking"));
    check("quote check ignores case, whitespace and curly quotes", quoteFound("usgs-authored or produced data   and information are considered", text) && quoteFound("N.C. Department of Transportation\u2019s Office", htmlToText(fxText("terms-not-allowed.html"))));
    check("a quote that is not on the page is not found", !quoteFound("USGS images may be used for any purpose including commercial broadcast", text));
    check("allowed page has no restrictive language", restrictiveHits(text).length === 0, restrictiveHits(text));
    check("non-commercial page is flagged", restrictiveHits(htmlToText(fxText("terms-not-allowed.html"))).some((h) => /non-commercial/i.test(h)));
    check("individual-use page is flagged", restrictiveHits(htmlToText(fxText("terms-mixed.html"))).length >= 1);
    check("ambiguous page has no restrictive language (it is silent)", restrictiveHits(htmlToText(fxText("terms-ambiguous.html"))).length === 0);
    const links = termsLinks(fxText("terms-ambiguous.html"), U.mnTerms);
    check("terms links are found and made absolute", links.some((l) => l.url === "https://www.dot.state.mn.us/information/linking-policy.html"), links);
    const f = fakeFetch();
    const page = await fetchTermsPage(U.usgsTerms, { fetch: f, now });
    check("fetchTermsPage returns title, text and checked time", page.ok && page.title.startsWith("Copyrights and Credits") && page.fetchedAt === new Date(NOW).toISOString());
    check("private addresses are refused", (await throwsAsync(() => fetchTermsPage("http://127.0.0.1:3003/status", { fetch: f }), /private or local/)) && (await throwsAsync(() => fetchTermsPage("http://localhost/x", { fetch: f }))) && (() => { try { assertPublicUrl("http://192.168.1.5/"); return false; } catch { return true; } })());
  }

  // -------------------------------------------------------------------------
  console.log("\n3. Camera list adapters");
  {
    clearListCache();
    const f = fakeFetch();
    const nims = await listCameras(NIMS_FEED, { fetch: f, now, noCache: true });
    check("NIMS: hidden cameras dropped", nims.cameras.length === 5 && !nims.cameras.some((c) => c.id === "OK_Test_Hidden"));
    const north = nims.cameras.find((c) => c.id === "OK_Test_North");
    check("NIMS: newest 720px frame URL", north.imageUrl === "https://usgs-nims-images.s3.amazonaws.com/720/OK_Test_North/OK_Test_North_newest.jpg", north.imageUrl);
    check("NIMS: image time parsed", north.imageTime === "2026-12-19T21:50:00.000Z", north.imageTime);
    const geo = await listCameras({ type: "geojson", url: U.geojson, fields: { id: "id", name: "name", image: "views.0.url", time: "views.0.imageTimestamp", status: "status" } }, { fetch: f, now, noCache: true });
    check("GeoJSON: point and nested view paths", geo.cameras.length === 1 && geo.cameras[0].lat === 35.02 && geo.cameras[0].imageUrl === "https://images.example-dot.gov/cam1.jpg");
    const arc = await listCameras({ type: "arcgis", url: U.arcgis, fields: { id: "OBJECTID", name: "Name", image: "ImageURL", time: "Updated", status: "Status" } }, { fetch: f, now, noCache: true, near: { lat: 35, lon: -97, radiusMi: 10 } });
    const arcCall = f.calls.find((c) => c.url.startsWith(U.arcgis));
    check("ArcGIS: queried by distance in miles", /distance=10/.test(arcCall.url) && /esriSRUnit_StatuteMile/.test(arcCall.url) && arc.cameras.length === 2);
    check("times: epoch seconds, ms, ISO and offset strings", parseCameraTime(1797717600) === parseCameraTime(1797717600000) && parseCameraTime("2026-12-19 3:50 PM CST (UTC-06:00)") === "2026-12-19T21:50:00.000Z" && parseCameraTime("garbage") === null);
    check("feed problems are reported", feedProblems({ type: "json", url: "https://x.example.com/a" }).length >= 2 && feedProblems(NIMS_FEED).length === 0);
  }

  // -------------------------------------------------------------------------
  console.log("\n4. Recording verdicts (camera_record_source)");
  {
    saveCache(emptyCache(), cachePath);
    clearListCache();
    const f = fakeFetch();
    const o = { fetch: f, now, env, path: cachePath };

    const ok = await recordSource({ id: "usgs-nims", name: "USGS HIVIS river cameras", operator: "U.S. Geological Survey", termsUrl: U.usgsTerms, verdict: "allowed_with_attribution", quote: QUOTE_USGS, attribution: "Image: U.S. Geological Survey", feed: NIMS_FEED }, o);
    check("allowed_with_attribution with a real quote is saved and usable", ok.ok && ok.saved.verdict === "allowed_with_attribution" && ok.usable.usable, ok.usable);
    check("check date and 30-day expiry are stamped", ok.saved.checkedAt === new Date(NOW).toISOString() && ok.saved.expiresAt === new Date(NOW + 30 * DAY).toISOString());
    check("feed probe counted the cameras", ok.saved.cameraCount === 5 && ok.saved.imageHosts.includes("usgs-nims-images.s3.amazonaws.com"));

    const before = readFileSync(cachePath, "utf8");
    check("a quote that is not on the terms page is refused", await throwsAsync(() => recordSource({ name: "Made-up", termsUrl: U.usgsTerms, verdict: "allowed", quote: "All USGS camera images may be rebroadcast commercially without restriction.", attribution: "USGS", feed: NIMS_FEED }, o), /word for word/));
    check("... and nothing was saved", readFileSync(cachePath, "utf8") === before);
    check("allowed without a quote is refused", await throwsAsync(() => recordSource({ name: "No quote", termsUrl: U.usgsTerms, verdict: "allowed", attribution: "USGS", feed: NIMS_FEED }, o), /quoted word for word/));
    check("allowed without attribution is refused", await throwsAsync(() => recordSource({ name: "No credit", termsUrl: U.usgsTerms, verdict: "allowed", quote: QUOTE_USGS, feed: NIMS_FEED }, o), /attribution/));
    check("allowed without a feed is refused", await throwsAsync(() => recordSource({ name: "No feed", termsUrl: U.usgsTerms, verdict: "allowed", quote: QUOTE_USGS, attribution: "USGS" }, o), /feed/));
    const emptyFeed = fakeFetch({ "https://empty.example.com/cams.json": { body: "[]", type: "application/json" } });
    check("allowed with a feed that lists no cameras is refused", await throwsAsync(() => recordSource({ name: "Empty", termsUrl: U.usgsTerms, verdict: "allowed", quote: QUOTE_USGS, attribution: "USGS", feed: { type: "json", url: "https://empty.example.com/cams.json", fields: { name: "n", lat: "a", lon: "b", image: "i" } } }, { ...o, fetch: emptyFeed }), /no cameras/));

    const no = await recordSource({ id: "nc-dot", name: "Restricted DOT cameras", termsUrl: U.ncTerms, verdict: "not_allowed", quote: "grants permission to copy and distribute images, documents and other information for non-commercial use", feed: { type: "geojson", url: U.geojson, fields: { id: "id", name: "name", image: "views.0.url" } } }, o);
    check("not_allowed is saved and never usable", no.ok && no.saved.verdict === "not_allowed" && !no.usable.usable);
    const un = await recordSource({ id: "city-cams", name: "Ambiguous city cameras", termsUrl: U.mnTerms, verdict: "unclear", reasoning: "The page only disclaims warranties; it says nothing about reusing images.", feed: { type: "arcgis", url: U.arcgis, fields: { id: "OBJECTID", name: "Name", image: "ImageURL" } } }, o);
    check("unclear (a pending candidate) is saved and never usable", un.ok && un.saved.verdict === "unclear" && !un.usable.usable);
    const mixed = await recordSource({ id: "fl-mixed", name: "Mixed terms", termsUrl: U.flTerms, verdict: "allowed", quote: "The Information provided through the Service and all rights to it are owned by the FDOT.", attribution: "FDOT", feed: NIMS_FEED }, o);
    check("allowed on a page with restrictive language is saved as unclear", mixed.ok && mixed.downgraded && mixed.saved.verdict === "unclear" && mixed.saved.downgradedFrom === "allowed" && !mixed.usable.usable, mixed.saved);

    const cache = loadCache(cachePath);
    check("cache holds 4 sources, 1 usable", cache.sources.length === 4 && usableSources(cache, { now: NOW }).map((s) => s.id).join() === "usgs-nims");
  }

  // -------------------------------------------------------------------------
  console.log("\n4b. Human review (npm run cameras:review)");
  {
    const rp = join(tmp, "review.json");
    saveCache(loadCache(cachePath), rp);
    let mixedBody = fx("terms-mixed.html");
    const f = fakeFetch({ [U.flTerms]: () => ({ body: mixedBody, type: "text/html" }) });
    const o = { fetch: f, now, env, path: rp };
    check("review needs a name", await throwsAsync(() => reviewSource({ id: "fl-mixed", verdict: "allowed" }, o), /--by/));
    check("review refuses a quote that is not on the page", await throwsAsync(() => reviewSource({ id: "fl-mixed", verdict: "allowed", by: "Tester", quote: "Anyone may rebroadcast these images commercially." }, o), /word for word/));
    const rv = await reviewSource({ id: "fl-mixed", verdict: "allowed", by: "Tester", note: "fixture review" }, o);
    check("a human review makes the downgraded source usable", rv.ok && rv.saved.verdict === "allowed" && rv.usable.usable && rv.saved.reviewedBy === "Tester");
    const again = await recordSource({ id: "fl-mixed", name: "Mixed terms", termsUrl: U.flTerms, verdict: "allowed", quote: "The Information provided through the Service and all rights to it are owned by the FDOT.", attribution: "FDOT", feed: NIMS_FEED }, o);
    check("the review stands when the agent re-checks unchanged terms", again.saved.verdict === "allowed" && !again.downgraded && again.saved.reviewedBy === "Tester");
    mixedBody = Buffer.from(fxText("terms-mixed.html").replace("</body>", "<p>Updated terms: commercial use is prohibited.</p></body>"));
    const changed = await recordSource({ id: "fl-mixed", name: "Mixed terms", termsUrl: U.flTerms, verdict: "allowed", quote: "The Information provided through the Service and all rights to it are owned by the FDOT.", attribution: "FDOT", feed: NIMS_FEED }, o);
    check("changed terms void the review (back to unclear)", changed.downgraded && changed.saved.verdict === "unclear" && !changed.saved.reviewedBy);
  }

  // -------------------------------------------------------------------------
  console.log("\n5. The hard rule (usability)");
  {
    const base = loadCache(cachePath).sources.find((s) => s.id === "usgs-nims");
    check("fresh allowed source is usable", usability(base, { now: NOW }).usable);
    check("expires after 30 days", !usability(base, { now: NOW + 31 * DAY }).usable && usability(base, { now: NOW + 31 * DAY }).expired);
    check("still usable at 29 days", usability(base, { now: NOW + 29 * DAY }).usable);
    for (const [name, patch] of [
      ["no quote", { quote: null }],
      ["a short quote", { quote: "public domain" }],
      ["no terms URL", { termsUrl: null }],
      ["a local terms URL", { termsUrl: "http://localhost/terms" }],
      ["no attribution", { attribution: "" }],
      ["no feed", { feed: null }],
      ["verdict unclear", { verdict: "unclear" }],
      ["verdict not_allowed", { verdict: "not_allowed" }],
      ["an unknown verdict", { verdict: "probably_fine" }],
      ["no check date", { checkedAt: null }],
    ]) {
      check(`not usable with ${name}`, !usability({ ...base, ...patch }, { now: NOW }).usable);
    }
  }

  // -------------------------------------------------------------------------
  console.log("\n6. cameras_near");
  {
    clearListCache();
    const f = fakeFetch();
    const o = { fetch: f, now, env, cachePath };
    const r = await camerasNear({ lat: 35.0, lon: -97.0, radiusMi: 40 }, o);
    check("ok", r.ok, r);
    const listed = f.calls.map((c) => c.url);
    check("only the usable source's list is fetched", listed.some((u) => u.startsWith(U.nims)) && !listed.some((u) => u.startsWith(U.geojson) || u.startsWith(U.arcgis)), listed);
    check("not_allowed, unclear and downgraded sources are refused with reasons", ["nc-dot", "city-cams", "fl-mixed"].every((id) => r.refusedSources.some((s) => s.id === id && s.why.length)));
    check("every camera comes from a usable source", r.cameras.every((c) => c.sourceId === "usgs-nims" && c.verdict === "allowed_with_attribution"));
    check("attribution, terms URL and check date on every camera", r.cameras.length > 0 && r.cameras.every((c) => c.attribution === "Image: U.S. Geological Survey" && c.termsUrl === U.usgsTerms && c.termsCheckedAt));
    const n = r.cameras.find((c) => c.cameraId === "OK_Test_North");
    check("north camera: 34.5 mi, bearing N (0°)", n && n.distanceMi === 34.5 && n.bearingFromStormDeg === 0 && n.bearingFromStorm === "N", n);
    const e = r.cameras.find((c) => c.cameraId === "OK_Test_East");
    const eMi = distanceMi(35, -97, 35, -96.5);
    check("east camera: 28.3 mi, bearing E", e && Math.abs(e.distanceMi - eMi) < 0.06 && Math.abs(eMi - 28.3) < 0.05 && e.bearingFromStorm === "E" && e.bearingFromStormDeg === 90, e);
    check("far camera (138 mi) is outside 40 mi", !r.cameras.some((c) => c.cameraId === "OK_Test_Far"));
    check("hidden camera is not listed", !r.cameras.some((c) => c.cameraId === "OK_Test_Hidden"));
    const s = r.cameras.find((c) => c.cameraId === "OK_Test_Stale");
    check("old frame is flagged stale with its age", s && s.flags.includes("stale") && s.ageMinutes === 240 && s.live === false, s);
    check("live cameras sort first, then by distance", r.cameras[0].live && r.cameras.at(-1).cameraId === "OK_Test_Stale");
    check("fresh frame age is reported", r.cameras.find((c) => c.cameraId === "OK_Test_Inside").ageMinutes === 5);

    const a = await camerasNear({ alertId: "urn:oid:2.49.0.1.840.0.test.1", radiusMi: 5 }, o);
    check("alert id: polygon centre used", a.ok && a.storm.lat === 35 && a.storm.lon === -97 && a.storm.alert.event === "Tornado Warning", a.storm);
    check("alert id: camera inside the polygon is marked", a.cameras.find((c) => c.cameraId === "OK_Test_Inside")?.insideAlertPolygon === true);
    const np = await camerasNear({ alertId: "urn:oid:2.49.0.1.840.0.test.2" }, o).catch((err) => ({ ok: false, error: err.message }));
    check("alert without a polygon asks for lat/lon", !np.ok && /lat and lon/.test(np.error ?? ""), np);

    const emptyPath = join(tmp, "empty.json");
    saveCache(emptyCache(), emptyPath);
    const none = await camerasNear({ lat: 35, lon: -97 }, { ...o, cachePath: emptyPath });
    check("empty cache: no cameras and a pointer to the search flow", none.ok && none.count === 0 && /camera_search/.test(none.note));

    // A 30-day-old verdict is re-read when offered: unchanged terms renew it, changed terms block it.
    const expPath = join(tmp, "expired.json");
    saveCache(loadCache(cachePath), expPath);
    clearRecheckMemo();
    const renewed = await camerasNear({ lat: 35, lon: -97, radiusMi: 40 }, { ...o, cachePath: expPath, now: () => NOW + 31 * DAY });
    check("expired verdict with unchanged terms: re-checked and renewed, cameras offered", renewed.count > 0 && loadCache(expPath).sources.find((x) => x.id === "usgs-nims").checkedAt === new Date(NOW + 31 * DAY).toISOString());
    saveCache(loadCache(cachePath), expPath);
    clearRecheckMemo();
    const changedTerms = fakeFetch({ [U.usgsTerms]: { body: Buffer.from(fxText("terms-allowed.html").replace("</body>", "<p>New section.</p></body>")), type: "text/html" } });
    const expired = await camerasNear({ lat: 35, lon: -97, radiusMi: 40 }, { ...o, fetch: changedTerms, cachePath: expPath, now: () => NOW + 31 * DAY });
    check("expired verdict with changed terms: no cameras until re-checked", expired.count === 0 && expired.refusedSources.some((x) => x.id === "usgs-nims" && x.verdict === "unclear"));
    clearRecheckMemo();
  }

  // -------------------------------------------------------------------------
  console.log("\n7. camera_snapshot");
  {
    clearListCache();
    const imgUrl = "https://usgs-nims-images.s3.amazonaws.com/720/OK_Test_North/OK_Test_North_newest.jpg";
    let frame = "frame-a.jpg";
    const f = fakeFetch({ [imgUrl]: () => ({ body: fx(frame), type: "image/jpeg" }), "https://usgs-nims-images.s3.amazonaws.com/720/OK_Test_East/OK_Test_East_newest.jpg": { body: "<html>error</html>", type: "text/html" } });
    const o = { fetch: f, now, env, cachePath };
    const s1 = await cameraSnapshot({ sourceId: "usgs-nims", cameraId: "OK_Test_North" }, o);
    check("returns a JPEG for the vision model", s1.ok && s1.mediaType === "image/jpeg" && Buffer.from(s1.base64, "base64").equals(fx("frame-a.jpg")));
    check("frame time, age and attribution", s1.frameTime === "2026-12-19T21:50:00.000Z" && s1.ageMinutes === 10 && s1.attribution === "Image: U.S. Geological Survey");
    check("first fetch has nothing to compare", s1.sameAsPreviousFetch === null);
    const s2 = await cameraSnapshot({ sourceId: "usgs-nims", cameraId: "OK_Test_North" }, o);
    check("same bytes again: flagged as possibly frozen", s2.sameAsPreviousFetch === true);
    frame = "frame-b.jpg";
    const s3 = await cameraSnapshot({ sourceId: "usgs-nims", cameraId: "OK_Test_North" }, o);
    check("new bytes: not frozen", s3.sameAsPreviousFetch === false);
    check("a page that is not an image is refused", await throwsAsync(() => cameraSnapshot({ sourceId: "usgs-nims", cameraId: "OK_Test_East" }, o), /not an image/));
    check("a camera from a not_allowed source is refused", await throwsAsync(() => cameraSnapshot({ sourceId: "nc-dot", cameraId: "nc-1" }, o), /not usable/));
    check("a camera from an unclear source is refused", await throwsAsync(() => cameraSnapshot({ sourceId: "city-cams", cameraId: "2" }, o), /not usable/));
    check("an unknown camera is refused", await throwsAsync(() => cameraSnapshot({ sourceId: "usgs-nims", cameraId: "nope" }, o), /not in/));
    const snapTool = readFileSync(join(ROOT, "agents/camera-scout/agent/tools/camera_snapshot.ts"), "utf8");
    check("the image URL never comes from the caller (tool input is sourceId + cameraId)", /sourceId: z\.string\(\)/.test(snapTool) && !/imageUrl\s*:/.test(snapTool.split("inputSchema")[1].split("})")[0]));
  }

  // -------------------------------------------------------------------------
  console.log("\n8. camera_recommend");
  {
    clearListCache();
    let onAir = "gale";
    const posted = [];
    const f = fakeFetch({
      [`${U.runner}/status`]: () => ({ body: JSON.stringify({ onAir }), type: "application/json" }),
      [`${U.runner}/brief`]: (url, init) => {
        posted.push(JSON.parse(init.body));
        return { body: JSON.stringify({ ok: true, delivery: "queued", target: JSON.parse(init.body).presenter, position: 1 }), type: "application/json" };
      },
    });
    const o = { fetch: f, now, env: { ...env, AGENT_API_KEY: "test-key", SHOW_RUNNER_URL: U.runner }, cachePath };
    const r = await cameraRecommend(
      {
        stormNote: "Tornado Warning, Test County OK (fixture)",
        cameras: [
          { sourceId: "usgs-nims", cameraId: "OK_Test_Inside", why: "Inside the warning polygon, 4 mi NW of the centre.", shows: "heavy rain, low visibility", frameTime: "2026-12-19T21:55:00.000Z" },
          { sourceId: "nc-dot", cameraId: "nc-1", why: "closest" },
          { sourceId: "city-cams", cameraId: "2", why: "close" },
          { sourceId: "usgs-nims", cameraId: "OK_Test_North", why: "34.5 mi N of the storm." },
        ],
      },
      o,
    );
    check("sent to the show runner", r.ok && posted.length === 1, r);
    const b = posted[0];
    check("from camera-scout, queued, to the presenter on air (gale)", b.from === "camera-scout" && b.priority === "queued" && b.presenter === "gale" && !("warning" in b));
    check("bearer agent key", f.calls.find((c) => c.url.endsWith("/brief")).headers.authorization === "Bearer test-key");
    check("not_allowed and unclear cameras refused, not sent", r.refused.length === 2 && !/Restricted|Ambiguous/.test(b.text));
    check("ranked list carries the cached attribution for every camera", r.items.length === 2 && r.items.every((it) => it.attribution === "Image: U.S. Geological Survey") && (b.text.match(/Credit on screen: "Image: U.S. Geological Survey"/g) ?? []).length === 2);
    check("auto-approval on: says the presenter may put one on air with sourceId and cameraId only", /You may put one on air yourself: overlay_stage the camera overlay with only its sourceId and cameraId/.test(b.text) && /sourceId usgs-nims, cameraId OK_Test_Inside/.test(b.text));
    check("frame time and what it shows are passed on", /Frame time: 2026-12-19T21:55:00.000Z/.test(b.text) && /Shows: heavy rain, low visibility/.test(b.text));
    check("the camera ids go along for the camera cut queue (with the vision note's frame time)", Array.isArray(b.cameras) && b.cameras.length >= 1 && b.cameras.every((c) => c.sourceId && c.cameraId) && b.cameras.some((c) => c.shows === "heavy rain, low visibility" && /2026-12-19T21:55/.test(c.frameTime)), b.cameras);
    posted.length = 0;
    await cameraRecommend({ cameras: [{ sourceId: "usgs-nims", cameraId: "OK_Test_Stale", why: "closest to the south" }] }, o);
    check("a stale camera is marked STALE with its age", /STALE: newest frame 240 min old/.test(posted[0]?.text ?? ""), posted[0]?.text);
    onAir = "cheif";
    posted.length = 0;
    await cameraRecommend({ cameras: [{ sourceId: "usgs-nims", cameraId: "OK_Test_North", why: "north" }] }, o);
    check("follows the on-air presenter (cheif)", posted[0]?.presenter === "cheif");
    posted.length = 0;
    const none = await cameraRecommend({ cameras: [{ sourceId: "nc-dot", cameraId: "nc-1", why: "x" }] }, o);
    check("only refused cameras: nothing is posted", !none.ok && posted.length === 0 && none.refused.length === 1);
    posted.length = 0;
    await cameraRecommend({ cameras: [{ sourceId: "usgs-nims", cameraId: "OK_Test_North", why: "north" }] }, { ...o, env: { ...o.env, CAMERAS_AUTO: "off" } });
    check("auto-approval off: says nothing is on air until the operator puts it there", /auto-approval is OFF: nothing is on air until the operator puts it there/.test(posted[0]?.text ?? ""));
    const nokey = await cameraRecommend({ cameras: [{ sourceId: "usgs-nims", cameraId: "OK_Test_North", why: "x" }] }, { ...o, env: { ...env } });
    check("without AGENT_API_KEY it says so", !nokey.ok && nokey.status === 503);
  }

  // -------------------------------------------------------------------------
  console.log("\n9. camera_search (Tavily)");
  {
    const r0 = await cameraSearch({ query: "Oklahoma traffic cameras" }, { env, cachePath });
    check("without TAVILY_API_KEY it says so", !r0.ok && /TAVILY_API_KEY/.test(r0.error));
    const f = fakeFetch({
      [TAVILY_URL]: () => ({
        body: JSON.stringify({ query: "q", results: [{ title: "USGS HIVIS", url: "https://www.usgs.gov/tools/hivis", content: "River <b>cameras</b>", score: 0.9 }, { title: "Some DOT cams", url: "https://cams.unknown.example.org/map", content: "map" }] }),
        type: "application/json",
      }),
    });
    const r = await cameraSearch({ queries: ["USGS river camera Oklahoma"], count: 50 }, { fetch: f, env: { ...env, TAVILY_API_KEY: "tvly-k" }, cachePath });
    check("results are leads; cached sources are marked with their verdict", r.ok && r.results[0].cachedSource?.id === "usgs-nims" && r.results[1].cachedSource === null && r.results[0].snippet === "River cameras" && r.results[0].title === "USGS HIVIS");
    const c = f.calls[0];
    const body = JSON.parse(c.body);
    check("Tavily request: POST https://api.tavily.com/search with a Bearer key", c.url === "https://api.tavily.com/search" && c.method === "POST" && c.headers.Authorization === "Bearer tvly-k" && !/tvly-k/.test(c.url) && !/tvly-k/.test(c.body));
    check("Tavily body: query, max_results capped at 20, topic general, country united states", body.query === "USGS river camera Oklahoma" && body.max_results === 20 && body.topic === "general" && body.country === "united states" && Object.keys(body).sort().join() === "country,max_results,query,topic", body);
    check("tavilyBody defaults to 10 results", tavilyBody("x").max_results === 10);
    const bad = fakeFetch({ [TAVILY_URL]: { body: "{}", status: 401, type: "application/json" } });
    const rb = await cameraSearch({ query: "x cams" }, { fetch: bad, env: { ...env, TAVILY_API_KEY: "k" }, cachePath });
    check("an HTTP error is reported per query, not thrown", rb.ok && /HTTP 401 from Tavily/.test(rb.results[0].error));
    const scoutTool = readFileSync(join(ROOT, "agents/camera-scout/agent/tools/camera_search.ts"), "utf8");
    check("camera_search tool and .env.example name Tavily, not Brave", /Tavily/.test(scoutTool) && !/Brave/i.test(scoutTool) && /TAVILY_API_KEY=/.test(readFileSync(join(ROOT, ".env.example"), "utf8")) && !/BRAVE_SEARCH_API_KEY/.test(readFileSync(join(ROOT, ".env.example"), "utf8")));
  }

  // -------------------------------------------------------------------------
  console.log("\n10. Agent folder");
  {
    const dir = join(ROOT, "agents/camera-scout/agent");
    const tools = readdirSync(join(dir, "tools"));
    const want = ["camera_search.ts", "camera_check_terms.ts", "camera_probe_feed.ts", "camera_record_source.ts", "camera_sources.ts", "cameras_near.ts", "camera_snapshot.ts", "camera_recommend.ts", "nws_active_alerts.ts", "nws_alert.ts"];
    check("all camera-scout tools present", want.every((t) => tools.includes(t)), tools);
    check("no overlay or on-air tools", !tools.some((t) => /^overlay_|^speak|^brief_presenter/.test(t)));
    check("instructions.md and the camera-licences skill exist", existsSync(join(dir, "instructions.md")) && existsSync(join(dir, "skills/camera-licences/SKILL.md")));
    check("vision model configured", /nemotron-3\.5-super-vl-120b-a12b/.test(readFileSync(join(dir, "agent.ts"), "utf8")));
    const shipped = JSON.parse(readFileSync(join(ROOT, "agents/camera-scout/data/camera-sources.json"), "utf8"));
    check("shipped cache is a valid cache file", Array.isArray(shipped.sources) && shipped.version === 1);
    check("every usable source in the shipped cache has a quote, terms URL and attribution", shipped.sources.every((s) => !["allowed", "allowed_with_attribution"].includes(s.verdict) || (s.quote && s.termsUrl && s.attribution)));
    let changed = "";
    try {
      changed = execFileSync("git", ["diff", "--name-only", "8a225fa", "--", ...["cheif-presenter", "gale-presenter", "cheif-meteorologist", "gale-meteorologist"].flatMap((a) => [`agents/${a}/agent/instructions.md`, `agents/${a}/agent/skills`])], { cwd: ROOT }).toString().trim();
    } catch {
      changed = "(git unavailable)";
    }
    // The presenters' instructions and skills changed on purpose after 8a225fa (speak tool,
    // fact sheets, speak guard, handoffs; 2026-12-20 rehearsals, approved by Hussain).
    const presenterPath = (f) => /^agents\/(cheif|gale)-presenter\/agent\/(instructions\.md|skills\/)/.test(f);
    // 2026-12-22 (approved by Hussain): the meteorologists' lower-third section and one briefing-writing line.
    // 2026-12-27 (approved by Hussain): the graphic tool's instruction line, briefing-writing section and its examples file.
    // 2026-12-27 (approved by Hussain): the broadcast skill (every line's visual, scene rules) for all four crew agents.
    const lowerThirdPath = (f) => /^agents\/(cheif|gale)-meteorologist\/agent\/(instructions\.md|skills\/briefing-writing\/SKILL\.md|skills\/briefing-writing\/references\/on-air-graphics\.md|skills\/broadcast\/SKILL\.md)$/.test(f);
    changed = changed.split("\n").filter((f) => f && !presenterPath(f) && !lowerThirdPath(f)).join("\n");
    check("the meteorologists' skills and instructions are unchanged", changed === "", changed);
    const scoutTools = readdirSync(join(ROOT, "agents/camera-scout/agent/tools"));
    const nwsSrc = readFileSync(join(ROOT, "agents/camera-scout/agent/tools/nws_alert.ts"), "utf8");
    check("camera-scout's nws_alert reads on the alert sync's clock (replay-safe)", scoutTools.includes("nws_alert.ts") && /nwsAlertOnSyncClock/.test(nwsSrc));
  }

  // -------------------------------------------------------------------------
  console.log("\n12. Auto-approval (on air without a human)");
  {
    const ap = join(tmp, "auto", "camera-sources.json");
    const aenv = { ...env, CAMERA_SOURCES_PATH: ap };
    saveCache(emptyCache(), ap);
    clearListCache();
    clearRecheckMemo();
    let usgsBody = fx("terms-allowed.html");
    const north = "https://usgs-nims-images.s3.amazonaws.com/720/OK_Test_North/OK_Test_North_newest.jpg";
    const stale = "https://usgs-nims-images.s3.amazonaws.com/720/OK_Test_Stale/OK_Test_Stale_newest.jpg";
    let clock = NOW;
    const anow = () => clock;
    const f = fakeFetch({
      [U.usgsTerms]: () => ({ body: usgsBody, type: "text/html" }),
      [north]: { body: fx("frame-a.jpg"), type: "image/jpeg" },
      [stale]: { body: fx("frame-b.jpg"), type: "image/jpeg" },
    });
    const o = { fetch: f, now: anow, env: aenv, cachePath: ap, path: ap };
    const auditLines = () => (existsSync(join(tmp, "auto", "camera-audit.jsonl")) ? readFileSync(join(tmp, "auto", "camera-audit.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);

    await recordSource({ id: "usgs-nims", name: "USGS HIVIS river cameras", termsUrl: U.usgsTerms, verdict: "allowed_with_attribution", quote: QUOTE_USGS, attribution: "Image: U.S. Geological Survey", feed: NIMS_FEED }, o);
    await recordSource({ id: "nc-dot", name: "Restricted DOT cameras", termsUrl: U.ncTerms, verdict: "not_allowed", quote: "grants permission to copy and distribute images, documents and other information for non-commercial use", feed: { type: "geojson", url: U.geojson, fields: { id: "id", name: "name", image: "views.0.url" } } }, o);
    await recordSource({ id: "city-cams", name: "Ambiguous city cameras", termsUrl: U.mnTerms, verdict: "unclear", reasoning: "silent", feed: { type: "arcgis", url: U.arcgis, fields: { id: "OBJECTID", name: "Name", image: "ImageURL" } } }, o);
    const a0 = auditLines();
    check("audit: the allowed verdict is logged as auto-approved with its quote and terms URL", a0.some((l) => l.event === "auto-approved" && l.sourceId === "usgs-nims" && l.quote === QUOTE_USGS && l.termsUrl === U.usgsTerms && l.quoteVerified === true));
    check("audit: not_allowed and unclear are logged as blocked", a0.some((l) => l.event === "blocked" && l.sourceId === "nc-dot") && a0.some((l) => l.event === "blocked" && l.sourceId === "city-cams"));
    check("the audit log and settings file are gitignored", /agents\/camera-scout\/data\/camera-audit\.jsonl/.test(readFileSync(join(ROOT, ".gitignore"), "utf8")) && /agents\/camera-scout\/data\/camera-settings\.json/.test(readFileSync(join(ROOT, ".gitignore"), "utf8")));

    const ok = await onAirCheck({ sourceId: "usgs-nims", cameraId: "OK_Test_North" }, o);
    check("auto-approve: an allowed source with a verified quote is usable on air, no human review", ok.ok && !ok.source.reviewedBy && ok.auto.enabled, ok.reasons);
    const blockedNo = await onAirCheck({ sourceId: "nc-dot", cameraId: "nc-1" }, o);
    const blockedUn = await onAirCheck({ sourceId: "city-cams", cameraId: "2" }, o);
    const blockedNone = await onAirCheck({ sourceId: "nope", cameraId: "1" }, o);
    check("block: not_allowed is never usable on air", !blockedNo.ok && blockedNo.reasons.some((r) => /not_allowed/.test(r)));
    check("block: unclear is never usable on air", !blockedUn.ok && blockedUn.reasons.some((r) => /unclear/.test(r)));
    check("block: no verdict (unknown source) is never usable", !blockedNone.ok);
    check("block: missing ids are refused", !(await onAirCheck({ sourceId: "usgs-nims" }, o)).ok);

    // Kill switch
    check("auto is on by default", autoState(o).enabled === true);
    const offEnv = await onAirCheck({ sourceId: "usgs-nims", cameraId: "OK_Test_North" }, { ...o, env: { ...aenv, CAMERAS_AUTO: "off" } });
    check("kill switch: CAMERAS_AUTO=off blocks an allowed camera", !offEnv.ok && /CAMERAS_AUTO=off/.test(offEnv.reasons[0]));
    setAuto(false, { ...o, by: "test" });
    const offFile = await onAirCheck({ sourceId: "usgs-nims", cameraId: "OK_Test_North" }, o);
    check("kill switch: the settings file (Settings toggle) blocks it", !offFile.ok && /Settings/.test(offFile.reasons[0]) && autoState(o).by === "settings");
    const frameOff = await cameraFrame({ sourceId: "usgs-nims", cameraId: "OK_Test_North" }, o);
    check("kill switch: /api/cameras/frame serves nothing while off", !frameOff.ok && !frameOff.bytes);
    setAuto(true, { ...o, by: "test" });
    check("the settings file switch turns it back on", autoState(o).enabled === true);
    check("CAMERAS_AUTO=off wins over the settings file", autoState({ ...o, env: { ...aenv, CAMERAS_AUTO: "off" } }).enabled === false);
    check("audit: settings changes are logged", auditLines().filter((l) => l.event === "settings").length === 2);
    writeFileSync(join(tmp, "auto", "camera-settings.json"), "{not json");
    check("an unreadable settings file counts as off", autoState(o).enabled === false);
    setAuto(true, { ...o, by: "test" });

    // Live probe and the view
    const v = await cameraView({ sourceId: "usgs-nims", cameraId: "OK_Test_North" }, o);
    check("view: a fresh frame is LIVE, with the credit and place from the cache", v.ok && v.show && v.live && v.label === "LIVE" && v.credit === "Image: U.S. Geological Survey" && v.place && v.frameUrl.startsWith("/api/cameras/frame?sourceId=usgs-nims&cameraId=OK_Test_North"), v);
    const vs = await cameraView({ sourceId: "usgs-nims", cameraId: "OK_Test_Stale" }, o);
    check("view: an old frame is not LIVE but 'Snapshot <time>'", vs.ok && !vs.live && /^Snapshot \d{1,2}:\d{2} (AM|PM) CST$/.test(vs.label), vs.label);
    const camE = { id: "x", name: "x", imageUrl: "https://usgs-nims-images.s3.amazonaws.com/none.jpg", imageTime: new Date(NOW - 60_000).toISOString() };
    const pe = await probeFrame({ feed: {} }, camE, o);
    check("no live label without a probe: a frame that did not come back is never LIVE", !pe.ok && !pe.live && /^Snapshot/.test(pe.label));
    const pu = await probeFrame({ feed: {} }, { ...camE, imageUrl: north, imageTime: null }, o);
    check("no live label when the frame time is unknown", pu.ok && !pu.live && pu.label === "Snapshot, time unknown");
    const fr = await cameraFrame({ sourceId: "usgs-nims", cameraId: "OK_Test_North" }, o);
    check("frame: served for a usable camera", fr.ok && Buffer.from(fr.bytes).equals(fx("frame-a.jpg")) && fr.mediaType === "image/jpeg");
    const frB = await cameraFrame({ sourceId: "nc-dot", cameraId: "nc-1" }, o);
    check("frame: nothing for a blocked source", !frB.ok && !frB.bytes);
    const vb = await cameraView({ sourceId: "city-cams", cameraId: "2" }, o);
    check("view: a blocked source shows nothing", !vb.ok && !vb.show && vb.frameUrl === null && vb.credit === null);

    // Attribution always rendered
    const goodCheck = { ok: true, reasons: [], source: { id: "s", name: "S", attribution: "Image: Test", verdict: "allowed", termsUrl: U.usgsTerms }, camera: { id: "c", name: "Place" } };
    const goodProbe = { ok: true, live: true, label: "LIVE", sha256: "a".repeat(64), frameTime: null, ageMinutes: 1 };
    check("view model: a shown camera always carries its credit", cameraViewModel(goodCheck, goodProbe, { sourceId: "s", cameraId: "c" }).credit === "Image: Test");
    const noCredit = cameraViewModel({ ...goodCheck, source: { ...goodCheck.source, attribution: "  " } }, goodProbe, { sourceId: "s", cameraId: "c" });
    check("view model: no credit, nothing shown", noCredit.show === false && noCredit.frameUrl === null && noCredit.reasons.includes("no attribution"));
    {
      const { build } = await import("esbuild");
      const { renderToStaticMarkup } = await import("react-dom/server");
      const { createElement: h } = await import("react");
      const bdir = join(tmp, "bundle");
      mkdirSync(bdir, { recursive: true });
      writeFileSync(join(bdir, "entry.tsx"), 'export { CameraView } from "@/user/overlays/camera/CameraOverlay";\nexport { overlays } from "@/user/overlays/registry";\n');
      await build({ entryPoints: [join(bdir, "entry.tsx")], bundle: true, format: "esm", platform: "node", outfile: join(bdir, "b.mjs"), jsx: "automatic", logLevel: "error", alias: { "@": ROOT }, loader: { ".css": "empty", ".json": "json" }, external: ["react", "react-dom", "react/jsx-runtime", "framer-motion", "socket.io-client"], nodePaths: [join(ROOT, "node_modules")] });
      writeFileSync(join(bdir, "package.json"), JSON.stringify({ type: "module" }));
      symlinkSync(join(ROOT, "node_modules"), join(bdir, "node_modules"), "dir");
      const B = await import(pathToFileURL(join(bdir, "b.mjs")).href);
      const vm = cameraViewModel(goodCheck, goodProbe, { sourceId: "s", cameraId: "c" });
      const html = renderToStaticMarkup(h(B.CameraView, { view: vm }));
      check("render: the credit line is on screen with the frame", /data-part="credit"[^>]*>Image: Test</.test(html) && /data-part="frame"/.test(html) && /data-part="label"/.test(html));
      check("render: no credit, no frame", renderToStaticMarkup(h(B.CameraView, { view: { ...vm, credit: "" } })) === "" && renderToStaticMarkup(h(B.CameraView, { view: { ...vm, show: false } })) === "");
      check("render: snapshot label, no LIVE", (() => { const x = renderToStaticMarkup(h(B.CameraView, { view: { ...vm, live: false, label: "Snapshot 3:50 PM CST" } })); return /Snapshot 3:50 PM CST/.test(x) && !/LIVE/.test(x); })());
      const cam = B.overlays.find((x) => x.id === "camera");
      check("registry: camera is editorial with only sourceId and cameraId props", cam && cam.kind === "editorial" && cam.props.map((p) => p.key).join() === "sourceId,cameraId");
    }

    // Terms re-check: hourly, changed terms or a missing quote downgrade
    clearRecheckMemo();
    const fetchesBefore = f.calls.filter((c) => c.url === U.usgsTerms).length;
    await onAirCheck({ sourceId: "usgs-nims", cameraId: "OK_Test_North" }, o);
    await onAirCheck({ sourceId: "usgs-nims", cameraId: "OK_Test_North" }, o);
    const fetchesAfter = f.calls.filter((c) => c.url === U.usgsTerms).length;
    check("re-check: the terms page is read at most once an hour per source", fetchesAfter - fetchesBefore <= 1, fetchesAfter - fetchesBefore);
    usgsBody = Buffer.from(fxText("terms-allowed.html").replace("</body>", "<p>A new paragraph about something else.</p></body>"));
    const within = await onAirCheck({ sourceId: "usgs-nims", cameraId: "OK_Test_North" }, o);
    check("re-check: within the hour the cached check stands", within.ok);
    clock = NOW + 61 * 60_000;
    const changed = await onAirCheck({ sourceId: "usgs-nims", cameraId: "OK_Test_North" }, o);
    const after = loadCache(ap).sources.find((x) => x.id === "usgs-nims");
    check("changed terms (SHA-256 differs): downgraded to unclear and blocked", !changed.ok && after.verdict === "unclear" && after.downgradedFrom === "allowed_with_attribution" && /SHA-256/.test(after.downgradeReason));
    check("audit: the downgrade is logged with old and new hashes", auditLines().some((l) => l.event === "downgraded" && l.sourceId === "usgs-nims" && l.oldSha256 && l.newSha256 && l.oldSha256 !== l.newSha256));
    // Quote gone
    usgsBody = fx("terms-allowed.html");
    clock = NOW;
    clearRecheckMemo();
    await recordSource({ id: "usgs-nims", name: "USGS HIVIS river cameras", termsUrl: U.usgsTerms, verdict: "allowed_with_attribution", quote: QUOTE_USGS, attribution: "Image: U.S. Geological Survey", feed: NIMS_FEED }, o);
    usgsBody = Buffer.from(fxText("terms-allowed.html").replace(/<p>USGS-authored or produced data[^]*?<\/p>/, "<p>Terms revised.</p>"));
    const gone = await recheckTerms("usgs-nims", { ...o, force: true });
    check("quote gone from the page: downgraded to unclear", gone.downgraded && gone.source.verdict === "unclear" && /no longer on the terms page/.test(gone.source.downgradeReason));
    // Stale (30 days) and unchanged: renewed
    usgsBody = fx("terms-allowed.html");
    clearRecheckMemo();
    await recordSource({ id: "usgs-nims", name: "USGS HIVIS river cameras", termsUrl: U.usgsTerms, verdict: "allowed_with_attribution", quote: QUOTE_USGS, attribution: "Image: U.S. Geological Survey", feed: NIMS_FEED }, o);
    clock = NOW + 31 * DAY;
    const stale31 = await onAirCheck({ sourceId: "usgs-nims", cameraId: "OK_Test_North" }, o);
    const renewedSrc = loadCache(ap).sources.find((x) => x.id === "usgs-nims");
    check("stale verdict (31 days), terms unchanged: re-checked, renewed and usable", stale31.ok && renewedSrc.checkedAt === new Date(NOW + 31 * DAY).toISOString() && renewedSrc.expiresAt === new Date(NOW + 61 * DAY).toISOString());
    check("audit: the renewal is logged", auditLines().some((l) => l.event === "renewed" && l.sourceId === "usgs-nims"));
    // Terms page unreachable: blocked this time
    clock = NOW + 33 * DAY;
    clearRecheckMemo();
    const down = fakeFetch({ [U.usgsTerms]: { body: "down", status: 503, type: "text/plain" }, [north]: { body: fx("frame-a.jpg"), type: "image/jpeg" } });
    const unreach = await onAirCheck({ sourceId: "usgs-nims", cameraId: "OK_Test_North" }, { ...o, fetch: down });
    check("terms page unreachable on re-check: blocked, not assumed fine", !unreach.ok && unreach.reasons.some((r) => /could not be re-read/.test(r)));
    clock = NOW;
    clearRecheckMemo();

    // overlay_stage: the camera overlay only for a usable camera, with only sourceId and cameraId
    usgsBody = fx("terms-allowed.html");
    await recordSource({ id: "usgs-nims", name: "USGS HIVIS river cameras", termsUrl: U.usgsTerms, verdict: "allowed_with_attribution", quote: QUOTE_USGS, attribution: "Image: U.S. Geological Survey", feed: NIMS_FEED }, o);
    const { overlayStage } = await import("../lib/show-runner/overlays.mjs");
    const staged = [];
    const command = async (c, args) => {
      if (c === "voice.status") return { ok: true, status: 200, body: { onAir: "cheif" } };
      if (c === "overlays.list") return { ok: true, status: 200, body: { overlays: [{ id: "camera", kind: "editorial", props: [{ key: "sourceId" }, { key: "cameraId" }] }] } };
      if (c === "tab.stage") return (staged.push(args), { ok: true, status: 200, body: { tab: args.tab, overlayId: args.overlayId } });
      return { ok: false, status: 400, body: {} };
    };
    let stageEnv = aenv;
    const ctx = { speaker: "cheif", command, extra: [], cameraCheck: (ids) => onAirCheck(ids, { ...o, env: stageEnv }) };
    const s1 = await overlayStage(ctx, { tab: "red", overlayId: "camera", props: { sourceId: "usgs-nims", cameraId: "OK_Test_North" } });
    check("overlay_stage: a usable camera is staged with sourceId and cameraId", s1.ok && staged.length === 1 && JSON.stringify(staged[0].props) === JSON.stringify({ sourceId: "usgs-nims", cameraId: "OK_Test_North" }), s1);
    const s2 = await overlayStage(ctx, { tab: "red", overlayId: "camera", props: { sourceId: "usgs-nims", cameraId: "OK_Test_North", credit: "Me" } });
    check("overlay_stage: a typed credit (any other prop) is refused", !s2.ok && s2.refused && /only sourceId and cameraId/.test(s2.error));
    const s3 = await overlayStage(ctx, { tab: "red", overlayId: "camera", props: { sourceId: "city-cams", cameraId: "2" } });
    check("overlay_stage: an unclear source is refused", !s3.ok && s3.refused && /not usable on air/.test(s3.error));
    const s4 = await overlayStage(ctx, { tab: "red", overlayId: "camera", props: { sourceId: "nc-dot", cameraId: "nc-1" } });
    check("overlay_stage: a not_allowed source is refused", !s4.ok && s4.refused);
    stageEnv = { ...aenv, CAMERAS_AUTO: "off" };
    const s5 = await overlayStage(ctx, { tab: "red", overlayId: "camera", props: { sourceId: "usgs-nims", cameraId: "OK_Test_North" } });
    check("overlay_stage: refused while the kill switch is off", !s5.ok && /auto-approval is off/.test(s5.error));
    check("nothing refused reached the hub", staged.length === 1);
  }

  // -------------------------------------------------------------------------
  if (LIVE) {
    console.log("\n11. Live: one list call per usable cached source");
    clearListCache();
    const shipped = loadCache(join(ROOT, "agents/camera-scout/data/camera-sources.json"));
    const usable = usableSources(shipped);
    if (!usable.length) console.log("  (no usable sources in the shipped cache)");
    for (const s of usable) {
      try {
        const r = await listCameras(s.feed, { noCache: true });
        check(`${s.id}: ${r.cameras.length} cameras listed live`, r.cameras.length > 0);
      } catch (e) {
        console.log(`  - ${s.id}: unreachable (${e.message})`);
      }
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log("Failures:\n" + failures.map((f) => `  - ${f}`).join("\n"));
  process.exit(1);
}
process.exit(0);
