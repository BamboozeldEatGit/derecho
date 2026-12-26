// Storm Prediction Center tools: convective outlooks, mesoscale discussions,
// storm reports. Official URLs from spc.noaa.gov/products/outlook/.

import { weatherClient, TTL, WeatherError } from "./http.mjs";
import { envelope, guarded } from "./result.mjs";
import { containsPoint } from "./geo.mjs";

export const SPC_BASE = "https://www.spc.noaa.gov";

const CATEGORY_RANK = { TSTM: 0, MRGL: 1, SLGT: 2, ENH: 3, MDT: 4, HIGH: 5 };
const CATEGORY_NAME = { TSTM: "General Thunderstorms", MRGL: "Marginal", SLGT: "Slight", ENH: "Enhanced", MDT: "Moderate", HIGH: "High" };

/**
 * Which official GeoJSON files a day/kind needs. Day 3 has one combined
 * severe probability ("prob") and its own intensity file ("cigprob").
 */
export function outlookUrls(day, kind) {
  const d = Number(day);
  if (![1, 2, 3].includes(d)) throw new WeatherError("day must be 1, 2 or 3");
  const base = `${SPC_BASE}/products/outlook/day${d}otlk_`;
  if (kind === "categorical") return { prob: null, main: `${base}cat.nolyr.geojson`, cig: null, note: null };
  const short = { tornado: "torn", wind: "wind", hail: "hail" }[kind];
  if (!short) throw new WeatherError('kind must be "categorical", "tornado", "wind" or "hail"');
  if (d === 3) {
    return {
      main: `${base}prob.nolyr.geojson`,
      cig: `${base}cigprob.nolyr.geojson`,
      note: "Day 3 has one combined severe probability, not separate tornado, wind and hail.",
    };
  }
  return { main: `${base}${short}.nolyr.geojson`, cig: `${base}cig${short}.nolyr.geojson`, note: null };
}

/** "202612191952" → ISO. */
export function spcTime(s) {
  const m = String(s ?? "").match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])).toISOString() : null;
}

/**
 * Map an outlook GeoJSON. Probability contours ("0.15") and the 2026
 * Conditional Intensity Groups ("CIG1".."CIG3") are told apart by LABEL.
 */
export function mapOutlook(geojson) {
  const features = geojson?.features ?? [];
  const p0 = features[0]?.properties ?? {};
  const items = [];
  for (const f of features) {
    const p = f.properties ?? {};
    const label = String(p.LABEL ?? "");
    const hasGeom = f.geometry && !(f.geometry.type === "GeometryCollection" && !(f.geometry.geometries ?? []).length);
    if (!hasGeom) continue; // "Less Than 2% All Areas" placeholders have no shape
    let type = "other";
    let value = null;
    if (/^CIG\d$/.test(label)) {
      type = "intensity";
      value = Number(label.slice(3));
    } else if (/^0?\.\d+$/.test(label)) {
      type = "probability";
      value = Math.round(Number(label) * 100);
    } else if (label in CATEGORY_RANK) {
      type = "category";
      value = CATEGORY_RANK[label];
    } else if (label === "SIGN") {
      type = "significant";
    }
    items.push({ label, label2: p.LABEL2 || null, type, value, dn: p.DN ?? null, geometry: f.geometry });
  }
  return {
    issued: spcTime(p0.ISSUE),
    valid: spcTime(p0.VALID),
    expires: spcTime(p0.EXPIRE),
    forecaster: p0.FORECASTER ?? null,
    emptyLabel: items.length === 0 ? (p0.LABEL || null) : null,
    items,
  };
}

/** What applies at one point. */
export function outlookAtPoint(mapped, lat, lon) {
  const hits = mapped.items.filter((i) => containsPoint(i.geometry, lon, lat));
  const top = (type) => hits.filter((h) => h.type === type).sort((a, b) => b.value - a.value)[0] ?? null;
  const cat = top("category");
  const prob = top("probability");
  const cig = top("intensity");
  return {
    category: cat ? { label: cat.label, name: CATEGORY_NAME[cat.label], level: cat.value } : null,
    probabilityPercent: prob ? prob.value : null,
    intensityLevel: cig ? cig.value : null,
    intensityLabel: cig ? cig.label : null,
  };
}

/** Official SPC Day 1/2/3 outlook discussion text URL. */
export function outlookTextUrl(day) {
  const d = Number(day);
  if (![1, 2, 3].includes(d)) throw new WeatherError("day must be 1, 2 or 3");
  return `${SPC_BASE}/products/outlook/day${d}otlk.txt`;
}

/** Pull the plain-language summary/headline out of SPC's outlook text. */
export function parseOutlookDiscussion(text, { highestName = null } = {}) {
  const raw = String(text ?? "").replace(/\r/g, "");
  const flat = raw.replace(/\s+/g, " ").trim();
  const summaryBlock = raw.match(/\.\.\.SUMMARY\.\.\.\s*([\s\S]*?)(?=\n\s*\n|\n\s*\.\.\.|$)/);
  const summary = summaryBlock ? summaryBlock[1].replace(/\s+/g, " ").trim() : null;
  const headlines = [];
  for (const m of flat.matchAll(/\.\.\.THERE (?:IS|ARE) (?:A |AN )?([A-Z][A-Z ]*?RISK) OF SEVERE THUNDERSTORMS(?: FOR| FROM) ([^.]+?)\.\.\./g)) {
    headlines.push({
      risk: m[1].replace(/\s+/g, " ").trim(),
      areaExact: m[2].replace(/\s+/g, " ").trim(),
      headlineExact: m[0],
    });
  }
  // If the headline wraps lines, the flat copy above keeps the sentence whole.
  const wanted = highestName ? `${String(highestName).toUpperCase()} RISK` : null;
  const chosen = (wanted && headlines.find((h) => h.risk === wanted)) ?? headlines[0] ?? null;
  const timingMatch = summary?.match(/\b(?:(?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)(?:\s+(?:morning|afternoon|evening|night|overnight))?|today|tonight|this (?:morning|afternoon|evening)|overnight)\b/i);
  const sections = [];
  for (const m of raw.matchAll(/\n\.\.\.([A-Za-z][A-Za-z0-9 ,\/\-]+?)\.\.\.\s*\n([\s\S]*?)(?=\n\.\.\.[A-Za-z]|\n\.\.[A-Za-z]|\n\$\$|$)/g)) {
    const title = m[1].replace(/\s+/g, " ").trim();
    if (/^(?:SUMMARY|THERE\b)/i.test(title)) continue;
    const body = m[2].replace(/\s+/g, " ").trim();
    if (body) sections.push({ title, body });
  }
  const detailText = sections.map((s) => s.body).join(" ");
  return {
    summary,
    headline: chosen?.headlineExact ?? null,
    risk: chosen?.risk ?? null,
    areaExact: chosen?.areaExact ?? null,
    timing: timingMatch ? timingMatch[0] : null,
    sections,
    detailText,
  };
}

/** spc_outlook_discussion: the official text product that goes with the GeoJSON. */
export async function spcOutlookText({ day } = {}, { client = weatherClient() } = {}) {
  let url;
  try {
    url = outlookTextUrl(day);
  } catch (e) {
    return { ok: false, error: e.message, source: null };
  }
  return guarded(url, async () => {
    const r = await client.getText(url, { ttlMs: TTL.medium, accept: "text/plain" });
    const text = String(r.body ?? "").replace(/\r/g, "").replace(/^\n+/, "").trimEnd();
    const envelopeBase = envelope({ source: url, fetchedAt: r.fetchedAt, dataTime: null, staleAfterSeconds: null, nowMs: client.now() });
    return { ...envelopeBase, day: Number(day), text };
  });
}

/** spc_outlook tool. */
export async function spcOutlook({ day, kind, point } = {}, { client = weatherClient() } = {}) {
  let urls;
  try {
    urls = outlookUrls(day, kind);
  } catch (e) {
    return { ok: false, error: e.message, source: null };
  }
  return guarded(urls.main, async () => {
    const main = await client.getJson(urls.main, { ttlMs: TTL.medium });
    const mapped = mapOutlook(main.data);
    let cigMapped = null;
    if (urls.cig) {
      const cig = await client.getJson(urls.cig, { ttlMs: TTL.medium });
      cigMapped = mapOutlook(cig.data);
      // Day 1/2 probability files already carry CIG features; add any missing.
      const have = new Set(mapped.items.filter((i) => i.type === "intensity").map((i) => i.label));
      for (const i of cigMapped.items) if (i.type === "intensity" && !have.has(i.label)) mapped.items.push(i);
    }
    const nowMs = client.now();
    const env = envelope({ source: urls.cig ? [urls.main, urls.cig] : urls.main, fetchedAt: main.fetchedAt, dataTime: mapped.issued, staleAfterSeconds: null, nowMs });
    const expMs = mapped.expires ? Date.parse(mapped.expires) : null;
    return {
      ...env,
      stale: expMs != null && expMs <= nowMs, // past its valid period
      day: Number(day),
      kind,
      note: urls.note,
      issued: mapped.issued,
      valid: mapped.valid,
      expires: mapped.expires,
      forecaster: mapped.forecaster,
      summary: mapped.emptyLabel,
      features: mapped.items.map(({ geometry, ...rest }) => rest),
      intensityNote: mapped.items.some((i) => i.type === "intensity")
        ? "Intensity levels (CIG1-3) say how strong storms could be if they happen there, not how likely they are."
        : null,
      ...(point ? { atPoint: outlookAtPoint(mapped, Number(point.lat), Number(point.lon)) } : {}),
    };
  });
}

// ---------------------------------------------------------------------------
// Mesoscale discussions
// ---------------------------------------------------------------------------

function decodeEntities(s) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

/** Items in the official MD RSS feed that are real MDs (links to mdNNNN.html). */
export function parseMdFeed(xml) {
  const items = [];
  for (const m of String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const get = (tag) => (m[1].match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`)) ?? [])[1]?.trim() ?? null;
    const link = get("link");
    if (!link || !/md\d{4}\.html/.test(link)) continue;
    items.push({ link, title: get("title"), pubDate: get("pubDate") });
  }
  const lastBuild = (String(xml).match(/<lastBuildDate>([^<]+)<\/lastBuildDate>/) ?? [])[1] ?? null;
  return { items, lastBuildDate: lastBuild };
}

/** Parse one MD page's <pre> text. */
export function parseMdPage(html, url) {
  const pre = (String(html).match(/<pre>([\s\S]*?)<\/pre>/i) ?? [])[1];
  if (!pre) throw new WeatherError("No discussion text found on the MD page", { source: url });
  const text = decodeEntities(pre.replace(/<[^>]+>/g, "")).replace(/\r/g, "").replace(/^\n+/, "").trimEnd();
  const line = (re) => (text.match(re) ?? [])[1]?.replace(/\s+/g, " ").trim() ?? null;
  const prob = line(/Probability of Watch Issuance\.\.\.(\d+) percent/);
  const issuedLine = line(/^\s*(\d{3,4} [AP]M [A-Z]{3} \w{3} \w{3} \d{1,2} \d{4})\s*$/m);
  const valid = text.match(/Valid (\d{2})(\d{2})(\d{2})Z - (\d{2})(\d{2})(\d{2})Z/);
  return {
    number: Number(line(/Mesoscale Discussion (\d+)/)),
    areasAffected: line(/Areas affected\.\.\.([\s\S]*?)\n\s*\n/),
    concerning: line(/Concerning\.\.\.([\s\S]*?)\n\s*\n/),
    probabilityOfWatchPercent: prob == null ? null : Number(prob),
    issuedLocal: issuedLine,
    validUtc: valid ? `${valid[1]}${valid[2]}${valid[3]}Z-${valid[4]}${valid[5]}${valid[6]}Z` : null,
    url,
    text,
  };
}

/** spc_mesoscale_discussions tool. */
export async function spcMesoscaleDiscussions(_input = {}, { client = weatherClient() } = {}) {
  const url = `${SPC_BASE}/products/spcmdrss.xml`;
  return guarded(url, async () => {
    const r = await client.getText(url, { ttlMs: TTL.short, accept: "application/rss+xml, application/xml, text/xml" });
    const feed = parseMdFeed(r.body);
    const discussions = [];
    for (const item of feed.items) {
      const page = await client.getText(item.link, { ttlMs: TTL.medium, accept: "text/html" });
      discussions.push({ ...parseMdPage(page.body, item.link), issued: item.pubDate ? new Date(item.pubDate).toISOString() : null });
    }
    const newest = discussions.map((d) => d.issued).filter(Boolean).sort().pop() ?? (feed.lastBuildDate ? new Date(feed.lastBuildDate).toISOString() : null);
    return {
      ...envelope({ source: url, fetchedAt: r.fetchedAt, dataTime: newest, staleAfterSeconds: null, nowMs: client.now() }),
      count: discussions.length,
      discussions,
    };
  });
}

// ---------------------------------------------------------------------------
// Storm reports
// ---------------------------------------------------------------------------

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

/**
 * The 12Z-to-12Z convective day a report file covers, as its UTC start date.
 * @param {"today" | "yesterday"} day
 */
export function reportDayStart(day, nowMs) {
  const n = new Date(nowMs);
  let start = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate(), 12);
  if (n.getUTCHours() < 12) start -= 86_400_000;
  if (day === "yesterday") start -= 86_400_000;
  return start;
}

/**
 * Parse one SPC report CSV. HHMM times are UTC; 0000-1159 belong to the next
 * calendar day of the 12Z-12Z report day.
 */
export function parseReportsCsv(csv, type, dayStartMs) {
  const lines = String(csv).trim().split(/\r?\n/).filter(Boolean);
  if (!lines.length) return [];
  const header = parseCsvLine(lines[0]);
  const magKey = header[1];
  const d0 = new Date(dayStartMs);
  return lines.slice(1).map((l) => {
    const c = parseCsvLine(l);
    const hhmm = c[0].padStart(4, "0");
    const h = +hhmm.slice(0, 2);
    const mi = +hhmm.slice(2);
    const add = h < 12 ? 1 : 0;
    const t = Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate() + add, h, mi);
    return {
      type,
      timeUtc: new Date(t).toISOString(),
      [magKey === "F_Scale" ? "fScale" : magKey === "Speed" ? "speedMph" : "sizeHundredthsInch"]: c[1] === "UNK" ? null : c[1],
      location: c[2],
      county: c[3],
      state: c[4],
      lat: Number(c[5]),
      lon: Number(c[6]),
      comments: c[7] ?? "",
      preliminary: true,
    };
  });
}

/** spc_storm_reports tool. */
export async function spcStormReports({ day = "today" } = {}, { client = weatherClient() } = {}) {
  if (day !== "today" && day !== "yesterday") return { ok: false, error: 'day must be "today" or "yesterday"', source: null };
  const urls = ["torn", "wind", "hail"].map((k) => `${SPC_BASE}/climo/reports/${day}_${k}.csv`);
  return guarded(urls[0], async () => {
    const nowMs = client.now();
    const start = reportDayStart(day, nowMs);
    const res = [];
    for (const u of urls) res.push(await client.getText(u, { ttlMs: TTL.short, accept: "text/csv, text/plain" }));
    const [torn, wind, hail] = res.map((r, i) => parseReportsCsv(r.body, ["tornado", "wind", "hail"][i], start));
    const lastMod = res.map((r) => r.lastModified).filter(Boolean).map((s) => Date.parse(s)).filter((x) => !Number.isNaN(x)).sort().pop();
    return {
      ...envelope({ source: urls, fetchedAt: res[0].fetchedAt, dataTime: lastMod ? new Date(lastMod).toISOString() : null, staleAfterSeconds: null, nowMs }),
      label: "Preliminary, unverified storm reports (SPC). Reports can be duplicates or later re-classified.",
      reportDay: { startUtc: new Date(start).toISOString(), endUtc: new Date(start + 86_400_000 - 60_000).toISOString() },
      counts: { tornado: torn.length, wind: wind.length, hail: hail.length },
      reports: [...torn, ...wind, ...hail].sort((a, b) => a.timeUtc.localeCompare(b.timeUtc)),
    };
  });
}
