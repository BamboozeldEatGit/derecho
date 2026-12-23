const MAP_SCENES = ["Split View"];
export async function splitView({ speaker, command }, input = {}) {
  const { action = "set", panel = "a", target = "auto" } = input;
  const st = await command("voice.status");
  if (!st?.ok || st.body?.onAir !== speaker) return { ok: false, error: "Only the presenter on air may change Split View. Keep talking; do not retry." };
  const sc = await command("obs.program");
  if (!sc?.ok || !MAP_SCENES.includes(sc.body?.scene)) return { ok: false, error: "Split View controls work only on Split View. Keep talking; do not retry." };
  if (action === "set" && target !== "auto" && !/^(warning|place|camera|md|watch|outlook):.+$/i.test(target)) return { ok: false, error: "Target must be auto, warning:<id>, place:<name>, camera:<approved id>, md:<number>, watch:<number> or outlook:day1|day2|day3. Keep talking; do not retry." };
  if (action === "set" && /^outlook:/i.test(target) && !/^outlook:(day1|day2|day3)$/i.test(target)) return { ok: false, error: "Outlook target must be day1, day2 or day3. Keep talking; do not retry." };
  if (action === "set" && /^(md|watch):/i.test(target)) return { ok: false, error: "SPC discussion/watch geometry is not available to Split View. Keep talking; do not retry." };
  if (!["a", "b"].includes(panel) && action === "set") return { ok: false, error: "Panel must be a or b. Keep talking; do not retry." };
  const r = await command("split.view", { action, panel, target });
  return r?.ok ? { ok: true, ...r.body } : { ok: false, error: `${r?.body?.error ?? "Split View refused"}. Keep talking; do not retry.` };
}
