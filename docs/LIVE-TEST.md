# 24/7 LIVE test on the mini PC (Windows, CPU only)

A free, round-the-clock LIVE test stream: real NWS alerts, live MRMS radar,
Cheif and Gale speaking with Kokoro on the CPU (no ElevenLabs, no GPU).
This is live, not the replay: never use `npm run dev:replay` or
`--radar-replay` here. Start on YouTube as **Unlisted** or **Private**.

Machine: Windows, Intel i5 (2017–2019), 16 GB RAM, no GPU, Docker Desktop, OBS.
Run every command in PowerShell in the repo folder.

## 1. Update and install

```powershell
git pull
npm install
npm run build
```

## 2. `.env`

If there is no `.env` yet: `Copy-Item .env.example .env`. Then `notepad .env`
and set (keep your other lines):

```
VOICE_ENGINE=kokoro
VOICE_MODE=live
KOKORO_URL=http://127.0.0.1:8880
VOICE_ON_AIR=cheif
TAVILY_API_KEY=<your Tavily key>
NWS_USER_AGENT="Derecho (your-real-email@example.com)"
NVIDIA_API_KEY=<your NVIDIA key>
AGENT_API_KEY=<long random string>
AGENT_ADMIN_KEY=<another long random string>
AGENT_MODE_ON_START=on
CAMERAS_AUTO=on
```

- `NWS_USER_AGENT` must carry a real contact email (api.weather.gov asks for one).
- `AGENT_MODE_ON_START=on` keeps Agent Mode on after a restart (otherwise it
  is off after every hub start and must be switched on at `/settings`).
- `CAMERAS_AUTO` is optional: `off` stops camera-scout putting cameras on air
  without you.
- No `ELEVENLABS_API_KEY` is needed with `VOICE_ENGINE=kokoro`.
- Never commit `.env`.

## 3. Docker: radar ingester + Kokoro voice

Start Docker Desktop (Settings → General → "Start Docker Desktop when you sign
in" on, for 24/7). Then:

```powershell
npm run services:up
docker compose ps
```

`services:up` builds and starts both services from `docker-compose.yml`: the
live radar ingester on 127.0.0.1:8077 (the same live loop as
`npm run radar:ingest`; don't run both, they share the port) and Kokoro on
127.0.0.1:8880. The first build downloads about 350 MB of Kokoro weights.
Both have `restart: unless-stopped`, so Docker restarts them after a crash or
a reboot. Logs: `npm run kokoro:logs` (each line's synth time and RTF).

Check the voice (saves `logs/voice-say-cheif.wav`; RTF under 1.0 keeps up live):

```powershell
npm run voice:say -- --speaker cheif "Cheif here. Testing one two three."
npm run voice:say -- --speaker gale "Gale here. Testing one two three."
```

## 4. Start the five agents (one PowerShell window each)

```powershell
npm run dev:cheif-presenter -- --port 2101 --no-ui
npm run dev:gale-presenter -- --port 2102 --no-ui
npm run dev:cheif-meteorologist -- --port 2103
npm run dev:gale-meteorologist -- --port 2104
npm run dev:camera-scout -- --port 2105
```

Wait for `[DEV] ready at ...` on each.

## 5. Start the show (live)

Production server (lighter on an old i5), with the hub (3002), the live alert
sync and the show runner (3003) in one window:

```powershell
npm run start:live
```

`start:live` = `next start -p 3001` + `socket-server.mjs` + live
`alert-sync.mjs` + `show-runner.mjs`. The dev equivalent is `npm run dev`
(same four, with `next dev`; heavier). The hub logs
`[voice] engine kokoro, mode live` and `[voice] Kokoro ready at http://127.0.0.1:8880`.
If it says the Kokoro service is unreachable, run `npm run kokoro:up`.

## 6. OBS

1. **Browser source "Derecho overlays"**: URL `http://localhost:3001/streamout`,
   Width 1920, Height 1080, custom frame rate on, FPS 30, transparent (the
   default custom CSS), "Shutdown source when not visible" off, "Refresh
   browser when scene becomes active" off. Top of the source list, at 0,0.
2. **Browser source "Derecho voice"** (the audio): URL
   `http://localhost:3001/voice`, any size (e.g. 300×60), **"Control audio via
   OBS" on**, "Shutdown source when not visible" off. Put it in the same scene.
   It shows only a tiny status line (`voice connected`); hide it under the
   overlays or crop it. Check the "Derecho voice" meter in the Audio Mixer
   moves when Cheif or Gale speak.
3. **Video**: Base (canvas) 1920×1080; Output (scaled) **1280×720**, 30 FPS.
4. **Output** (Settings → Output → Advanced → Streaming):
   - Encoder **QuickSync H.264 (QSV)** if it is listed (Intel iGPU; leaves
     the CPU for Kokoro). Rate control CBR, 4500 Kbps, keyframe interval 2 s,
     target usage "balanced" or "speed".
   - If QSV is not listed: **x264**, CPU usage preset **veryfast**, CBR
     3500–4500 Kbps, keyframe interval 2 s, at 720p30.
   - Watch the OBS status bar: "dropped frames" / "skipped frames due to
     encoding lag" mean the CPU is overloaded (drop to 3000 Kbps or a faster
     preset).
5. **Settings → Advanced → Automatically reconnect**: on (retry delay 10 s,
   max retries 20 or more).
6. **Stream**: YouTube Studio → Create → Go live → Stream, **Visibility:
   Unlisted or Private**, then OBS → Settings → Stream → YouTube - RTMPS
   (Connect Account or the stream key; treat the key like a password).
   Start Streaming. More in docs/STREAM-OUTPUT.md.

## 7. Keep it running 24/7

The repo has no pm2; use a PowerShell restart loop per window instead of the
plain command (Ctrl+C twice to stop a loop):

```powershell
while ($true) { npm run start:live; Write-Host "start:live exited, restarting in 5 s"; Start-Sleep 5 }
```

Do the same for each agent, for example:

```powershell
while ($true) { npm run dev:cheif-presenter -- --port 2101 --no-ui; Start-Sleep 5 }
```

Docker restarts the radar ingester and Kokoro itself. Also:

- Power: `powercfg /change standby-timeout-ac 0` and
  `powercfg /change monitor-timeout-ac 0` (never sleep on mains power).
- Windows Update: set active hours, or pause updates for the test week, so
  it does not reboot mid-stream.
- After a reboot: start Docker Desktop (auto), then steps 4–5, then OBS.
- YouTube keeps a live stream going past 12 hours, but only archives the last
  12 hours.

## 8. Stop the voice instantly

- Now, keeping the show up: send `voice.stop` with the admin key (stops the
  current line and clears the queue):

  ```powershell
  Invoke-RestMethod -Method Post -Uri http://localhost:3002/agent/command -Headers @{ Authorization = "Bearer $env:AGENT_ADMIN_KEY" } -ContentType "application/json" -Body '{"command":"voice.stop","args":{}}'
  ```

  (`$env:AGENT_ADMIN_KEY` must hold the same key as `.env`, or paste the key.)
  Or mute the "Derecho voice" source in the OBS Audio Mixer.
- For good: set `VOICE_MODE=off` (or `dry-run`) in `.env` and restart
  `start:live` (Ctrl+C once; the loop restarts it with the new setting).
- Check: `Invoke-RestMethod ... -Body '{"command":"voice.status","args":{}}'`
  shows `mode`, `engine`, the queue and who is on air.

## 9. Stop everything

OBS: Stop Streaming, then End stream in YouTube Studio. Ctrl+C the loops.
`npm run services:down` stops the radar ingester and Kokoro.
