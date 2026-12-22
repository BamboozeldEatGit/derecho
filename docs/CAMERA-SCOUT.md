# Camera scout

`camera-scout` is Derecho's fifth eve agent. During a storm it finds live
public cameras near the storm, checks at runtime whether each camera's source
lets Derecho rebroadcast it on a monetizable YouTube stream, looks at the
current frames, and sends the presenter on air a short ranked list through the
show runner. Since 2026-12-20 the presenter on air may put a suggested camera
on air without a human approving it (see Auto-approval below); camera-scout
itself never touches the overlays.

Hussain's rule (2026-12-19): **public feeds only**. A camera is usable only when
its source's own published terms permit reuse including commercial use, and the
agent recorded that with the deciding sentence quoted word for word. No
storm-chaser streams, no TV station cameras, no feed that needs a licence,
agreement, registration or permission request. Unclear is never usable.

```
NWS alert / lat-lon
   │
   ▼
camera_search ──leads──▶ camera_check_terms (reads the terms page) ──▶ the model judges
                         camera_probe_feed  (reads the camera list)        │
                                                                           ▼
                                camera_record_source ──▶ agents/camera-scout/data/camera-sources.json
                                (quote must be on the page, word for word)   (30-day cache)
                                                                           │ usable sources only
cameras_near ◀─────────────────────────────────────────────────────────────┘
   │ distance + bearing from the storm, attribution, frame time, stale/offline flags
   ▼
camera_snapshot (the frame, for the vision model) ──▶ camera_recommend ──▶ show runner POST /brief (queued)
                                                                          ──▶ presenter on air
```

## Running it

```
npm run dev:camera-scout -- --port 2105   # eve dev --agent camera-scout (its own terminal; the runner asks it on 2105)
npm run test:cameras                # fixtures only: no network, no LLM
npm run test:cameras -- --live      # plus one live camera-list call per usable cached source
npm run cameras:review -- --list    # the cache, with why each source is or is not usable
```

Ask it in its terminal UI, for example: "There's a Tornado Warning
urn:oid:... Find licence-checked cameras near it and suggest the best to the
presenter." Model: `nvidia/nemotron-3.5-super-vl-120b-a12b` (the
meteorologists' vision model). `defaultTools: false`: it has no bash or file
tools, so the only way to change the cache is `camera_record_source`.

## Tools

| Tool | Does |
|---|---|
| `nws_active_alerts`, `nws_alert` | the same NWS tools the presenters have, to find the storm |
| `camera_sources` | the cache: each source, its verdict, usable or not and why |
| `camera_search` | web search for public cameras (Tavily Search API, `TAVILY_API_KEY`: `POST https://api.tavily.com/search` with `Authorization: Bearer`, body `{query, max_results ≤ 20, topic: "general", country: "united states"}`, reading `results[].title/url/content`); results are leads only, marked with any cached verdict |
| `camera_check_terms(source_url)` | fetches a terms page (HTML or text) and returns its text, links that look like other terms pages, the restrictive phrases it found, and any cached verdict, for the model to judge |
| `camera_probe_feed` | tries a camera list feed and returns the parsed cameras, to get the feed config right |
| `camera_record_source` | records the verdict (see the rules below) |
| `cameras_near` | lat/lon or an NWS alert id (its polygon) plus a radius: cameras from usable sources only, with distance (mi) and bearing (16-point compass) from the storm centre, inside-polygon, source, attribution, terms URL, image/video URL, last image time, age, and flags `stale`, `offline`, `image-time-unknown` |
| `camera_snapshot` | the current frame of one camera (by `sourceId` + `cameraId`, never a URL from the model), as an image for the vision model, with the frame time, age and `sameAsPreviousFetch` (a frozen feed) |
| `camera_recommend` | up to 5 cameras, best first, re-checked against the cache; the credit line comes from the cache; posts a queued note to the presenter on air |

Feed types `camera_record_source` and `cameras_near` understand: `usgs-nims`
(the USGS NIMS camera list), `arcgis` (a FeatureServer/MapServer layer, queried
by distance), `geojson` (Points), `json` (an array with lat/lon fields) and
`single` (one fixed webcam). Field paths are dot paths (`views.0.url`);
`imageTemplate` builds an image URL from fields.

## The licence rules (enforced in code, `lib/cameras/cache.mjs`)

- Verdicts: `allowed`, `allowed_with_attribution`, `not_allowed`, `unclear`.
  Only the first two are ever usable. The agent's skill
  (`agents/camera-scout/agent/skills/camera-licences`) says how to judge.
- `camera_record_source` re-reads `termsUrl` and **refuses the record when the
  quote is not on the page word for word** (case, whitespace, curly quotes and
  dashes are normalised). Nothing is saved.
- An allowed verdict also needs the attribution text and a feed that lists at
  least one camera.
- When the terms page also contains language that limits reuse
  (non-commercial, personal or individual use only, without written
  permission, licence required, rebroadcast or advertising prohibited, ...),
  an allowed verdict is **saved as unclear** with the phrases found, for a
  human to review.
- A source is usable only with an allowed verdict, a quote of at least 20
  characters, a public terms URL, an attribution, a valid feed, and a check
  under 30 days old (`CAMERA_TERMS_MAX_AGE_DAYS`). After that it must be
  checked again.
- `cameras_near`, `camera_snapshot` and `camera_recommend` all go through this
  check. Refused sources are listed with the reason.
- `camera_check_terms` and the feeds only fetch public http(s) URLs (no
  localhost, private or link-local addresses), with a 15 s timeout and size
  caps.

### Human review

`npm run cameras:review -- <id> --verdict allowed_with_attribution --by "Hussain" [--quote "..."] [--attribution "..."] [--note "..."]`

re-reads the terms page, checks the quote is still on it, and sets the
verdict. The review stands through the agent's later 30-day re-checks as long
as the terms text is unchanged (same SHA-256 of the normalised page text); if
the page changes, the source goes back to unclear until reviewed again.

## The cache

`agents/camera-scout/data/camera-sources.json`, written by the agent at runtime
(atomic write). It ships near-empty, with the two entries from the first live
run on 2026-12-19:

| id | verdict | why |
|---|---|---|
| `usgs-nims` | unclear (the agent's read was allowed_with_attribution) | USGS says "USGS-authored or produced data and information are considered to be in the U.S. Public Domain." The same page says "For commercial use of that multimedia, permission may be required" (about USGS staff's likeness), so the code saved it as unclear for review. 1,221 cameras listed. |
| `odot-tripcheck` | unclear | The TripCheck API page grants no reuse licence for the images ("Copyright © 2026. All Rights Reserved. Oregon Department of Transportation."). |

Hussain reviewed `usgs-nims` on 2026-12-21 and set it to
`allowed_with_attribution` (credit "USGS"), accepting the "permission may be
required" line. USGS cameras are usable on air with the credit shown, as long
as the terms page text is unchanged.

## Recommendations

`camera_recommend` asks the runner's `GET /status` who is on air and posts to
`POST /brief` (`SHOW_RUNNER_URL`, `AGENT_API_KEY`) with `from: "camera-scout"`,
`priority: "queued"` and the on-air presenter, so it goes through the same FIFO
as the meteorologists' queued briefings (cap, 10-minute expiry, docs/SHOW-RUNNER.md).
Per camera it gives the sourceId and cameraId, the on-screen credit, the frame
time (UTC, marked STALE when old), what the frame shows, why it was chosen and
the image URL. With auto-approval on, the text tells the presenter they may put
one on air with the `camera` overlay (sourceId and cameraId only); with it off,
it says nothing is on air until the operator puts it there.

The post also carries the cameras' ids (and the vision note with its frame
time, and an optional `alertId`), so the runner can ask the hub to put them in
the **camera cut queue**: the hub re-checks each one (licence, a LIVE frame, a
warning in effect within 40 mi) before the presenters may cut to it
(docs/SHOW-RUNNER.md, "Camera cut queue").

When the show runner queues a warning for Cheif it asks camera-scout once per
warning (`SHOW_RUNNER_CAMERA_SCOUT_URL`, default `http://127.0.0.1:2105`;
`SHOW_RUNNER_ASK_CAMERA_SCOUT=off` to skip; never while auto-approval is off).
In replay the ask says the cameras are live now, not from the archived storm.

## Auto-approval (Hussain, 2026-12-20)

`lib/cameras/auto.mjs`. A camera may go on air without human approval when its
source's cached verdict is `allowed` or `allowed_with_attribution`, backed by a
verbatim quote verified on the source's terms page. `unclear`, `not_allowed`
or no verdict are never usable, and no tool input can change that: every check
reads the cache and the terms page. Public feeds only, never chaser or
permission-based feeds. The credit is always on screen.

- **Kill switch:** `CAMERAS_AUTO=off` in the environment (always wins), or the
  Settings page's Cameras toggle, which writes the gitignored
  `agents/camera-scout/data/camera-settings.json` through
  `GET/POST /api/cameras/settings` (same-origin page or `AGENT_ADMIN_KEY`). While
  off, the camera overlay draws nothing, `/api/cameras/frame` serves nothing,
  `overlay_stage` refuses `camera`, and the runner does not ask camera-scout.
- **Terms re-check** when a camera is offered (`cameras_near`,
  `camera_snapshot`, `camera_recommend`) or staged/shown (`overlay_stage`,
  `/api/cameras/view`, `/api/cameras/frame`), at most hourly per source. If the
  page's SHA-256 changed or the quote is gone, the source is downgraded to
  unclear (`downgradedFrom`, `downgradeReason`) and logged; the agent must read
  the terms again. Unchanged terms renew the verdict once it is 30 days old. A
  terms page that cannot be read blocks the source for that check.
- **Live probe:** the overlay shows LIVE only when a frame came back with its
  time (camera list, else `Last-Modified`) inside the source's stale window;
  otherwise "Snapshot <time>" (Central time). Still-image cameras only.
- **The `camera` overlay** (`user/overlays/camera`, editorial, top right): props
  are only `sourceId` and `cameraId`. It reads `/api/cameras/view`, which
  re-checks on the server and returns the place, the credit, the label and a
  `/api/cameras/frame` URL; the frame is fetched on the server from the image
  URL in the source's own camera list. The presenter cannot type a credit or
  place name, and the view never draws a frame without its credit.
  `overlay_stage` (lib/show-runner/overlays.mjs) refuses `camera` with any
  other prop or for a camera that is not usable right now.
- **Audit log:** `agents/camera-scout/data/camera-audit.jsonl` (gitignored), one
  JSON line per event: `auto-approved` and `blocked` (each recorded verdict,
  with the quote and terms URL), `downgraded`, `renewed`, `recheck-failed`,
  `staged`, and `settings`.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `NVIDIA_API_KEY` | (required) | the model |
| `TAVILY_API_KEY` | (unset) | `camera_search`; without it the tool says so |
| `CAMERAS_AUTO` | `on` | `off` turns camera auto-approval off everywhere |
| `CAMERA_SETTINGS_PATH`, `CAMERA_AUDIT_PATH` | beside the cache | the Settings toggle file and the audit log |
| `SHOW_RUNNER_ASK_CAMERA_SCOUT`, `SHOW_RUNNER_CAMERA_SCOUT_URL` | `on`, `http://127.0.0.1:2105` | the runner's ask per warning |
| `AGENT_API_KEY`, `SHOW_RUNNER_URL` | | `camera_recommend` → the show runner |
| `CAMERA_SOURCES_PATH` | `agents/camera-scout/data/camera-sources.json` (found from the working directory upward) | the cache |
| `CAMERA_TERMS_MAX_AGE_DAYS` | `30` | verdict lifetime |
| `CAMERA_SCOUT_USER_AGENT` / `NWS_USER_AGENT` | | User-Agent for fetches |

## Tests

`npm run test:cameras` (154 checks, no network): distance and bearing
(quarter great circle, compass points, a camera due north at 34.5 mi and due
east at 28.3 mi of the storm), HTML to text, the verbatim quote check,
restrictive-language detection on real terms text (USGS allowed, NCDOT
non-commercial, MnDOT disclaimer that is silent, FL511 individual use only),
the five feed adapters, recording (refused: a quote not on the page, no quote,
no attribution, no feed, an empty feed; not_allowed and unclear saved but never
usable; allowed on a restrictive page saved as unclear), human review (stands
while the terms are unchanged, voided when they change), the hard rule (every
missing piece, 30-day expiry), `cameras_near` (only the usable source's list
is fetched, refused sources listed, attribution on every camera, stale and
hidden cameras, the alert polygon), `camera_snapshot` (image bytes, frame age,
frozen detection, refusals), `camera_recommend` (queued to the presenter on
air, refused cameras never sent, the cached credit on every line, STALE
marking), `camera_search` (no key, cached sources marked), and the agent
folder (tools, model, the other four agents' instructions and skills
unchanged).

Auto-approval checks (section 12): an allowed verdict with a verified quote is
usable on air with no human review and is logged as auto-approved; unclear,
not_allowed and unknown sources are blocked; the kill switch (env and settings
file, env wins, an unreadable file counts as off) blocks the view, the frame
and `overlay_stage`; LIVE only with a fresh frame, otherwise "Snapshot <time>",
never LIVE when the frame did not come back or its time is unknown; the credit
is always rendered (no credit, nothing drawn); terms are re-read at most hourly
per source, changed terms or a missing quote downgrade to unclear, an
unchanged 31-day-old verdict is renewed, an unreachable terms page blocks; and
`overlay_stage` refuses a typed credit or any other prop. Section 9 checks the
Tavily request shape (POST, Bearer key, body fields, `max_results` capped at 20).
