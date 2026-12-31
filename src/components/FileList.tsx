import { useVirtualizer } from "@tanstack/react-virtual";
import { AnimatePresence, motion, useMotionValue, useSpring } from "framer-motion";
import { Loader2 } from "lucide-react";
import { RotateCcw } from "lucide-react";
import React, { useMemo, useRef, useState } from "react";
import { useI18n } from "../lib/i18n";
import { ContextMenu, type ContextMenuState } from "./ContextMenu";
import { FileIcon } from "./FileIcon";

export interface PreparedEntry {
  name: string;
  lowerName: string;
  path: string;
  kind: "file" | "directory" | "symlink" | "other";
  size: number;
  sizeLabel: string;
  extLabel: string;
  dateLabel: string;
  modifiedTs: number;
  permLabel: string;
}

const naturalCollator = new Intl.Collator("fr", {
  numeric: true,
  sensitivity: "base",
});

const dateFormatter = new Intl.DateTimeFormat("fr-FR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export function formatBytes(bytes: number): string {
  if (bytes === 0) return "—";
  const units = ["B", "Ko", "Mo", "Go", "To"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function prepareEntries(
  raw: {
    name: string;
    path: string;
    kind: "file" | "directory" | "symlink" | "other";
    size: number;
    modified?: string;
    permissions?: number | string;
  }[]
): PreparedEntry[] {
  return raw.map((e) => {
    const isDir = e.kind === "directory";
    const dot = e.name.lastIndexOf(".");
    const extLabel = isDir
      ? "Dossier"
      : dot <= 0 || dot === e.name.length - 1
        ? "Fichier"
        : e.name.slice(dot + 1).toUpperCase();

    let dateLabel = "—";
    let modifiedTs = 0;
    if (e.modified) {
      const ts = Date.parse(e.modified);
      if (!Number.isNaN(ts)) {
        modifiedTs = ts;
        dateLabel = dateFormatter.format(ts);
      } else {
        dateLabel = e.modified;
      }
    }

    const permLabel =
      typeof e.permissions === "number"
        ? `0${(e.permissions & 0o777).toString(8)}`
        : (e.permissions ?? "—");

    return {
      name: e.name,
      lowerName: e.name.toLowerCase(),
      path: e.path,
      kind: e.kind,
      size: e.size,
      sizeLabel: isDir ? "—" : formatBytes(e.size),
      extLabel,
      dateLabel,
      modifiedTs,
      permLabel,
    };
  });
}

const ROW_HEIGHT = 32;
const COL_STORAGE_KEY = "lucidfs.columnWidths";
const VISIBLE_STORAGE_KEY = "lucidfs.visibleColumns";

interface ColumnWidths {
  size: number;
  type: number;
  modified: number;
  perms: number;
}

interface VisibleColumns {
  size: boolean;
  type: boolean;
  modified: boolean;
  perms: boolean;
}

const DEFAULT_WIDTHS: ColumnWidths = {
  size: 96,
  type: 84,
  modified: 148,
  perms: 88,
};

const DEFAULT_VISIBLE: VisibleColumns = {
  size: true,
  type: true,
  modified: true,
  perms: true,
};

function loadVisibleColumns(): VisibleColumns {
  try {
    const raw = localStorage.getItem(VISIBLE_STORAGE_KEY);
    if (!raw) return DEFAULT_VISIBLE;
    const p = JSON.parse(raw) as Partial<VisibleColumns>;
    return {
      size: p.size ?? true,
      type: p.type ?? true,
      modified: p.modified ?? true,
      perms: p.perms ?? true,
    };
  } catch {
    return DEFAULT_VISIBLE;
  }
}

function loadColumnWidths(): ColumnWidths {
  try {
    const raw = localStorage.getItem(COL_STORAGE_KEY);
    if (!raw) return DEFAULT_WIDTHS;
    const parsed = JSON.parse(raw) as Partial<ColumnWidths>;
    return {
      size: Math.max(56, Math.min(260, Number(parsed.size) || DEFAULT_WIDTHS.size)),
      type: Math.max(56, Math.min(220, Number(parsed.type) || DEFAULT_WIDTHS.type)),
      modified: Math.max(100, Math.min(280, Number(parsed.modified) || DEFAULT_WIDTHS.modified)),
      perms: Math.max(60, Math.min(200, Number(parsed.perms) || DEFAULT_WIDTHS.perms)),
    };
  } catch {
    return DEFAULT_WIDTHS;
  }
}

interface FileListProps {
  entries: PreparedEntry[];
  filter: string;
  loading: boolean;
  error: string | null;
  selected: Set<string>;
  shellIcons: Map<string, string>;
  onSelect: (path: string, multi: boolean) => void;
  onSelectMany?: (paths: string[]) => void;
  onClearSelection?: () => void;
  onOpenDir: (path: string) => void;
  onOpenFile?: (entry: PreparedEntry) => void;
  onDropIntoFolder?: (source: PreparedEntry, targetFolderPath: string) => void;
  onDragOutside?: (entry: PreparedEntry) => void;
  dropPaneId?: "local" | "remote";
  onCrossPaneDrop?: (source: PreparedEntry, targetPane: "local" | "remote") => void;
  onUp: () => void;
  onContextMenu?: (entry: PreparedEntry, e: React.MouseEvent) => void;
  onEmptyContextMenu?: (e: React.MouseEvent) => void;
}

export const FileList = React.memo(function FileList({
  entries,
  filter,
  loading,
  error,
  selected,
  shellIcons,
  onSelect,
  onSelectMany,
  onClearSelection,
  onOpenDir,
  onOpenFile,
  onDropIntoFolder,
  onDragOutside,
  dropPaneId,
  onCrossPaneDrop,
  onUp,
  onContextMenu,
  onEmptyContextMenu,
}: FileListProps) {
  const { t } = useI18n();
  const [sortBy, setSortBy] = useState<"name" | "size" | "type" | "modified">("name");
  const [sortAsc, setSortAsc] = useState(true);
  const [colWidths, setColWidths] = useState<ColumnWidths>(loadColumnWidths);
  const [visibleCols, setVisibleCols] = useState<VisibleColumns>(loadVisibleColumns);
  const [headerMenu, setHeaderMenu] = useState<ContextMenuState | null>(null);
  const [draggingEntry, setDraggingEntry] = useState<PreparedEntry | null>(null);
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  const dragX = useMotionValue(0);
  const dragY = useMotionValue(0);
  const parentRef = useRef<HTMLDivElement>(null);

  const startRowDrag = (item: PreparedEntry, e: React.PointerEvent) => {
    if (e.button !== 0 || !onDropIntoFolder) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let active = false;
    let currentTarget: string | null = null;

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!active) {
        if (Math.hypot(dx, dy) < 6) return;
        active = true;
        setDraggingEntry(item);
        hoverOpacity.set(0);
      }
      dragX.set(ev.clientX + 14);
      dragY.set(ev.clientY + 14);

      if (
        onDragOutside &&
        item.kind === "file" &&
        (ev.clientX <= 2 ||
          ev.clientY <= 2 ||
          ev.clientX >= window.innerWidth - 2 ||
          ev.clientY >= window.innerHeight - 2)
      ) {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        setDraggingEntry(null);
        setDropTargetPath(null);
        onDragOutside(item);
        return;
      }

      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const row = el?.closest("[data-drop-folder]") as HTMLElement | null;
      const target = row?.getAttribute("data-drop-folder") ?? null;
      const valid = target && target !== item.path ? target : null;
      currentTarget = valid;
      setDropTargetPath(valid);
    };

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (active) {
        if (currentTarget && onDropIntoFolder) {
          onDropIntoFolder(item, currentTarget);
        } else if (onCrossPaneDrop && dropPaneId) {
          const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
          const paneEl = el?.closest("[data-drop-pane]") as HTMLElement | null;
          const pane = paneEl?.getAttribute("data-drop-pane") as "local" | "remote" | null;
          if (pane && pane !== dropPaneId) {
            onCrossPaneDrop(item, pane);
          }
        }
      }
      setDraggingEntry(null);
      setDropTargetPath(null);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const gridTemplate = [
    "1fr",
    visibleCols.size ? `${colWidths.size}px` : null,
    visibleCols.type ? `${colWidths.type}px` : null,
    visibleCols.modified ? `${colWidths.modified}px` : null,
    visibleCols.perms ? `${colWidths.perms}px` : null,
  ]
    .filter(Boolean)
    .join(" ");

  const toggleColumn = (key: keyof VisibleColumns) => {
    setVisibleCols((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem(VISIBLE_STORAGE_KEY, JSON.stringify(next));
      } catch {

      }
      return next;
    });
  };

  const resetColumns = () => {
    setColWidths(DEFAULT_WIDTHS);
    setVisibleCols(DEFAULT_VISIBLE);
    try {
      localStorage.setItem(COL_STORAGE_KEY, JSON.stringify(DEFAULT_WIDTHS));
      localStorage.setItem(VISIBLE_STORAGE_KEY, JSON.stringify(DEFAULT_VISIBLE));
    } catch {

    }
  };

  const buildHeaderMenu = (x: number, y: number, cols: VisibleColumns): ContextMenuState => ({
    x,
    y,
    items: [
      {
        id: "col-size",
        label: t("files.col.size"),
        checked: cols.size,
        keepOpen: true,
        onSelect: () => {
          const next = { ...cols, size: !cols.size };
          toggleColumn("size");
          setHeaderMenu(buildHeaderMenu(x, y, next));
        },
      },
      {
        id: "col-type",
        label: t("files.col.type"),
        checked: cols.type,
        keepOpen: true,
        onSelect: () => {
          const next = { ...cols, type: !cols.type };
          toggleColumn("type");
          setHeaderMenu(buildHeaderMenu(x, y, next));
        },
      },
      {
        id: "col-modified",
        label: t("files.col.modified"),
        checked: cols.modified,
        keepOpen: true,
        onSelect: () => {
          const next = { ...cols, modified: !cols.modified };
          toggleColumn("modified");
          setHeaderMenu(buildHeaderMenu(x, y, next));
        },
      },
      {
        id: "col-perms",
        label: t("files.col.rights"),
        checked: cols.perms,
        keepOpen: true,
        onSelect: () => {
          const next = { ...cols, perms: !cols.perms };
          toggleColumn("perms");
          setHeaderMenu(buildHeaderMenu(x, y, next));
        },
      },
      { type: "separator" },
      {
        id: "col-reset",
        label: t("common.restore"),
        icon: <RotateCcw className="w-3.5 h-3.5 text-zinc-400" />,
        onSelect: resetColumns,
      },
    ],
  });

  const openHeaderMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setHeaderMenu(buildHeaderMenu(e.clientX, e.clientY, visibleCols));
  };

  const startResize = (key: keyof ColumnWidths, e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startWidth = colWidths[key];
    const minW = key === "modified" ? 100 : key === "perms" ? 60 : 56;
    const maxW = key === "modified" ? 280 : key === "size" ? 260 : 220;

    let latest = colWidths;
    const onMove = (ev: PointerEvent) => {

      const delta = startX - ev.clientX;
      const nextWidth = Math.max(minW, Math.min(maxW, startWidth + delta));
      latest = { ...latest, [key]: nextWidth };
      setColWidths(latest);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.cursor = "";
      try {
        localStorage.setItem(COL_STORAGE_KEY, JSON.stringify(latest));
      } catch {

      }
    };
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const resetColWidth = (key: keyof ColumnWidths) => {
    const next = { ...colWidths, [key]: DEFAULT_WIDTHS[key] };
    setColWidths(next);
    try {
      localStorage.setItem(COL_STORAGE_KEY, JSON.stringify(next));
    } catch {

    }
  };

  const hoverY = useMotionValue(0);
  const hoverOpacity = useMotionValue(0);
  const springY = useSpring(hoverY, { stiffness: 720, damping: 46, mass: 0.3 });
  const lastClickedIdxRef = useRef<number | null>(null);

  const toggleSort = (col: typeof sortBy) => {
    if (sortBy === col) setSortAsc((v) => !v);
    else {
      setSortBy(col);
      setSortAsc(true);
    }
  };

  const displayed = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = q ? entries.filter((e) => e.lowerName.includes(q)) : entries.slice();
    list.sort((a, b) => {
      const ad = a.kind === "directory" ? 0 : 1;
      const bd = b.kind === "directory" ? 0 : 1;
      if (ad !== bd) return ad - bd;
      let cmp = 0;
      if (sortBy === "name") cmp = naturalCollator.compare(a.name, b.name);
      else if (sortBy === "size") cmp = a.size - b.size;
      else if (sortBy === "type") cmp = naturalCollator.compare(a.extLabel, b.extLabel);
      else cmp = a.modifiedTs - b.modifiedTs;
      return sortAsc ? cmp : -cmp;
    });
    return list;
  }, [entries, filter, sortBy, sortAsc]);

  const rowVirtualizer = useVirtualizer({
    count: displayed.length + 1,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20,
  });

  const handleRowEnter = (index: number) => {
    hoverY.set(index * ROW_HEIGHT);
    hoverOpacity.set(1);
  };

  const handleLeave = () => {
    hoverOpacity.set(0);
  };

  return (
    <>

      <div
        onContextMenu={openHeaderMenu}
        style={{ gridTemplateColumns: gridTemplate }}
        className="group/header grid px-4 py-1.5 border-b border-white/[0.04] text-xs font-medium text-zinc-500 select-none"
      >
        {(
          [
            ["name", t("files.col.name"), "text-left pr-3", null, true],
            ["size", t("files.col.size"), "text-right px-3", "size", visibleCols.size],
            ["type", t("files.col.type"), "text-left px-3", "type", visibleCols.type],
            ["modified", t("files.col.modified"), "text-left px-3", "modified", visibleCols.modified],
          ] as const
        )
          .filter(([, , , , show]) => show)
          .map(([key, label, align, resizeKey]) => (
          <div key={key} className="relative flex items-center min-w-0">
            {resizeKey && (
              <div
                onPointerDown={(e) => startResize(resizeKey, e)}
                onDoubleClick={() => resetColWidth(resizeKey)}
                title="Redimensionner la colonne (double-clic pour réinitialiser)"
                className="group absolute left-0 -translate-x-1/2 top-0 bottom-0 w-3 cursor-col-resize z-20 flex items-center justify-center"
              >
                <span className="w-px h-3.5 bg-transparent group-hover/header:bg-white/15 group-hover:bg-white/45 group-active:bg-white/60 transition-colors duration-150" />
              </div>
            )}
            <button
              onClick={() => toggleSort(key)}
              className={`w-full inline-flex items-center gap-1 ${
                key === "size" ? "justify-end" : ""
              } ${align} hover:text-zinc-200 transition-colors cursor-pointer truncate`}
            >
              <span>{label}</span>
              <AnimatePresence initial={false}>
                {sortBy === key && (
                  <motion.svg
                    key="sort-arrow"
                    viewBox="0 0 12 12"
                    initial={{ opacity: 0, scale: 0.6 }}
                    animate={{ opacity: 1, scale: 1, rotate: sortAsc ? 0 : 180 }}
                    exit={{ opacity: 0, scale: 0.6 }}
                    transition={{ type: "spring", stiffness: 520, damping: 30 }}
                    className="w-3 h-3 shrink-0 text-zinc-300"
                    fill="none"
                  >
                    <path
                      d="M2.5 7.5L6 4L9.5 7.5"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </motion.svg>
                )}
              </AnimatePresence>
            </button>
          </div>
        ))}
        {visibleCols.perms && (
          <div className="relative flex items-center justify-end min-w-0">
            <div
              onPointerDown={(e) => startResize("perms", e)}
              onDoubleClick={() => resetColWidth("perms")}
              title="Redimensionner la colonne (double-clic pour réinitialiser)"
              className="group absolute left-0 -translate-x-1/2 top-0 bottom-0 w-3 cursor-col-resize z-20 flex items-center justify-center"
            >
              <span className="w-px h-3.5 bg-transparent group-hover/header:bg-white/15 group-hover:bg-white/45 group-active:bg-white/60 transition-colors duration-150" />
            </div>
            <span className="pl-3 text-right">{t("files.col.rights")}</span>
          </div>
        )}
      </div>

      {error ? (
        <div className="flex flex-1 items-center justify-center p-6 text-xs text-rose-400">
          {error}
        </div>
      ) : loading && entries.length === 0 ? (
        <div className="flex-1 overflow-hidden px-4 py-2 space-y-2.5">
          {Array.from({ length: 14 }).map((_, i) => (
            <div key={i} className="grid grid-cols-[1fr_96px_84px_148px_88px] gap-4 items-center">
              <div className="h-3.5 w-2/3 rounded shimmer" />
              <div className="h-3 w-12 ml-auto rounded shimmer opacity-70" />
              <div className="h-3 w-10 rounded shimmer opacity-60" />
              <div className="h-3 w-24 rounded shimmer opacity-60" />
              <div className="h-3 w-10 ml-auto rounded shimmer opacity-50" />
            </div>
          ))}
        </div>
      ) : (
        <div
          ref={parentRef}
          data-drop-pane={dropPaneId}
          onClick={() => onClearSelection?.()}
          onContextMenu={(e) => {
            e.preventDefault();
            onEmptyContextMenu?.(e);
          }}
          style={{ contain: "strict" }}
          className="min-h-0 flex-1 overflow-auto text-[13px]"
        >
          <div
            onMouseLeave={handleLeave}
            style={{ height: `${rowVirtualizer.getTotalSize()}px`, position: "relative" }}
          >
            <motion.div
              aria-hidden
              style={{ y: springY, opacity: hoverOpacity }}
              className="pointer-events-none absolute left-0 right-0 top-0 h-[32px] bg-white/[0.055] will-change-transform"
            />
            {rowVirtualizer.getVirtualItems().map((vRow) => {
              if (vRow.index === 0) {
                return (
                  <div
                    key="__parent__"
                    data-drop-folder="__parent__"
                    onMouseEnter={() => {
                      if (!draggingEntry) handleRowEnter(0);
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onClearSelection?.();
                    }}
                    onDoubleClick={onUp}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: `${ROW_HEIGHT}px`,
                      transform: `translateY(${vRow.start}px)`,
                      gridTemplateColumns: gridTemplate,
                    }}
                    className={`relative z-10 grid items-center px-4 cursor-default transition-[background-color,color,box-shadow] duration-150 ${
                      dropTargetPath === "__parent__"
                        ? "bg-white/[0.14] text-white ring-1 ring-inset ring-white/40"
                        : "text-zinc-300"
                    }`}
                  >
                    <span className="flex items-center gap-2.5 pr-3 font-medium">
                      <FileIcon name=".." kind="directory" icons={shellIcons} />
                      ..
                    </span>
                    {visibleCols.size && (
                      <span className="px-3 text-right text-zinc-600">—</span>
                    )}
                    {visibleCols.type && (
                      <span className="px-3 text-xs text-zinc-600">Parent</span>
                    )}
                    {visibleCols.modified && (
                      <span className="px-3 text-xs text-zinc-600">—</span>
                    )}
                    {visibleCols.perms && (
                      <span className="pl-3 text-right text-xs text-zinc-600">—</span>
                    )}
                  </div>
                );
              }

              const item = displayed[vRow.index - 1];
              const isSel = selected.has(item.path);
              const isDropTarget =
                item.kind === "directory" && dropTargetPath === item.path;
              const isBeingDragged = draggingEntry?.path === item.path;
              return (
                <div
                  key={item.path}
                  data-drop-folder={item.kind === "directory" ? item.path : undefined}
                  onPointerDown={(e) => startRowDrag(item, e)}
                  onMouseEnter={() => {
                    if (!draggingEntry) handleRowEnter(vRow.index);
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    const idx = vRow.index - 1;
                    if (e.shiftKey && lastClickedIdxRef.current !== null && onSelectMany) {
                      const a = Math.min(lastClickedIdxRef.current, idx);
                      const b = Math.max(lastClickedIdxRef.current, idx);
                      const rangePaths = displayed.slice(a, b + 1).map((x) => x.path);
                      onSelectMany(rangePaths);
                    } else {
                      lastClickedIdxRef.current = idx;
                      onSelect(item.path, e.ctrlKey || e.metaKey);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!isSel) onSelect(item.path, false);
                    onContextMenu?.(item, e);
                  }}
                  onDoubleClick={() => {
                    if (item.kind === "directory") onOpenDir(item.path);
                    else if (item.kind === "file") onOpenFile?.(item);
                  }}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${ROW_HEIGHT}px`,
                    transform: `translateY(${vRow.start}px)`,
                    gridTemplateColumns: gridTemplate,
                  }}
                  className={`relative z-10 grid items-center px-4 cursor-default transition-[background-color,color,box-shadow,opacity] duration-150 ease-out ${
                    isBeingDragged
                      ? "opacity-40"
                      : isDropTarget
                        ? "bg-white/[0.14] text-white ring-1 ring-inset ring-white/40"
                        : isSel
                          ? "bg-white/[0.11] text-white ring-1 ring-inset ring-white/[0.1]"
                          : "text-zinc-200"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2.5 pr-3">
                    <FileIcon
                      name={item.name}
                      kind={item.kind}
                      icons={shellIcons}
                    />
                    <span className="truncate">{item.name}</span>
                  </span>
                  {visibleCols.size && (
                    <span
                      className={`px-3 text-right text-xs tabular-nums flex items-center justify-end ${
                        isSel ? "text-zinc-200" : "text-zinc-400"
                      }`}
                    >
                      {item.sizeLabel === "__loading__" ? (
                        <motion.span
                          initial={{ opacity: 0, scale: 0.7 }}
                          animate={{ opacity: 1, scale: 1 }}
                          transition={{ duration: 0.14 }}
                          className="inline-flex items-center"
                        >
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-400" />
                        </motion.span>
                      ) : item.kind === "directory" && item.size > 0 ? (
                        <motion.span
                          key={item.sizeLabel}
                          initial={{ opacity: 0, y: 3, scale: 0.94 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          transition={{ type: "spring", stiffness: 480, damping: 32 }}
                        >
                          {item.sizeLabel}
                        </motion.span>
                      ) : (
                        item.sizeLabel
                      )}
                    </span>
                  )}
                  {visibleCols.type && (
                    <span
                      className={`px-3 text-xs truncate ${
                        isSel ? "text-zinc-300" : "text-zinc-500"
                      }`}
                    >
                      {item.extLabel}
                    </span>
                  )}
                  {visibleCols.modified && (
                    <span
                      className={`px-3 text-xs tabular-nums truncate ${
                        isSel ? "text-zinc-300" : "text-zinc-500"
                      }`}
                    >
                      {item.dateLabel}
                    </span>
                  )}
                  {visibleCols.perms && (
                    <span
                      className={`pl-3 text-right text-xs tabular-nums ${
                        isSel ? "text-zinc-300" : "text-zinc-500"
                      }`}
                    >
                      {item.permLabel}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <ContextMenu menu={headerMenu} onClose={() => setHeaderMenu(null)} />

      <AnimatePresence>
        {draggingEntry && (
          <motion.div
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.9 }}
            transition={{ duration: 0.12 }}
            style={{ x: dragX, y: dragY }}
            className="fixed top-0 left-0 z-[120] pointer-events-none flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#18181d]/95 backdrop-blur-xl border border-white/[0.14] shadow-2xl text-xs font-medium text-white"
          >
            <FileIcon
              name={draggingEntry.name}
              kind={draggingEntry.kind}
              icons={shellIcons}
              className="w-4 h-4 shrink-0"
            />
            <span className="max-w-[200px] truncate">{draggingEntry.name}</span>
            {dropTargetPath && (
              <span className="text-[10.5px] text-emerald-400 pl-1">→ {t("common.move")}</span>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
});
