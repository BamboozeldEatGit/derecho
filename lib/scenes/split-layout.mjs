// Split View's layouts and panels, from the hub's view state (presenters'
// split_view, the runner's shot plans and map-follow) and the scene's own
// automatic choice. Pure, shared by components/scenes/SplitScene.tsx (what is
// drawn), the crew overlay (where Cheif sits and what panel:a / panel:b point
// at) and the tests. Figma file g8XfnnEMf3jwJkGEzMCWJm, page "Scenes", and
// Hussain's Split View drafts (2026-12-22):
//
//   two-panel  A and B, 856 x 640 at x 96 / x 968, y 118. Counter chips top
//              left (the overlay), Cheif's orb at home bottom right over
//              panel B's corner.
//   radar-cam  one radar panel x 96-1392, y 118-910; the right column
//              x 1416-1824 holds the crew orb at its top and the camera,
//              408 x 230, bottom-aligned with the radar: fully off the map.
//   single     one warning and no camera (auto only): one full-width zoom.
//   empty      nothing to show (auto only).
//
// Labels sit bottom left inside each panel; panels have a 1 px neutral/800
// border. Nothing here invents a value: a panel with no data is not drawn.

export const SPLIT_GEOMETRY = {
  "two-panel": {
    a: { x: 96, y: 118, w: 856, h: 640 },
    b: { x: 968, y: 118, w: 856, h: 640 },
  },
  "radar-cam": {
    a: { x: 96, y: 118, w: 1296, h: 792 },
    column: { x: 1416, y: 118, w: 408, h: 792 },
    b: { x: 1416, y: 680, w: 408, h: 230 },
  },
  single: {
    a: { x: 96, y: 118, w: 1728, h: 640 },
  },
};

/** Crew homes per layout (top-left of the 200 px character). radar-cam: the top of the right column. */
export const SPLIT_CREW_HOME = {
  "radar-cam": { cheif: { x: 1416 + (408 - 200) / 2, y: 118 }, gale: { x: 1416 + (408 - 200) / 2, y: 118 + 200 + 24 } },
};

const isMapType = (t) => t === "map" || t === "warning" || t === "md" || t === "watch";

/**
 * The panels Split View draws.
 * @param {{
 *   split?: any,
 *   warnings?: any[],
 *   autoCamera?: any,
 *   cameraFeed?: (panel: any) => any,
 *   mds?: any[],
 *   watches?: any[],
 * }} o  split: the hub's view state (.split); warnings: sceneWarnings, most severe first; autoCamera: the live approved camera near the only warning; cameraFeed: a chosen camera panel -> its feed
 * @returns {{ layout: "two-panel" | "radar-cam" | "single" | "empty", panels: { slot: "a" | "b", rect: any, type: string, source: "auto" | "chosen", data: any }[], crewHome: any | null, notes: string[] }}
 */
export function resolveSplit(o) {
  const { split = null, warnings = [], autoCamera = null, cameraFeed = () => null, mds = [], watches = [] } = o ?? {};
  const notes = [];
  const want = split?.layout ?? "auto";
  const chosen = { a: split?.a ?? { type: "auto" }, b: split?.b ?? { type: "auto" } };
  const used = new Set();
  const warningPanel = (w) => ({ type: "warning", data: { ...w, kind: "warning", label: w.event, bounds: w.bounds } });

  /** A chosen panel -> what it draws, or null when its data is gone (stale: auto takes over). */
  const fromChosen = (p) => {
    if (!p || p.type === "auto") return null;
    if (p.type === "camera") {
      const feed = cameraFeed(p);
      if (!feed) {
        notes.push(`camera ${p.key ?? p.cameraId} not live: auto`);
        return null;
      }
      return { type: "camera", data: feed };
    }
    if (p.type === "outlook") return { type: "outlook", data: p };
    if (p.type === "md") {
      const md = mds.find((m) => m.number === p.number);
      return md ? { type: "md", data: { ...p, ...md, bounds: p.bounds ?? md.bounds } } : null;
    }
    if (p.type === "watch") {
      const w = watches.find((m) => m.number === p.number);
      return w ? { type: "watch", data: { ...p, ...w, bounds: p.bounds ?? w.bounds } } : null;
    }
    if (p.kind === "warning") {
      const w = warnings.find((x) => x.id === p.alertId || `warning:${x.key}` === p.key);
      if (!w) return null;
      used.add(w.key);
      return warningPanel(w);
    }
    if (p.bounds) return { type: "map", data: p };
    return null;
  };

  let a = fromChosen(chosen.a);
  let b = fromChosen(chosen.b);
  const nextWarning = () => {
    const w = warnings.find((x) => x.bounds && !used.has(x.key));
    if (!w) return null;
    used.add(w.key);
    return { ...warningPanel(w), auto: true };
  };
  const liveAuto = autoCamera && autoCamera.live === true && autoCamera.credit ? autoCamera : null;

  let layout;
  if (want === "radar-cam" || (want === "auto" && b?.type === "camera" && a?.type !== "camera")) {
    // radar-cam needs a map in A and a camera in B.
    if (a?.type === "camera" && (!b || isMapType(b.type))) [a, b] = [b, a];
    if (!b || b.type !== "camera") {
      if (!b && liveAuto) b = { type: "camera", data: liveAuto, auto: true };
      else if (want === "radar-cam") notes.push("radar-cam asked, but no live camera: two-panel");
    }
    layout = b?.type === "camera" ? "radar-cam" : "two-panel";
  } else layout = want === "two-panel" ? "two-panel" : "auto";

  if (!a) a = nextWarning();
  if (layout === "auto") {
    if (!b && a && a.type === "warning" && !warnings.some((x) => x.bounds && !used.has(x.key)) && liveAuto) {
      b = { type: "camera", data: liveAuto, auto: true };
      layout = "radar-cam";
    } else {
      if (!b) b = nextWarning();
      layout = a && b ? "two-panel" : a ? "single" : "empty";
    }
  } else if (layout === "two-panel" && !b) b = nextWarning();
  if (layout === "radar-cam" && !a) {
    // A camera with no map beside it: nothing to anchor it to.
    layout = "empty";
    notes.push("no map for panel A");
  }
  if (layout === "two-panel" && (!a || !b)) layout = a || b ? "single" : "empty";
  if (layout === "single" && !a && b) [a, b] = [b, null];
  if (layout === "single" && a?.type === "camera") {
    // A lone camera never fills the frame without a map: show nothing rather than guess one.
    layout = "empty";
    a = null;
  }

  const geo = SPLIT_GEOMETRY[layout];
  const panels = [];
  if (geo && a) panels.push({ slot: "a", rect: geo.a, type: a.type, source: chosen.a.type !== "auto" && !a.auto ? "chosen" : "auto", data: a.data });
  if (geo && geo.b && b) panels.push({ slot: "b", rect: geo.b, type: b.type, source: chosen.b.type !== "auto" && !b.auto ? "chosen" : "auto", data: b.data });
  return { layout, panels, crewHome: SPLIT_CREW_HOME[layout] ?? null, notes };
}

/**
 * The React key a Split View panel mounts under: its slot and what draws it
 * (radar, camera or outlook), never the warning, MD or place it shows. A new
 * warning in panel A moves A's map there (it flies) instead of making a new
 * map, which would show nothing while it loads (and, in a source OBS has
 * hidden, could not load until the scene is back on program).
 * @param {{ slot: string, type: string }} p
 */
export function panelMountKey(p) {
  const kind = p.type === "camera" ? "camera" : p.type === "outlook" ? "outlook" : "radar";
  return `${p.slot}:${kind}`;
}

/**
 * The summary the Split View page reports to the hub ("split:rendered"), so the
 * crew overlay and crew_point know which panel holds what and where.
 */
export function renderedSummary(r) {
  return {
    layout: r.layout,
    crewHome: r.crewHome,
    panels: r.panels.map((p) => ({
      slot: p.slot,
      rect: p.rect,
      type: p.type,
      source: p.source,
      bounds: p.data?.bounds ?? null,
      alertId: p.type === "warning" ? p.data?.id ?? null : null,
      number: p.type === "md" || p.type === "watch" ? p.data?.number ?? null : null,
      cameraId: p.type === "camera" ? p.data?.cameraId ?? null : null,
      label: p.data?.label ?? p.data?.event ?? null,
    })),
  };
}
