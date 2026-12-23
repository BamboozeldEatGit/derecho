const PRESETS = ["national", "south-plains", "southeast", "midwest", "northeast", "northern-plains", "west", "okc", "dfw", "austin"];
const MAP_SCENES = ["Radar Wide", "Warning Focus", "Split View"];

/** @param {{speaker:string, command:(name:string,args?:any)=>Promise<any>}} ctx @param {{view?:string,target?:string|null}} input */
export async function radarView({ speaker, command }, { view = "national", target = null } = {}) {
  const status = await command("voice.status");
  if (!status?.ok) return { ok: false, error: "Cannot check on-air presenter. Keep talking; do not retry." };
  if (status.body?.onAir !== speaker) return { ok: false, error: "Only the presenter on air may move the radar. Keep talking; do not retry." };
  const scene = await command("obs.program");
  if (!scene?.ok || !MAP_SCENES.includes(scene.body?.scene)) return { ok: false, error: `Radar view is available only on ${MAP_SCENES.join(", ")}. Current scene: ${scene?.body?.scene ?? "unknown"}. Keep talking; do not retry.` };
  if (!PRESETS.includes(view)) return { ok: false, error: `Unknown preset. Choose ${PRESETS.join(", ")}. Keep talking; do not retry.` };
  let focusAlert = "";
  if (target) {
    const alerts = await command("alerts.recap");
    const active = alerts?.body?.active ?? [];
    let matches = active.filter((a) => [a.id, a.key, a.event].includes(target));
    if (!matches.length) matches = active.filter((a) => (a.counties ?? []).some((c) => String(target).toLowerCase() === String(c).toLowerCase()));
    if (!matches.length) matches = active.filter((a) => String(target).toLowerCase() === String(a.place ?? "").toLowerCase());
    const match = matches.length === 1 ? matches[0] : null;
    if (!match || !/Warning$|Emergency$/.test(match.event ?? "")) return { ok: false, error: matches.length > 1 ? "Target is ambiguous in active alert data. Keep talking; do not retry." : "Target is not one unambiguous active warning or warning area in the current alert data. Keep talking; do not retry." };
    focusAlert = match.key ?? match.id;
  }
  const r = await command("radar.view", { view, spokenTarget: focusAlert });
  return r?.ok ? { ok: true, view, focused: focusAlert || null } : { ok: false, error: `${r?.body?.error ?? "Radar view refused"}. Keep talking; do not retry.` };
}
