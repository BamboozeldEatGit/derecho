// Text normalising before TTS, following the units-and-times skill: numbers,
// times, units, temperatures and abbreviations are written the way they are
// said. It only rewrites how things are said, never what they mean.

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

/** Integer to words (handles negatives up to the billions). */
export function intToWords(n) {
  n = Math.trunc(Number(n));
  if (!Number.isFinite(n)) return String(n);
  if (n < 0) return `minus ${intToWords(-n)}`;
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : "");
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${intToWords(n % 100)}` : ""}`;
  for (const [size, word] of [[1e9, "billion"], [1e6, "million"], [1e3, "thousand"]]) {
    if (n >= size) {
      const rest = n % size;
      return `${intToWords(Math.floor(n / size))} ${word}${rest ? ` ${intToWords(rest)}` : ""}`;
    }
  }
  return String(n);
}

/** "1.75" → "one point seven five", "1,200" → "one thousand two hundred". */
export function numberToWords(s) {
  const clean = String(s).replace(/,/g, "");
  const neg = clean.startsWith("-");
  const [i, d] = clean.replace(/^[-+]/, "").split(".");
  let out = intToWords(Number(i || "0"));
  if (d) out += ` point ${[...d].map((c) => ONES[+c]).join(" ")}`;
  return neg ? `minus ${out}` : out;
}

const ZONES = {
  CST: "Central", CDT: "Central", CT: "Central",
  EST: "Eastern", EDT: "Eastern", ET: "Eastern",
  MST: "Mountain", MDT: "Mountain", MT: "Mountain",
  PST: "Pacific", PDT: "Pacific", PT: "Pacific",
  AKST: "Alaska", AKDT: "Alaska", HST: "Hawaii", AST: "Atlantic", UTC: "U T C", Z: "U T C",
};

/** "4:45" + "PM" → "four forty-five PM"; noon and midnight by name. */
function sayTime(h, m, ampm) {
  const H = Number(h);
  const M = Number(m || 0);
  const p = ampm.replace(/\./g, "").toUpperCase();
  if (H === 12 && M === 0) return p === "PM" ? "noon" : "midnight";
  const hh = intToWords(H);
  if (M === 0) return `${hh} ${p}`;
  const mm = M < 10 ? `oh ${ONES[M]}` : intToWords(M);
  return `${hh} ${mm} ${p}`;
}

const FRACTION = { "25": "a quarter", "5": "a half", "50": "a half", "75": "three-quarters" };

/** Inches: "1.75" → "one and three-quarter inches", "0.5" → "half an inch". */
function sayInches(v) {
  const [i, d] = String(v).split(".");
  const whole = Number(i || 0);
  if (d && FRACTION[d]) {
    if (whole === 0) return d === "5" || d === "50" ? "half an inch" : `${FRACTION[d]} of an inch`;
    const frac = FRACTION[d] === "three-quarters" ? "three-quarter" : FRACTION[d] === "a half" ? "a half" : "a quarter";
    return `${intToWords(whole)} and ${frac} inches`;
  }
  const words = numberToWords(v);
  return `${words} ${Number(v) === 1 ? "inch" : "inches"}`;
}

const DIRECTIONS = {
  N: "north", NNE: "north-northeast", NE: "northeast", ENE: "east-northeast", E: "east", ESE: "east-southeast",
  SE: "southeast", SSE: "south-southeast", S: "south", SSW: "south-southwest", SW: "southwest", WSW: "west-southwest",
  W: "west", WNW: "west-northwest", NW: "northwest", NNW: "north-northwest",
};

const ABBREVIATIONS = [
  [/\bNWS\b/g, "National Weather Service"],
  [/\bA\/P\b/g, "Airport"], // NWS place lists: "Enterprise Municipal A/P" (rehearsal r7 said "A slash P")
  [/\bSPC\b/g, "Storm Prediction Center"],
  [/\bNHC\b/g, "National Hurricane Center"],
  [/\b([A-Z][a-z]+) Co\.(?=\s|,|$)/g, "$1 County"],
  [/\b([A-Z][a-z]+) Cos\.(?=\s|,|$)/g, "$1 Counties"],
  [/\b([A-Z][a-z]+) Par\.(?=\s|,|$)/g, "$1 Parish"],
  [/\bTstms?\b/gi, "thunderstorms"],
];

// Thousands commas only when three digits follow ("1,200"); a comma after a
// number ("45, New York") is punctuation and must survive for the pause.
const NUM = String.raw`-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;
const UNUM = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;

const ORD = { one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" };
/** 28 -> "twenty-eighth". */
function ordinalWords(n) {
  const w = intToWords(n);
  const m = w.match(/([a-z]+)$/);
  const last = m[1];
  const rep = ORD[last] ?? (last.endsWith("y") ? `${last.slice(0, -1)}ieth` : `${last}th`);
  return w.slice(0, w.length - last.length) + rep;
}

/**
 * Normalise text for speech.
 * @param {string} text
 * @returns {{ original: string, spoken: string }}
 */
export function normalizeForSpeech(text) {
  const original = String(text ?? "");
  let s = original;

  // Abbreviations and county names first, so later rules see words.
  for (const [re, rep] of ABBREVIATIONS) s = s.replace(re, rep);

  // Times with a zone: "4:45 PM CST", "4 PM CT", "4:45 p.m. Central".
  s = s.replace(/\b(\d{1,2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)(?:\s+(AKST|AKDT|CST|CDT|CT|EST|EDT|ET|MST|MDT|MT|PST|PDT|PT|HST|AST|UTC))?\b/g, (_, h, m, ap, z) =>
    `${sayTime(h, m, ap)}${z ? ` ${ZONES[z]}` : ""}`,
  );

  // Temperatures: "55°F", "-10°F", "55 °F", "55°".
  s = s.replace(new RegExp(String.raw`(${NUM})\s*°\s*F?\b`, "g"), (_, v) => {
    const n = Number(v.replace(/,/g, ""));
    return n < 0 ? `${numberToWords(String(-n))} below` : `${numberToWords(v)} degrees`;
  });

  // Speeds and distances.
  s = s.replace(new RegExp(String.raw`(${NUM})\s*(?:-|to)\s*(${NUM})\s*mph\b`, "gi"), (_, a, b) => `${numberToWords(a)} to ${numberToWords(b)} miles per hour`);
  s = s.replace(new RegExp(String.raw`(${NUM})\s*mph\b`, "gi"), (_, v) => `${numberToWords(v)} miles per hour`);
  s = s.replace(new RegExp(String.raw`(${NUM})\s*(?:kts?|knots)\b`, "gi"), (_, v) => `${numberToWords(v)} knots`);
  s = s.replace(new RegExp(String.raw`(${NUM})\s*(?:-|to)\s*(${NUM})\s*(?:in\.?|inches|")(?=\s|,|\.|$)`, "g"), (_, a, b) => `${numberToWords(a)} to ${sayInches(b)}`);
  s = s.replace(new RegExp(String.raw`(${NUM})\s*(?:in\.|inches|inch|")(?=\s|,|\.|$)`, "g"), (_, v) => sayInches(v));
  s = s.replace(new RegExp(String.raw`(${NUM})\s*(?:in)(?=\s+(?:of|per|an hour|rain|snow|hail)\b)`, "g"), (_, v) => sayInches(v));
  s = s.replace(new RegExp(String.raw`(${NUM})\s*mi\b\.?`, "g"), (_, v) => `${numberToWords(v)} ${Number(v) === 1 ? "mile" : "miles"}`);
  s = s.replace(new RegExp(String.raw`(${NUM})\s*ft\b\.?`, "g"), (_, v) => `${numberToWords(v)} ${Number(v) === 1 ? "foot" : "feet"}`);
  s = s.replace(new RegExp(String.raw`(${NUM})\s*%`, "g"), (_, v) => `${numberToWords(v)} percent`);

  // Directions written as compass codes (2-3 letters, or after "moving"/"from").
  s = s.replace(/\b(NNE|ENE|ESE|SSE|SSW|WSW|WNW|NNW|NE|SE|SW|NW)\b/g, (d) => DIRECTIONS[d]);
  s = s.replace(/\b(moving|from|to the)\s+([NSEW])\b/g, (_, w, d) => `${w} ${DIRECTIONS[d]}`);

  // Ranges and plain numbers last.
  s = s.replace(/\b(\d{1,3})(?:st|nd|rd|th)\b/g, (_, n) => ordinalWords(Number(n)));
  s = s.replace(new RegExp(String.raw`\b(${UNUM})\s*-\s*(${UNUM})\b`, "g"), (_, a, b) => `${numberToWords(a)} to ${numberToWords(b)}`);
  s = s.replace(new RegExp(String.raw`(^|[^\w.])(${NUM})(?![\w])`, "g"), (_, pre, v) => `${pre}${numberToWords(v)}`);

  // "Cheif" is the on-screen spelling; speech engines read it as "chafe".
  s = s.replace(/\bCheif\b/g, "Chief").replace(/\bCHEIF\b/g, "CHIEF").replace(/\bcheif\b/g, "chief");

  s = s.replace(/\s{2,}/g, " ").trim();
  return { original, spoken: s };
}

/** Split into sentences (ends at . ! ? followed by space or end). */
export function splitSentences(text) {
  const parts = String(text).match(/[^.!?]+(?:[.!?]+|$)/g) ?? [];
  return parts.map((p) => p.trim()).filter(Boolean);
}
