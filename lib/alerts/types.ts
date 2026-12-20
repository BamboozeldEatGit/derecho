// The data the alert sync publishes for the data overlays (hub event
// "data:update", Agent Mode command "alerts.get"). See docs/ALERT-SYNC.md.
// Mirrors lib/alerts/overlay-data.mjs; keep them in sync.

export type AlertTier =
  | "emergency"
  | "short-fused-warning"
  | "life-threatening-warning"
  | "warning"
  | "watch"
  | "advisory"
  | "statement";

export interface AlertSyncStatus {
  state: "starting" | "ok" | "stale" | "error";
  /** true until the first good poll, after any failed poll, and when the last good poll is over 3 min old */
  stale: boolean;
  mode: "live" | "replay";
  source: string;
  area: string;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastChangeAt: string | null;
  /** the feed's own "updated" time */
  feedUpdated: string | null;
  error: string | null;
  consecutiveFailures: number;
  lastChanges: { new: number; updated: number; cancelled: number; expired: number; initial?: number } | null;
  /** null before the first good poll (unknown, not zero) */
  activeCount: number | null;
}

export interface AlertCount {
  /** NWS event name, unchanged */
  event: string;
  /** "Tornado Emergency" / "Flash Flood Emergency" when these are emergencies (own chip) */
  emergencyLabel: string | null;
  count: number;
  /** NWS name (or the emergency label), plural when count is not 1 ("Tornado Warnings") */
  label: string;
  tier: AlertTier;
}

export interface TickerItem {
  id: string;
  key: string;
  event: string;
  emergencyLabel: string | null;
  tier: AlertTier;
  areas: string[];
  place: string | null;
  until: string | null;
  untilLabel: string | null;
  senderName: string | null;
  text: string;
}

export interface BoxItem {
  id: string;
  kind: "new" | "upgrade";
  event: string;
  emergency: boolean;
  emergencyLabel: string | null;
  tier: AlertTier;
  areas: string[];
  place: string | null;
  until: string | null;
  untilLabel: string | null;
  chips: string[];
  impactTags: Record<string, string>;
  senderName: string | null;
  headline: string | null;
  sent: string | null;
  url: string | null;
  addedAt: string;
}

export interface AlertOverlayData {
  version: 1;
  mode: "live" | "replay";
  generatedAt: string;
  status: AlertSyncStatus;
  counter: {
    /** false when nothing is active (or no data yet) */
    visible: boolean;
    /** the 3 most severe types */
    items: AlertCount[];
    byEvent: AlertCount[];
    /** null before the first good poll */
    totals: { warnings: number; watches: number; advisories: number; statements: number; all: number } | null;
  };
  ticker: { items: TickerItem[] };
  /** new warnings from the last 10 minutes still in effect, most severe first */
  box: { queue: BoxItem[] };
  /** the sync's clock (replay time in replay mode); rate = how fast it runs */
  bug: { time: string; timeZone: string; label: string; zone: string; rate: number; focus: BugFocus | null };
  /** active alerts with NWS polygon geometry, for the radar's warnings layer (empty before the first good poll) */
  warnings: { items: WarningPolygon[] };
}

/** One active alert's NWS polygon(s), as the sync holds it. Zone-based alerts without geometry are not listed. */
export interface WarningPolygon {
  id: string;
  key: string;
  /** NWS event name, unchanged */
  event: string;
  /** NWS severity: Extreme, Severe, Moderate, Minor, Unknown */
  severity: string;
  tier: AlertTier;
  until: string | null;
  /** outer rings, [lon, lat] as NWS sent them */
  polygons: [number, number][][];
}

export interface AlertNewEvent extends Omit<BoxItem, "emergency" | "impactTags" | "addedAt"> {
  type: "alert.new";
  box: boolean;
  severity: string | null;
  urgency: string | null;
  certainty: string | null;
  mode: "live" | "replay";
  at: string;
}

/** Where the most severe weather is, for the bug's local time (null: use the coverage zone). */
export interface BugFocus {
  event: string;
  tier: AlertTier;
  place: string | null;
  /** IANA zone the event's areas sit in (by state; split states are never guessed) */
  timeZone: string;
  /** the sync clock there when published ("3:41 PM") and its zone ("CST") */
  label: string;
  zone: string;
}
