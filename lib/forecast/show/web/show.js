// Derecho forecast show page. Pure function of time: window.__frame(n) draws
// frame n of plan.json exactly, so headless capture is deterministic (no CSS
// animations, no clocks, no randomness). Map geometry arrives pre-projected
// as SVG paths, so nothing depends on WebGL.

const $ = (tag, attrs = {}, html = "") => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v);
  }
  if (html) el.innerHTML = html;
  return el;
};
const SVGNS = "http://www.w3.org/2000/svg";
const S = (tag, attrs = {}) => {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);

function bezier(x1, y1, x2, y2) {
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const cx = 3 * x1 * t * (1 - t) ** 2 + 3 * x2 * t * t * (1 - t) + t ** 3 - x;
      const d = 3 * x1 * (1 - t) ** 2 + 6 * (x2 - x1) * t * (1 - t) + 3 * (1 - x2) * t * t;
      if (Math.abs(d) < 1e-6) break;
      t = clamp(t - cx / d);
    }
    return 3 * y1 * t * (1 - t) ** 2 + 3 * y2 * t * t * (1 - t) + t ** 3;
  };
}
// Brand motion: ease/standard (0.4,0,0.2,1), enter (0,0,0.2,1), exit (0.4,0,1,1).
const EASE = bezier(0.4, 0, 0.2, 1);
const ENTER = bezier(0, 0, 0.2, 1);
const EXIT = bezier(0.4, 0, 1, 1);
const ramp = (t, a, d) => clamp((t - a) / d);
/** 0 before a, eases to 1 over fin, holds, eases back to 0 ending at b. */
const env = (t, a, b, fin = 420, fout = 420) => Math.min(ENTER(ramp(t, a, fin)), 1 - EXIT(ramp(t, b - fout, fout)));

const TEMP = [[-20, "#6B50C2"], [0, "#507ADF"], [20, "#55AEE8"], [40, "#6DD6E8"], [60, "#60E7B4"], [70, "#85B72E"], [80, "#FFE38D"], [90, "#FD9320"], [100, "#F84E3A"], [110, "#E5259A"]];
const tempColor = (v) => {
  let c = TEMP[0][1];
  for (const [k, col] of TEMP) if (v >= k) c = col;
  return c;
};
function hash(i, j, seed = 7) {
  let h = (i * 374761393 + j * 668265263 + seed * 2246822519) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const [plan, levels, ICONS, CREW, MARK_PATHS, MARK_FULL] = await Promise.all([
  fetch("plan.json").then((r) => r.json()),
  fetch("levels.json").then((r) => r.json()),
  fetch("icons/icons.json").then((r) => r.json()),
  fetch("crew-art.json").then((r) => r.json()),
  fetch("mark-paths.json").then((r) => r.json()),
  fetch("derecho-mark-circle.svg").then((r) => r.text()),
]);

const FLOOD = plan.edition === "east-coast-flooding";
const icon = (name, size = 24, color = "#FFFFFF", sw = 1.5) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] ?? ICONS.cloud}</svg>`;
const markSmall = (size = 40) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 40 40"><circle cx="20" cy="20" r="20" fill="#4ADB94"/>${MARK_PATHS.map((d) => `<path d="${d}" fill="#080E0C"/>`).join("")}</svg>`;
const markFull = (size) => MARK_FULL.replace(/width="256" height="256"/, `width="${size}" height="${size}"`).replace(/id="([^"]+)"/g, `id="$1-${size}"`).replace(/url\(#([^)]+)\)/g, `url(#$1-${size})`);

const segs = plan.segments;
const segAt = (t) => segs.reduce((cur, s) => (t >= s.startMs ? s : cur), segs[0]);
const linesOf = (id) => plan.lines.filter((l) => l.seg === id);
const lineAt = (t, id) => {
  const ls = linesOf(id);
  let cur = null;
  for (const l of ls) if (t >= l.startMs - 250) cur = l;
  return cur;
};
// Scene text hands over in sequence (out, then in) so two headings never ghost on top of each other.
const segEnv = (t, s) => {
  const inn = ENTER(ramp(t, s.startMs + 180, 420));
  const out = s === segs[segs.length - 1] ? 0 : EXIT(ramp(t, s.endMs - 140, 320));
  return Math.min(inn, 1 - out);
};

// ---------------------------------------------------------------- background dot grid
const bg = document.getElementById("bg");
const bgx = bg.getContext("2d");
function drawBg(t) {
  bgx.fillStyle = "#080E0C";
  bgx.fillRect(0, 0, 1920, 1080);
  // Subtle rotating dot grid (allowed on empty space): neutral dots, very slow.
  const a = (t / 1000) * 0.012;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const pitch = 36;
  bgx.fillStyle = "#3C4542";
  for (let i = -36; i <= 36; i++) {
    for (let j = -22; j <= 22; j++) {
      const gx = i * pitch;
      const gy = j * pitch;
      const x = 960 + gx * ca - gy * sa;
      const y = 540 + gx * sa + gy * ca;
      if (x < -4 || x > 1924 || y < -4 || y > 1084) continue;
      const r = Math.hypot(x - 960, y - 540) / 1100;
      const alpha = 0.34 * (1 - clamp(r));
      if (alpha < 0.03) continue;
      bgx.globalAlpha = alpha;
      bgx.fillRect(x - 1, y - 1, 2, 2);
    }
  }
  bgx.globalAlpha = 1;
}

// ---------------------------------------------------------------- map
const map = document.getElementById("map");
const defs = S("defs");
const clip = S("clipPath", { id: "land" });
clip.appendChild(S("path", { d: plan.basemap.land }));
defs.appendChild(clip);
map.appendChild(defs);
const camG = S("g");
map.appendChild(camG);
camG.appendChild(S("path", { d: plan.basemap.land, fill: "#011B16" }));
const layersG = S("g", { "clip-path": "url(#land)" });
camG.appendChild(layersG);
camG.appendChild(S("path", { d: plan.basemap.borders, fill: "none", stroke: "#3C4542", "stroke-width": 1, "vector-effect": "non-scaling-stroke" }));
camG.appendChild(S("path", { d: plan.basemap.land, fill: "none", stroke: "#5A6360", "stroke-width": 1.2, "vector-effect": "non-scaling-stroke" }));
const markG = S("g");
camG.appendChild(markG);

const MAP_TYPES = new Set(["highs", "outlook", "bigpicture", "alerts", "rivers", "rainfall", "cities", "headline"]);
const hasMap = (s) => MAP_TYPES.has(s.visual.type) && !!s.visual.camera;
const segLayer = {};
for (const s of segs) {
  const v = s.visual;
  if (!hasMap(s)) continue;
  const g = S("g", { "data-seg": s.id, opacity: 0 });
  if (v.type === "outlook") for (const l of v.layers) g.appendChild(S("path", { d: l.d, fill: l.fill, "fill-opacity": 0.9, stroke: l.stroke ?? l.fill, "stroke-width": 1.5, "vector-effect": "non-scaling-stroke", "fill-rule": "evenodd" }));
  if (v.eroLayers) for (const l of v.eroLayers) g.appendChild(v.type === "rainfall"
    ? S("path", { d: l.d, fill: l.fill, "fill-opacity": 0.62, stroke: l.stroke, "stroke-width": 1.2, "vector-effect": "non-scaling-stroke", "fill-rule": "evenodd" })
    : S("path", { d: l.d, fill: "none", stroke: l.fill, "stroke-width": 2.5, "stroke-dasharray": "7 5", "vector-effect": "non-scaling-stroke" }));
  if (v.alertLayers) {
    v._alertEls = {};
    for (const a of v.alertLayers) {
      const p = S("path", { d: a.d, fill: a.color, "fill-opacity": a.polygon ? 0.9 : 0.6, stroke: a.color, "stroke-width": a.polygon ? 1.6 : 0.6, "vector-effect": "non-scaling-stroke" });
      g.appendChild(p);
      (v._alertEls[a.id] ??= []).push(p);
    }
  }
  if (v.type === "rivers") {
    v._gEls = v.gauges.map((gg) => {
      const p = S("path", { d: gg.d, fill: gg.color, "fill-opacity": 0.85, stroke: gg.color, "stroke-width": 2, "vector-effect": "non-scaling-stroke" });
      g.appendChild(p);
      return p;
    });
  }
  layersG.appendChild(g);
  segLayer[s.id] = g;
}

// Camera keyframes come from the plan (lib/forecast/show/plan.mjs buildCameraKeys), which
// spaces moves to the camera grammar and adds gentle pushes so no map picture sits too long.
const keys = (plan.cameraKeys ?? []).map((k) => ({ ...k }));
keys.sort((a, b) => a.t - b.t);
const lerp = (a, b, p) => a + (b - a) * p;
function cameraAt(t) {
  if (!keys.length) return null;
  let i = 0;
  while (i + 1 < keys.length && keys[i + 1].t <= t) i++;
  const k = keys[i];
  if (t < k.t || i === 0) return k.cam;
  const from = keys[i - 1].cam;
  const p = EASE(ramp(t, k.t, k.dur));
  // Fly-to: pull back mid-flight in proportion to the distance travelled.
  const dist = Math.hypot(k.cam.x - from.x, k.cam.y - from.y) * Math.min(from.zoom, k.cam.zoom);
  const bump = clamp(dist / 900, 0, 0.9);
  const zoom = Math.exp(lerp(Math.log(from.zoom), Math.log(k.cam.zoom), p)) / (1 + bump * Math.sin(Math.PI * p));
  return { x: lerp(from.x, k.cam.x, p), y: lerp(from.y, k.cam.y, p), zoom, ox: lerp(from.ox, k.cam.ox, p), oy: lerp(from.oy, k.cam.oy, p) };
}
const toScreen = (c, x, y) => [960 + c.ox + (x - c.x) * c.zoom, 540 + c.oy + (y - c.y) * c.zoom];

// ---------------------------------------------------------------- pins + scenes
const pins = document.getElementById("pins");
const scenes = document.getElementById("scenes");
// State names (Census), shown once the camera is zoomed in enough to need them.
const stateLabels = (plan.basemap.labels ?? []).map((l) => {
  const el = $("div", { class: "label", style: { position: "absolute", color: "#79837F", transform: "translate(-50%,-50%)", whiteSpace: "nowrap", letterSpacing: "0.14em" } }, esc(l.name));
  pins.appendChild(el);
  return { l, el };
});


const R = {}; // per segment render functions

const LABEL_SIDE = { "boston-ma": "side-right", "new-york-ny": "side-right", "washington-dc": "side-left", "charlotte-nc": "side-right", "portland-or": "side-left", "seattle-wa": "side-above", "detroit-mi": "side-right", "houston-tx": "side-left", "new-orleans-la": "side-right", "miami-fl": "side-left", "los-angeles-ca": "side-left", "san-francisco-ca": "side-left", "atlanta-ga": "side-left" };

function sceneRoot(s) {
  const el = $("div", { class: "abs", "data-scene": s.id, style: { left: "0px", top: "0px", width: "1920px", height: "1080px", opacity: 0 } });
  scenes.appendChild(el);
  return el;
}
function setOpacity(el, o) {
  const v = o.toFixed(3);
  if (el._o !== v) {
    el.style.opacity = v;
    el.style.visibility = o <= 0.001 ? "hidden" : "visible";
    el._o = v;
  }
}
function slideIn(el, o, dy = 18) {
  setOpacity(el, o);
  el.style.transform = `translateY(${((1 - o) * dy).toFixed(1)}px)`;
}

for (const s of segs) {
  const v = s.visual;
  const root = sceneRoot(s);
  const ls = linesOf(s.id);

  if (v.type === "headline") {
    const withMap = !!v.camera;
    if (withMap) root.appendChild($("div", { class: "abs", style: { left: "0px", top: "0px", width: "1920px", height: "1080px", background: "linear-gradient(90deg, #080E0C 0%, #080E0C 42%, rgba(8,14,12,0.85) 52%, rgba(8,14,12,0) 70%)" } }));
    const W = withMap ? 900 : 1380;
    const box = $("div", { class: "abs", style: { left: "160px", top: FLOOD ? "170px" : "190px", width: `${W}px` } });
    box.innerHTML = `<div class="label accent">${esc(v.kicker)}</div><div class="display" style="margin-top:20px">${esc(v.title).replace(/-/g, "\u2011")}</div>${v.source ? `<div class="body subtle" style="margin-top:24px">${esc(v.source)}</div>` : ""}`;
    root.appendChild(box);
    const tiles = [];
    const tileTop = () => box.offsetTop + box.offsetHeight + 56;
    if (FLOOD) {
      const alerts = segs.find((x) => x.visual.type === "alerts")?.visual;
      const legend = (alerts?.alertLegend ?? []).slice(0, 3);
      const tw = Math.floor((W - 24 * (legend.length - 1)) / Math.max(1, legend.length));
      legend.forEach((a, i) => {
        const card = $("div", { class: "card", style: { left: `${160 + i * (tw + 24)}px`, top: "600px", width: `${tw}px`, height: "184px", padding: "24px 28px" } });
        card.innerHTML = `<div style="position:absolute;left:0;top:0;bottom:0;width:6px;border-radius:16px 0 0 16px;background:${a.color}"></div><div class="display" style="font-size:88px;line-height:96px">${a.n}</div><div class="h3" style="margin-top:12px">${esc(a.n === 1 ? a.event : a.event.replace(/Watch$/, "Watches").replace(/Warning$/, "Warnings"))}</div>`;
        root.appendChild(card);
        tiles.push(card);
      });
    } else {
      (v.rundown ?? []).forEach((r, i) => {
        const cols = withMap ? 2 : 4;
        const tw = withMap ? 438 : 306;
        const card = $("div", { class: "card", style: { left: `${160 + (i % cols) * (tw + 24)}px`, top: `${640 + Math.floor(i / cols) * 104}px`, width: `${tw}px`, height: "84px", padding: "18px 24px" } });
        card.innerHTML = `<div class="label subtle">${String(i + 1).padStart(2, "0")}</div><div class="h3" style="margin-top:6px">${esc(r)}</div>`;
        root.appendChild(card);
        tiles.push(card);
      });
    }
    const cue = FLOOD ? ls[1] ?? ls[0] : { startMs: s.startMs + 1400 };
    R[s.id] = (t) => {
      const o = segEnv(t, s);
      setOpacity(root, o);
      box.style.transform = `translateY(${((1 - ENTER(ramp(t, s.startMs, 700))) * 24).toFixed(1)}px)`;
      const top = tileTop();
      tiles.forEach((c, i) => {
        if (!FLOOD) c.style.top = `${top + Math.floor(i / (withMap ? 2 : 4)) * 104}px`;
        else c.style.top = `${top}px`;
        slideIn(c, ENTER(ramp(t, cue.startMs + i * 140, 500)));
      });
    };
  }

  if (v.type === "highs") {
    const head = $("div", { class: "abs", style: { left: "96px", top: "88px", width: "460px" } });
    head.innerHTML = `<div class="label accent">NWS point forecasts</div><div class="h1" style="margin-top:12px">${esc(plan.weekday)} highs</div><div class="body subtle" style="margin-top:8px">Degrees Fahrenheit, each city's own local day</div>`;
    root.appendChild(head);
    const legend = $("div", { class: "card", style: { left: "96px", top: "760px", width: "420px", height: "120px", padding: "20px 24px" } });
    legend.innerHTML = `<div class="label subtle">Temperature scale °F</div><div class="row" style="margin-top:14px">${TEMP.map(([k, c]) => `<div style="flex:1;height:12px;background:${c}"></div>`).join("")}</div><div class="row mono subtle" style="margin-top:8px;font-size:13px;justify-content:space-between">${["-20", "20", "60", "80", "110"].map((x) => `<span>${x}</span>`).join("")}</div>`;
    root.appendChild(legend);
    const chips = v.items.map((h) => {
      const c = $("div", { class: `chip ${LABEL_SIDE[h.id] ?? ""}` }, `<span class="v" style="background:${tempColor(h.high)}">${h.high}°</span><span class="n">${esc(h.city)}</span>`);
      pins.appendChild(c);
      return { h, c };
    });
    const order = [...chips].sort((a, b) => a.h.x - b.h.x);
    R[s.id] = (t, cam) => {
      const o = segEnv(t, s);
      setOpacity(root, o);
      const l = lineAt(t, s.id);
      const focus = l?.focus ?? null;
      order.forEach(({ h, c }, i) => {
        const appear = ENTER(ramp(t, s.startMs + 300 + i * 45, 380));
        const [x, y] = toScreen(cam, h.x, h.y);
        const on = !focus || focus.includes(h.id);
        const sc = focus && on ? 1.16 : 1;
        c.style.left = `${x.toFixed(1)}px`;
        c.style.top = `${y.toFixed(1)}px`;
        c.style.transform = `translate(-50%,-50%) scale(${(sc * (0.85 + 0.15 * appear)).toFixed(3)})`;
        setOpacity(c, o * appear);
        const dim = on ? "none" : "saturate(0.2) brightness(0.55)";
        if (c._f !== dim) { c.style.filter = dim; c._f = dim; }
      });
    };
  }

  if (v.type === "outlook") {
    const card = $("div", { class: "card", style: { left: "96px", top: "88px", width: "460px", padding: "28px" } });
    card.innerHTML = `<div class="label accent">SPC Day ${v.day} Convective Outlook</div><div class="h2" style="margin-top:10px">${esc(plan.weekday)}'s severe risk</div>
      <div style="margin-top:20px">${v.ladder
        .map((l) => `<div class="row h3" style="height:40px;opacity:${l.present ? 1 : 0.36}"><span class="swatch" style="background:${l.fill};width:18px;height:18px"></span>${esc(l.name)}${l.present ? "" : `<span class="body subtle" style="margin-left:auto">none</span>`}</div>`)
        .join("")}</div>
      ${v.summary ? `<div style="height:1px;background:#262D2B;margin:20px 0"></div><div class="label subtle">SPC summary</div><div class="h3" style="margin-top:8px">${esc(v.summary)}</div>` : ""}
      ${v.issuedLine ? `<div class="body subtle" style="margin-top:12px">Issued ${esc(v.issuedLine)}</div>` : ""}`;
    root.appendChild(card);
    R[s.id] = (t) => slideIn(root, segEnv(t, s), 0) || slideIn(card, segEnv(t, s));
  }

  if (v.type === "bigpicture" || v.type === "rainfall" || v.type === "alerts") {
    const top = $("div", { class: "card", style: { left: "96px", top: "88px", width: "600px", padding: "28px" } });
    const quote = $("div", { class: "card", style: { left: "96px", width: "600px", padding: "28px" } });
    const legend = $("div", { class: "card", style: { left: "96px", width: "600px", padding: "22px 28px" } });
    const ladderEro = ["Marginal (At Least 5%)", "Slight (At Least 15%)", "Moderate (At Least 40%)", "High (At Least 70%)"];
    const eroColors = { Marginal: "#38A800", Slight: "#FFFE00", Moderate: "#F50000", High: "#FF69C5" };
    let quoteLines = [];
    if (v.type === "bigpicture") {
      top.innerHTML = `<div class="label accent">WPC Short Range Forecast Discussion</div><div class="body subtle" style="margin-top:6px">Issued ${esc(v.issuedLine ?? "")}</div>`;
      legend.innerHTML = `<div class="label subtle">On the map</div>${(v.eroLegend ?? []).map((e) => `<div class="row body" style="height:30px;margin-top:4px"><span class="swatch" style="background:transparent;border:2px dashed ${e.fill}"></span>WPC Excessive Rainfall: ${esc(e.name)}</div>`).join("")}${(v.alertLegend ?? []).map((a) => `<div class="row body" style="height:30px"><span class="swatch" style="background:${a.color}"></span>${esc(a.event)}<span class="mono subtle" style="margin-left:auto">${a.n}</span></div>`).join("")}`;
      quoteLines = linesOf(s.id).filter((l) => l.quote);
    } else if (v.type === "rainfall") {
      const present = new Set((v.eroLegend ?? []).map((e) => e.name));
      top.innerHTML = `<div class="label accent">WPC Day ${v.day} Excessive Rainfall Outlook</div><div class="h2" style="margin-top:10px">Flash flood risk, ${esc(plan.weekday)}</div><div style="margin-top:16px">${ladderEro.map((n) => `<div class="row h3" style="height:38px;opacity:${present.has(n) ? 1 : 0.36}"><span class="swatch" style="background:${eroColors[n.split(" ")[0]]};width:18px;height:18px"></span>${esc(n)}</div>`).join("")}</div><div class="body subtle" style="margin-top:10px">Valid ${esc(v.valid ?? "")}</div>`;
      quoteLines = linesOf(s.id).slice(1);
    } else {
      top.innerHTML = `<div class="label accent">NWS active alerts</div><div class="h2" style="margin-top:10px">Flood alerts, ${esc(plan.weekday)}</div><div style="margin-top:16px">${(v.alertLegend ?? []).map((a) => `<div class="row h3" style="height:38px"><span class="swatch" style="background:${a.color};width:18px;height:18px"></span>${esc(a.event)}<span class="mono" style="margin-left:auto;font-size:20px">${a.n}</span></div>`).join("")}</div><div class="body subtle" style="margin-top:10px">Official NWS colours · counts at render time</div>`;
      quoteLines = linesOf(s.id).filter((l) => l.alerts?.length);
    }
    root.appendChild(top);
    if (v.type === "bigpicture") root.appendChild(legend);
    root.appendChild(quote);
    let lastQ = null;
    R[s.id] = (t) => {
      const o = segEnv(t, s);
      setOpacity(root, o);
      top.style.transform = `translateY(${((1 - o) * 18).toFixed(1)}px)`;
      const topH = top.offsetHeight;
      // The card belongs to the line being spoken: it comes in with a quote line and goes out
      // when a line that is not a quote starts, so a quote never lingers over other lines.
      // Stateless (frames may be captured in any order): the card shows the current line if it
      // is a quote; otherwise the quote line just before it fades out over 350 ms.
      const segLs = linesOf(s.id);
      const ci = segLs.reduce((c, l, i) => (t >= l.startMs - 300 ? i : c), -1);
      const cur = segLs[ci] ?? null;
      const showQ = !!cur && quoteLines.includes(cur);
      const prevQ = !showQ && ci > 0 && quoteLines.includes(segLs[ci - 1]) ? segLs[ci - 1] : null;
      const ql = showQ ? cur : prevQ;
      if (ql !== lastQ) {
        lastQ = ql;
        if (ql && v.type === "alerts") {
          const ids = new Set(ql.alerts);
          const items = v.alertLayers.filter((a) => ids.has(a.id));
          const ev = [...new Set(items.map((a) => a.event))];
          quote.innerHTML = `<div class="label subtle">Now on the map</div><div class="h3" style="margin-top:10px">${esc(ql.text)}</div><div class="body subtle" style="margin-top:10px">${esc(ev.join(" · "))} · NWS</div>`;
        } else if (ql) {
          quote.innerHTML = `<div class="label subtle">${v.type === "bigpicture" ? "In WPC's words" : "Weather Prediction Center"}</div><div class="h3" style="margin-top:10px;font-size:22px;line-height:32px">“${esc((ql.quote ?? ql.text).replace(/^How much rain\? /, ""))}”</div>`;
        } else quote.innerHTML = "";
      }
      quote.style.top = `${88 + topH + 20}px`;
      const qo = showQ ? ENTER(ramp(t, ql.startMs - 300, 400)) : prevQ ? 1 - EXIT(ramp(t, cur.startMs - 300, 350)) : 0;
      // The legend slides up into the card's place as the card leaves.
      legend.style.top = `${Math.max(88 + topH + 20 + (quote.offsetHeight + 20) * qo, 0)}px`;
      slideIn(quote, qo, 12);
      legend.style.visibility = legend.offsetTop + legend.offsetHeight > 930 ? "hidden" : "visible";
      if (v._alertEls) {
        const al = lineAt(t, s.id);
        const ids = al?.alerts ? new Set(al.alerts) : null;
        for (const [id, els] of Object.entries(v._alertEls)) for (const p of els) p.setAttribute("opacity", !ids || ids.has(id) ? 1 : 0.3);
      }
    };
  }

  if (v.type === "rivers") {
    // "Withlacoochee River near Quitman": the river on one line, the gauge's place under it, never wrapped.
    const fit = (text, max, width) => Math.min(max, Math.floor(width / (text.length * 0.52)));
    const riverTitle = (name) => {
      const m = String(name).match(/^(.*?)\s+((?:near|above|below|at|in)\s.+)$/i);
      const river = m ? m[1] : name;
      const place = m ? m[2] : "";
      return `<div class="h1" style="margin-top:12px;white-space:nowrap;font-size:${fit(river, 48, 536)}px">${esc(river)}</div>${place ? `<div class="h2 muted" style="margin-top:4px;white-space:nowrap;font-size:${fit(place, 32, 536)}px">${esc(place)}</div>` : ""}`;
    };
    const card = $("div", { class: "card", style: { left: "96px", top: "88px", width: "600px", height: "760px", padding: "32px" } });
    root.appendChild(card);
    const marker = $("div", { class: "citydot" });
    pins.appendChild(marker);
    let last = null;
    R[s.id] = (t, cam) => {
      const o = segEnv(t, s);
      setOpacity(root, o);
      const l = lineAt(t, s.id);
      const g = v.gauges.find((x) => x.id === l?.alert) ?? v.gauges[0];
      if (g !== last) {
        last = g;
        const st = parseFloat(g.stage);
        const fl = parseFloat(g.flood);
        const cr = g.crest ? parseFloat(g.crest) : null;
        const top = Math.max(st, fl, cr ?? 0) * 1.08;
        const bottom = Math.min(st, fl) * 0.8;
        const y = (val) => 300 - ((val - bottom) / (top - bottom)) * 300;
        card.innerHTML = `<div class="label" style="color:${g.color}">Flood Warning · NWS</div>
          ${riverTitle(g.river)}
          <div class="body subtle" style="margin-top:8px">${esc(g.endsLocal ? `In effect until ${g.endsLocal}` : "In effect until further notice")}</div>
          <div style="position:relative;margin-top:36px;height:300px">
            <div style="position:absolute;left:0;top:0;width:64px;height:300px;border-radius:8px;background:#151C1A;border:1px solid #262D2B;overflow:hidden">
              <div style="position:absolute;left:0;right:0;bottom:0;height:${(300 - y(st)).toFixed(0)}px;background:${g.color};opacity:.9"></div>
            </div>
            <div style="position:absolute;left:76px;top:${y(fl).toFixed(0) - 1}px;width:440px;border-top:2px dashed #C5CCCA"></div>
            <div class="body muted" style="position:absolute;left:92px;top:${(y(fl) + 6).toFixed(0)}px">Flood stage <span class="mono">${esc(g.flood)}</span></div>
            <div class="h3" style="position:absolute;left:92px;top:${(y(st) - 34).toFixed(0)}px">River stage <span class="mono">${esc(g.stage)}</span></div>
          </div>
          ${g.crest ? `<div class="row body" style="margin-top:28px"><span class="subtle">Forecast crest</span><span class="mono" style="margin-left:auto">${esc(g.crest)}</span></div>` : ""}
          <div class="body subtle" style="position:absolute;left:32px;bottom:28px">Readings quoted from the NWS Flood Warning</div>`;
      }
      const [x, yy] = toScreen(cam, g.x, g.y);
      marker.style.left = `${x.toFixed(1)}px`;
      marker.style.top = `${yy.toFixed(1)}px`;
      setOpacity(marker, o);
      card.style.transform = `translateY(${((1 - o) * 18).toFixed(1)}px)`;
      if (v._gEls) v._gEls.forEach((p, i) => p.setAttribute("opacity", v.gauges[i] === g ? 1 : 0.35));
    };
  }

  if (v.type === "cities") {
    const card = $("div", { class: "card", style: { left: "96px", top: "120px", width: "560px", padding: "36px" } });
    root.appendChild(card);
    const dots = v.cities.map((c) => {
      const d = $("div", { class: "citydot" });
      const ring = $("div", { class: "cityring" });
      const tag = $("div", { class: "citytag" }, esc(c.city));
      pins.appendChild(ring);
      pins.appendChild(d);
      pins.appendChild(tag);
      return { c, d, ring, tag };
    });
    const cityLines = ls.filter((l) => l.city);
    let last = null;
    const fill = (c) => {
      const d = c.day;
      card.innerHTML = `<div class="label subtle">${esc(c.name)} · ${esc(c.zone ?? "")}</div>
        <div class="h1" style="margin-top:10px">${esc(c.city)}</div>
        <div class="body subtle" style="margin-top:4px">${esc(d.dayName)}, ${esc(plan.dateLong.split(", ")[1])}</div>
        <div class="row" style="margin-top:40px;gap:28px">${icon(d.icon, 112, "#FFFFFF", 1.25)}
          <div><div class="display">${d.high}°</div><div class="label subtle">High</div></div>
          ${d.low != null ? `<div style="margin-left:8px"><div class="h1 muted" style="margin-top:24px">${d.low}°</div><div class="label subtle" style="margin-top:22px">Low ${esc(d.dayName)} night</div></div>` : ""}
        </div>
        <div class="h2" style="margin-top:36px;white-space:nowrap;${d.condition.length > 26 ? `font-size:${Math.min(28, Math.floor(486 / (d.condition.length * 0.5)))}px;line-height:40px` : ""}">${esc(d.condition)}</div>
        <div style="height:1px;background:#262D2B;margin:28px 0 8px"></div>
        <div class="row body" style="height:44px"><span class="subtle">Chance of precipitation</span><span class="mono" style="margin-left:auto;font-size:20px">${d.pop != null ? `${d.pop}%` : "—"}</span></div>
        ${d.wind ? `<div class="row body" style="height:44px"><span class="subtle">Wind</span><span class="mono" style="margin-left:auto;font-size:20px">${esc(d.wind)}</span></div>` : ""}
        <div class="body subtle" style="margin-top:28px">Source: NWS ${esc(c.office ?? "")} point forecast · times in ${esc(c.zone ?? "")}</div>`;
    };
    R[s.id] = (t, cam) => {
      const o = segEnv(t, s);
      setOpacity(root, o);
      const l = cityLines.reduce((cur, x) => (t >= x.startMs - 450 ? x : cur), null) ?? cityLines[0];
      const c = v.cities.find((x) => x.id === l?.city) ?? v.cities[0];
      if (c !== last) {
        last = c;
        fill(c);
      }
      const swap = l ? ENTER(ramp(t, l.startMs - 450, 450)) : 1;
      const first = l === cityLines[0];
      card.style.opacity = (first ? 1 : 0.25 + 0.75 * swap).toFixed(3);
      card.style.transform = `translateY(${((1 - o) * 18 + (first ? 0 : (1 - swap) * 10)).toFixed(1)}px)`;
      for (const x of dots) {
        const [sx, sy] = toScreen(cam, x.c.x, x.c.y);
        const on = x.c === c;
        for (const el of [x.d, x.ring, x.tag]) setOpacity(el, o * (on ? 1 : el === x.d ? 0.45 : 0));
        x.d.style.left = `${sx.toFixed(1)}px`;
        x.d.style.top = `${sy.toFixed(1)}px`;
        x.tag.style.left = `${(sx + 18).toFixed(1)}px`;
        x.tag.style.top = `${(sy - 14).toFixed(1)}px`;
        const rp = ((t - (l?.startMs ?? 0)) % 2400) / 2400;
        const rr = 10 + 26 * EASE(rp);
        x.ring.style.left = `${(sx - rr).toFixed(1)}px`;
        x.ring.style.top = `${(sy - rr).toFixed(1)}px`;
        x.ring.style.width = x.ring.style.height = `${(2 * rr).toFixed(1)}px`;
        if (on) x.ring.style.opacity = (o * (1 - rp) * 0.9).toFixed(3);
      }
    };
  }

  if (v.type === "fiveday") {
    const n = v.days;
    // The card has no side or bottom padding: each row carries its own, so the active row's highlight
    // bleeds to the card edges, the mint bar sits flush on its left, and overflow keeps the corner radius.
    const board = $("div", { class: "card", style: { left: "96px", top: "80px", width: "1464px", padding: "28px 0 0", overflow: "hidden" } });
    const colW = (1464 - 64 - 360) / n;
    const head = `<div class="row" style="height:56px;padding:0 32px"><div style="width:360px"><div class="label accent">${n}-day forecast</div><div class="body subtle" style="margin-top:4px">High / low °F · local days</div></div>${v.cities[0].days.map((d) => `<div class="h3 muted" style="width:${colW}px;text-align:center">${esc(d.dayShort)}</div>`).join("")}</div>`;
    const rows = v.cities
      .map(
        (c) => `<div class="row" data-row="${c.id}" style="height:96px;padding:0 32px;border-top:1px solid #262D2B;position:relative">
          <div class="rowbar" style="position:absolute;left:0;top:0;bottom:0;width:4px;background:#4ADB94;opacity:0"></div>
          <div style="width:360px"><div class="h2">${esc(c.city)}</div><div class="label subtle" style="margin-top:2px">${esc(c.state)} · ${esc(c.zone ?? "")}</div></div>
          ${c.days.map((d) => `<div class="row" style="width:${colW}px;justify-content:center;gap:14px">${icon(d.icon, 36, "#C5CCCA", 1.5)}<div><span class="h2">${d.high}°</span><span class="h3 subtle" style="margin-left:8px">${d.low != null ? `${d.low}°` : ""}</span></div></div>`).join("")}
        </div>`,
      )
      .join("");
    board.innerHTML = head + rows;
    root.appendChild(board);
    const rowEls = [...board.querySelectorAll("[data-row]")];
    R[s.id] = (t) => {
      const o = segEnv(t, s);
      setOpacity(root, o);
      board.style.transform = `translateY(${((1 - o) * 18).toFixed(1)}px)`;
      const l = lineAt(t, s.id);
      rowEls.forEach((r, i) => {
        const a = ENTER(ramp(t, s.startMs + 200 + i * 90, 400));
        const on = l?.city === r.dataset.row;
        r.style.opacity = (a * (l?.city && !on ? 0.5 : 1)).toFixed(3);
        r.style.background = on ? "#151C1A" : "transparent";
        r.querySelector(".rowbar").style.opacity = on ? 1 : 0;
      });
    };
  }

  if (v.type === "safety") {
    const box = $("div", { class: "abs", style: { left: "160px", top: "200px", width: "1380px" } });
    box.innerHTML = `<div class="row" style="gap:40px">${icon("hazards/flood", 128, "#FFFFFF", 1.25)}<div><div class="label accent">Flood safety · NWS</div><div class="display" style="margin-top:12px">Turn around, don't drown</div></div></div>`;
    root.appendChild(box);
    const items = ls.slice(1).map((l, i) => {
      const c = $("div", { class: "card", style: { left: "160px", top: `${520 + i * 112}px`, width: "1300px", height: "92px", padding: "0 32px", display: "flex", alignItems: "center" } }, `<div class="h3" style="font-size:24px;line-height:32px">${esc(l.text)}</div>`);
      root.appendChild(c);
      return { c, l };
    });
    const src = $("div", { class: "abs body subtle", style: { left: "160px", top: "880px" } }, "Source: National Weather Service, Turn Around Don't Drown");
    root.appendChild(src);
    R[s.id] = (t) => {
      setOpacity(root, segEnv(t, s));
      items.forEach(({ c, l }) => slideIn(c, ENTER(ramp(t, l.startMs - 200, 450))));
    };
  }

  if (v.type === "endcard") {
    const art = $("canvas", { width: 1920, height: 1080, class: "abs", style: { left: "0px", top: "0px" } });
    root.appendChild(art);
    const ctx = art.getContext("2d");
    ctx.fillStyle = "#011B16";
    ctx.fillRect(0, 0, 1920, 1080);
    dotMatrix(ctx, 0);
    const box = $("div", { class: "abs", style: { left: "0px", top: "300px", width: "1920px", textAlign: "center" } });
    box.innerHTML = `<div class="row" style="justify-content:center;gap:32px">${markFull(144)}<div style="font-weight:300;font-size:112px;line-height:120px">Derecho</div></div>
      <div class="h2 muted" style="margin-top:36px">Free, calm, live weather</div>
      <div style="margin-top:44px;display:inline-flex;align-items:center;gap:12px;height:64px;padding:0 36px;border-radius:32px;background:#4ADB94;color:#080E0C;font-weight:500;font-size:24px">Subscribe <span style="font-weight:400;opacity:.75">@DerechoWX</span></div>
      <div class="body subtle" style="margin-top:56px">Data: National Weather Service · ${FLOOD ? "" : "Storm Prediction Center · "}Weather Prediction Center · Borders: US Census Bureau</div>`;
    root.appendChild(box);
    R[s.id] = (t) => {
      setOpacity(root, ENTER(ramp(t, s.startMs, 600)));
      // The end card holds a long time: the matrix keeps breathing so the picture never freezes.
      ctx.fillStyle = "#011B16";
      ctx.fillRect(0, 0, 1920, 1080);
      dotMatrix(ctx, (t - s.startMs) / 1000);
      box.style.transform = `translateY(${((1 - ENTER(ramp(t, s.startMs + 150, 700))) * 24).toFixed(1)}px)`;
    };
  }
}

// Dot-matrix art (brand cover style: square, single-size cells, mint on forest).
function dotMatrix(ctx, phase, { reveal = 1, cx = 960, cy = 540 } = {}) {
  const pitch = 24;
  const cell = 16;
  for (let r = 0; r < 45; r++) {
    for (let c = 0; c < 80; c++) {
      const x = c * pitch + 4;
      const y = r * pitch + 4;
      const u = Math.abs(x - cx) / 960;
      const v = Math.abs(y - cy) / 540;
      const edge = Math.max(u * 1.05, v * 0.9);
      const n = hash(Math.floor(c / 3), Math.floor(r / 3), 11) * 0.5 + hash(c, r, 5) * 0.5;
      let a = clamp((edge - 0.55) / 0.45) * (0.35 + 0.65 * n);
      const d = Math.hypot((x - cx) / 960, (y - cy) / 540);
      a *= clamp((reveal * 1.6 - d) / 0.25);
      a *= 0.75 + 0.25 * Math.sin(phase * 2.2 + c * 0.21 + r * 0.17);
      if (a < 0.05) continue;
      ctx.globalAlpha = a * 0.55;
      ctx.fillStyle = "#4ADB94";
      ctx.fillRect(x, y, cell, cell);
    }
  }
  ctx.globalAlpha = 1;
}

// ---------------------------------------------------------------- intro
const intro = document.getElementById("intro");
const introCanvas = $("canvas", { width: 1920, height: 1080, class: "abs", style: { left: "0px", top: "0px" } });
intro.appendChild(introCanvas);
const ictx = introCanvas.getContext("2d");
const lockup = $("div", { class: "abs", style: { left: "0px", top: "0px", width: "1920px", height: "1080px", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center" } });
lockup.innerHTML = `<div class="row" style="gap:36px">${markFull(151)}<div style="font-weight:300;font-size:112px;line-height:120px;letter-spacing:-0.01em">Derecho</div></div><div class="h2 muted lock-sub" style="margin-top:40px">${esc(FLOOD ? "East Coast flooding" : "Daily forecast")} · ${esc(plan.dateLong.replace(/, \d{4}$/, ""))}</div>`;
intro.appendChild(lockup);
const lockSub = lockup.querySelector(".lock-sub");
const HIT = plan.sting.hitMs;
const INTRO_OUT = (segs[1]?.startMs ?? 5000) - 100;
function renderIntro(t) {
  const o = 1 - EXIT(ramp(t, INTRO_OUT - 500, 600));
  setOpacity(intro, o);
  if (o <= 0) return;
  ictx.fillStyle = "#011B16";
  ictx.fillRect(0, 0, 1920, 1080);
  // Riser: the matrix fills in from the edges, then breathes after the hit.
  const reveal = t < HIT ? 0.15 + 0.85 * EASE(ramp(t, 0, HIT)) : 1 + 0.08 * ENTER(ramp(t, HIT, 900));
  dotMatrix(ictx, t / 1000, { reveal });
  const k = ramp(t, HIT - 60, 700);
  const sc = 1.12 - 0.12 * ENTER(k);
  lockup.style.opacity = ENTER(ramp(t, HIT - 60, 220)).toFixed(3);
  lockup.style.transform = `scale(${sc.toFixed(4)})`;
  lockSub.style.opacity = ENTER(ramp(t, HIT + 500, 500)).toFixed(3);
}

// ---------------------------------------------------------------- chrome: bug, lower third, attribution, crew
const chrome = document.getElementById("chrome");
const dateTag = $("div", { id: "dateTag" }, `<div class="label subtle">${esc(FLOOD ? "East Coast flooding" : "Daily forecast")} · ${esc(plan.dateLong.replace(/, \d{4}$/, ""))}</div>`);
chrome.appendChild(dateTag);
const lt = $("div", { id: "lt" }, `<div class="bar"></div><div class="tile">${icon("broadcast/forecast", 24)}</div><div class="head"></div><div class="meta"></div>`);
chrome.appendChild(lt);
const ltHead = lt.querySelector(".head");
const ltMeta = lt.querySelector(".meta");
const ltTile = lt.querySelector(".tile");
const bug = $("div", { id: "bug" }, `${markSmall(40)}<div class="word">Derecho</div>`);
chrome.appendChild(bug);
const bugWord = bug.querySelector(".word");
const attrib = $("div", { id: "attrib", class: "label" }, FLOOD ? "Data: NWS · WPC · Borders: US Census Bureau" : "Data: NWS · SPC · WPC · Borders: US Census Bureau");
chrome.appendChild(attrib);

const TOPIC_ICON = { highs: "basics/thermometer", outlook: "severe/thunderstorm", big_picture: "broadcast/forecast", alerts: "map/warning-polygon", rivers: "hazards/flood", rainfall: "precipitation/heavy-rain", cities: "broadcast/forecast", five_day: "broadcast/forecast", safety: "hazards/flood", cold_open: "broadcast/forecast" };

// Crew (Figma Crew 46:15203 via lib/overlays/crew-art.json). The soft rim glow is the voice visualizer; the disc never scales.
function crewSvg(who) {
  const a = CREW;
  const orbKey = who;
  const id = `crew-${who}`;
  const stops = a.orbStops[orbKey].map((s) => `<stop offset="${s.offset}" stop-color="${s.color}"/>`).join("");
  const rim = a.rim.stops[orbKey];
  const eyes = (face) =>
    a.eyes[who][face]
      .map((el) => `<${el.tag} ${Object.entries(el.attrs).map(([k, v]) => `${k}="${v}"`).join(" ")}/>`)
      .join("");
  return `<svg width="200" height="200" viewBox="0 0 ${a.frame} ${a.frame}" overflow="visible">
    <defs><radialGradient id="${id}-orb" cx="${a.gradient.cx}" cy="${a.gradient.cy}" r="${a.gradient.r}" gradientUnits="userSpaceOnUse">${stops}</radialGradient>
    <linearGradient id="${id}-glow" x1="128" y1="27" x2="128" y2="229" gradientUnits="userSpaceOnUse"><stop stop-color="${rim[0]}"/><stop offset="1" stop-color="${rim[1]}"/></linearGradient>
    <filter id="${id}-blur" x="-20%" y="-20%" width="140%" height="140%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${a.rim.blur}"/></filter></defs>
    <circle cx="${a.disc.cx}" cy="${a.disc.cy}" r="${a.disc.r}" fill="${a.disc.fill}"/>
    <circle class="glow" cx="${a.disc.cx}" cy="${a.disc.cy}" r="${a.rim.out}" fill="url(#${id}-glow)" filter="url(#${id}-blur)" opacity="0"/>
    <circle cx="${a.orb.cx}" cy="${a.orb.cy}" r="${a.orb.r}" fill="url(#${id}-orb)"/>
    <g class="eyes" data-cy="${a.eyeCy}">${eyes("neutral")}</g>
  </svg>`;
}
const crew = {};
for (const who of ["gale", "cheif"]) {
  const el = $("div", { class: "crew" }, crewSvg(who));
  chrome.appendChild(el);
  crew[who] = { el, glow: el.querySelector(".glow"), eyes: el.querySelector(".eyes") };
}
const cheifWindows = segs
  .map((s) => {
    const cl = linesOf(s.id).filter((l) => l.speaker === "cheif");
    return cl.length ? { a: cl[0].startMs - 900, b: cl[cl.length - 1].endMs + 1200 } : null;
  })
  .filter(Boolean);

function renderChrome(t, f) {
  const s = segAt(t);
  const afterIntro = ENTER(ramp(t, INTRO_OUT - 300, 600));
  // Lower third.
  const L = plan.lowerThirds.find((x) => t >= x.startMs - 50 && t < x.endMs + 450) ?? null;
  let ltOpen = 0;
  if (L) {
    const open = EASE(ramp(t, L.startMs, 450));
    const close = EXIT(ramp(t, L.endMs, 400));
    ltOpen = open * (1 - close);
    if (lt._seg !== `${L.seg}:${L.speaker}`) {
      lt._seg = `${L.seg}:${L.speaker}`;
      ltHead.textContent = L.title;
      const name = L.speaker === "cheif" ? "Cheif" : "Gale";
      ltMeta.innerHTML = `<span class="dot" style="background:${L.speaker === "cheif" ? "#4ADB94" : "#4A98DB"}"></span>${name} · Derecho`;
      ltTile.innerHTML = icon(TOPIC_ICON[L.seg] ?? "broadcast/forecast", 24);
    }
    lt.style.clipPath = `inset(0 ${((1 - ltOpen) * 100).toFixed(2)}% 0 0 round 12px)`;
    const textO = clamp((ltOpen - 0.55) / 0.45);
    ltHead.style.opacity = ltMeta.style.opacity = textO.toFixed(3);
  }
  setOpacity(lt, L ? (ltOpen > 0.001 ? 1 : 0) : 0);
  // Bug: wordmark drops to mark only while the lower third is up.
  const endO = s.visual.type === "endcard" ? ENTER(ramp(t, s.startMs, 500)) : 0;
  setOpacity(bug, afterIntro * (1 - endO));
  bugWord.style.opacity = (1 - clamp(ltOpen * 1.6)).toFixed(3);
  setOpacity(dateTag, afterIntro * (s.visual.type === "endcard" ? 0 : 1));
  // Crew: Gale at home (x 1624, y 784; y 736 while the lower third is up), Cheif enters 24 px to the left.
  const lift = 48 * EASE(clamp(ltOpen * 1.2));
  const breathe = 2 * Math.sin((t / 4000) * Math.PI * 2);
  const endcard = s.visual.type === "endcard" ? ENTER(ramp(t, s.startMs, 500)) : 0;
  const gx = 1624;
  const gy = 784 - lift + breathe;
  crew.gale.el.style.transform = `translate(${gx}px, ${gy.toFixed(1)}px)`;
  setOpacity(crew.gale.el, afterIntro);
  const cw = cheifWindows.find((w) => t >= w.a - 600 && t <= w.b + 600);
  const cIn = cw ? Math.min(ENTER(ramp(t, cw.a - 600, 600)), 1 - EXIT(ramp(t, cw.b, 600))) : 0;
  crew.cheif.el.style.transform = `translate(${(1400 + (1 - cIn) * 60).toFixed(1)}px, ${(784 - lift - breathe).toFixed(1)}px)`;
  setOpacity(crew.cheif.el, cIn * afterIntro);
  void endcard;
  for (const who of ["gale", "cheif"]) {
    const lv = levels[who][f] ?? 0;
    crew[who].glow.setAttribute("opacity", lv.toFixed(3));
    crew[who].glow.setAttribute("r", (CREW.rim.out + (CREW.rim.coming - CREW.rim.out) * lv).toFixed(2));
    // Blink: 100 ms every 3.5-6 s, deterministic.
    const period = who === "gale" ? 4300 : 5100;
    const phase = (t + (who === "gale" ? 0 : 1700)) % period;
    const shut = phase < 100;
    const cy = CREW.eyeCy;
    crew[who].eyes.setAttribute("transform", shut ? `translate(0 ${cy}) scale(1 0.1) translate(0 ${-cy})` : "");
  }
}

// ---------------------------------------------------------------- frame
let lastMapSeg = null;
function render(t, f) {
  drawBg(t);
  const s = segAt(t);
  const cam = (MAP_ONLY && THUMB_CAM) || cameraAt(t) || { x: 960, y: 540, zoom: 1, ox: 0, oy: 0 };
  camG.setAttribute("transform", `translate(${(960 + cam.ox).toFixed(2)} ${(540 + cam.oy).toFixed(2)}) scale(${cam.zoom.toFixed(4)}) translate(${(-cam.x).toFixed(2)} ${(-cam.y).toFixed(2)})`);
  // Map visibility: on for map segments, cross-fading at boundaries.
  let mapO = 0;
  for (const x of segs) if (hasMap(x)) mapO = Math.max(mapO, env(t, x.startMs - 150, x.endMs + 250, 500, 500));
  map.style.opacity = mapO.toFixed(3);
  map.style.visibility = mapO <= 0.001 ? "hidden" : "visible";
  for (const [id, g] of Object.entries(segLayer)) {
    const x = segs.find((y) => y.id === id);
    g.setAttribute("opacity", env(t, x.startMs, x.endMs + 200, 500, 450).toFixed(3));
  }
  void lastMapSeg;
  for (const x of segs) {
    const fn = R[x.id];
    if (!fn) continue;
    if (t < x.startMs - 100 || t > x.endMs + 900) {
      const el = scenes.querySelector(`[data-scene="${x.id}"]`);
      if (el) setOpacity(el, 0);
      if (x.visual.type === "highs" || x.visual.type === "cities" || x.visual.type === "rivers") fn(Math.max(x.startMs - 1000, Math.min(t, x.endMs + 2000)), cam);
      continue;
    }
    fn(t, cam);
  }
  const labO = mapO * clamp((cam.zoom - 1.7) / 0.5);
  const avoid = [...pins.querySelectorAll(".citytag")].filter((e) => e._o && Number(e._o) > 0.5).map((e) => [parseFloat(e.style.left), parseFloat(e.style.top)]);
  for (const { l, el } of stateLabels) {
    if (labO <= 0.001) { setOpacity(el, 0); continue; }
    const [x, y] = toScreen(cam, l.x, l.y);
    el.style.left = `${x.toFixed(1)}px`;
    el.style.top = `${y.toFixed(1)}px`;
    const inside = x > 40 && x < 1880 && y > 30 && y < 1050 && !avoid.some(([ax, ay]) => Math.abs(x - ax - 50) < 140 && Math.abs(y - ay - 14) < 34);
    setOpacity(el, inside ? labO * 0.9 : 0);
  }
  renderIntro(t);
  renderChrome(t, f);
  if (MAP_ONLY) {
    for (const id of ["scenes", "chrome", "intro"]) document.getElementById(id).style.display = "none";
    for (const el of pins.children) if (!stateLabels.some((x) => x.el === el)) el.style.display = "none";
    window.__thumb = thumbReport();
  }
}

// Map-only mode (?mapOnly=1&event=<NWS event>): the thumbnail's map frame. Only the map, its
// alert layers and state names are drawn (no cards, lower third, bug or crew); the camera
// fits the story's top alert into a 875x1000 crop (the thumbnail card's 560:640 shape) and
// window.__thumb reports the crop and which alert types are actually visible inside it.
const QS = new URLSearchParams(location.search);
const MAP_ONLY = QS.get("mapOnly") === "1";
const CROP = { x: 522, y: 40, w: 876, h: 1000 };
let THUMB_CAM = null;
if (MAP_ONLY) {
  const head = segs.find((x) => x.visual.type === "headline" && segLayer[x.id]) ?? segs.find((x) => segLayer[x.id] && x.visual.alertLayers?.length);
  const els = head?.visual._alertEls ?? {};
  const want = QS.get("event");
  const pick = (head?.visual.alertLayers ?? []).filter((a) => !want || a.event === want).flatMap((a) => els[a.id] ?? []);
  let bb = null;
  for (const p of pick) {
    const b = p.getBBox();
    if (!b.width && !b.height) continue;
    bb = bb ? { x0: Math.min(bb.x0, b.x), y0: Math.min(bb.y0, b.y), x1: Math.max(bb.x1, b.x + b.width), y1: Math.max(bb.y1, b.y + b.height) } : { x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height };
  }
  const v0 = head?.visual.camera ?? { x: 960, y: 540, zoom: 1 };
  const cx = bb ? (bb.x0 + bb.x1) / 2 : v0.x;
  const cy = bb ? (bb.y0 + bb.y1) / 2 : v0.y;
  // The thumbnail's legend covers the card's top ~26%, so the alert is fitted into the part below it.
  const LEGEND_H = 260;
  const zoom = bb ? clamp(Math.min(CROP.w / ((bb.x1 - bb.x0) * 1.3), (CROP.h - LEGEND_H) / ((bb.y1 - bb.y0) * 1.25)), 1, 5) : Math.max(1.6, v0.zoom * 0.8);
  // Crop centre sits at screen (960, 540); the alert's centre sits half the legend lower.
  THUMB_CAM = { x: cx, y: cy, zoom, ox: 0, oy: bb ? LEGEND_H / 2 : 0 };
  window.__thumbSeg = head?.id ?? null;
}
function thumbReport() {
  const head = segs.find((x) => x.id === window.__thumbSeg);
  const out = { crop: CROP, events: [] };
  if (!head) return out;
  const els = head.visual._alertEls ?? {};
  const svgPt = map.createSVGPoint();
  const inv = camG.getCTM().inverse();
  const seen = new Map();
  for (const a of head.visual.alertLayers ?? []) {
    if (seen.has(a.event)) continue;
    let hit = false;
    // Sample every 3 px of the part of each polygon's screen box that falls inside the crop,
    // so even a thin Flood Warning sliver counts as visible.
    for (const p of els[a.id] ?? []) {
      const r = p.getBoundingClientRect();
      const x0 = Math.max(CROP.x, r.left), x1 = Math.min(CROP.x + CROP.w, r.right);
      const y0 = Math.max(CROP.y, r.top), y1 = Math.min(CROP.y + CROP.h, r.bottom);
      for (let x = x0 + 1; x < x1 && !hit; x += 3) for (let y = y0 + 1; y < y1 && !hit; y += 3) {
        svgPt.x = x;
        svgPt.y = y;
        if (p.isPointInFill(svgPt.matrixTransform(inv))) hit = true;
      }
      if (hit) break;
    }
    if (hit) seen.set(a.event, a.color);
  }
  out.events = [...seen].map(([event, color]) => ({ event, color }));
  return out;
}

await document.fonts.ready;
await Promise.all([...document.fonts].map((ff) => ff.load()));
window.__plan = { durationFrames: plan.durationFrames, fps: plan.fps };
window.__frame = (f) => {
  render((f * 1000) / plan.fps, f);
  return true;
};
window.__frame(0);
document.body.dataset.ready = "true";
