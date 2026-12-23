/** @param {{speaker:string, command:(name:string,args?:any)=>Promise<any>}} ctx @param {{action?:string,layer?:string,focus?:string|null}} input */
export async function spcView({ speaker, command }, { action = "layer", layer = "day1", focus = null } = {}) {
  const st = await command("voice.status");
  if (!st?.ok || st.body?.onAir !== speaker) return { ok: false, error: "Only the presenter on air may control SPC layers. Keep talking; do not retry." };
  const sc = await command("obs.program");
  if (!sc?.ok) return { ok: false, error: "Cannot check the program scene. Keep talking; do not retry." };
  if (sc.body?.scene !== "Outlook") {
    const switched = await command("obs.scene", { name: "Outlook" });
    if (!switched?.ok) return { ok: false, error: `${switched?.body?.error ?? "Could not switch to Outlook"}. Keep talking; do not retry.` };
  }
  if (!["day1", "day2", "day3", "mds", "watches", "clear"].includes(layer)) return { ok: false, error: "Layer must be day1, day2, day3, mds, watches or clear. Keep talking; do not retry." };
  if (action === "focus" && !/^\d{1,4}$/.test(String(focus ?? ""))) return { ok: false, error: "Focus needs an exact MD or watch number. Keep talking; do not retry." };
  const r = await command("spc.view", { action, layer, focus });
  return r?.ok ? { ok: true, ...r.body } : { ok: false, error: `${r?.body?.error ?? "SPC view refused"}. Keep talking; do not retry.` };
}
