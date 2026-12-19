"use client";

import { useState } from "react";
import { PlusCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  useBrowserNeeded,
  useBrowserAddResults,
  approveBrowserAdds,
  dismissBrowserAdds,
  type BrowserNeededItem,
} from "@/lib/realtime";

export default function BrowserAddDialog() {
  const items = useBrowserNeeded();
  const addResults = useBrowserAddResults();
  const [open, setOpen] = useState(true);

  if (items.length === 0) return null;

  const obsItems = items.filter((i) => i.kind === "obs");
  const vmixItems = items.filter((i) => i.kind === "vmix");
  const failures = addResults.filter((r) => !r.ok);

  const handleApprove = (list: BrowserNeededItem[]) => {
    approveBrowserAdds(list);
    setOpen(true);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        showCloseButton
        className="sm:max-w-lg bg-zinc-900 text-zinc-100 ring-zinc-700"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-zinc-100">
            <PlusCircle className="size-4 text-emerald-400" />
            Add overlay browser sources?
          </DialogTitle>
          <DialogDescription className="text-zinc-500">
            Some {obsItems.length > 0 && vmixItems.length > 0 ? "scenes and inputs" : obsItems.length > 0 ? "scenes" : "inputs"} are missing an overlay browser source. Add them now?
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[40vh] overflow-y-auto space-y-2 pr-1">
          {obsItems.length > 0 && (
            <div>
              <div className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider mb-1">
                OBS scenes
              </div>
              {obsItems.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 px-2 py-1.5 rounded bg-zinc-800/60"
                >
                  <span className="text-[11px] text-zinc-300 truncate">{item.label}</span>
                  <span className="text-[10px] text-zinc-500 font-mono shrink-0">{item.url}</span>
                </div>
              ))}
            </div>
          )}
          {vmixItems.length > 0 && (
            <div>
              <div className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider mb-1">
                vMix inputs
              </div>
              {vmixItems.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 px-2 py-1.5 rounded bg-zinc-800/60"
                >
                  <span className="text-[11px] text-zinc-300 truncate">{item.label}</span>
                  <span className="text-[10px] text-zinc-500 font-mono shrink-0">{item.url}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 border-zinc-800 bg-zinc-900/90 sm:justify-end">
          {failures.length > 0 && (
            <div className="w-full rounded-lg bg-red-500/10 border border-red-500/30 px-3 py-2 text-[11px] text-red-300 space-y-0.5">
              {failures.map((f) => (
                <div key={f.id}>
                  Failed to add {f.id}: {f.error}
                </div>
              ))}
            </div>
          )}
          <Button
            variant="outline"
            className="border-zinc-700 bg-zinc-800 text-zinc-200 hover:bg-zinc-700"
            onClick={() => dismissBrowserAdds(items)}
          >
            Not now
          </Button>
          <Button
            className="bg-white text-zinc-900 hover:bg-zinc-200 font-semibold"
            onClick={() => handleApprove(items)}
          >
            Add to {obsItems.length + vmixItems.length} scene{obsItems.length + vmixItems.length === 1 ? "" : "s"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}