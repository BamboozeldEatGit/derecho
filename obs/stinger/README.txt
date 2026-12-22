In this repo: only derecho-stinger.webm and this README are committed. obs/Derecho.json
already sets it up as the default transition "Derecho stinger" (steps below are
for adding it by hand); install-obs-scenes.ps1 points its path at this folder.

DERECHO STINGER TRANSITION (draft v1)
=====================================

Files
  derecho-stinger.webm   VP9 with alpha (yuva420p, alpha_mode=1), 1920x1080, 30 fps,
                         30 frames = 1000 ms, silent Opus track. This is the file OBS uses.
  preview.mp4            The wipe over the Outlook scene, cutting to Split View (2.17 s, no alpha).
  contact-sheet.png      8 frames from the decoded webm over a checkerboard (grey = transparent).
  frames/                Source RGBA PNG sequence (f_000-f_029).
  build_stinger.py       Generator (Python + numpy + PIL + cairosvg). sheet.py makes the contact sheet.

Timing (frame numbers 0-29)
  0-10    dot-matrix cells pop on in a ragged diagonal wave, bottom-left to top-right
  11-19   FULL COVER (9 frames, 300 ms). The swirl mark fades in at 11-12 and out at 18-19.
  15      CUT POINT = 500 ms (middle of full cover)
  20-28   cells clear in the same direction, revealing the new scene
  29      empty
  Total duration: 1000 ms.

OBS setup
  1. Scene Transitions dock > "+" > Stinger. Name it "Derecho Stinger".
  2. Video File: browse to derecho-stinger.webm.
  3. Transition Point Type: Time (milliseconds).
  4. Transition Point: 500 ms.
  5. Audio Fade Style: Crossfade. The stinger's own track is silent, so
     programme audio simply crossfades across the wipe. (Use "Fade out to transition
     point then fade in" if you'd rather dip audio during the cover.)
  6. Audio Monitoring: Monitor Off (the track is silent).
  7. Track Matte: leave disabled (the webm carries its own alpha).
  8. OK. Then select "Derecho Stinger" in the Scene Transitions dropdown so it is the
     default transition.
  Duration note: OBS ignores the Duration box for a Stinger and plays the whole
  video, so every transition takes 1000 ms; the scene switches at 500 ms.

Notes
  - Alpha verified: decoded with libvpx-vp9, frames 11-19 are 100% opaque, frames 0 and 29
    are fully transparent. ffprobe reports pix_fmt yuv420p with ALPHA_MODE=1; that is
    normal for VP9 alpha (the alpha plane is stored as side data). Decode with
    -c:v libvpx-vp9 to see it.
  - No .mov fallback was made because the webm keeps alpha. If ever needed:
    ffmpeg -framerate 30 -i frames/f_%03d.png -c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le derecho-stinger.mov
  - Colours: gaps/canvas #011B16, cells panel #04261F to mint #4ADB94, edge flash a mint-300 tint
    (#8CEBBE). Grid: 8 px cells on a 10 px pitch. Mark: Simple A swirl, forest on a mint disc,
    ~260 px.
