#!/usr/bin/env node
// test:cameras — camera-scout's licence gate and camera tools, against
// fixtures under test/fixtures/cameras/ (terms pages: allowed, not allowed,
// ambiguous and mixed; camera lists in the USGS NIMS, GeoJSON and ArcGIS
// shapes; an NWS alert polygon; two JPEG frames). No network, no LLM.
//
// Usage: npm run test:cameras            (fixtures only)
//        npm run test:cameras -- --live  (also one live list call per usable cached source)

import { readFileSync, readdirSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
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

    const expired = await camerasNear({ lat: 35, lon: -97, radiusMi: 40 }, { ...o, now: () => NOW + 31 * DAY });
    check("expired verdict: no cameras until re-checked", expired.count === 0 && expired.refusedSources.some((x) => x.id === "usgs-nims" && x.why.some((w) => /re-check/.test(w))));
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
    check("says nothing is on air until the operator decides", /nothing is on air until the operator puts it there/.test(b.text));
    check("frame time and what it shows are passed on", /Frame time: 2026-12-19T21:55:00.000Z/.test(b.text) && /Shows: heavy rain, low visibility/.test(b.text));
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
    const nokey = await cameraRecommend({ cameras: [{ sourceId: "usgs-nims", cameraId: "OK_Test_North", why: "x" }] }, { ...o, env: { ...env } });
    check("without AGENT_API_KEY it says so", !nokey.ok && nokey.status === 503);
  }

  // -------------------------------------------------------------------------
  console.log("\n9. camera_search");
  {
    const r0 = await cameraSearch({ query: "Oklahoma traffic cameras" }, { env, cachePath });
    check("without BRAVE_SEARCH_API_KEY it says so", !r0.ok && /BRAVE_SEARCH_API_KEY/.test(r0.error));
    const f = fakeFetch({
      "https://api.search.brave.com/res/v1/web/search": () => ({
        body: JSON.stringify({ web: { results: [{ title: "USGS HIVIS", url: "https://www.usgs.gov/tools/hivis", description: "River <b>cameras</b>" }, { title: "Some DOT cams", url: "https://cams.unknown.example.org/map", description: "map" }] } }),
        type: "application/json",
      }),
    });
    const r = await cameraSearch({ queries: ["USGS river camera Oklahoma"] }, { fetch: f, env: { ...env, BRAVE_SEARCH_API_KEY: "k" }, cachePath });
    check("results are leads; cached sources are marked with their verdict", r.ok && r.results[0].cachedSource?.id === "usgs-nims" && r.results[1].cachedSource === null && r.results[0].snippet === "River cameras");
    check("the key goes in the Brave header, not the URL", f.calls[0].headers["X-Subscription-Token"] === "k" && !/[?&](key|token|apikey)=/i.test(f.calls[0].url));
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
    changed = changed.split("\n").filter((f) => f && !presenterPath(f)).join("\n");
    check("the meteorologists' skills and instructions are unchanged", changed === "", changed);
    const scoutTools = readdirSync(join(ROOT, "agents/camera-scout/agent/tools"));
    const nwsSrc = readFileSync(join(ROOT, "agents/camera-scout/agent/tools/nws_alert.ts"), "utf8");
    check("camera-scout's nws_alert reads on the alert sync's clock (replay-safe)", scoutTools.includes("nws_alert.ts") && /nwsAlertOnSyncClock/.test(nwsSrc));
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
