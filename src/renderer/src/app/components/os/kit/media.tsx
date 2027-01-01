"use client";

/* ============================================================================
   KIT · MEDIA & FILES — cards, grids, viewers, players (round 28).
   Uploads are driven by your `uploader` function (report progress, return
   a promise) so they plug into any transport; players are native-element
   honest (no fake controls) with house styling.
   ============================================================================ */

import * as React from "react";
import {ChevronLeft, ChevronRight, Upload as CloudUpload, Download, File, FileArchive, Mic as FileAudio, FileCode2, FileImage, FileText, Play as FileVideo, Pause, Play, X} from "@/components/ui/icons";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { MarkdownRenderer } from "@/components/markdown/markdown-renderer";
import { FileUploadDropzone } from "./forms";

export { PDFPreview, PDFPreview as PDFViewer } from "./coding";

export function fileKindOf(name: string): "image" | "audio" | "video" | "document" | "code" | "archive" | "file" {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (["png", "jpg", "jpeg", "gif", "svg", "webp", "avif"].includes(ext)) return "image";
  if (["mp3", "wav", "ogg", "m4a", "flac"].includes(ext)) return "audio";
  if (["mp4", "webm", "mov", "mkv"].includes(ext)) return "video";
  if (["pdf", "doc", "docx", "md", "txt", "rtf"].includes(ext)) return "document";
  if (["zip", "tar", "gz", "7z", "rar"].includes(ext)) return "archive";
  if (["ts", "tsx", "js", "jsx", "py", "go", "rs", "json", "css", "html"].includes(ext)) return "code";
  return "file";
}

export function FileKindIcon({ name, className }: { name: string; className?: string }) {
  const kind = fileKindOf(name);
  const Icon = kind === "image" ? FileImage : kind === "audio" ? FileAudio : kind === "video" ? FileVideo : kind === "archive" ? FileArchive : kind === "code" ? FileCode2 : kind === "document" ? FileText : File;
  return <Icon className={cn("text-muted-foreground size-5 shrink-0", className)} aria-hidden />;
}

export interface MediaFile {
  id: string;
  name: string;
  size?: string;
  url?: string;
  modified?: string;
}

/** Grid tile for one file (thumb for images, icon otherwise). */
export function FileCard({
  file,
  selected,
  onOpen,
  className,
}: {
  file: MediaFile;
  selected?: boolean;
  onOpen?: (id: string) => void;
  className?: string;
}) {
  const isImage = fileKindOf(file.name) === "image" && file.url;
  return (
    <button
      type="button"
      onClick={() => onOpen?.(file.id)}
      aria-pressed={selected ?? undefined}
      className={cn(
        "group flex flex-col overflow-hidden rounded-[var(--shape-card)] border bg-card text-left transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
        selected ? "border-primary ring-primary/30 ring-[3px]" : "hover:border-foreground/25",
        className,
      )}
    >
      <span className="bg-muted/40 flex aspect-[4/3] w-full items-center justify-center overflow-hidden">
        {isImage ? (
          <img src={file.url} alt="" className="size-full object-cover transition-transform duration-300 group-hover:scale-105" />
        ) : (
          <FileKindIcon name={file.name} className="size-10 opacity-50" />
        )}
      </span>
      <span className="grid w-full gap-0.5 px-3 py-2">
        <span className="truncate text-sm font-medium">{file.name}</span>
        <span className="text-muted-foreground truncate text-[length:var(--t-11)]">
          {[file.size, file.modified].filter(Boolean).join(" · ")}
        </span>
      </span>
    </button>
  );
}

/** Dense file rows. */
export function FileList({
  files,
  selectedId,
  onOpen,
  className,
}: {
  files: MediaFile[];
  selectedId?: string;
  onOpen?: (id: string) => void;
  className?: string;
}) {
  return (
    <ul className={cn("divide-y rounded-[var(--shape-card)] border", className)} aria-label="Files">
      {files.map((file) => (
        <li key={file.id}>
          <button
            type="button"
            onClick={() => onOpen?.(file.id)}
            aria-current={file.id === selectedId ? "true" : undefined}
            className={cn(
              "hover:bg-accent/60 flex w-full items-center gap-3 px-3 py-2 text-left transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
              file.id === selectedId && "bg-accent text-accent-foreground",
            )}
          >
            <FileKindIcon name={file.name} />
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{file.name}</span>
            {file.size && <span className="text-muted-foreground shrink-0 text-[length:var(--t-12)] tabular-nums">{file.size}</span>}
            {file.modified && <span className="text-muted-foreground shrink-0 text-[length:var(--t-12)] tabular-nums">{file.modified}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Responsive tile grid of files. */
export function FileGrid({
  files,
  selectedId,
  onOpen,
  className,
}: {
  files: MediaFile[];
  selectedId?: string;
  onOpen?: (id: string) => void;
  className?: string;
}) {
  return (
    <div className={cn("grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4", className)} role="list" aria-label="Files">
      {files.map((file) => (
        <FileCard key={file.id} file={file} selected={file.id === selectedId} onOpen={onOpen} />
      ))}
    </div>
  );
}

/* ————————————————————————————— uploads ———————————————————————————————— */

export interface UploadJob {
  id: string;
  name: string;
  progress: number; // 0..100, -1 = failed
}

/** One upload row: name, real progress bar, cancel. */
export function UploadProgress({
  job,
  onCancel,
  className,
}: {
  job: UploadJob;
  onCancel?: (id: string) => void;
  className?: string;
}) {
  const failed = job.progress < 0;
  const done = job.progress >= 100;
  return (
    <div className={cn("flex items-center gap-3 rounded-[var(--shape-control)] border px-3 py-2", className)} role="status" aria-label={failed ? `Upload failed: ${job.name}` : done ? `Uploaded ${job.name}` : `Uploading ${job.name}, ${job.progress}%`}>
      <CloudUpload className={cn("size-4 shrink-0", failed ? "text-destructive" : "text-muted-foreground")} aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{job.name}</span>
          <span className={cn("shrink-0 text-[length:var(--t-11)] tabular-nums", failed ? "text-destructive" : "text-muted-foreground")}>
            {failed ? "Failed" : done ? "Done" : `${job.progress}%`}
          </span>
        </span>
        <span className="bg-secondary mt-1 block h-1.5 overflow-hidden rounded-full">
          <span
            className={cn("block h-full rounded-full transition-[width] duration-300", failed ? "bg-destructive" : "bg-primary")}
            style={{ width: `${failed ? 100 : job.progress}%` }}
          />
        </span>
      </span>
      {onCancel && !done && (
        <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0" aria-label={`Cancel upload of ${job.name}`} onClick={() => onCancel(job.id)}>
          <X className="size-3.5" aria-hidden />
        </Button>
      )}
    </div>
  );
}

/**
 * Dropzone + live queue. `uploader(file, report)` must call report(0..100)
 * and resolve when done; throw to mark the job failed.
 */
export function FileUpload({
  uploader,
  accept,
  multiple = true,
  label,
  hint,
  className,
}: {
  uploader: (file: File, report: (progress: number) => void) => Promise<void>;
  accept?: string;
  multiple?: boolean;
  label?: string;
  hint?: string;
  className?: string;
}) {
  const [jobs, setJobs] = React.useState<UploadJob[]>([]);
  const controllers = React.useRef(new Map<string, { cancelled: boolean }>());

  const start = async (files: File[]) => {
    for (const file of files) {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      controllers.current.set(id, { cancelled: false });
      setJobs((prev) => [...prev, { id, name: file.name, progress: 0 }]);
      try {
        await uploader(file, (p) => {
          if (controllers.current.get(id)?.cancelled) throw new Error("cancelled");
          setJobs((prev) => prev.map((j) => (j.id === id ? { ...j, progress: Math.min(100, Math.max(0, p)) } : j)));
        });
        setJobs((prev) => prev.map((j) => (j.id === id ? { ...j, progress: 100 } : j)));
      } catch {
        setJobs((prev) => prev.map((j) => (j.id === id ? { ...j, progress: -1 } : j)));
      } finally {
        controllers.current.delete(id);
      }
    }
  };

  const cancel = (id: string) => {
    const entry = controllers.current.get(id);
    if (entry) entry.cancelled = true;
    setJobs((prev) => prev.filter((j) => j.id !== id));
  };

  return (
    <div className={cn("grid gap-2", className)}>
      <FileUploadDropzone onFiles={(files) => void start(files)} accept={accept} multiple={multiple} label={label} hint={hint} />
      {jobs.length > 0 && (
        <ul className="grid gap-1.5" aria-label="Uploads">
          {jobs.map((job) => (
            <li key={job.id}>
              <UploadProgress job={job} onCancel={cancel} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Download row with progress (driven by your transfer). */
export function DownloadIndicator({
  name,
  progress,
  done,
  className,
}: {
  name: string;
  progress: number;
  done?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center gap-3 rounded-[var(--shape-control)] border px-3 py-2", className)} role="status" aria-label={done ? `Downloaded ${name}` : `Downloading ${name}, ${progress}%`}>
      <Download className={cn("size-4 shrink-0 text-muted-foreground", done && "text-emerald-600 dark:text-emerald-400")} aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{name}</span>
        <span className="bg-secondary mt-1 block h-1.5 overflow-hidden rounded-full">
          <span className={cn("block h-full rounded-full transition-[width] duration-300", done ? "bg-emerald-500" : "bg-primary")} style={{ width: `${done ? 100 : progress}%` }} />
        </span>
      </span>
      <span className="text-muted-foreground shrink-0 text-[length:var(--t-11)] tabular-nums">{done ? "Done" : `${progress}%`}</span>
    </div>
  );
}

/* ————————————————————————————— viewers ———————————————————————————————— */

/** Gallery viewer: big image, prev/next, counter, thumbnail strip. */
export function ImageViewer({
  images,
  index = 0,
  onIndexChange,
  className,
}: {
  images: Array<{ src: string; alt: string }>;
  index?: number;
  onIndexChange?: (index: number) => void;
  className?: string;
}) {
  const [internal, setInternal] = React.useState(index);
  const current = onIndexChange ? index : internal;
  const go = (next: number) => {
    const wrapped = (next + images.length) % Math.max(1, images.length);
    if (onIndexChange) onIndexChange(wrapped);
    else setInternal(wrapped);
  };
  const img = images[current];
  if (!img) return null;
  return (
    <figure className={cn("overflow-hidden rounded-[var(--shape-card)] border bg-black/90 text-white", className)}>
      <div className="relative flex max-h-[32rem] items-center justify-center overflow-hidden">
        <img src={img.src} alt={img.alt} className="max-h-[32rem] w-full object-contain" />
        {images.length > 1 && (
          <>
            <Button type="button" variant="ghost" size="icon" aria-label="Previous image" className="absolute left-2 top-1/2 -translate-y-1/2 bg-black/40 text-white hover:bg-black/60 hover:text-white" onClick={() => go(current - 1)}>
              <ChevronLeft className="size-5" aria-hidden />
            </Button>
            <Button type="button" variant="ghost" size="icon" aria-label="Next image" className="absolute right-2 top-1/2 -translate-y-1/2 bg-black/40 text-white hover:bg-black/60 hover:text-white" onClick={() => go(current + 1)}>
              <ChevronRight className="size-5" aria-hidden />
            </Button>
          </>
        )}
      </div>
      <figcaption className="flex items-center gap-3 px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)]">{img.alt}</span>
        <span className="shrink-0 text-[length:var(--t-12)] tabular-nums" aria-live="polite">
          {current + 1} / {images.length}
        </span>
      </figcaption>
      {images.length > 1 && (
        <div className="flex gap-1.5 overflow-x-auto px-3 pb-3">
          {images.map((im, i) => (
            <button
              key={`${im.src}-${i}`}
              type="button"
              onClick={() => go(i)}
              aria-label={`Show ${im.alt}`}
              aria-current={i === current ? "true" : undefined}
              className={cn("size-12 shrink-0 overflow-hidden rounded-[var(--shape-control)] ring-offset-2 ring-offset-black transition", i === current ? "ring-2 ring-white" : "opacity-60 hover:opacity-100")}
            >
              <img src={im.src} alt="" className="size-full object-cover" />
            </button>
          ))}
        </div>
      )}
    </figure>
  );
}

function formatTime(s: number): string {
  if (!Number.isFinite(s) || s < 0) return "0:00";
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, "0")}`;
}

/** Native video with controls, poster, and a readiness-safe frame. */
export function VideoPlayer({
  src,
  poster,
  title,
  className,
}: {
  src: string;
  poster?: string;
  title?: string;
  className?: string;
}) {
  return (
    <figure className={cn("overflow-hidden rounded-[var(--shape-card)] border bg-black", className)}>
      <video src={src} poster={poster} controls preload="metadata" className="max-h-[30rem] w-full" aria-label={title ?? "Video"} />
      {title && <figcaption className="bg-muted/40 border-t px-3 py-1.5 text-[length:var(--t-12)] font-medium">{title}</figcaption>}
    </figure>
  );
}

/** Audio player with play/pause, seek bar and times. */
export function AudioPlayer({
  src,
  title,
  className,
}: {
  src: string;
  title?: string;
  className?: string;
}) {
  const ref = React.useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = React.useState(false);
  const [time, setTime] = React.useState(0);
  const [duration, setDuration] = React.useState(0);
  const toggle = () => {
    const el = ref.current;
    if (!el) return;
    if (playing) el.pause();
    else void el.play();
  };
  return (
    <div className={cn("flex items-center gap-3 rounded-[var(--shape-card)] border bg-card px-3 py-2.5", className)}>
      <audio
        ref={ref}
        src={src}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => setTime((e.target as HTMLAudioElement).currentTime)}
        onLoadedMetadata={(e) => setDuration((e.target as HTMLAudioElement).duration)}
        onEnded={() => setPlaying(false)}
      />
      <Button type="button" size="icon" onClick={toggle} aria-label={playing ? "Pause" : "Play"} className="shrink-0 rounded-full">
        {playing ? <Pause className="size-4" aria-hidden /> : <Play className="ml-0.5 size-4" aria-hidden />}
      </Button>
      <span className="min-w-0 flex-1">
        {title && <span className="block truncate pb-1 text-sm font-medium">{title}</span>}
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={time}
          aria-label="Seek"
          onChange={(e) => {
            const v = Number(e.target.value);
            if (ref.current) ref.current.currentTime = v;
            setTime(v);
          }}
          className="accent-primary h-1.5 w-full cursor-pointer appearance-none rounded-full bg-secondary [&::-webkit-slider-thumb]:bg-primary [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full"
        />
      </span>
      <span className="text-muted-foreground shrink-0 font-mono text-[length:var(--t-11)] tabular-nums" aria-live="off">
        {formatTime(time)} / {formatTime(duration)}
      </span>
    </div>
  );
}

/** Canvas waveform from peak amplitudes, with a playhead. */
export function AudioWaveform({
  peaks,
  progress = 0,
  height = 56,
  className,
}: {
  peaks: number[];
  progress?: number; // 0..1
  height?: number;
  className?: string;
}) {
  const ref = React.useRef<HTMLCanvasElement>(null);
  React.useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = height;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.scale(dpr, dpr);
    const styles = getComputedStyle(canvas);
    const played = styles.getPropertyValue("--primary").trim() || "#888";
    const rest = styles.getPropertyValue("--muted-foreground").trim() || "#bbb";
    const barW = Math.max(2, w / Math.max(1, peaks.length));
    peaks.forEach((peak, i) => {
      const x = i * barW;
      const bh = Math.max(2, Math.min(h, peak * h));
      const y = (h - bh) / 2;
      ctx.fillStyle = i / peaks.length <= progress ? played : rest;
      ctx.globalAlpha = i / peaks.length <= progress ? 1 : 0.55;
      ctx.beginPath();
      ctx.roundRect(x + barW * 0.2, y, Math.max(1.5, barW * 0.6), bh, 2);
      ctx.fill();
    });
  }, [peaks, progress, height]);
  return (
    <canvas
      ref={ref}
      role="img"
      aria-label={`Waveform, ${Math.round(progress * 100)}% played`}
      className={cn("w-full rounded-[var(--shape-control)] bg-muted/30", className)}
      style={{ height }}
    />
  );
}

/** Document viewer switching by content kind. */
export function DocumentViewer({
  kind,
  markdown,
  text,
  html,
  title,
  className,
}: {
  kind: "markdown" | "text" | "html";
  markdown?: string;
  text?: string;
  html?: string;
  title?: string;
  className?: string;
}) {
  return (
    <article className={cn("overflow-hidden rounded-[var(--shape-card)] border bg-card", className)} aria-label={title ?? "Document"}>
      {title && (
        <header className="border-b px-4 py-2 text-sm font-medium">{title}</header>
      )}
      {kind === "markdown" && markdown !== undefined && (
        <div className="px-5 py-4"><MarkdownRenderer content={markdown} /></div>
      )}
      {kind === "text" && text !== undefined && (
        <pre className="overflow-auto px-5 py-4 font-mono text-[length:var(--t-13)] leading-relaxed whitespace-pre-wrap">{text}</pre>
      )}
      {kind === "html" && html !== undefined && (
        <iframe title={title ?? "Document"} sandbox="" srcDoc={html} className="h-[28rem] w-full bg-white" />
      )}
    </article>
  );
}

/** Click-to-open media grid with an inline viewer below. */
export function MediaGallery({
  items,
  className,
}: {
  items: Array<{ id: string; name: string; url: string; kind?: "image" | "video" }>;
  className?: string;
}) {
  const [selected, setSelected] = React.useState<string | null>(null);
  const images = items.filter((i) => i.kind !== "video");
  const active = items.find((i) => i.id === selected);
  const activeIndex = active ? images.findIndex((i) => i.id === active.id) : -1;
  return (
    <div className={cn("grid gap-3", className)}>
      {active && active.kind !== "video" && activeIndex >= 0 && (
        <ImageViewer images={images.map((i) => ({ src: i.url, alt: i.name }))} index={activeIndex} onIndexChange={(idx) => setSelected(images[idx]?.id ?? null)} />
      )}
      {active && active.kind === "video" && <VideoPlayer src={active.url} title={active.name} />}
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" role="list" aria-label="Media">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role="listitem"
            aria-pressed={item.id === selected}
            aria-label={item.name}
            onClick={() => setSelected(item.id === selected ? null : item.id)}
            className={cn(
              "group relative aspect-square overflow-hidden rounded-[var(--shape-control)] border transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
              item.id === selected ? "border-primary ring-primary/30 ring-[3px]" : "hover:border-foreground/30",
            )}
          >
            {item.kind === "video" ? (
              <span className="bg-muted/60 flex size-full items-center justify-center">
                <span className="bg-background flex size-10 items-center justify-center rounded-full border shadow-sm">
                  <Play className="ml-0.5 size-4" aria-hidden />
                </span>
              </span>
            ) : (
              <img src={item.url} alt="" className="size-full object-cover transition-transform duration-300 group-hover:scale-105" />
            )}
            <span className="sr-only">{item.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** File metadata definition rows. */
export function FileMetadata({
  file,
  className,
}: {
  file: { name: string; size?: string; type?: string; modified?: string; created?: string; path?: string };
  className?: string;
}) {
  const rows: Array<[string, string]> = [
    ["Name", file.name],
    ...(file.path ? [["Path", file.path] as [string, string]] : []),
    ...(file.type ? [["Type", file.type] as [string, string]] : []),
    ...(file.size ? [["Size", file.size] as [string, string]] : []),
    ...(file.created ? [["Created", file.created] as [string, string]] : []),
    ...(file.modified ? [["Modified", file.modified] as [string, string]] : []),
  ];
  return (
    <dl className={cn("divide-y rounded-[var(--shape-card)] border", className)}>
      {rows.map(([term, detail]) => (
        <div key={term} className="flex items-baseline gap-4 px-3 py-2">
          <dt className="text-muted-foreground w-24 shrink-0 text-[length:var(--t-11)] font-medium tracking-wide uppercase">{term}</dt>
          <dd className="min-w-0 flex-1 truncate text-sm">{detail}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Generic drag-and-drop zone wrapping any children (render-prop too). */
export function DragDropZone({
  onFiles,
  accept,
  className,
  children,
}: {
  onFiles: (files: File[]) => void;
  accept?: string;
  className?: string;
  children: React.ReactNode | ((state: { dragging: boolean }) => React.ReactNode);
}) {
  const [dragging, setDragging] = React.useState(false);
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files.length > 0) onFiles([...e.dataTransfer.files]);
      }}
      className={cn("rounded-[var(--shape-card)] transition-colors", dragging && "bg-primary/5 outline-primary outline-dashed outline-1", className)}
      aria-label={accept ? `Drop files (${accept})` : "Drop files here"}
    >
      {typeof children === "function" ? (children as (s: { dragging: boolean }) => React.ReactNode)({ dragging }) : children}
    </div>
  );
}
