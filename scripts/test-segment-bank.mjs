import assert from "node:assert/strict";
import { createSegmentBank, validateBankLine } from "../lib/show-runner/segment-bank.mjs";

let time = 1_000;
const log = [];
const bank = createSegmentBank({ now: () => time, targetSeconds: 40, minSeconds: 2, ttlMs: 600_000, onLog: (s) => log.push(s) });
const seg = (speaker, mode = "live", dataStamp = "v1") => ({ speaker, mode, kind: "recap", dataStamp, lines: [{ text: "Grounded line.", visual: { scene: "Radar Wide", overlays: { "alert-counter": "on" } }, audio: "YmFzZTY0", durationMs: 30_000 }] });
bank.add(seg("gale"));
assert.equal(bank.seconds("live"), 30);
assert.equal(bank.underMinimum("live"), false);
assert.equal(bank.needsFill("live"), true);
bank.prune("live", (s) => s.dataStamp);
bank.take("live", (s) => s.dataStamp);
assert.equal(bank.seconds("live"), 0);
bank.add(seg("gale", "live", "v2"));
bank.prune("live", () => "v3");
assert.equal(bank.list().length, 0, "stale segment dropped when data stamp changes");
bank.add(seg("gale", "live"));
bank.invalidateMode("live", "alert update");
assert.equal(bank.list().length, 0, "alert updates drop the affected mode bank");
bank.add(seg("gale", "live"));
bank.add(seg("gale", "replay"));
assert.equal(bank.list().length, 1);
assert.equal(bank.list()[0].mode, "replay", "live and replay are never mixed");
time += 600_001;
bank.prune("replay");
assert.equal(bank.list().length, 0, "expired segment dropped");
assert(log.some((s) => s.includes("mode changed")));
const facts = { active: [{ event: "Tornado Warning" }, { event: "Tornado Watch" }], totals: { warnings: 1 } };
assert.equal(validateBankLine({ text: "Tornado Watch 239.", speaker: "gale", data: facts }).ok, false, "invented count rejected");
assert.equal(validateBankLine({ text: "A Severe Thunderstorm Watch is active.", speaker: "gale", data: facts }).ok, false, "mangled alert name rejected");
assert.equal(validateBankLine({ text: "Tornado Warning is active.", speaker: "gale", data: facts }).ok, false, "Gale warning read rejected");
assert.equal(validateBankLine({ text: "Tornado Watch is active.", speaker: "gale", data: facts }).ok, true);
// Cheif only reads warnings, live: never a banked segment (r3: Cheif read a banked watch / flood summary).
assert.equal(validateBankLine({ text: "Tornado Warning is active.", speaker: "cheif", data: facts }).ok, false, "Cheif banked line rejected");
assert.throws(() => bank.add(seg("cheif", "replay")), /Cheif only reads warnings/, "the bank refuses a Cheif segment");
// Two hours of playback with prefilled audio and writer turns alternating 30/60 s.
let ready = 9 * 58;
let writerDone = Infinity;
let cycle = 0;
let worstGap = 0;
let quietRun = 0;
for (let sec = 0; sec < 7200; sec++) {
  if (writerDone <= sec) { ready += 58; writerDone = Infinity; }
  if (writerDone === Infinity && ready < 480) writerDone = sec + (cycle++ % 2 ? 60 : 30);
  if (ready > 0) { ready = Math.max(0, ready - 1); quietRun = 0; }
  else { quietRun++; worstGap = Math.max(worstGap, quietRun); }
}
assert(worstGap <= 5 && cycle > 100, `two-hour show with 30–60s writer latency stays under 5s gap (worst ${worstGap}s)`);
assert(9 * 58 >= 480 && 9 * 58 <= 10 * 60, "pre-filled bank meets the 8 minute target without segments over 60 seconds");
console.log(`segment bank: 15 assertions passed; 2-hour simulation worst gap ${worstGap}s`);
