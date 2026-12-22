// Auto Standby: when the app (Next.js on 3001) or the hub (3002) cannot be
// reached for DOWN_AFTER_MS, OBS goes to "Standby"; when both answer again for
// UP_AFTER_MS, OBS goes back to the scene it was on. It never fights the
// people (or presenters) switching scenes:
//  - it only switches to Standby once per outage, and only from a scene that
//    is not Standby already;
//  - it only switches back if it put Standby on air itself and Standby is
//    still on program (someone who moved away during the outage wins);
//  - a Standby that someone else chose is never undone;
//  - with OBS unreachable it does nothing (it cannot know the program scene).
// Pure state machine; scripts/standby-watchdog.mjs does the I/O.

export const DOWN_AFTER_MS = 15_000;
export const UP_AFTER_MS = 5_000;

/**
 * @param {{ standbyScene?: string, downAfterMs?: number, upAfterMs?: number }} [o]
 */
export function createWatchdog({ standbyScene = "Standby", downAfterMs = DOWN_AFTER_MS, upAfterMs = UP_AFTER_MS } = {}) {
  const st = {
    downSince: null, // first failed check in the current run of failures
    upSince: null, // first good check after an outage
    outage: false, // app considered down
    autoStandby: false, // we put Standby on air
    previous: null, // the scene we switched away from
    switched: false, // we already switched to Standby in this outage
  };

  /**
   * One check.
   * @param {{ now: number, appUp: boolean, obsConnected: boolean, programScene: string | null }} s
   * @returns {{ action: "none" } | { action: "switch", scene: string, reason: string }}
   */
  function tick({ now, appUp, obsConnected, programScene }) {
    // Someone moved off our Standby (or put another scene on): hand control back to them.
    if (st.autoStandby && obsConnected && programScene && programScene !== standbyScene) {
      st.autoStandby = false;
      st.previous = null;
    }
    if (!appUp) {
      st.upSince = null;
      if (st.downSince == null) st.downSince = now;
      if (!st.outage && now - st.downSince >= downAfterMs) st.outage = true;
      if (st.outage && !st.switched && obsConnected && programScene && programScene !== standbyScene) {
        st.autoStandby = true;
        st.switched = true;
        st.previous = programScene;
        return { action: "switch", scene: standbyScene, reason: `app unreachable for ${Math.round((now - st.downSince) / 1000)} s` };
      }
      return { action: "none" };
    }
    // app up
    st.downSince = null;
    if (!st.outage) return { action: "none" };
    if (st.upSince == null) st.upSince = now;
    if (now - st.upSince < upAfterMs) return { action: "none" };
    st.outage = false;
    st.upSince = null;
    st.switched = false;
    if (st.autoStandby && obsConnected && programScene === standbyScene && st.previous) {
      const back = st.previous;
      st.autoStandby = false;
      st.previous = null;
      return { action: "switch", scene: back, reason: "app reachable again" };
    }
    st.autoStandby = false;
    st.previous = null;
    return { action: "none" };
  }

  /** The switch we asked for did not happen: forget it, so the next tick can try again. */
  function switchFailed(scene) {
    if (scene === standbyScene) {
      st.autoStandby = false;
      st.previous = null;
      st.switched = false;
    } else {
      // the switch back failed: keep Standby as ours and try again once the app is up for upAfterMs
      st.autoStandby = true;
      st.previous = scene;
      st.outage = true;
      st.upSince = null;
    }
  }

  return { tick, switchFailed, state: () => ({ ...st }) };
}
