// Unit conversion from the API's own unitCode (wmoUnit:/unit: codes).
// Keeps the original value and adds the converted one. Factors match the
// units-and-times skill.

const RULES = {
  degC: { unit: "°F", f: (v) => (v * 9) / 5 + 32, digits: 1 },
  degF: { unit: "°F", f: (v) => v, digits: 1 },
  "km_h-1": { unit: "mph", f: (v) => v * 0.621371, digits: 1 },
  "m_s-1": { unit: "mph", f: (v) => v * 2.23694, digits: 1 },
  kn: { unit: "mph", f: (v) => v * 1.15078, digits: 1 },
  Pa: { unit: "inHg", f: (v) => v * 0.0002953, digits: 2 },
  hPa: { unit: "inHg", f: (v) => v * 0.02953, digits: 2 },
  mm: { unit: "in", f: (v) => v / 25.4, digits: 2 },
  cm: { unit: "in", f: (v) => v / 2.54, digits: 2 },
  percent: { unit: "%", f: (v) => v, digits: 0 },
  "degree_(angle)": { unit: "°", f: (v) => v, digits: 0 },
};

const LENGTH = {
  // metres: visibility and distances in miles, heights in feet
  visibility: { unit: "mi", f: (v) => v / 1609.34, digits: 2 },
  height: { unit: "ft", f: (v) => v * 3.28084, digits: 0 },
};

function round(v, digits) {
  const p = 10 ** digits;
  return Math.round(v * p) / p;
}

/**
 * Convert an API quantity { value, unitCode }.
 * @param {{ value: number | null, unitCode?: string, qualityControl?: string } | null | undefined} q
 * @param {"visibility" | "height"} [lengthAs] how to read metres
 * @returns {{ value: number | null, unitCode: string | null, converted: { value: number | null, unit: string } | null }}
 */
export function convertQuantity(q, lengthAs = "visibility") {
  if (!q || typeof q !== "object") return { value: null, unitCode: null, converted: null };
  const unitCode = q.unitCode ?? null;
  const value = typeof q.value === "number" && Number.isFinite(q.value) ? q.value : null;
  const code = unitCode ? unitCode.replace(/^(wmoUnit|unit|nwsUnit):/, "") : "";
  const rule = code === "m" ? LENGTH[lengthAs] : RULES[code];
  if (!rule) return { value, unitCode, converted: null };
  return {
    value,
    unitCode,
    converted: { value: value === null ? null : round(rule.f(value), rule.digits), unit: rule.unit },
  };
}
