// Draws the standard thumbnail from thumb.json (lib/forecast/show/thumbnail.mjs thumbnailSpec).
const [spec, CREW, MARK] = await Promise.all([
  fetch("thumb.json").then((r) => r.json()),
  fetch("crew-art.json").then((r) => r.json()),
  fetch("derecho-mark-circle.svg").then((r) => r.text()),
]);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const el = (cls, html = "", style = {}) => {
  const d = document.createElement("div");
  d.className = cls;
  d.innerHTML = html;
  Object.assign(d.style, style);
  document.body.appendChild(d);
  return d;
};
// The crew orb: dark ring, gradient orb, surprised eyes. No glow.
function crewSvg(who) {
  const a = CREW;
  const id = `thumb-${who}`;
  const stops = a.orbStops[who].map((s) => `<stop offset="${s.offset}" stop-color="${s.color}"/>`).join("");
  const eyes = (a.eyes[who].surprised ?? a.eyes[who].neutral).map((e) => `<${e.tag} ${Object.entries(e.attrs).map(([k, v]) => `${k}="${v}"`).join(" ")}/>`).join("");
  return `<svg width="190" height="190" viewBox="0 0 ${a.frame} ${a.frame}"><defs><radialGradient id="${id}" cx="${a.gradient.cx}" cy="${a.gradient.cy}" r="${a.gradient.r}" gradientUnits="userSpaceOnUse">${stops}</radialGradient></defs>
    <circle cx="${a.disc.cx}" cy="${a.disc.cy}" r="${a.disc.r}" fill="${a.disc.fill}"/><circle cx="${a.orb.cx}" cy="${a.orb.cy}" r="${a.orb.r}" fill="url(#${id})"/><g>${eyes}</g></svg>`;
}

document.body.style.background = spec.bg;
el("dots", "", { backgroundImage: `radial-gradient(circle, ${spec.dots} 2.2px, transparent 2.6px)` });
el("brand", `${MARK.replace(/<svg /, '<svg class="mark" ')}<span>Derecho</span>`, { color: spec.text });
el("tag", esc(spec.tag.text), { background: spec.tag.bg, color: spec.tag.color });
const head = el("head", spec.headline.map((l) => `<div>${esc(l)}</div>`).join(""), { color: spec.text });
el("sub", spec.sub.map(esc).join("<br>"), { color: spec.text, top: `${spec.subTop}px`, fontSize: `${spec.subSize}px`, lineHeight: "1.2" });
const card = el("card", "", { backgroundImage: `url(${spec.map})` });
if (spec.legend.length) {
  const lg = document.createElement("div");
  lg.className = "legend";
  lg.innerHTML = spec.legend.map((l) => `<span><i style="background:${l.color}"></i>${esc(l.event)}</span>`).join("");
  card.appendChild(lg);
}
spec.crew.slice().reverse().forEach((who, i) => el("crew", crewSvg(who), { right: `${20 + i * 150}px` }));

await document.fonts.ready;
await Promise.all([...document.fonts].map((f) => f.load()));
// The approved headline size, shrunk only if a line would not fit the 600 px column or run into the subline.
let size = spec.headlineSize;
const lines = [...head.children];
const fits = () => lines.every((l) => l.scrollWidth <= 600) && 222 + head.scrollHeight <= spec.subTop - 24;
for (; size > 60; size -= 2) {
  lines.forEach((l) => (l.style.fontSize = `${size}px`));
  if (fits()) break;
}
// Nothing may overflow: report what does so the run fails instead of shipping a broken thumbnail.
const problems = [];
for (const n of document.querySelectorAll(".brand,.tag,.sub,.legend,.head div")) {
  const r = n.getBoundingClientRect();
  if (r.right > 1280 || r.bottom > 720 || n.scrollWidth > n.clientWidth + 1) problems.push(n.className || n.textContent);
}
const sub = document.querySelector(".sub").getBoundingClientRect();
if (sub.right > 1280 - 40 - 560 - 16) problems.push("sub runs into the card");
if (sub.bottom > 700) problems.push("sub runs off the bottom");
// The date tag keeps a clear gap (about 40 px) above the headline.
const tag = document.querySelector(".tag").getBoundingClientRect();
if (head.getBoundingClientRect().top - tag.bottom < 30) problems.push("tag too close to the headline");
window.__thumb = { size, problems };
document.body.dataset.ready = "true";
