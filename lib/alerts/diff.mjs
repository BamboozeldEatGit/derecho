// Alert tracker: diffs successive /alerts/active snapshots by alert id.
//
// Each apply() call gets the features of one snapshot (already area-filtered)
// and the current time, and returns what changed:
//   new        an Alert message we had not seen (messageType "Alert", no known references)
//   updated    an Update message (or one that references an alert we hold);
//              the alerts it references are replaced by it
//   cancelled  a Cancel message, or an Update whose VTEC actions are all CAN/EXP;
//              the alerts it references leave the active set
//   expired    an active alert whose "until" time passed, or that left the feed
//              without a cancel (reason "ended" or "dropped")
// The first successful snapshot is the baseline: its alerts become active as
// "initial" and are not reported as new, so a restart never announces every
// alert already in effect.
//
// Only status "Actual" messages count (Test, Exercise and System are ignored).

import { mapAlert, isEmergency } from "../weather/alerts.mjs";
import { parseTime } from "../weather/result.mjs";
import { outerRings } from "./polygons.mjs";

/** What the fact sheet needs from the NWS message, verbatim (lib/alerts/fact-sheet.mjs). */
export function factSourceOf(feature) {
  const p = feature?.properties ?? {};
  return { description: p.description ?? null, instruction: p.instruction ?? null, parameters: p.parameters ?? {} };
}

/** Is this message a cancellation? */
export function isCancel(a) {
  if (a.messageType === "Cancel") return true;
  return a.vtec.length > 0 && a.vtec.every((v) => v.action === "CAN" || v.action === "EXP");
}

/** The time an alert stops being shown: "until" (ends, VTEC end, expires). */
export function endMs(a) {
  return parseTime(a.until);
}

export function createAlertTracker() {
  /** @type {Map<string, any>} id -> mapped alert */
  const active = new Map();
  /** ids we processed and retired (superseded, cancelled, expired), so a feed that still lists them does not bring them back */
  const retired = new Set();
  let baselined = false;

  function retire(id) {
    retired.add(id);
    if (retired.size > 20000) {
      // keep memory bounded on a long run: forget the oldest half
      const keep = [...retired].slice(10000);
      retired.clear();
      for (const k of keep) retired.add(k);
    }
  }

  function expireByClock(nowMs, out) {
    for (const [id, a] of active) {
      const end = endMs(a);
      if (end != null && end <= nowMs) {
        active.delete(id);
        retire(id);
        out.expired.push({ alert: a, reason: "ended" });
      }
    }
  }

  /**
   * @param {any[]} features GeoJSON features of one snapshot
   * @param {number} nowMs
   */
  function apply(features, nowMs) {
    const out = { initial: [], new: [], updated: [], cancelled: [], expired: [], baseline: !baselined };
    const mapped = features
      .filter((f) => (f?.properties?.status ?? "Actual") === "Actual")
      // polygons: the alert's own NWS geometry (outer rings), for the radar's
      // warnings layer; [] for zone-based alerts without geometry.
      .map((f) => ({ ...mapAlert(f), polygons: outerRings(f.geometry), factSource: factSourceOf(f), same: Array.isArray(f?.properties?.geocode?.SAME) ? f.properties.geocode.SAME.map(String) : [] }))
      .filter((a) => a.id);
    // Process in sent order so an alert and its update in one snapshot resolve cleanly.
    mapped.sort((x, y) => (parseTime(x.sent) ?? 0) - (parseTime(y.sent) ?? 0));
    const incoming = new Set(mapped.map((a) => a.id));
    // Anything a message in this snapshot references is superseded, even if we never held it.
    const referencedNow = new Set(mapped.flatMap((a) => a.references));

    for (const a of mapped) {
      if (active.has(a.id) || retired.has(a.id)) continue;
      const refs = a.references.filter((r) => active.has(r));

      if (isCancel(a)) {
        retire(a.id);
        if (!baselined) continue; // a cancel in the baseline just means "not active"
        if (refs.length) {
          for (const r of refs) {
            const prev = active.get(r);
            active.delete(r);
            retire(r);
            out.cancelled.push({ alert: prev, by: a });
          }
        } else {
          out.cancelled.push({ alert: a, by: a });
        }
        continue;
      }

      if (!baselined) {
        // Baseline: hold everything that is still in effect and not superseded.
        if (referencedNow.has(a.id)) {
          retire(a.id);
          continue;
        }
        const end = endMs(a);
        if (end != null && end <= nowMs) {
          retire(a.id);
          continue;
        }
        for (const r of a.references) {
          if (active.has(r)) {
            active.delete(r);
            retire(r);
          }
        }
        active.set(a.id, a);
        out.initial.push(a);
        continue;
      }

      const end = endMs(a);
      if (end != null && end <= nowMs) {
        retire(a.id);
        continue;
      }
      if (a.messageType === "Update" || refs.length) {
        const replaced = refs.map((r) => active.get(r));
        for (const r of refs) {
          active.delete(r);
          retire(r);
        }
        active.set(a.id, a);
        const wasEmergency = replaced.some((p) => p && isEmergency(p));
        out.updated.push({ alert: a, replaces: refs, upgradedToEmergency: isEmergency(a) && !wasEmergency && replaced.length > 0 });
      } else {
        active.set(a.id, a);
        out.new.push(a);
      }
    }

    // Alerts that left the feed without a cancel.
    for (const [id, a] of active) {
      if (!incoming.has(id)) {
        active.delete(id);
        retire(id);
        const end = endMs(a);
        out.expired.push({ alert: a, reason: end != null && end <= nowMs ? "ended" : "dropped" });
      }
    }
    expireByClock(nowMs, out);
    baselined = true;
    return out;
  }

  /** Clock-only pass (no new snapshot, e.g. after a 304): expire alerts whose time passed. */
  function tick(nowMs) {
    const out = { initial: [], new: [], updated: [], cancelled: [], expired: [], baseline: false };
    expireByClock(nowMs, out);
    return out;
  }

  return {
    apply,
    tick,
    active: () => [...active.values()],
    isBaselined: () => baselined,
    reset() {
      active.clear();
      retired.clear();
      baselined = false;
    },
  };
}
