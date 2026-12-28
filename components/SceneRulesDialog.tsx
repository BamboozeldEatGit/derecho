"use client";

// /controls: edit one scene's rules (lib/scenes/scene-rules.mjs): which
// overlays the scene requires (forced on while it is on air, with their props)
// and which it forbids (forced off). A prop is a value or a binding to the
// focused warning ($focus.alertId, $focus.nameUntil, ...), filled from real
// data only. The hub checks the rule against the overlay registry and refuses
// a bad one with the reason.

import { useState } from "react";
import { Lock } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { overlays } from "@/user/overlays/registry";
import type { SceneRule } from "@/lib/state-ops";
import { cn } from "@/lib/utils";

type Mode = "free" | "required" | "forbidden";
type Row = { mode: Mode; fill: "always" | "if-empty"; props: Record<string, string> };

export const FOCUS_BINDINGS = ["$focus.alertId", "$focus.name", "$focus.nameUntil", "$focus.place", "$focus.alertType", "$focus.timeZone", "$focus.until"];

function toRows(rule: SceneRule | null | undefined): { rows: Record<string, Row>; all: boolean } {
  const rows: Record<string, Row> = {};
  const all = !!rule?.forbidden?.includes("*");
  for (const o of overlays) rows[o.id] = { mode: all ? "forbidden" : "free", fill: "always", props: {} };
  for (const e of rule?.required ?? []) {
    if (!rows[e.id]) continue;
    rows[e.id] = { mode: "required", fill: e.fill ?? "always", props: Object.fromEntries(Object.entries(e.props ?? {}).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)])) };
  }
  for (const id of rule?.forbidden ?? []) if (rows[id]) rows[id].mode = "forbidden";
  return { rows, all };
}

function parseValue(type: string, raw: string): unknown {
  if (raw.startsWith("$")) return raw;
  if (type === "boolean") return raw === "true";
  if (type === "number") return Number(raw);
  return raw;
}

function toRule(rows: Record<string, Row>, all: boolean): SceneRule {
  if (all) return { required: [], forbidden: ["*"] };
  const required: SceneRule["required"] = [];
  const forbidden: string[] = [];
  for (const o of overlays) {
    const r = rows[o.id];
    if (r.mode === "forbidden") forbidden.push(o.id);
    if (r.mode !== "required") continue;
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r.props)) {
      if (v === "") continue;
      const pd = (o.props ?? []).find((p) => p.key === k);
      props[k] = parseValue(pd?.type ?? "string", v);
    }
    required.push({ id: o.id, ...(Object.keys(props).length ? { props } : {}), ...(r.fill !== "always" ? { fill: r.fill } : {}) });
  }
  return { required, forbidden };
}

export default function SceneRulesDialog({
  scene,
  rule,
  isCustom,
  open,
  onOpenChange,
  onSave,
}: {
  scene: string;
  rule: SceneRule | null;
  isCustom: boolean;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onSave: (scene: string, rule: SceneRule | null) => Promise<{ ok: boolean; error?: string; problems?: string[] }>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton className="bg-[#0F1513] text-[#F6F9F8] ring-[#1D2522] max-w-[720px] sm:max-w-[720px]">
        {/* keyed: each opening starts from the rule as the hub has it */}
        {open && <RulesEditor key={`${scene}:${JSON.stringify(rule)}`} scene={scene} rule={rule} isCustom={isCustom} onDone={() => onOpenChange(false)} onSave={onSave} />}
      </DialogContent>
    </Dialog>
  );
}

function RulesEditor({
  scene,
  rule,
  isCustom,
  onDone,
  onSave,
}: {
  scene: string;
  rule: SceneRule | null;
  isCustom: boolean;
  onDone: () => void;
  onSave: (scene: string, rule: SceneRule | null) => Promise<{ ok: boolean; error?: string; problems?: string[] }>;
}) {
  const [initial] = useState(() => toRows(rule));
  const [rows, setRows] = useState(initial.rows);
  const [all, setAll] = useState(initial.all);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const set = (id: string, p: Partial<Row>) => setRows((r) => ({ ...r, [id]: { ...r[id], ...p } }));
  const submit = async (r: SceneRule | null) => {
    setBusy(true);
    const res = await onSave(scene, r);
    setBusy(false);
    if (res.ok) onDone();
    else setError(res.problems?.join("\n") ?? res.error ?? "refused");
  };

  return (
    <>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[#F6F9F8]">
            <Lock className="size-4 text-[#4ADB94]" /> {scene}: required components
          </DialogTitle>
          <DialogDescription className="text-[#9EA7A4]">
            Required overlays come on with the scene and cannot be turned off while it is on air; forbidden ones stay off. Props can bind to the focused warning ({FOCUS_BINDINGS.slice(0, 3).join(", ")}, ...): filled from real data only.
          </DialogDescription>
        </DialogHeader>
        <label className="flex items-center gap-2 text-[13px] text-[#F6F9F8]">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} data-testid="rules-forbid-all" />
          Everything off while this scene is on air (forbid every overlay)
        </label>
        <div className={cn("flex flex-col gap-2 max-h-[52vh] overflow-y-auto pr-1", all && "opacity-40 pointer-events-none")}>
          {overlays.map((o) => {
            const r = rows[o.id];
            const fields = (o.props ?? []).filter((p) => p.type !== "button");
            return (
              <div key={o.id} className="rounded-lg border border-[#1D2522] bg-[#151C1A] px-3 py-2">
                <div className="flex items-center gap-3">
                  <span className="flex-1 min-w-0 truncate text-[14px] font-semibold">{o.name} <span className="text-[#9EA7A4] font-normal">{o.id}</span></span>
                  <div className="flex gap-1" role="radiogroup" aria-label={`${o.name} in ${scene}`}>
                    {(["free", "required", "forbidden"] as Mode[]).map((m) => (
                      <button key={m} role="radio" aria-checked={r.mode === m} data-testid={`rule-${o.id}-${m}`} onClick={() => set(o.id, { mode: m })} className={cn("h-7 px-2 rounded-md text-[12px] font-semibold border", r.mode === m ? "bg-[#4ADB94] border-[#4ADB94] text-[#011B16]" : "border-[#1D2522] text-[#9EA7A4] hover:text-[#F6F9F8]")}>
                        {m === "free" ? "Free" : m === "required" ? "Required" : "Forbidden"}
                      </button>
                    ))}
                  </div>
                </div>
                {r.mode === "required" && fields.length > 0 && (
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    {fields.map((p) => (
                      <label key={p.key} className="flex flex-col gap-0.5 text-[11px] text-[#9EA7A4]">
                        {p.label} ({p.key})
                        <input
                          list="scene-rule-bindings"
                          value={r.props[p.key] ?? ""}
                          placeholder="not required"
                          onChange={(e) => set(o.id, { props: { ...r.props, [p.key]: e.target.value } })}
                          className="h-8 rounded-md bg-[#011B16] border border-[#1D2522] px-2 text-[13px] text-[#F6F9F8]"
                        />
                      </label>
                    ))}
                    <label className="flex flex-col gap-0.5 text-[11px] text-[#9EA7A4]">
                      Fill
                      <select value={r.fill} onChange={(e) => set(o.id, { fill: e.target.value as Row["fill"] })} className="h-8 rounded-md bg-[#011B16] border border-[#1D2522] px-2 text-[13px] text-[#F6F9F8]">
                        <option value="always">Always (locked while on air)</option>
                        <option value="if-empty">Only when it has nothing of its own</option>
                      </select>
                    </label>
                  </div>
                )}
              </div>
            );
          })}
          <datalist id="scene-rule-bindings">
            {FOCUS_BINDINGS.map((b) => (
              <option key={b} value={b} />
            ))}
          </datalist>
        </div>
        {error && <pre className="whitespace-pre-wrap rounded-md bg-[#F6F9F8] text-[#011B16] text-[12px] p-2" role="alert">{error}</pre>}
        <div className="flex justify-between gap-2">
          <button disabled={busy || !isCustom} onClick={() => submit(null)} className="h-9 px-3 rounded-md border border-[#1D2522] text-[13px] text-[#9EA7A4] hover:text-[#F6F9F8] disabled:opacity-40">
            Reset to default
          </button>
          <button disabled={busy} onClick={() => submit(toRule(rows, all))} data-testid="rules-save" className="h-9 px-4 rounded-md bg-[#4ADB94] text-[#011B16] text-[13px] font-semibold disabled:opacity-40">
            Save rules
          </button>
        </div>
    </>
  );
}
