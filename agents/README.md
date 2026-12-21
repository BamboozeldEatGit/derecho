# Derecho Eve Agents

Five separately addressable agents in an eve agent workspace:

- **cheif-presenter** — Cheif, Derecho's main on-air presenter. Reads every NWS warning (from fact sheets built in code from the NWS alert) and drives overlays while Cheif is on air. Model: `nvidia/nemotron-3.5-lightning-30b-a3b`.
- **gale-presenter** — Gale, Derecho's second on-air presenter. Has the air between warnings (watches, SPC outlook and mesoscale discussions, radar walk-throughs, recaps) and drives overlays only while Gale is on air. Never reads a warning. Model: `nvidia/nemotron-3.5-lightning-30b-a3b`.
- **cheif-meteorologist** — Researches weather and feeds briefings to Cheif. Never on air. Model: `nvidia/nemotron-3.5-super-vl-120b-a12b`.
- **gale-meteorologist** — Researches weather and feeds briefings to Gale. Never on air. Model: `nvidia/nemotron-3.5-super-vl-120b-a12b`.
- **camera-scout** — Finds live public cameras near a storm, checks each source's terms at runtime (only verified licences are usable), looks at the frames and suggests the best few to the presenter on air through the show runner. Never on air. Model: `nvidia/nemotron-3.5-super-vl-120b-a12b` (vision). See docs/CAMERA-SCOUT.md.

Every presenter line passes the hub's speak guard before audio is made (docs/SHOW-RUNNER.md, "Speak guard"). Gale is always the same size as Cheif.

All agents call NVIDIA's API directly via `https://integrate.api.nvidia.com/v1`. Set `NVIDIA_API_KEY` in `.env` before running any agent. Each agent uses `modelContextWindowTokens: 262144`.

## Running an agent

From the workspace root:

```bash
npm run dev:cheif-presenter
npm run dev:gale-presenter
npm run dev:cheif-meteorologist
npm run dev:gale-meteorologist
npm run dev:camera-scout
```

Or equivalently:

```bash
npx eve dev --agent cheif-presenter
```

Each agent ships the built-in HTTP channel (`/eve/v1/session/...`) and the NVIDIA Nemotron model selected above.
