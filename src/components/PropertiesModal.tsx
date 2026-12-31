import { invoke } from "@tauri-apps/api/core";
import { AnimatePresence, motion } from "framer-motion";
import { Calculator, Loader2, X } from "lucide-react";
import React, { useEffect, useState } from "react";
import { useI18n } from "../lib/i18n";
import { FileIcon } from "./FileIcon";
import { formatBytes, type PreparedEntry } from "./FileList";

interface PropertiesModalProps {
  entry: PreparedEntry | null;
  sessionId?: string | null;
  shellIcons: Map<string, string>;
  onClose: () => void;
  onFolderSizeCalculated?: (path: string, bytes: number) => void;
  onApply: (newName: string | null, newMode: number | null) => Promise<void>;
}

const BIT_ROWS = [
  { label: "Propriétaire", r: 0o400, w: 0o200, x: 0o100 },
  { label: "Groupe", r: 0o040, w: 0o020, x: 0o010 },
  { label: "Autres", r: 0o004, w: 0o002, x: 0o001 },
] as const;

function parseInitialMode(permLabel: string): number {
  if (/^0?[0-7]{3,4}$/.test(permLabel)) {
    return parseInt(permLabel, 8) & 0o777;
  }
  return 0o644;
}

function parentOf(fullPath: string): string {
  const trimmed = fullPath.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  if (idx <= 0) return "/";
  return trimmed.slice(0, idx);
}

export function PropertiesModal({
  entry,
  sessionId,
  shellIcons,
  onClose,
  onFolderSizeCalculated,
  onApply,
}: PropertiesModalProps) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [mode, setMode] = useState(0o644);
  const [initialMode, setInitialMode] = useState(0o644);
  const [saving, setSaving] = useState(false);
  const [dirSize, setDirSize] = useState<number | null>(null);
  const [dirSizeLoading, setDirSizeLoading] = useState(false);

  useEffect(() => {
    if (!entry) return;
    setName(entry.name);
    const m = parseInitialMode(entry.permLabel);
    setMode(m);
    setInitialMode(m);

    const alreadyCalculated =
      entry.kind === "directory" &&
      entry.sizeLabel !== "—" &&
      entry.sizeLabel !== "__loading__" &&
      entry.size > 0;
    setDirSize(alreadyCalculated ? entry.size : null);
    setDirSizeLoading(false);
  }, [entry]);

  const handleCalculateDirSize = () => {
    if (!entry || !sessionId || dirSizeLoading) return;
    setDirSizeLoading(true);
    void invoke<number>("fs_dir_size", { sessionId, path: entry.path })
      .then((bytes) => {
        setDirSize(bytes);
        onFolderSizeCalculated?.(entry.path, bytes);
      })
      .catch(() => {})
      .finally(() => {
        setDirSizeLoading(false);
      });
  };

  const handleBackdropClick = () => {
    void invoke("play_windows_beep").catch(() => {});
  };

  const toggleBit = (bit: number) => {
    setMode((prev) => prev ^ bit);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!entry) return;
    const trimmed = name.trim();
    const renamed = trimmed && trimmed !== entry.name ? trimmed : null;
    const chmodded = mode !== initialMode ? mode : null;
    if (!renamed && chmodded === null) {
      onClose();
      return;
    }
    setSaving(true);
    try {
      await onApply(renamed, chmodded);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const octalStr = `0${mode.toString(8).padStart(3, "0")}`;

  return (
    <AnimatePresence>
      {entry && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          className="fixed inset-0 z-[70] bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={handleBackdropClick}
        >
          <motion.form
            initial={{ opacity: 0, y: 10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.98 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
            onSubmit={handleSubmit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-[#141418] border border-white/[0.09] shadow-2xl overflow-hidden flex flex-col"
          >

            <div className="h-11 px-4 flex items-center justify-between bg-[#111115]">
              <span className="text-[13px] font-semibold text-white truncate pr-2">
                {t("props.title")}: {entry.name}
              </span>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-full hover:bg-white/10 text-zinc-400 hover:text-white transition-colors cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">

              <div className="flex items-center gap-3.5">
                <FileIcon
                  name={entry.name}
                  kind={entry.kind}
                  icons={shellIcons}
                  className="w-9 h-9 shrink-0"
                />
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-white/[0.04] border border-white/10 text-sm text-white outline-none focus:border-indigo-400"
                />
              </div>

              <div className="rounded-xl bg-white/[0.03] px-4 py-3 space-y-2 text-xs">
                <div className="grid grid-cols-[96px_1fr] gap-2">
                  <span className="text-zinc-500">{t("props.type")}</span>
                  <span className="text-zinc-200">
                    {entry.kind === "directory"
                      ? t("files.kind.directory")
                      : `${t("files.kind.file")} ${entry.extLabel}`}
                  </span>
                </div>
                <div className="grid grid-cols-[96px_1fr] gap-2">
                  <span className="text-zinc-500">{t("props.path")}</span>
                  <span className="text-zinc-200 break-all select-text">
                    {parentOf(entry.path)}
                  </span>
                </div>
                <div className="grid grid-cols-[96px_1fr] gap-2 items-center">
                  <span className="text-zinc-500">{t("props.size")}</span>
                  <span className="text-zinc-200 tabular-nums flex items-center gap-2">
                    {entry.kind === "directory" ? (
                      dirSizeLoading ? (
                        <span className="inline-flex items-center gap-1.5 text-zinc-400">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          {t("common.loading")}
                        </span>
                      ) : dirSize != null ? (
                        <span>
                          {formatBytes(dirSize)} ({dirSize.toLocaleString()} B)
                        </span>
                      ) : (
                        <span>—</span>
                      )
                    ) : (
                      `${entry.sizeLabel} (${entry.size.toLocaleString()} B)`
                    )}
                    {entry.kind === "directory" && sessionId && !dirSizeLoading && (
                      <button
                        type="button"
                        onClick={handleCalculateDirSize}
                        title={t("props.calcSize")}
                        className="p-1 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
                      >
                        <Calculator className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </span>
                </div>
                <div className="grid grid-cols-[96px_1fr] gap-2">
                  <span className="text-zinc-500">{t("props.modified")}</span>
                  <span className="text-zinc-200 tabular-nums">{entry.dateLabel}</span>
                </div>
              </div>

              <div className="rounded-xl bg-white/[0.03] px-4 py-3 space-y-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-zinc-400 font-medium">{t("props.permissions")}</span>
                  <span className="text-white tabular-nums font-medium">{octalStr}</span>
                </div>
                <div className="grid grid-cols-[1fr_56px_56px_64px] gap-1 text-[11px] text-zinc-500 pb-0.5">
                  <span />
                  <span className="text-center">{t("props.read")}</span>
                  <span className="text-center">{t("props.write")}</span>
                  <span className="text-center">{t("props.exec")}</span>
                </div>
                {BIT_ROWS.map((row, idx) => (
                  <div
                    key={row.label}
                    className="grid grid-cols-[1fr_56px_56px_64px] items-center gap-1 text-xs text-zinc-300"
                  >
                    <span>
                      {idx === 0
                        ? t("props.owner")
                        : idx === 1
                          ? t("props.group")
                          : t("props.other")}
                    </span>
                    {[row.r, row.w, row.x].map((bit) => (
                      <label key={bit} className="flex justify-center cursor-pointer">
                        <input
                          type="checkbox"
                          checked={(mode & bit) !== 0}
                          onChange={() => toggleBit(bit)}
                          className="w-3.5 h-3.5 rounded accent-white cursor-pointer"
                        />
                      </label>
                    ))}
                  </div>
                ))}
              </div>
            </div>

            <div className="px-4 py-3 bg-[#111115] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg text-xs font-medium text-zinc-300 hover:bg-white/[0.06] transition-colors cursor-pointer"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 rounded-lg text-xs font-semibold bg-white hover:bg-zinc-200 text-[#0f0f12] disabled:opacity-40 transition-colors cursor-pointer"
              >
                {saving ? t("common.loading") : "OK"}
              </button>
            </div>
          </motion.form>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
