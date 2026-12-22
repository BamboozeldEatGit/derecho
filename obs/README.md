# OBS scenes

`Derecho.json` is the OBS scene collection for the seven scenes from the
Figma page **Scenes**. What each scene shows: docs/SCENES.md.

| Scene (OBS list, top to bottom) | Overlay source (its own output) | Content source (under the overlays) |
|---|---|---|
| Radar Wide | `http://localhost:3001/7` | – |
| Warning Focus | `http://localhost:3001/6` | – |
| Split View | `http://localhost:3001/5` | `http://localhost:3001/scene/split` |
| Multi-Cam | `http://localhost:3001/4` | `http://localhost:3001/scene/multicam` |
| Outlook | `http://localhost:3001/3` | `http://localhost:3001/scene/outlook` |
| Quiet Weather | `http://localhost:3001/2` | `http://localhost:3001/scene/quiet` |
| Standby | none (it is `/1`) | the "Be right back" image only |

**The numbers.** `/N` is the scene's position in obs-websocket's scene list,
which counts from the **bottom** of OBS's Scenes dock: Standby (bottom) is 1,
Radar Wide (top) is 7. The `/inputs` page (Scenes) shows the same numbers.
**Adding, removing or reordering a scene changes the numbers** of every scene
below it, and the overlay sources then show another scene's overlays. Keep
the order; `npm run scenes:setup` checks it.

Every browser source: 1920×1080, custom FPS 30, transparent CSS, "Shutdown
source when not visible" off, "Refresh browser when scene becomes active" off,
at 0,0 unscaled. Every scene also carries the shared **Derecho voice**
(`/voice`, audio via OBS) parked just below the canvas.

**Transition.** The default transition is **Derecho stinger**
(`stinger/derecho-stinger.webm`: 1000 ms, transition point 500 ms by time,
audio crossfade, no track matte; stinger/README.txt). The per-scene overlay
outputs use its end (`SceneTransitionVideoEnded`) to switch on a scene's own
overlay props (Warning Focus's zoom), docs/SCENES.md.

## Install (Windows)

1. Close OBS.
2. `powershell -ExecutionPolicy Bypass -File obs\install-obs-scenes.ps1`
   (writes the collection into `%APPDATA%\obs-studio\basic\scenes\Derecho.json`
   with the Standby image and the stinger video pointing at this folder;
   backs up an old one).
3. Open OBS → Scene Collection → **Derecho**.
4. OBS → Tools → WebSocket Server Settings: the `/N` overlay pages connect to
   OBS **without a password** to find their scene. Leave authentication off
   (or the overlay sources draw nothing; docs/SCENES.md, Open points).
5. In `.env`: `AGENT_ALLOWED_SCENES=Radar Wide,Warning Focus,Split View,Multi-Cam,Outlook,Quiet Weather,Standby`
   so presenters can switch with `obs.scene` (Multi-Cam is refused with a
   fallback scene unless 2+ live approved camera feeds exist).
6. Start the show (`npm run dev` or `npm run dev:replay`), open
   `http://localhost:3001` once, then `npm run scenes:setup`: it switches the
   app to OBS mode and writes each scene's overlay config (radar off on Split
   View, Multi-Cam, Outlook and Quiet Weather; camera off on Split View,
   Multi-Cam and Outlook; Warning Focus zooms on the most severe warning).
7. Optional, for unattended runs: `npm run standby:watchdog` in its own
   terminal (Standby after 15 s without the app or hub, back when they
   return).

`images/` keeps the layout drafts from the Figma page; only `standby.png` is
used by the collection.
