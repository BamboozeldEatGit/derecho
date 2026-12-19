// Derecho radar v1: the "Updated" label and the staleness rules.
// Plain JS (ESM) so the overlay and scripts/test-radar.mjs use the same code.

export const DELAYED_AFTER_SECONDS = 10 * 60; // over 10 min: delayed
export const HIDDEN_AFTER_SECONDS = 30 * 60; // over 30 min: radar hidden

/**
 * Format a frame's GRIB valid time as exactly "Updated <h:mm AM/PM> <zone>",
 * for example "Updated 4:18 PM CST".
 * @param {string | null | undefined} validTimeUtc ISO-8601 valid time from the GRIB
 * @param {string} [timeZone] IANA zone; defaults to the machine's own zone
 * @returns {string | null} null when there is no valid time to show
 */
export function formatUpdatedLabel(validTimeUtc, timeZone) {
  if (!validTimeUtc) return null;
  const d = new Date(validTimeUtc);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZoneName: "short",
    ...(timeZone ? { timeZone } : {}),
  }).formatToParts(d);
  const get = (type) => parts.find((p) => p.type === type)?.value ?? "";
  const hour = get("hour");
  const minute = get("minute");
  const dayPeriod = get("dayPeriod").toUpperCase();
  const zone = get("timeZoneName");
  if (!hour || !minute || !dayPeriod || !zone) return null;
  return `Updated ${hour}:${minute} ${dayPeriod} ${zone}`;
}

/**
 * Seconds between the GRIB valid time and now.
 * @param {string | null | undefined} validTimeUtc
 * @param {number} [nowMs]
 * @returns {number | null}
 */
export function frameAgeSeconds(validTimeUtc, nowMs = Date.now()) {
  if (!validTimeUtc) return null;
  const t = Date.parse(validTimeUtc);
  if (Number.isNaN(t)) return null;
  return Math.max(0, (nowMs - t) / 1000);
}

/**
 * Staleness state for the newest frame's age.
 * @param {number | null | undefined} ageSeconds
 * @returns {"normal" | "delayed" | "hidden" | "none"}
 */
export function radarStaleness(ageSeconds) {
  if (ageSeconds === null || ageSeconds === undefined || !Number.isFinite(ageSeconds)) return "none";
  if (ageSeconds > HIDDEN_AFTER_SECONDS) return "hidden";
  if (ageSeconds > DELAYED_AFTER_SECONDS) return "delayed";
  return "normal";
}
