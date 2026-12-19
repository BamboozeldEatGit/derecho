"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Film,
  FolderOpen,
  Plus,
  Search,
  Clock,
  Layers,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface ReplayProjectMeta {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  trackCount: number;
  duration: number;
}

interface ReplayProjectPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function formatDate(iso: string) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = Date.now();
  const diff = now - d.getTime();
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: d.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined,
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function ReplayProjectPicker({
  open,
  onOpenChange,
}: ReplayProjectPickerProps) {
  const [projects, setProjects] = useState<ReplayProjectMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/replay-projects");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load projects");
      setProjects(data.projects ?? []);
    } catch (e: any) {
      setError(e.message || "Failed to load projects");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      refresh();
      setQuery("");
      setNewName("");
    }
  }, [open, refresh]);

  const handleCreate = useCallback(async () => {
    const name = newName.trim();
    if (!name || creating) return;
    setCreating(true);
    setError(null);
    try {
      const res = await fetch("/api/replay-projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create project");
      const created = data.project as ReplayProjectMeta;
      // Open the new project
      onOpenChange(false);
      window.location.href = `/replay?id=${created.id}`;
    } catch (e: any) {
      setError(e.message || "Failed to create project");
    } finally {
      setCreating(false);
    }
  }, [newName, creating, onOpenChange]);

  const filtered = query.trim()
    ? projects.filter((p) =>
        p.name.toLowerCase().includes(query.trim().toLowerCase())
      )
    : projects;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[70vw] max-w-none sm:max-w-none h-[70vh] max-h-[70vh] flex flex-col gap-0 overflow-hidden p-0 bg-zinc-900 text-zinc-100">
        <DialogHeader className="px-5 pt-4 pb-2 shrink-0">
          <DialogTitle className="flex items-center gap-2">
            <Film className="size-4 text-blue-400" />
            Replay Projects
          </DialogTitle>
          <DialogDescription className="text-zinc-400">
            Create a new replay project or open an existing one. Projects are
            saved as JSON files in the <code>user/replay-projects</code> folder.
          </DialogDescription>
        </DialogHeader>

        <div className="px-5 py-3 border-y border-zinc-800 shrink-0">
          <div className="flex items-center gap-2">
            <div className="relative flex-1 max-w-xs">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-zinc-500 pointer-events-none" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search projects…"
                className="h-8 text-xs bg-zinc-900 border-zinc-800 pl-8"
              />
            </div>
            <div className="flex-1" />
            <Input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleCreate();
              }}
              placeholder="New project name…"
              className="h-8 text-xs bg-zinc-900 border-zinc-800 w-56"
            />
            <Button
              size="sm"
              disabled={!newName.trim() || creating}
              onClick={handleCreate}
              className="h-8 text-xs bg-blue-600 text-white hover:bg-blue-500"
            >
              <Plus className="size-3.5 mr-1" />
              {creating ? "Creating…" : "Create"}
            </Button>
          </div>
          {error && <p className="text-xs text-red-400 mt-2">{error}</p>}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-1.5">
          {loading && projects.length === 0 && (
            <p className="text-xs text-zinc-500 p-3">Loading…</p>
          )}
          {!loading &&
            projects.length === 0 &&
            !query &&
            (
              <div className="h-full flex flex-col items-center justify-center text-center text-zinc-600">
                <Film className="size-8 mb-2 text-zinc-700" />
                <p className="text-xs">No replay projects yet.</p>
                <p className="text-[11px] mt-1">
                  Name one above and press Create to get started.
                </p>
              </div>
            )}
          {!loading && projects.length > 0 && filtered.length === 0 && (
            <p className="text-xs text-zinc-500 p-3">
              No projects match “{query}”.
            </p>
          )}
          {filtered.map((p) => (
            <button
              key={p.id}
              onClick={() => {
                onOpenChange(false);
                window.location.href = `/replay?id=${p.id}`;
              }}
              className={cn(
                "w-full flex items-center gap-3 p-3 rounded-lg border border-zinc-800 bg-zinc-900/40 hover:bg-zinc-800/70 hover:border-zinc-600 transition-colors text-left"
              )}
            >
              <div className="size-9 rounded flex items-center justify-center bg-zinc-800 text-zinc-400 shrink-0">
                <FolderOpen className="size-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-zinc-200 truncate">
                  {p.name}
                </div>
                <div className="text-[11px] text-zinc-500 flex items-center gap-3 mt-0.5">
                  <span className="flex items-center gap-1">
                    <Clock className="size-3" />
                    {formatDate(p.updatedAt)}
                  </span>
                  <span className="flex items-center gap-1">
                    <Layers className="size-3" />
                    {p.trackCount} overlay{p.trackCount === 1 ? "" : "s"}
                  </span>
                  {p.duration > 0 && <span>{p.duration}s</span>}
                </div>
              </div>
              <span className="text-[11px] text-blue-400 shrink-0 font-medium">
                Open →
              </span>
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}