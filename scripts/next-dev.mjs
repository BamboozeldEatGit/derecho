// `next dev` with the radar's mode set, on every OS (npm scripts run in cmd.exe
// on Windows, where `VAR=value cmd` does not work).
//
//   node scripts/next-dev.mjs --radar-replay -p 3001
//
// --radar-replay sets NEXT_PUBLIC_RADAR_MODE=replay (the overlay: archived
// frames on the alert sync's replay clock, never live) and RADAR_MODE=replay
// (the snapshot route: only replay snapshots reach the agents). The other
// arguments go to `next dev` unchanged. See docs/RADAR.md, "Replay mode".

import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const args = process.argv.slice(2);
const replay = args.includes("--radar-replay");
const rest = args.filter((a) => a !== "--radar-replay");
const env = { ...process.env };
if (replay) {
  env.NEXT_PUBLIC_RADAR_MODE = "replay";
  env.RADAR_MODE = "replay";
  console.log("[next] radar in REPLAY mode: archived MRMS frames on the replay clock, never live");
}

const nextBin = createRequire(import.meta.url).resolve("next/dist/bin/next");
const child = spawn(process.execPath, [nextBin, "dev", ...rest], { stdio: "inherit", env });
const stop = (sig) => () => child.kill(sig);
process.on("SIGINT", stop("SIGINT"));
process.on("SIGTERM", stop("SIGTERM"));
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
