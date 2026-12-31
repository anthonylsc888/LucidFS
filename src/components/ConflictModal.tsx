import { invoke } from "@tauri-apps/api/core";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, X } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../lib/i18n";
import { formatBytes } from "./FileList";

export type ConflictAction = "overwrite" | "skip" | "rename" | "newer";

export interface ConflictInfo {
  fileName: string;
  sourceSize: number;
  destSize: number;
  destModifiedMs?: number | null;
}

interface ConflictModalProps {
  conflict: ConflictInfo | null;
  onResolve: (action: ConflictAction, applyAll: boolean) => void;
  onCancel: () => void;
}

export function ConflictModal({ conflict, onResolve, onCancel }: ConflictModalProps) {
  const { t } = useI18n();
  const [applyAll, setApplyAll] = useState(false);

  const handleBackdrop = () => {
    void invoke("play_windows_beep").catch(() => {});
  };

  return (
    <AnimatePresence>
      {conflict && (
        <motion.div
          key="conflict-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          onClick={handleBackdrop}
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4 select-none"
        >
          <motion.div
            key="conflict-panel"
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 6 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[440px] rounded-2xl bg-[#141418] border border-white/[0.09] shadow-2xl overflow-hidden"
          >
            <div className="h-11 px-4 flex items-center justify-between bg-[#111115]">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400" />
                <span className="text-[13px] font-semibold text-white">{t("conflict.title")}</span>
              </div>
              <button
                type="button"
                onClick={onCancel}
                className="p-1.5 rounded-full hover:bg-white/10 text-zinc-400 hover:text-white transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="space-y-1">
                <p className="text-xs text-zinc-300">
                  <span className="font-semibold text-white">{conflict.fileName}</span> — {t("conflict.exists")}
                </p>
                <div className="flex items-center gap-4 text-[11px] text-zinc-500 pt-1 tabular-nums">
                  <span>{t("conflict.source")}: {formatBytes(conflict.sourceSize)}</span>
                  <span>{t("conflict.destination")}: {formatBytes(conflict.destSize)}</span>
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={applyAll}
                  onChange={(e) => setApplyAll(e.target.checked)}
                  className="rounded border-white/20 bg-white/[0.05] accent-white cursor-pointer"
                />
                {t("conflict.applyAll")}
              </label>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => onResolve("overwrite", applyAll)}
                  className="px-3 py-2 rounded-xl bg-white text-[#0f0f12] text-xs font-semibold hover:bg-zinc-200 transition-colors cursor-pointer"
                >
                  {t("conflict.overwrite")}
                </button>
                <button
                  type="button"
                  onClick={() => onResolve("newer", applyAll)}
                  className="px-3 py-2 rounded-xl bg-white/[0.08] text-zinc-100 text-xs font-medium hover:bg-white/[0.14] transition-colors cursor-pointer"
                >
                  {t("conflict.newer")}
                </button>
                <button
                  type="button"
                  onClick={() => onResolve("rename", applyAll)}
                  className="px-3 py-2 rounded-xl bg-white/[0.06] text-zinc-200 text-xs font-medium hover:bg-white/[0.12] transition-colors cursor-pointer"
                >
                  {t("conflict.rename")}
                </button>
                <button
                  type="button"
                  onClick={() => onResolve("skip", applyAll)}
                  className="px-3 py-2 rounded-xl bg-transparent border border-white/[0.08] text-zinc-400 text-xs font-medium hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                >
                  {t("conflict.skip")}
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
