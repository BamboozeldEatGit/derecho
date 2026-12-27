// The fact registry: every number, category, condition, time and place the
// show may say or draw is registered here with the official source it came
// from. Script lines and visuals reference facts by id; anything not in the
// registry cannot be spoken or drawn (lib/forecast/show/check.mjs).

/** Digit tokens in a string, ignoring thousands commas; decimals kept whole. */
export function numberTokens(text) {
  const clean = String(text ?? "").replace(/(?<=\d),(?=\d{3}\b)/g, "");
  return [...clean.matchAll(/\d+(?:\.\d+)?/g)].map((m) => m[0]);
}

export function createRegistry() {
  const facts = new Map();
  const places = new Map();

  /**
   * @param {{ id: string, kind: string, value: any, display: string, unit?: string, label?: string,
   *   source: { product: string, url: string, field: string, quote?: string, issued?: string } , derivation?: string }} f
   */
  function add(f) {
    if (!f?.id) throw new Error("fact needs an id");
    if (!f.source?.url) throw new Error(`fact ${f.id} has no source url`);
    if (facts.has(f.id)) return f.id;
    const display = String(f.display ?? f.value ?? "");
    facts.set(f.id, { ...f, display, tokens: f.tokens ?? numberTokens(display) });
    return f.id;
  }

  function addPlace({ id, names, kind, source }) {
    if (!source?.url) throw new Error(`place ${id} has no source url`);
    const prev = places.get(id);
    if (prev) {
      for (const n of names) if (!prev.names.includes(n)) prev.names.push(n);
      return id;
    }
    places.set(id, { id, names: [...new Set(names.filter(Boolean))], kind, source });
    return id;
  }

  return {
    add,
    addPlace,
    get: (id) => facts.get(id) ?? null,
    has: (id) => facts.has(id),
    facts: () => [...facts.values()],
    places: () => [...places.values()],
    toJSON: () => ({ facts: [...facts.values()], places: [...places.values()] }),
  };
}

/** Rebuild a read-only registry from its JSON (sources.json / show-data.json). */
export function registryFromJson(json) {
  const r = createRegistry();
  for (const p of json?.places ?? []) r.addPlace(p);
  for (const f of json?.facts ?? []) r.add(f);
  return r;
}
