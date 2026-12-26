// Calendar helpers for the pre-recorded forecast. Plain ESM so the CLI,
// Next render data and the tests can share them.
//
// A forecast date is a YYYY-MM-DD calendar date chosen by the user. NWS
// periods carry their own local startTime and the point's IANA timeZone; a
// city's forecast day is the date of that period's startTime in THAT city's
// own time zone (so Dallas and Atlanta can never be shifted by the server's
// zone).

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(value) {
  if (!ISO_DATE.test(String(value ?? ""))) return false;
  const [y, m, d] = String(value).split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

export function assertIsoDate(value) {
  if (!isIsoDate(value)) throw new Error(`Expected a YYYY-MM-DD date, got ${JSON.stringify(value)}`);
  return value;
}

/** Add calendar days to a YYYY-MM-DD date without involving any local zone. */
export function addDaysIso(date, n) {
  assertIsoDate(date);
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + Number(n)));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

/** The next `count` forecast dates, beginning with `date`. */
export function forecastDates(date, count = 3) {
  return Array.from({ length: count }, (_, i) => addDaysIso(date, i));
}

function utcNoon(date) {
  assertIsoDate(date);
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12));
}

/** "Sunday, December 27, 2026" */
export function dateLong(date) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(utcNoon(date));
}

/** "Sunday, Dec 27" */
export function dateShort(date) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "long",
    month: "short",
    day: "numeric",
  }).format(utcNoon(date));
}

/** "Sunday" */
export function weekdayLong(date) {
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" }).format(utcNoon(date));
}

/** "December 27, 2026" */
export function dateLongNoWeekday(date) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(utcNoon(date));
}

/** The YYYY-MM-DD of an instant in an IANA time zone. */
export function localDateInZone(iso, timeZone) {
  const ms = Date.parse(iso ?? "");
  if (!Number.isFinite(ms)) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(ms));
    const get = (t) => parts.find((p) => p.type === t)?.value;
    const y = get("year");
    const m = get("month");
    const d = get("day");
    return y && m && d ? `${y}-${m}-${d}` : null;
  } catch {
    return null;
  }
}

/** "2:26 PM CST" for an instant in an IANA time zone, or null. */
export function localClockLabel(iso, timeZone) {
  const ms = Date.parse(iso ?? "");
  if (!Number.isFinite(ms)) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      timeZoneName: "short",
    }).formatToParts(new Date(ms));
    const get = (t) => parts.find((p) => p.type === t)?.value ?? "";
    const zone = get("timeZoneName");
    return `${get("hour")}:${get("minute")} ${get("dayPeriod").toUpperCase()}${zone ? ` ${zone}` : ""}`;
  } catch {
    return null;
  }
}

/**
 * The SPC Day 2 issuance covers 12Z to 12Z; for a date like 2026-12-27, a
 * Day 1 outlook current on 2026-12-26 expires at 12Z on 2026-12-27, while
 * Day 2 runs from 12Z on 2026-12-27 to 12Z on 2026-12-28. The outlook whose
 * 18Z (early afternoon in the central US) valid interval contains the target
 * date is the one that covers that forecast day. Return candidates in
 * preference order (matching interval first).
 */
export function outlookDayPrefers(date, nowMs = Date.now()) {
  assertIsoDate(date);
  const targetMs = Date.parse(`${date}T18:00:00Z`);
  const now = new Date(nowMs);
  const todayUtc = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(now.getUTCDate()).padStart(2, "0")}`;
  const diff = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${todayUtc}T00:00:00Z`)) / 86_400_000);
  const ordered = diff <= 0 ? [1, 2] : diff === 1 ? [2, 1] : [2, 1];
  return { preferred: ordered[0], candidates: ordered, targetMs, diff };
}
