"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  Film,
  FolderOpen,
  GripVertical,
  Loader2,
  Pause,
  Play,
  Plus,
  Save,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { overlays, overlayImports, overlayMap } from "@/user/overlays/registry";
import type { ButtonAction, PropDefinition } from "@/user/overlays/registry";
import {
  addMarkerAt,
  buildDefaultTimeline,
  deleteMarkerAt,
  interpolateProps,
  isVisibleAt,
  getOverlayAnimFrame,
  overlayAnimStyle,
  roundToFrame,
  setPropAt,
  type TimelineState,
  type Track,
} from "@/lib/replay";
import ReplayProjectPicker from "@/components/ReplayProjectPicker";
import ReplayExportDialog from "@/components/ReplayExportDialog";

const PREVIEW_W = 1920;
const PREVIEW_H = 1080;

const TIMELINE_HEIGHT_KEY = "vmix-ov-replay-timeline-height";
const MIN_TIMELINE_HEIGHT = 140;
const MAX_TIMELINE_HEIGHT = 700;

function loadTimelineHeight() {
  if (typeof window === "undefined") return 220;
  const v = Number(localStorage.getItem(TIMELINE_HEIGHT_KEY));
  return Number.isFinite(v) &&
    v >= MIN_TIMELINE_HEIGHT &&
    v <= MAX_TIMELINE_HEIGHT
    ? v
    : 220;
}

function HorizontalGrip() {
  return (
    <div className="h-full w-full flex flex-col items-center justify-center">
      <div className="h-px w-full bg-zinc-800 group-hover:bg-zinc-500 transition-colors" />
      <div className="flex gap-0.5 py-px">
        <span className="h-0.5 w-0.5 rounded-full bg-zinc-500 group-hover:bg-zinc-300 transition-colors" />
        <span className="h-0.5 w-0.5 rounded-full bg-zinc-500 group-hover:bg-zinc-300 transition-colors" />
        <span className="h-0.5 w-0.5 rounded-full bg-zinc-500 group-hover:bg-zinc-300 transition-colors" />
      </div>
      <div className="h-px w-full bg-zinc-800 group-hover:bg-zinc-500 transition-colors" />
    </div>
  );
}

// ── Hooks ───────────────────────────────────────────────────────────────────

function useElementSize<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        setSize({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        });
      }
    });
    observer.observe(el);
    setSize({ width: el.clientWidth, height: el.clientHeight });
    return () => observer.disconnect();
  }, []);

  return { ref, ...size };
}

// ── Overlay Preview (scaled 16:9 that fits its container) ───────────────────

function OverlayPreview({
  tracks,
  time,
  scale,
  previewRef,
  hoveredTrackId,
  setHoveredTrackId,
}: {
  tracks: Track[];
  time: number;
  scale: number;
  previewRef: React.RefObject<HTMLDivElement | null>;
  hoveredTrackId: string | null;
  setHoveredTrackId: React.Dispatch<React.SetStateAction<string | null>>;
}) {
  const [loaded, setLoaded] = useState<Record<string, React.ComponentType<any>>>(
    {}
  );

  useEffect(() => {
    for (const track of tracks) {
      if (!loaded[track.overlayId]) {
        const imp = overlayImports[track.overlayId];
        if (imp) {
          imp().then((mod) => {
            setLoaded((prev) => ({ ...prev, [track.overlayId]: mod.default }));
          });
        }
      }
    }
  }, [tracks, loaded]);

  return (
    <div
      style={{ width: PREVIEW_W * scale, height: PREVIEW_H * scale }}
      className="overflow-hidden relative shrink-0"
    >
      <div
        ref={previewRef}
        className="absolute inset-0 overflow-hidden"
        style={{
          background: "transparent",
          width: PREVIEW_W,
          height: PREVIEW_H,
          transform: `scale(${scale})`,
          transformOrigin: "top left",
        }}
      >
        {tracks
          .filter((track) => {
            if (!isVisibleAt(track, time)) return false;
            return getOverlayAnimFrame(
              time,
              track,
              overlayMap[track.overlayId]?.animation
            ).rendered;
          })
          .sort((a, b) => {
            const aPriority = overlayMap[a.overlayId]?.priority ?? 0;
            const bPriority = overlayMap[b.overlayId]?.priority ?? 0;
            return bPriority - aPriority;
          })
          .map((track) => {
            const props = interpolateProps(track, time);
            if (!props) return null;
            const Component = loaded[track.overlayId];
            if (!Component) return null;
            const config = overlayMap[track.overlayId];
            const animFrame = getOverlayAnimFrame(
              time,
              track,
              config?.animation
            );
            const isHovered = hoveredTrackId === track.overlayId;
            return (
              <div
                key={track.overlayId}
                className={cn(
                  "absolute inset-0 transition-shadow",
                  isHovered && "ring-2 ring-blue-500/60 ring-inset"
                )}
                style={{
                  zIndex: config?.priority ?? 0,
                  ...overlayAnimStyle(animFrame),
                }}
                onMouseEnter={() => setHoveredTrackId(track.overlayId)}
                onMouseLeave={() =>
                  setHoveredTrackId((h) =>
                    h === track.overlayId ? null : h
                  )
                }
              >
                <Component
                  phase="entered"
                  transitionKey={0}
                  useApi={false}
                  {...props}
                />
              </div>
            );
          })}
      </div>
    </div>
  );
}

// ── Timeline Panel ──────────────────────────────────────────────────────────

function TimelinePanel({
  timeline,
  setTimeline,
  time,
  setTime,
  playing,
  setPlaying,
  selectedMarkerIdx,
  setSelectedMarkerIdx,
  hoveredTrackId,
  setHoveredTrackId,
  activeTrackId,
  setSelectedTrackId,
}: {
  timeline: TimelineState;
  setTimeline: (t: TimelineState) => void;
  time: number;
  setTime: React.Dispatch<React.SetStateAction<number>>;
  playing: boolean;
  setPlaying: (p: boolean) => void;
  selectedMarkerIdx: number | null;
  setSelectedMarkerIdx: (idx: number | null) => void;
  hoveredTrackId: string | null;
  setHoveredTrackId: React.Dispatch<React.SetStateAction<string | null>>;
  activeTrackId: string | null;
  setSelectedTrackId: (id: string | null) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [draggingPlayhead, setDraggingPlayhead] = useState(false);
  const [zoom, setZoom] = useState(1);

  const pixelsPerSecond = 80 * zoom;
  const totalWidth = timeline.duration * pixelsPerSecond;

  const timeToX = (t: number) => t * pixelsPerSecond;
  const xToTime = (x: number) =>
    Math.max(0, Math.min(timeline.duration, x / pixelsPerSecond));

  const handleTimelineClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const x = e.clientX - rect.left + (containerRef.current?.scrollLeft ?? 0);
      setTime(xToTime(x));
      setSelectedMarkerIdx(null);
    },
    [timeline.duration, pixelsPerSecond, setSelectedMarkerIdx]
  );

  const handlePlayheadDown = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      setDraggingPlayhead(true);
    },
    []
  );

  useEffect(() => {
    if (!draggingPlayhead) return;
    const onMove = (e: MouseEvent) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const x = e.clientX - rect.left + (containerRef.current?.scrollLeft ?? 0);
      setTime(xToTime(x));
    };
    const onUp = () => setDraggingPlayhead(false);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [draggingPlayhead, pixelsPerSecond]);

  const handleTrackDrag = useCallback(
    (trackIdx: number, e: React.MouseEvent) => {
      e.stopPropagation();
      const track = timeline.tracks[trackIdx];
      const startX = e.clientX;
      const origStart = track.startTime;
      const origEnd = track.endTime;

      const onMove = (ev: MouseEvent) => {
        const dx = ev.clientX - startX;
        const dt = dx / pixelsPerSecond;
        let newStart = Math.max(0, origStart + dt);
        let newEnd = Math.max(newStart + 0.1, origEnd + dt);
        if (newEnd > timeline.duration) {
          newEnd = timeline.duration;
          newStart = newEnd - (origEnd - origStart);
        }
        setTimeline({
          ...timeline,
          tracks: timeline.tracks.map((t, i) =>
            i === trackIdx
              ? { ...t, startTime: Math.max(0, newStart), endTime: newEnd }
              : t
          ),
        });
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [timeline, pixelsPerSecond]
  );

  const handleTrackResize = useCallback(
    (trackIdx: number, edge: "start" | "end", e: React.MouseEvent) => {
      e.stopPropagation();
      const track = timeline.tracks[trackIdx];
      const startX = e.clientX;

      const onMove = (ev: MouseEvent) => {
        const dx = ev.clientX - startX;
        const dt = dx / pixelsPerSecond;
        setTimeline({
          ...timeline,
          tracks: timeline.tracks.map((t, i) => {
            if (i !== trackIdx) return t;
            if (edge === "start") {
              const newStart = Math.max(
                0,
                Math.min(t.endTime - 0.1, track.startTime + dt)
              );
              return { ...t, startTime: newStart };
            } else {
              const newEnd = Math.min(
                timeline.duration,
                Math.max(t.startTime + 0.1, track.endTime + dt)
              );
              return { ...t, endTime: newEnd };
            }
          }),
        });
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [timeline, pixelsPerSecond]
  );

  const handleMarkerDrag = useCallback(
    (trackIdx: number, markerIdx: number, e: React.MouseEvent) => {
      e.stopPropagation();
      const track = timeline.tracks[trackIdx];
      const marker = track.markers[markerIdx];
      const startX = e.clientX;
      const origTime = marker.time;

      const onMove = (ev: MouseEvent) => {
        const dx = ev.clientX - startX;
        const dt = dx / pixelsPerSecond;
        const newTime = Math.max(
          0,
          Math.min(track.endTime - track.startTime, origTime + dt)
        );
        setTimeline({
          ...timeline,
          tracks: timeline.tracks.map((t, i) => {
            if (i !== trackIdx) return t;
            const newMarkers = [...t.markers];
            newMarkers[markerIdx] = { ...newMarkers[markerIdx], time: newTime };
            newMarkers.sort((a, b) => a.time - b.time);
            return { ...t, markers: newMarkers };
          }),
        });
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [timeline, pixelsPerSecond]
  );

  // Playback timer
  useEffect(() => {
    if (!playing) return;
    const interval = 1000 / timeline.fps;
    const id = setInterval(() => {
      setTime((prev: number) => {
        const next = prev + interval / 1000;
        if (next >= timeline.duration) {
          setPlaying(false);
          return 0;
        }
        return next;
      });
    }, interval);
    return () => clearInterval(id);
  }, [playing, timeline.fps, timeline.duration]);

  const formatTime = (t: number) => {
    const mins = Math.floor(t / 60);
    const secs = Math.floor(t % 60);
    const frames = Math.floor((t % 1) * timeline.fps);
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}:${String(
      frames
    ).padStart(2, "0")}`;
  };

  const trackHeight = 36;
  const headerHeight = 28;

  const removeTrack = (trackIdx: number) => {
    const track = timeline.tracks[trackIdx];
    setTimeline({
      ...timeline,
      tracks: timeline.tracks.filter((_, i) => i !== trackIdx),
    });
    if (activeTrackId === track?.overlayId) setSelectedTrackId(null);
    setSelectedMarkerIdx(null);
  };

  const removeMarker = (trackIdx: number, markerIdx: number) => {
    const track = timeline.tracks[trackIdx];
    if (!track) return;
    const marker = track.markers[markerIdx];
    if (!marker) return;
    setTimeline(deleteMarkerAt(timeline, track.overlayId, marker.time + track.startTime));
    setSelectedMarkerIdx(null);
  };

  return (
    <div className="flex flex-col h-full bg-zinc-900 border-t border-zinc-700">
      {/* Controls bar */}
      <div
        className="flex items-center gap-2 px-3 py-1.5 border-b border-zinc-800 shrink-0"
        style={{ height: headerHeight }}
      >
        <div className="flex items-center gap-1">
          <button
            onClick={() => {
              setTime(0);
              setSelectedMarkerIdx(null);
            }}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-zinc-700 transition-colors"
            title="Stop (reset to start)"
          >
            <Square className="size-3.5" />
          </button>
          <button
            onClick={() => setPlaying(!playing)}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-zinc-700 transition-colors"
            title={playing ? "Pause" : "Play"}
          >
            {playing ? (
              <Pause className="size-3.5" />
            ) : (
              <Play className="size-3.5" />
            )}
          </button>
        </div>
        <span className="text-xs text-zinc-400 font-mono min-w-[80px]">
          {formatTime(time)}
        </span>
        <span className="text-[10px] text-zinc-600">/</span>
        <span className="text-[10px] text-zinc-500 font-mono">
          {formatTime(timeline.duration)}
        </span>
        <div className="flex-1" />
        <span className="text-[10px] text-zinc-500">{timeline.fps}fps</span>
        <div className="flex items-center gap-1 ml-2">
          <button
            onClick={() => setZoom(Math.max(0.25, zoom - 0.25))}
            className="px-1.5 py-0.5 rounded text-[10px] text-zinc-400 hover:text-white hover:bg-zinc-700"
          >
            −
          </button>
          <span className="text-[10px] text-zinc-500 w-8 text-center">
            {Math.round(zoom * 100)}%
          </span>
          <button
            onClick={() => setZoom(Math.min(4, zoom + 0.25))}
            className="px-1.5 py-0.5 rounded text-[10px] text-zinc-400 hover:text-white hover:bg-zinc-700"
          >
            +
          </button>
        </div>
      </div>

      {/* Timeline area */}
      <div className="flex flex-1 min-h-0">
        {/* Track name list */}
        <div className="shrink-0 w-36 border-r border-zinc-800 flex flex-col">
          <div className="h-6 border-b border-zinc-800 flex items-center px-2">
            <span className="text-[10px] text-zinc-500 font-medium">Track</span>
          </div>
          <div className="flex-1 overflow-y-auto">
            {timeline.tracks.length === 0 && (
              <div className="p-2 text-[10px] text-zinc-600">
                Add overlays from the left panel.
              </div>
            )}
            {timeline.tracks.map((track, idx) => (
              <div
                key={track.overlayId}
                className={cn(
                  "group flex items-center gap-1 px-2 border-b border-zinc-800/50 cursor-pointer hover:bg-zinc-800/50 transition-colors",
                  activeTrackId === track.overlayId && "bg-zinc-800"
                )}
                style={{ height: trackHeight }}
                onClick={() => {
                  setSelectedTrackId(track.overlayId);
                  setSelectedMarkerIdx(null);
                }}
                onMouseEnter={() => setHoveredTrackId(track.overlayId)}
                onMouseLeave={() =>
                  setHoveredTrackId((h) =>
                    h === track.overlayId ? null : h
                  )
                }
              >
                <GripVertical className="size-3 text-zinc-600 shrink-0" />
                <span className="text-[11px] text-zinc-300 truncate flex-1">
                  {overlayMap[track.overlayId]?.name ?? track.overlayId}
                  {track.markers.length > 0 && (
                    <span className="text-[9px] text-zinc-500 ml-1">
                      ·{track.markers.length}
                    </span>
                  )}
                </span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    removeTrack(idx);
                  }}
                  className="p-0.5 rounded text-zinc-500 hover:text-red-400 opacity-0 group-hover:opacity-100 transition-opacity shrink-0"
                  title="Remove overlay from timeline"
                >
                  <Trash2 className="size-3" />
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Timeline grid */}
        <div
          ref={containerRef}
          className="flex-1 overflow-auto relative cursor-crosshair"
          onClick={handleTimelineClick}
        >
          {/* Time ruler */}
          <div
            className="sticky top-0 z-10 bg-zinc-900 border-b border-zinc-800"
            style={{ height: 24, minWidth: totalWidth }}
          >
            {Array.from({ length: Math.floor(timeline.duration) + 1 }).map(
              (_, i) => (
                <div
                  key={i}
                  className="absolute top-0 h-full flex flex-col items-center"
                  style={{ left: timeToX(i), width: 1 }}
                >
                  <span className="text-[9px] text-zinc-500 font-mono mt-0.5">
                    {i}s
                  </span>
                  <div className="w-px flex-1 bg-zinc-700" />
                </div>
              )
            )}
          </div>

          {/* Tracks */}
          <div
            className="relative"
            style={{
              minWidth: totalWidth,
              minHeight: timeline.tracks.length * trackHeight + 40,
            }}
          >
            {timeline.tracks.map((track, trackIdx) => {
              const left = timeToX(track.startTime);
              const width = timeToX(track.endTime) - left;
              const isActive = activeTrackId === track.overlayId;

              return (
                <div
                  key={track.overlayId}
                  className="absolute"
                  style={{
                    top: trackIdx * trackHeight,
                    left: 0,
                    right: 0,
                    height: trackHeight,
                  }}
                >
                  {/* Track bar */}
                  <div
                    className={cn(
                      "absolute rounded cursor-move border transition-colors",
                      isActive
                        ? "bg-blue-500/25 border-blue-500/60"
                        : "bg-zinc-700/30 border-zinc-600/50 hover:border-zinc-500"
                    )}
                    style={{ left, width, top: 4, height: trackHeight - 8 }}
                    onMouseDown={(e) => handleTrackDrag(trackIdx, e)}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedTrackId(track.overlayId);
                      setSelectedMarkerIdx(null);
                    }}
                    onMouseEnter={() => setHoveredTrackId(track.overlayId)}
                    onMouseLeave={() =>
                      setHoveredTrackId((h) =>
                        h === track.overlayId ? null : h
                      )
                    }
                  >
                    <span className="absolute inset-0 flex items-center px-2 text-[10px] text-zinc-300 pointer-events-none truncate">
                      {overlayMap[track.overlayId]?.name}
                    </span>

                    {/* Resize handles */}
                    <div
                      className="absolute left-0 top-0 bottom-0 w-1.5 cursor-col-resize hover:bg-white/20 rounded-l"
                      onMouseDown={(e) => handleTrackResize(trackIdx, "start", e)}
                      title="Resize (drag)"
                    />
                    <div
                      className="absolute right-0 top-0 bottom-0 w-1.5 cursor-col-resize hover:bg-white/20 rounded-r"
                      onMouseDown={(e) => handleTrackResize(trackIdx, "end", e)}
                      title="Resize (drag)"
                    />
                  </div>

                  {/* Markers (edit points) */}
                  {track.markers.map((marker, markerIdx) => {
                    const markerX = timeToX(track.startTime + marker.time);
                    const isSelected =
                      isActive && selectedMarkerIdx === markerIdx;
                    return (
                      <div
                        key={markerIdx}
                        className={cn(
                          "absolute w-3 h-3 rotate-45 cursor-pointer border transition-colors",
                          isSelected
                            ? "bg-yellow-400 border-yellow-300"
                            : "bg-zinc-400 border-zinc-300 hover:bg-yellow-300"
                        )}
                        style={{
                          left: markerX - 6,
                          top: trackHeight / 2 - 6,
                        }}
                        title={`Edit point @ ${marker.time.toFixed(2)}s (right-click to delete, drag to move)`}
                        onMouseDown={(e) => handleMarkerDrag(trackIdx, markerIdx, e)}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedTrackId(track.overlayId);
                          setSelectedMarkerIdx(markerIdx);
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          removeMarker(trackIdx, markerIdx);
                        }}
                      />
                    );
                  })}
                </div>
              );
            })}

            {/* Playhead */}
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-red-500 z-20 pointer-events-none"
              style={{ left: timeToX(time) }}
            >
              <div
                className="absolute -top-1 left-1/2 -translate-x-1/2 w-3 h-3 bg-red-500 rotate-45 rounded-sm cursor-pointer pointer-events-auto"
                onMouseDown={handlePlayheadDown}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Right Panel: live property editor at the playhead ───────────────────────

function PropertyEditor({
  timeline,
  setTimeline,
  activeTrackId,
  time,
  onDeleteTrack,
}: {
  timeline: TimelineState;
  setTimeline: (t: TimelineState) => void;
  activeTrackId: string | null;
  time: number;
  onDeleteTrack: (id: string) => void;
}) {
  const track = activeTrackId
    ? timeline.tracks.find((t) => t.overlayId === activeTrackId)
    : null;

  if (!track) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-4 text-center">
        <Film className="size-8 text-zinc-700 mb-2" />
        <p className="text-xs text-zinc-500">
          Hover or click an overlay in the timeline to edit its properties at
          the playhead.
        </p>
      </div>
    );
  }

  const config = overlayMap[track.overlayId];
  const editableProps = config?.props ?? [];
  const currentProps = interpolateProps(track, time) ?? {};

  // Is there an edit point exactly at the playhead?
  const fps = timeline.fps;
  const localTime = time - track.startTime;
  const snap = 1 / (fps * 2);
  const hasMarker = track.markers.some(
    (m) => Math.abs(m.time - localTime) < snap
  );
  const activeAtPlayhead =
    localTime >= 0 && localTime <= track.endTime - track.startTime;

  const visible = currentProps.enabled !== false;

  const editProp = (key: string, value: any) => {
    setTimeline(setPropAt(timeline, track.overlayId, time, key, value));
  };

  // Apply a registry ButtonAction against the current values at the playhead.
  const applyAction = (action?: ButtonAction) => {
    if (!action) return;
    const current = (key: string) =>
      currentProps[key] ??
      config?.props?.find((p) => p.key === key)?.default ??
      0;
    if (action.type === "set") {
      (action.targets ?? []).forEach((t) => editProp(t, action.value));
    } else if (action.type === "increment") {
      (action.targets ?? []).forEach((t) =>
        editProp(t, Number(current(t)) + (action.by ?? 1))
      );
    } else if (action.type === "cycle") {
      (action.targets ?? []).forEach((t) => {
        const def = config?.props?.find((p) => p.key === t);
        const opts = def?.options ?? action.steps ?? [];
        const i = opts.findIndex((o) => o.value === current(t));
        const next = opts[(i + 1) % opts.length];
        if (next) editProp(t, next.value);
      });
    }
  };

  const addPoint = () => {
    setTimeline(addMarkerAt(timeline, track.overlayId, time));
  };

  const removePoint = () => {
    const markerTime = roundToFrame(
      Math.max(0, Math.min(localTime, track.endTime - track.startTime)),
      fps
    );
    setTimeline(
      deleteMarkerAt(timeline, track.overlayId, markerTime + track.startTime)
    );
  };

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="px-3 py-2 border-b border-zinc-800 shrink-0">
        <div className="flex items-center gap-2">
          <h3 className="text-xs font-semibold text-zinc-300 flex-1 truncate">
            {config?.name ?? track.overlayId}
          </h3>
          <button
            onClick={() => onDeleteTrack(track.overlayId)}
            className="p-1 rounded text-zinc-500 hover:text-red-400 hover:bg-zinc-800 transition-colors"
            title="Remove overlay from timeline"
          >
            <Trash2 className="size-3.5" />
          </button>
        </div>
        <p className="text-[10px] text-zinc-500 mt-0.5">
          Playhead @ {time.toFixed(2)}s — edits apply at the playhead position
        </p>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {/* Visibility */}
        <div className="flex items-center justify-between">
          <label className="text-[11px] text-zinc-400">Visible</label>
          {activeAtPlayhead && (
            <button
              disabled={!activeAtPlayhead}
              onClick={() => editProp("enabled", !visible)}
              className={cn(
                "flex items-center gap-1.5 text-[10px] px-2 py-1 rounded transition-colors",
                visible
                  ? "text-green-400 hover:bg-zinc-800"
                  : "text-zinc-500 hover:bg-zinc-800 text-red-400"
              )}
              title="Show/hide at the playhead"
            >
              {visible ? (
                <Eye className="size-3.5" />
              ) : (
                <EyeOff className="size-3.5" />
              )}
              {visible ? "Show" : "Hidden"}
            </button>
          )}
        </div>

        {/* Overlay-specific props */}
        {editableProps.map((propDef) =>
          propDef.type === "button" ? (
            <button
              key={propDef.key}
              disabled={!activeAtPlayhead}
              onClick={() => applyAction(propDef.action)}
              className="w-full h-7 text-xs rounded bg-zinc-800 border border-zinc-700 text-zinc-300 hover:bg-zinc-700 hover:text-white transition-colors disabled:opacity-50"
            >
              {propDef.label}
            </button>
          ) : (
            <PropField
              key={propDef.key}
              propDef={propDef}
              value={currentProps[propDef.key]}
              disabled={!activeAtPlayhead}
              onChange={(val) => editProp(propDef.key, val)}
            />
          )
        )}

        {editableProps.length === 0 && (
          <p className="text-[10px] text-zinc-600">
            No editable properties for this overlay.
          </p>
        )}

        {/* Edit point management */}
        <div className="pt-2 border-t border-zinc-800">
          <p className="text-[10px] text-zinc-500 mb-2">
            {hasMarker
              ? "An edit point exists exactly at the playhead."
              : "No edit point at the playhead yet."}
          </p>
          <div className="flex gap-2">
            {!hasMarker ? (
              <Button
                size="sm"
                disabled={!activeAtPlayhead}
                className="h-6 text-[11px] px-2 bg-blue-600 text-white hover:bg-blue-500"
                onClick={addPoint}
              >
                <Plus className="size-3" /> Add point here
              </Button>
            ) : (
              <Button
                size="sm"
                className="h-6 text-[11px] px-2 bg-red-600 text-white hover:bg-red-500"
                onClick={removePoint}
              >
                <X className="size-3" /> Remove point here
              </Button>
            )}
          </div>
          <p className="text-[9px] text-zinc-600 mt-2 leading-relaxed">
            Edit points hold all overlay properties from that moment until the
            next point. Right-click a point on the timeline to delete it.
          </p>
        </div>
      </div>
    </div>
  );
}

function PropField({
  propDef,
  value,
  disabled,
  onChange,
}: {
  propDef: PropDefinition;
  value: any;
  disabled?: boolean;
  onChange: (val: any) => void;
}) {
  const classNames = disabled
    ? "h-7 text-xs bg-zinc-800 border-zinc-700 opacity-50"
    : "h-7 text-xs bg-zinc-800 border-zinc-700";

  switch (propDef.type) {
    case "string":
      return (
        <div>
          <label className="text-[11px] text-zinc-400 block mb-1">
            {propDef.label}
          </label>
          <Input
            value={value ?? propDef.default ?? ""}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
            className={classNames}
          />
        </div>
      );
    case "number":
      return (
        <div>
          <label className="text-[11px] text-zinc-400 block mb-1">
            {propDef.label}
            <span className="text-zinc-600 ml-1">
              ({value ?? propDef.default ?? 0})
            </span>
          </label>
          <input
            type="range"
            min={propDef.min ?? 0}
            max={propDef.max ?? 100}
            step={propDef.step ?? 1}
            disabled={disabled}
            value={value ?? propDef.default ?? 0}
            onChange={(e) => onChange(Number(e.target.value))}
            className="w-full accent-blue-500"
          />
        </div>
      );
    case "boolean":
      return (
        <div className="flex items-center justify-between">
          <label className="text-[11px] text-zinc-400">{propDef.label}</label>
          <button
            disabled={disabled}
            onClick={() =>
              onChange(value !== undefined ? !value : !propDef.default)
            }
            className={cn(
              "w-8 h-4.5 rounded-full transition-colors relative",
              (value ?? propDef.default)
                ? "bg-blue-500"
                : "bg-zinc-700",
              disabled && "opacity-50"
            )}
          >
            <div
              className={cn(
                "absolute top-0.5 w-3.5 h-3.5 rounded-full bg-white transition-transform",
                (value ?? propDef.default)
                  ? "translate-x-4"
                  : "translate-x-0.5"
              )}
            />
          </button>
        </div>
      );
    case "color":
      return (
        <div>
          <label className="text-[11px] text-zinc-400 block mb-1">
            {propDef.label}
          </label>
          <div className="flex items-center gap-2">
            <input
              type="color"
              disabled={disabled}
              value={value ?? propDef.default ?? "#000000"}
              onChange={(e) => onChange(e.target.value)}
              className="w-7 h-7 rounded cursor-pointer border-0 bg-transparent"
            />
            <Input
              value={value ?? propDef.default ?? "#000000"}
              disabled={disabled}
              onChange={(e) => onChange(e.target.value)}
              className={`${classNames} flex-1 font-mono`}
            />
          </div>
        </div>
      );
    case "select":
      return (
        <div>
          <label className="text-[11px] text-zinc-400 block mb-1">
            {propDef.label}
          </label>
          <select
            disabled={disabled}
            value={value ?? propDef.default}
            onChange={(e) => onChange(e.target.value)}
            className={cn(
              "w-full h-7 text-xs bg-zinc-800 border border-zinc-700 rounded px-2 text-zinc-200",
              disabled && "opacity-50"
            )}
          >
            {propDef.options?.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      );
    default:
      return null;
  }
}

// ── Overlay List Panel (Left Sidebar) ───────────────────────────────────────

function OverlayListPanel({
  timeline,
  setTimeline,
  time,
}: {
  timeline: TimelineState;
  setTimeline: (t: TimelineState) => void;
  time: number;
}) {
  const [query, setQuery] = useState("");
  const filtered = overlays.filter(
    (o) =>
      o.name.toLowerCase().includes(query.toLowerCase()) ||
      o.id.toLowerCase().includes(query.toLowerCase())
  );

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="px-3 py-2 border-b border-zinc-800 shrink-0">
        <h3 className="text-xs font-semibold text-zinc-300">Overlays</h3>
        <div className="relative mt-2">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search…"
            className="h-7 text-xs bg-zinc-800 border-zinc-700"
          />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {filtered.map((overlay) => {
          const isAdded = timeline.tracks.some(
            (t) => t.overlayId === overlay.id
          );
          return (
            <button
              key={overlay.id}
              disabled={isAdded}
              onClick={() => {
                const start = Math.max(
                  0,
                  Math.min(
                    Math.round(time * timeline.fps) / timeline.fps,
                    Math.max(0, timeline.duration - 0.1)
                  )
                );
                setTimeline({
                  ...timeline,
                  tracks: [
                    ...timeline.tracks,
                    {
                      overlayId: overlay.id,
                      startTime: start,
                      endTime: timeline.duration,
                      markers: [],
                    },
                  ],
                });
              }}
              className={cn(
                "w-full text-left p-2 rounded transition-colors flex items-center gap-2",
                isAdded
                  ? "bg-zinc-800/50 text-zinc-600 cursor-not-allowed"
                  : "hover:bg-zinc-800 text-zinc-300"
              )}
            >
              <div
                className={cn(
                  "size-6 rounded flex items-center justify-center text-[10px] font-bold shrink-0",
                  isAdded
                    ? "bg-zinc-800 text-zinc-600"
                    : "bg-zinc-800 text-zinc-400"
                )}
              >
                {overlay.name.charAt(0)}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-medium truncate">
                  {overlay.name}
                </div>
                <div className="text-[9px] text-zinc-500 truncate">
                  {overlay.description}
                </div>
              </div>
              {isAdded ? (
                <Plus className="size-3 text-zinc-600 shrink-0" />
              ) : (
                <Plus className="size-3 text-zinc-500 shrink-0" />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ── Main Replay Page ────────────────────────────────────────────────────────

export default function ReplayPage() {
  const [timeline, setTimeline] = useState<TimelineState>(buildDefaultTimeline);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [hoveredTrackId, setHoveredTrackId] = useState<string | null>(null);
  const [selectedMarkerIdx, setSelectedMarkerIdx] = useState<number | null>(
    null
  );
  const [timelineHeight, setTimelineHeight] = useState(loadTimelineHeight);
  const previewRef = useRef<HTMLDivElement>(null);

  // Project persistence (saved as JSON in user/replay-projects)
  const [projectId, setProjectId] = useState<string | null>(null);
  const [projectName, setProjectName] = useState("");
  const [saveStatus, setSaveStatus] = useState<
    "idle" | "saving" | "saved" | "error"
  >("idle");
  const [showSaveAs, setShowSaveAs] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [savingNew, setSavingNew] = useState(false);

  // Dialogs
  const [exportOpen, setExportOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;

  // Load a project from ?id= on mount
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("id");
    if (!id) return;
    fetch(`/api/replay-projects/${encodeURIComponent(id)}`)
      .then((res) => res.json())
      .then((data) => {
        if (data?.timeline?.tracks) {
          setTimeline(data.timeline);
          setProjectId(data.id ?? id);
          setProjectName(data.name ?? "");
        }
      })
      .catch(() => {});
  }, []);

  // Autosave to the project JSON (debounced)
  useEffect(() => {
    if (!projectId) return;
    const t = setTimeout(async () => {
      setSaveStatus("saving");
      try {
        const res = await fetch(
          `/api/replay-projects/${encodeURIComponent(projectId)}`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ timeline: timelineRef.current }),
          }
        );
        if (!res.ok) throw new Error("save failed");
        setSaveStatus("saved");
      } catch {
        setSaveStatus("error");
      }
    }, 800);
    return () => clearTimeout(t);
  }, [timeline, projectId]);

  const saveAs = useCallback(async () => {
    if (savingNew) return;
    const name = newProjectName.trim() || "Untitled Replay";
    setSavingNew(true);
    try {
      const res = await fetch("/api/replay-projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = await res.json();
      if (!res.ok || !data.project) throw new Error(data.error || "Failed");
      setProjectId(data.project.id);
      setProjectName(data.project.name);
      setShowSaveAs(false);
      setNewProjectName("");
    } catch (e: any) {
      setSaveStatus("error");
    } finally {
      setSavingNew(false);
    }
  }, [newProjectName, savingNew]);

  const {
    ref: previewPaneRef,
    width: previewPaneW,
    height: previewPaneH,
  } = useElementSize<HTMLDivElement>();

  useEffect(() => {
    localStorage.setItem(TIMELINE_HEIGHT_KEY, String(timelineHeight));
  }, [timelineHeight]);

  // Drag to resize the timeline pane vertically
  const onTimelineResizeDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const startY = e.clientY;
      const startH = timelineHeight;
      const onMove = (ev: MouseEvent) => {
        const next = Math.max(
          MIN_TIMELINE_HEIGHT,
          Math.min(MAX_TIMELINE_HEIGHT, startH - (ev.clientY - startY))
        );
        setTimelineHeight(next);
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [timelineHeight]
  );

  // Active overlay = the one the mouse is over, falling back to the selection.
  const activeTrackId =
    hoveredTrackId ?? selectedTrackId;

  // Fit the 16:9 preview into the space that's actually available.
  const fitScale =
    previewPaneW > 0 && previewPaneH > 0
      ? Math.min(
          (previewPaneW - 24) / PREVIEW_W,
          (previewPaneH - 24) / PREVIEW_H
        )
      : 1;

  const deleteTrack = useCallback(
    (id: string) => {
      setTimeline((t) => ({
        ...t,
        tracks: t.tracks.filter((tr) => tr.overlayId !== id),
      }));
      setSelectedTrackId((s) => (s === id ? null : s));
      setHoveredTrackId((h) => (h === id ? null : h));
    },
    []
  );

  return (
    <div className="h-full flex flex-col bg-zinc-950 text-zinc-100 replay-selectable">
      {/* Header */}
      <header className="flex items-center gap-2 px-3 h-9 shrink-0 border-b border-zinc-800 bg-zinc-950">
        <a
          href="/controls"
          className="p-1.5 rounded text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors"
          title="Back to Controls"
        >
          <ArrowLeft className="size-4" />
        </a>
        <Film className="size-4 text-blue-400" />
        <span className="text-sm font-semibold text-zinc-200">
          Replay Mode
          {projectName && (
            <span className="text-zinc-400 font-normal"> — {projectName}</span>
          )}
        </span>

        {projectId ? (
          <span className="ml-1 inline-flex items-center">
            {saveStatus === "saving" && (
              <span className="text-[10px] text-zinc-500 flex items-center gap-1">
                <Loader2 className="size-3 animate-spin" /> Saving…
              </span>
            )}
            {saveStatus === "saved" && (
              <span className="text-[10px] text-emerald-400/80 flex items-center gap-1">
                <CheckCircle2 className="size-3" /> Saved
              </span>
            )}
            {saveStatus === "error" && (
              <span className="text-[10px] text-red-400 flex items-center gap-1">
                <AlertTriangle className="size-3" /> Save failed
              </span>
            )}
          </span>
        ) : (
          <span className="ml-1 text-[10px] text-zinc-500 flex items-center gap-1">
            <AlertTriangle className="size-3" /> Unsaved project
          </span>
        )}

        <div className="flex-1" />

        {/* Save (first time = name the project) */}
        {projectId === null &&
          (showSaveAs ? (
            <div className="flex items-center gap-1 mr-2">
              <Input
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") saveAs();
                }}
                placeholder="Project name…"
                className="h-6 w-40 text-xs bg-zinc-800 border-zinc-700"
              />
              <Button
                size="sm"
                className="h-6 text-[11px] px-2 bg-blue-600 text-white hover:bg-blue-500"
                onClick={saveAs}
                disabled={savingNew}
              >
                {savingNew ? "Saving…" : "Save"}
              </Button>
            </div>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 text-[11px] text-zinc-300 hover:bg-zinc-800 px-2 mr-2"
              onClick={() => setShowSaveAs(true)}
              title="Save this replay to a JSON project file (user/replay-projects)"
            >
              <Save className="size-3 mr-1" /> Save
            </Button>
          ))}

        {/* Duration / FPS controls */}
        <div className="flex items-center gap-2 mr-2">
          <label className="text-[10px] text-zinc-500">Duration</label>
          <Input
            type="number"
            min={1}
            max={600}
            value={timeline.duration}
            onChange={(e) => {
              const d = Number(e.target.value);
              if (d > 0 && Number.isFinite(d)) {
                setTimeline({
                  ...timeline,
                  duration: d,
                  tracks: timeline.tracks.map((t) => ({
                    ...t,
                    endTime: Math.min(t.endTime, d),
                    markers: t.markers.filter(
                      (m) => m.time <= d - t.startTime
                    ),
                  })),
                });
              }
            }}
            className="h-6 w-16 text-xs bg-zinc-800 border-zinc-700 text-center"
          />
          <span className="text-[10px] text-zinc-600">s</span>

          <label className="text-[10px] text-zinc-500 ml-2">FPS</label>
          <Input
            type="number"
            min={1}
            max={120}
            value={timeline.fps}
            onChange={(e) => {
              const f = Number(e.target.value);
              if (f > 0 && Number.isFinite(f))
                setTimeline({ ...timeline, fps: f });
            }}
            className="h-6 w-14 text-xs bg-zinc-800 border-zinc-700 text-center"
          />
        </div>

        <button
          onClick={() => setPickerOpen(true)}
          title="Open replay project picker"
          className="p-1.5 rounded text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors mr-1"
        >
          <FolderOpen className="size-4" />
        </button>

        <Button
          size="sm"
          variant="ghost"
          className="bg-blue-600 text-white hover:bg-blue-500 text-xs h-7 px-3"
          disabled={timeline.tracks.length === 0}
          onClick={() => setExportOpen(true)}
        >
          <Download className="size-3.5 mr-1" />
          Export
        </Button>
      </header>

      {/* Main content */}
      <div className="flex flex-1 min-h-0">
        {/* Left sidebar: Overlay list */}
        <div
          className="shrink-0 border-r border-zinc-800 bg-zinc-900/50 flex flex-col min-h-0"
          style={{ width: 220 }}
        >
          <OverlayListPanel
            timeline={timeline}
            setTimeline={setTimeline}
            time={time}
          />
        </div>

        {/* Center: Preview + Timeline */}
        <div className="flex-1 flex flex-col min-w-0">
          {/* Preview area — scales to exactly the space available */}
          <div
            ref={previewPaneRef}
            className="flex-1 bg-black relative overflow-hidden min-h-0 flex items-center justify-center p-3"
          >
            <div
              className="absolute inset-0"
              style={{
                background:
                  "repeating-conic-gradient(#171717 0% 25%, #101010 0% 50%) 50% / 20px 20px",
              }}
            />
            <div className="relative z-10 flex items-center justify-center h-full w-full overflow-hidden">
              <OverlayPreview
                tracks={timeline.tracks}
                time={time}
                scale={fitScale}
                previewRef={previewRef}
                hoveredTrackId={hoveredTrackId}
                setHoveredTrackId={(id) => {
                  setSelectedTrackId(null);
                  setHoveredTrackId(id);
                }}
              />
            </div>
          </div>

          {/* Resizable timeline handle */}
          <div
            onMouseDown={onTimelineResizeDown}
            className="group shrink-0 h-1.5 cursor-row-resize"
          >
            <HorizontalGrip />
          </div>

          {/* Timeline */}
          <div
            className="shrink-0 border-t border-zinc-700"
            style={{ height: timelineHeight }}
          >
            <TimelinePanel
              timeline={timeline}
              setTimeline={setTimeline}
              time={time}
              setTime={setTime}
              playing={playing}
              setPlaying={setPlaying}
              selectedMarkerIdx={selectedMarkerIdx}
              setSelectedMarkerIdx={setSelectedMarkerIdx}
              hoveredTrackId={hoveredTrackId}
              setHoveredTrackId={setHoveredTrackId}
              activeTrackId={activeTrackId}
              setSelectedTrackId={setSelectedTrackId}
            />
          </div>
        </div>

        {/* Right sidebar: property editor */}
        <div
          className="shrink-0 border-l border-zinc-800 bg-zinc-900/50 flex flex-col min-h-0"
          style={{ width: 260 }}
        >
          <PropertyEditor
            timeline={timeline}
            setTimeline={setTimeline}
            activeTrackId={activeTrackId}
            time={time}
            onDeleteTrack={deleteTrack}
          />
        </div>
      </div>

      <ReplayExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        timeline={timeline}
        name={projectName || newProjectName || "replay"}
      />
      <ReplayProjectPicker open={pickerOpen} onOpenChange={setPickerOpen} />
    </div>
  );
}