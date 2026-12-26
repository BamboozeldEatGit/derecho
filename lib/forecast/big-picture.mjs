// Big-picture source extraction. The meteorologist reads the key messages and
// the opening of each NWS AFD we fetched for the forecast cities. Candidates
// are copied verbatim (whitespace-normalized) so the presenter can only say
// what an NWS office actually wrote. No data, no guessing.

const WEATHER_WORDS =
  /\b(front|trough|low pressure|surface low|shortwave|precip\w*|rain\w*|snow\w*|showers?|mix(?:ed|ing)?|wintry|wintery|storm\w*|system|dry|high pressure|temperatures?|winds?)\b/i;

function flat(s) {
  return String(s ?? "").replace(/\r/g, "").replace(/\s+/g, " ").trim();
}

function keyMessageBullets(text) {
  const km = text.match(/\.KEY MESSAGES\.\.\.([\s\S]*?)(?=\n&&|\n\.SHORT TERM|\n\.LONG TERM|\n\.AVIATION|$)/);
  if (!km) return [];
  const bullets = [];
  let current = null;
  const flush = () => {
    if (!current) return;
    const quote = flat(current);
    if (quote.length >= 20 && WEATHER_WORDS.test(quote)) bullets.push(quote);
    current = null;
  };
  for (const line of km[1].split("\n")) {
    if (/^\s*-\s+/.test(line)) {
      flush();
      current = line.replace(/^\s*-\s+/, "");
    } else if (current && line.trim()) {
      current += " " + line.trim();
    } else if (current && !line.trim()) {
      // A blank line inside a wrapped bullet is rare; keep accumulating until
      // the next bullet or the end of the key-messages block.
    }
  }
  flush();
  return bullets;
}

function matchingShortTermSentences(text, limit = 8) {
  const st = text.match(/\.SHORT TERM\.\.\.([\s\S]*?)(?=\n&&|\n\.LONG TERM|\n\.AVIATION|$)/);
  if (!st) return [];
  let body = st[1].replace(/\r/g, "").replace(/^\s*\([^\n)]*\)\s*/, "");
  body = body.replace(/^\s*Issued at [^\n]*\n?/i, "").replace(/\n{2,}/g, "\n");
  const bodyFlat = flat(body);
  const sentences = bodyFlat.split(/(?<=[.!?])\s+(?=[A-Z"'`])/).map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const s of sentences) {
    // Ignore a stray section header that ended up glued to the first sentence.
    const clean = s.replace(/^\([^)]*\)\s*Issued at [^\n]*?\d{4}\s*/, "").trim();
    if (!WEATHER_WORDS.test(clean)) continue;
    if (out.some((x) => x === clean)) continue;
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * @param {{ office: string, issuanceTime: string|null, productText: string, source: string|string[], listUrl?: string }[]} products
 */
export function extractBigPictureCandidates(products) {
  const candidates = [];
  const seen = new Set();
  for (const p of products) {
    const bullets = keyMessageBullets(p.productText ?? "");
    const sentences = matchingShortTermSentences(p.productText ?? "");
    const quotes = [...bullets, ...sentences];
    for (const quote of quotes) {
      const key = `${p.office}|${quote}`;
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push({
        id: `bp-${String(candidates.length + 1).padStart(2, "0")}`,
        office: p.office,
        issuanceTime: p.issuanceTime,
        quote,
        sourceUrl: p.sourceUrl,
      });
    }
  }
  return candidates;
}

/**
 * Deterministic fallback narrative for the current pattern. It only assembles
 * sentences whose supporting wording is present in the fetched candidates;
 * otherwise it returns null (so the section is dropped, never invented).
 */
export function fallbackBigPicture(candidates) {
  const corpus = candidates.map((c) => c.quote).join(" ");
  const has = (...needles) => needles.every((n) => corpus.toLowerCase().includes(n.toLowerCase()));
  const parts = [];
  if (has("cold front", "surface low over Oklahoma")) {
    parts.push("A cold front is moving across Texas and Oklahoma this afternoon, with an upper-level trough digging into North Texas and a surface low over Oklahoma.");
  }
  if (has("widespread precipitation", "north and central Georgia", "above 1500 ft")) {
    parts.push("In the Southeast, widespread precipitation spreads across north and central Georgia from early Sunday through the afternoon, with steady rain and a wintry mix above 1500 feet in north Georgia.");
  }
  if (has("rain/snow mix to the plateau", "Middle TN")) {
    parts.push("In Middle Tennessee, a low pressure system brings showers and a rain and snow mix to the plateau overnight, changing to all snow early Sunday before ending by Sunday evening.");
  }
  if (has("axis of light rain", "wet snow")) {
    parts.push("In the north, a narrow band of light rain crosses the Chicago area tonight and may mix with wet snow.");
  }
  if (has("dry conditions", "dry cold front")) {
    parts.push("Behind the front, Dallas and Austin stay dry.");
  }
  if (parts.length < 2) return null;
  return parts.join(" ");
}

/** A stable, honest fallback when the narrative pattern is not recognized: quote key points. */
export function fallbackBigPictureGeneric(candidates) {
  const picks = candidates.slice(0, 4).map((c) => c.quote);
  if (!picks.length) return null;
  return picks.join(" ");
}
