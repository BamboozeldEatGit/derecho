// Read-only tools for the presenters (Cheif and Gale), docs/SHOW-RUNNER.md:
//
//   alert_facts        one alert's fact sheet by any id (hub alerts.fact), on the sync clock
//   active_recap       what is active and what ended lately; counts exactly as the alert sync publishes them
//   spc_outlook_summary      the SPC Day 1 outlook's headline and summary as SPC wrote them
//   spc_discussions_summary  SPC mesoscale discussions in effect: areas, concern, watch chance, summary
//   radar_walkthrough  the radar view on air, its time, the warnings in it, and the meteorologist's latest briefing
//
// In a replay they use the replay clock: SPC products are the archived ones
// that were current at the replay time, never today's. Each text a presenter
// is given is registered with the hub's speak guard (guard.context), so the
// guard knows the places it names.

import { hubCommand, hubUrlFromEnv } from "../show-runner/hub-command.mjs";
import { weatherClient, TTL } from "../weather/http.mjs";
import { parseMdPage, mapOutlook, SPC_BASE } from "../weather/spc.mjs";
import { syncClock } from "../alerts/sync-clock.mjs";

const hub = (command, args) => hubCommand({ url: hubUrlFromEnv(), key: process.env.AGENT_API_KEY || "", command, args });
const RUNNER_URL = () => process.env.SHOW_RUNNER_URL || `http://127.0.0.1:${process.env.SHOW_RUNNER_PORT || 3003}`;

const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

async function remember(command, text, source, speaker) {
  if (!text) return;
  await command("guard.context", { text, source, speaker }).catch(() => null);
}

/** alert_facts */
export async function alertFacts({ id }, { command = hub } = {}) {
  const r = await command("alerts.fact", { id });
  if (!r.ok) return { ok: false, status: r.status, error: r.body?.error ?? "alerts.fact failed" };
  const { ok, command: _c, ...rest } = r.body;
  return {
    ok: true,
    ...rest,
    readingRules: "Read only what this fact sheet says. Times are the county's local zone (expires.spoken). willBeNear has passed times removed. detection is the current update's. state says whether it is active, cancelled or expired.",
  };
}

/** active_recap */
export async function activeRecap({ endedWithinMinutes = 30 } = {}, { command = hub } = {}) {
  const r = await command("alerts.recap", { endedWithinMinutes });
  if (!r.ok) return { ok: false, status: r.status, error: r.body?.error ?? "alerts.recap failed" };
  const { ok, command: _c, ...rest } = r.body;
  return { ok: true, ...rest };
}

/** Day 1 outlook issuances (UTC HHMM), newest last. */
const DAY1_TIMES = ["0100", "0600", "1300", "1630", "2000"];
/** SPC names the ~06Z Day 1 issuance by its 12Z valid time: archive file "_1200", never "_0600" (404). */
const DAY1_STAMP = { "0600": "1200" };

/** The archived Day 1 outlook that was current at ms: { stamp: "20261214_2000", year } */
export function day1IssuanceAt(ms) {
  const d = new Date(ms);
  const cands = [];
  for (const back of [0, 1]) {
    const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back));
    const ymd = `${day.getUTCFullYear()}${String(day.getUTCMonth() + 1).padStart(2, "0")}${String(day.getUTCDate()).padStart(2, "0")}`;
    for (const t of DAY1_TIMES) {
      const at = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), Number(t.slice(0, 2)), Number(t.slice(2)));
      if (at <= ms) cands.push({ at, stamp: `${ymd}_${DAY1_STAMP[t] ?? t}`, year: day.getUTCFullYear() });
    }
  }
  cands.sort((a, b) => a.at - b.at);
  return cands.pop() ?? null;
}

/** Parse an outlook text page (<pre>): headline lines, summary, forecaster, issued line. */
export function parseOutlookText(html) {
  const pre = (String(html).match(/<pre>([\s\S]*?)<\/pre>/i) ?? [])[1] ?? "";
  const text = pre.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\r/g, "");
  const headlines = [...text.matchAll(/^\s*\.\.\.(THERE IS [\s\S]*?)\.\.\.\s*$/gm)].map((m) => clean(m[1]) + ".");
  const summary = clean((text.match(/\.\.\.SUMMARY\.\.\.\s*([\s\S]*?)\n\s*\n/) ?? [])[1] ?? "");
  const issued = clean((text.match(/^\s*(\d{3,4} [AP]M [A-Z]{3} \w{3} \w{3} \d{1,2} \d{4})\s*$/m) ?? [])[1] ?? "");
  const valid = clean((text.match(/Valid (\d{6}Z - \d{6}Z)/) ?? [])[1] ?? "");
  return { headlines, summary, issued, valid, text };
}

/** spc_outlook_summary */
export async function spcOutlookSummary(_input = {}, { command = hub, client = weatherClient(), speaker = "gale" } = {}) {
  const clk = await syncClock({ command });
  const replay = clk?.mode === "replay";
  let page;
  let geo;
  if (replay) {
    const iss = day1IssuanceAt(clk.nowMs);
    if (!iss) return { ok: false, error: "No Day 1 outlook before the replay clock" };
    page = `${SPC_BASE}/products/outlook/archive/${iss.year}/day1otlk_${iss.stamp}.html`;
    geo = `${SPC_BASE}/products/outlook/archive/${iss.year}/day1otlk_${iss.stamp}_cat.nolyr.geojson`;
  } else {
    page = `${SPC_BASE}/products/outlook/day1otlk.html`;
    geo = `${SPC_BASE}/products/outlook/day1otlk_cat.nolyr.geojson`;
  }
  try {
    const [h, g] = await Promise.all([client.getText(page, { ttlMs: TTL.medium, accept: "text/html" }), client.getJson(geo, { ttlMs: TTL.medium }).catch(() => null)]);
    const o = parseOutlookText(h.body);
    const cats = g ? [...new Set(mapOutlook(g.data).items.filter((i) => i.type === "category").map((i) => i.label))] : [];
    const NAMES = { TSTM: "General Thunderstorms (no severe level)", MRGL: "Marginal (level 1 of 5)", SLGT: "Slight (level 2 of 5)", ENH: "Enhanced (level 3 of 5)", MDT: "Moderate (level 4 of 5)", HIGH: "High (level 5 of 5)" };
    const out = {
      ok: true,
      source: page,
      mode: replay ? "replay" : "live",
      ...(replay ? { replay: `REPLAY rehearsal: the SPC outlook that was current at the replay time (${clk.iso}). Not today's.` } : {}),
      issued: o.issued,
      valid: o.valid,
      headlines: o.headlines,
      summary: o.summary,
      riskCategories: cats.map((c) => NAMES[c] ?? c),
      plainWords: "Say the risk level and the areas exactly as SPC wrote them. An outlook is a forecast of risk, not a warning.",
    };
    await remember(command, `${o.headlines.join(" ")} ${o.summary}`, "spc-outlook", speaker);
    return out;
  } catch (e) {
    return { ok: false, error: e?.message ?? String(e), source: page };
  }
}

/** "141840Z - 142045Z" with the month and year of a reference instant -> [startMs, endMs] */
function validWindow(validUtc, refMs) {
  const m = String(validUtc ?? "").match(/(\d{2})(\d{2})(\d{2})Z-(\d{2})(\d{2})(\d{2})Z/);
  if (!m) return null;
  const r = new Date(refMs);
  const mk = (dd, hh, mm) => {
    let t = Date.UTC(r.getUTCFullYear(), r.getUTCMonth(), Number(dd), Number(hh), Number(mm));
    if (t - refMs > 20 * 86_400_000) t = Date.UTC(r.getUTCFullYear(), r.getUTCMonth() - 1, Number(dd), Number(hh), Number(mm));
    return t;
  };
  return [mk(m[1], m[2], m[3]), mk(m[4], m[5], m[6])];
}

function summaryOf(text) {
  return clean((String(text).match(/SUMMARY\.\.\.([\s\S]*?)\n\s*\n/) ?? [])[1] ?? "");
}

/** spc_discussions_summary */
export async function spcDiscussionsSummary(_input = {}, { command = hub, client = weatherClient(), speaker = "gale", maxScan = 40 } = {}) {
  const clk = await syncClock({ command });
  const replay = clk?.mode === "replay";
  try {
    let mds = [];
    let source;
    if (!replay) {
      const { spcMesoscaleDiscussions } = await import("../weather/spc.mjs");
      const r = await spcMesoscaleDiscussions({}, { client });
      if (!r.ok) return r;
      source = r.source;
      mds = r.discussions;
    } else {
      // The MD year index lists every MD with its file time; read the ones around the replay time.
      const year = new Date(clk.nowMs).getUTCFullYear();
      source = `${SPC_BASE}/products/md/${year}/`;
      const idx = await client.getText(source, { ttlMs: 30 * 60_000, accept: "text/html" });
      const nums = [];
      for (const m of idx.body.matchAll(/href="mcd(\d{4})\.png">[^<]*<\/a>\s*<\/td><td align="right">(\d{4}-\d{2}-\d{2} \d{2}:\d{2})/g)) {
        const t = Date.parse(m[2].replace(" ", "T") + ":00Z");
        if (Math.abs(t - clk.nowMs) < 30 * 3600_000) nums.push(m[1]);
      }
      for (const n of nums.slice(-maxScan)) {
        const url = `${SPC_BASE}/products/md/${year}/md${n}.html`;
        const page = await client.getText(url, { ttlMs: 60 * 60_000, accept: "text/html" }).catch(() => null);
        if (!page) continue;
        const md = parseMdPage(page.body, url);
        const w = validWindow(md.validUtc, clk.nowMs);
        if (!w) continue;
        // In effect at the replay time, or issued within the hour before it.
        if (w[0] - 3 * 3600_000 <= clk.nowMs && w[1] >= clk.nowMs - 60 * 60_000 && w[0] <= clk.nowMs + 15 * 60_000) mds.push({ ...md, validStart: new Date(w[0]).toISOString(), validEnd: new Date(w[1]).toISOString(), inEffect: w[0] <= clk.nowMs && clk.nowMs <= w[1] });
      }
    }
    const discussions = mds.map((d) => ({
      number: d.number,
      areasAffected: d.areasAffected,
      concerning: d.concerning,
      probabilityOfWatchPercent: d.probabilityOfWatchPercent,
      issuedLocal: d.issuedLocal,
      validUtc: d.validUtc,
      inEffect: d.inEffect ?? true,
      summary: summaryOf(d.text),
      url: d.url,
    }));
    // "Areas affected..." as SPC wrote it, so the speak guard can tell when a line leaves out a region (md-area).
    await remember(command, discussions.map((d) => `Mesoscale Discussion ${d.number} Areas affected...${d.areasAffected}\nConcerning...${d.concerning} ${d.summary}`).join("\n"), "spc-md", speaker);
    return {
      ok: true,
      source,
      mode: replay ? "replay" : "live",
      ...(replay ? { replay: `REPLAY rehearsal: SPC mesoscale discussions around the replay time (${clk.iso}). Not today's.` } : {}),
      count: discussions.length,
      discussions,
      plainWords: "A mesoscale discussion is SPC's short note on what forecasters are watching. Say the area, the concern and the watch chance as SPC wrote them.",
    };
  } catch (e) {
    return { ok: false, error: e?.message ?? String(e) };
  }
}

/** radar_walkthrough */
export async function radarWalkthrough({ view } = {}, { command = hub, presenter = "gale", fetchImpl = fetch } = {}) {
  let v = view;
  if (!v) {
    const st = await command("state.get", {});
    const live = st.ok ? (st.body.live ?? []).find((o) => o.id === "radar") : null;
    v = st.body?.liveOverlayProps?.radar?.view ?? live?.props?.view ?? "southeast";
  }
  const radar = await command("radar.status", { view: v });
  const meta = radar.ok ? radar.body.meta : null;
  const bounds = meta?.bounds ?? null;
  // The alert sync's own alerts in effect (the counter, ticker and warnings layer on screen), and the
  // ones whose polygon is in this view. Not the hub registry's list: that misses alerts that were in
  // effect before the hub saw them announced (2026-12-20 rehearsal: "no active alerts" while a
  // Flash Flood Warning and a Tornado Watch were on screen).
  const synced = await command("alerts.synced", bounds ? { bounds } : {});
  let briefing = null;
  try {
    const res = await fetchImpl(`${RUNNER_URL()}/briefings/latest?presenter=${presenter}`, { headers: { authorization: `Bearer ${process.env.AGENT_API_KEY || ""}` } });
    if (res.ok) briefing = (await res.json()).briefing ?? null;
  } catch {
    briefing = null;
  }
  const sy = synced.ok ? synced.body : null;
  const strip = ({ inView: _v, ...a }) => a;
  const inView = sy ? sy.inView.map(strip) : null;
  const elsewhere = sy ? sy.inEffect.filter((a) => a.inView === false).map(strip) : null;
  const zoneBased = sy ? sy.zoneBased.map(strip) : null;
  const total = sy ? Math.max(Number(sy.totals?.all) || 0, sy.inEffect.length) : null;
  let summary;
  if (!sy || !sy.known) summary = "The alert sync's alerts are not known right now: say nothing about whether alerts are in effect.";
  else if (!total) summary = "The alert sync has no alerts in effect.";
  else summary = `The alert sync has ${total} alert${total === 1 ? "" : "s"} in effect (${(sy.counts ?? []).map((c) => `${c.count} ${c.label}`).join(", ")})${bounds ? `; ${inView.length} with a polygon in this radar view` : ""}${zoneBased.length ? `; ${zoneBased.length} zone-based (no polygon, may be in view)` : ""}. Never say there are no alerts.`;
  return {
    ok: true,
    view: v,
    radar: meta
      ? { product: meta.product, newestValidTimeUtc: meta.newestValidTimeUtc, stale: meta.stale, mode: meta.radarMode ?? "live", replayClockUtc: meta.replayClockUtc ?? null, warningsShown: meta.warningsShown, bounds }
      : { error: radar.body?.error ?? "no radar snapshot for this view" },
    alertsSummary: summary,
    counts: sy?.counts ?? [],
    totals: sy?.totals ?? null,
    activeAlerts: inView ?? [],
    inViewKnown: !!(sy && bounds),
    zoneBasedAlerts: zoneBased ?? [],
    elsewhereAlerts: elsewhere ?? [],
    meteorologistBriefing: briefing,
    plainWords:
      "Walk viewers through what the radar shows using only the meteorologist's briefing and these alerts. activeAlerts are the ones with a warning polygon in this view; zoneBasedAlerts (watches) cover counties that may be in view; counts are the on-screen counter. Never say there are no alerts, or none on screen, when alertsSummary or counts list any. If there is no briefing, say where the warnings are, in general words, and nothing more.",
  };
}
