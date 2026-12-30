import { invoke } from "@tauri-apps/api/core";
import { File, Folder } from "lucide-react";

export function iconKeyForEntry(
  name: string,
  kind: "file" | "directory" | "symlink" | "other"
): string {
  if (kind === "directory") return "__dir__";
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot <= 0 || dot === lower.length - 1) return "__file__";
  return lower.slice(dot + 1);
}

const iconCache = new Map<string, string>();

export async function prefetchShellIcons(
  entries: { name: string; kind: "file" | "directory" | "symlink" | "other" }[]
): Promise<Map<string, string>> {
  const needed = new Set<string>(["__dir__", "__file__"]);
  for (const e of entries) {
    const k = iconKeyForEntry(e.name, e.kind);
    if (!iconCache.has(k)) needed.add(k);
  }
  const missing = [...needed].filter((k) => !iconCache.has(k));
  if (missing.length > 0) {
    try {
      const fetched = await invoke<Record<string, string>>("get_shell_icons", {
        keys: missing,
      });
      for (const [k, url] of Object.entries(fetched)) {
        iconCache.set(k, url);
      }
    } catch {

    }
  }
  return new Map(iconCache);
}

interface FileIconProps {
  name: string;
  kind: "file" | "directory" | "symlink" | "other";
  icons?: Map<string, string>;
  selected?: boolean;
  className?: string;
}

export function FileIcon({
  name,
  kind,
  icons,
  selected = false,
  className = "w-4 h-4 shrink-0",
}: FileIconProps) {
  const key = iconKeyForEntry(name, kind);
  const dataUrl = icons?.get(key) ?? iconCache.get(key);

  if (dataUrl) {
    return (
      <img
        src={dataUrl}
        alt=""
        draggable={false}
        className={`${className} object-contain pointer-events-none select-none`}
      />
    );
  }

  if (kind === "directory") {
    return (
      <Folder
        className={`${className} ${
          selected ? "text-[#0f0f12] fill-[#0f0f12]/15" : "text-amber-300 fill-amber-300/20"
        }`}
      />
    );
  }

  return <File className={`${className} ${selected ? "text-zinc-700" : "text-zinc-500"}`} />;
}
