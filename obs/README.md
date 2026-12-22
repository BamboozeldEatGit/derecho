# OBS scenes

`Derecho.json` is the OBS scene collection for the seven scenes from the
Figma page **Scenes** (draft, 2026-12-22):

| Scene | On air now |
|---|---|
| Radar Wide | `/streamout` (radar and data overlays) |
| Warning Focus | `/streamout` |
| Split View | placeholder image under `/streamout` |
| Multi-Cam | placeholder image under `/streamout` |
| Outlook | placeholder image under `/streamout` |
| Quiet Weather | placeholder image under `/streamout` |
| Standby | the "Be right back" cover only, no overlays |

Every scene carries the shared browser source **Derecho voice**
(`/voice`, audio via OBS) parked just below the canvas. **Derecho overlays**
(`/streamout`, 1920×1080, 30 fps, transparent) is one shared source, so a scene
change never reloads it.

The split radar, camera grid, outlook map and calm loop are not built in code
yet; their scenes show images tagged PLACEHOLDER. Stage the radar overlay off
on those scenes or it covers the image. OBS does not switch to Standby by
itself yet.

## Install (Windows)

1. Close OBS.
2. `powershell -ExecutionPolicy Bypass -File obs\install-obs-scenes.ps1`
   (writes the collection into `%APPDATA%\obs-studio\basic\scenes\Derecho.json`
   with the image paths pointing at this folder; backs up an old one).
3. Open OBS → Scene Collection → **Derecho**.
4. In `.env`: `AGENT_ALLOWED_SCENES=Radar Wide,Warning Focus,Split View,Multi-Cam,Outlook,Quiet Weather,Standby`
   so presenters can switch with `obs.scene`.
