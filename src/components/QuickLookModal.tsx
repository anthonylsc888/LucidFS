import { invoke } from "@tauri-apps/api/core";
import { AnimatePresence, motion } from "framer-motion";
import { Edit3, Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "../lib/i18n";
import { FileIcon } from "./FileIcon";
import type { PreparedEntry } from "./FileList";

interface QuickLookModalProps {
  entry: PreparedEntry | null;
  sessionId: string | null;
  shellIcons: Map<string, string>;
  onClose: () => void;
  onOpenEditor: (entry: PreparedEntry) => void;
}

export function QuickLookModal({
  entry,
  sessionId,
  shellIcons,
  onClose,
  onOpenEditor,
}: QuickLookModalProps) {
  const { t } = useI18n();
  const [loading, setLoading] = useState(false);
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!entry || !sessionId || entry.kind !== "file") return;
    let cancelled = false;
    setLoading(true);
    setContent(null);
    setError(null);
    void invoke<string>("read_remote_text", {
      sessionId,
      remotePath: entry.path,
    })
      .then((text) => {
        if (!cancelled) setContent(text.slice(0, 120_000));
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [entry, sessionId]);

  useEffect(() => {
    if (!entry) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === " ") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [entry, onClose]);

  return (
    <AnimatePresence>
      {entry && (
        <motion.div
          key="quicklook-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          onClick={onClose}
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-6"
        >
          <motion.div
            key="quicklook-panel"
            initial={{ opacity: 0, scale: 0.96, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 4 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
            }}
            className="w-full max-w-2xl h-[70vh] rounded-2xl border shadow-2xl overflow-hidden flex flex-col"
          >
            <div
              style={{
                backgroundColor: "var(--bg-panel)",
                borderColor: "var(--border-subtle)",
              }}
              className="h-11 px-4 border-b flex items-center justify-between gap-3 shrink-0"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <FileIcon
                  name={entry.name}
                  kind={entry.kind}
                  icons={shellIcons}
                  className="w-4 h-4 shrink-0"
                />
                <span className="text-[13px] font-semibold text-white truncate">
                  {entry.name}
                </span>
                <span className="text-[11px] text-zinc-500 tabular-nums shrink-0">
                  {entry.sizeLabel}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    onOpenEditor(entry);
                    onClose();
                  }}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white/[0.08] hover:bg-white/[0.14] text-xs text-white cursor-pointer"
                >
                  <Edit3 className="w-3 h-3" />
                  {t("common.edit")}
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="p-1.5 rounded-full hover:bg-white/10 text-zinc-400 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-auto p-4 bg-[#0f0f12]">
              {loading ? (
                <div className="h-full flex items-center justify-center gap-2 text-xs text-zinc-400">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {t("common.loading")}
                </div>
              ) : error ? (
                <div className="h-full flex items-center justify-center text-xs text-zinc-500 text-center px-6">
                  {t("quicklook.binary")} ({error})
                </div>
              ) : (
                <pre className="text-[12px] leading-relaxed text-zinc-200 whitespace-pre-wrap break-words font-mono select-text">
                  {content}
                </pre>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
