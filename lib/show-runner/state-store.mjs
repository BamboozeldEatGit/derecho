// The show runner's state file: what it announced and which ends it handled,
// so a restart neither forgets a warning Cheif read (and skips its end) nor
// re-reads one. See docs/SHOW-RUNNER.md, "Restarts".
//
// One small JSON file, gitignored (.show-runner-state.json by default,
// SHOW_RUNNER_STATE_FILE to move it, SHOW_RUNNER_STATE=off for none). Written
// atomically: a temp file in the same folder, fsync, then rename over the old
// one, so a crash mid-write leaves the previous file whole. A file that does
// not parse is ignored (and left in place as <file>.bad) rather than trusted.
//
// Shape (version 1):
//   { version: 1, savedAt, modes: { live: ModeState, replay: ModeState } }
//   ModeState = { announced: { ids, sigs, keys }, endsSeen: [[endKey, at]], lastSyncAt }
// Every entry carries its wall-clock time and is pruned after the runner's
// dedupe TTL (SHOW_RUNNER_DEDUPE_HOURS). Replay and live never share entries.

import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync, existsSync } from "node:fs";
import { dirname } from "node:path";

export const STATE_VERSION = 1;

/**
 * @param {{ file: string, log?: (m: string) => void }} o
 * @returns {{ file: string, load: () => any, save: (data: any) => boolean }}
 */
export function createFileStateStore({ file, log = () => {} }) {
  function load() {
    if (!existsSync(file)) return null;
    let raw;
    try {
      raw = readFileSync(file, "utf8");
    } catch (e) {
      log(`[runner] state file ${file} not readable (${e?.code ?? e}); starting without it`);
      return null;
    }
    try {
      const data = JSON.parse(raw);
      if (!data || data.version !== STATE_VERSION || typeof data.modes !== "object") throw new Error(`unknown version ${data?.version}`);
      return data;
    } catch (e) {
      log(`[runner] state file ${file} is not valid (${e?.message ?? e}); kept as ${file}.bad, starting without it`);
      try {
        renameSync(file, `${file}.bad`);
      } catch {}
      return null;
    }
  }

  function save(data) {
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    let fd = null;
    try {
      mkdirSync(dirname(file), { recursive: true });
      fd = openSync(tmp, "w", 0o600);
      writeSync(fd, JSON.stringify(data));
      fsyncSync(fd);
      closeSync(fd);
      fd = null;
      renameSync(tmp, file);
      return true;
    } catch (e) {
      log(`[runner] could not write state file ${file} (${e?.message ?? e})`);
      if (fd != null) {
        try {
          closeSync(fd);
        } catch {}
      }
      try {
        unlinkSync(tmp);
      } catch {}
      return false;
    }
  }

  return { file, load, save };
}

/** In memory (tests, or SHOW_RUNNER_STATE=off within one process). */
export function createMemoryStateStore(initial = null) {
  let data = initial ? JSON.parse(JSON.stringify(initial)) : null;
  let saves = 0;
  return {
    file: null,
    load: () => (data ? JSON.parse(JSON.stringify(data)) : null),
    save: (d) => {
      data = JSON.parse(JSON.stringify(d));
      saves++;
      return true;
    },
    peek: () => data,
    saves: () => saves,
  };
}
