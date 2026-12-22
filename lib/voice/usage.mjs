// Monthly character usage guard, kept in a small local file.

import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { dirname } from "path";

export const WARN_AT = 0.9;

function monthKey(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * @param {{ file: string, limit: number, now?: () => number }} o
 */
export function createUsageGuard({ file, limit, now = () => Date.now() }) {
  let state = { month: monthKey(now()), characters: 0, remote: null };
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    if (saved && typeof saved.characters === "number") state = { ...state, ...saved };
  } catch {
    /* no file yet */
  }

  function roll() {
    const m = monthKey(now());
    if (state.month !== m) state = { month: m, characters: 0, remote: null };
  }

  function save() {
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(state, null, 2));
    } catch {
      /* usage file is best effort; the in-memory count still guards */
    }
  }

  function status() {
    roll();
    const used = state.characters;
    const ratio = limit > 0 ? used / limit : 1;
    const remoteBlocked = state.remote ? state.remote.characterCount >= state.remote.characterLimit : false;
    return {
      month: state.month,
      characters: used,
      limit,
      ratio: Math.round(ratio * 1000) / 1000,
      warn: ratio >= WARN_AT,
      blocked: ratio >= 1 || remoteBlocked,
      remote: state.remote,
    };
  }

  /** Would `chars` more stay within the limit? */
  function allows(chars) {
    const s = status();
    return !s.blocked && s.characters + chars <= limit;
  }

  function record(chars) {
    roll();
    state.characters += chars;
    save();
    return status();
  }

  /** Real usage from ElevenLabs' subscription endpoint. */
  function setRemote(sub) {
    state.remote = sub;
    save();
    return status();
  }

  return { status, allows, record, setRemote, file };
}

/**
 * Kokoro runs locally and costs nothing, so there is no monthly limit: this
 * counts characters in memory (for voice.status) and never warns or blocks.
 */
export function createUnmeteredUsage({ now = () => Date.now() } = {}) {
  let month = monthKey(now());
  let characters = 0;
  function status() {
    const m = monthKey(now());
    if (m !== month) {
      month = m;
      characters = 0;
    }
    return { month, characters, limit: null, ratio: 0, warn: false, blocked: false, remote: null, unmetered: true };
  }
  return {
    status,
    allows: () => true,
    record: (chars) => {
      status();
      characters += chars;
      return status();
    },
    setRemote: () => status(),
    file: null,
  };
}
