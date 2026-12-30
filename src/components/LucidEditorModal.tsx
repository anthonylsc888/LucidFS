import { invoke } from "@tauri-apps/api/core";
import { AnimatePresence, motion } from "framer-motion";
import { Loader2, Save, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { FileIcon } from "./FileIcon";

interface LucidEditorModalProps {
  open: boolean;
  sessionId: string | null;
  remotePath: string;
  fileName: string;
  shellIcons: Map<string, string>;
  onClose: () => void;
  onSaved: () => void;
  onNotify: (msg: string) => void;
}

export function LucidEditorModal({
  open,
  sessionId,
  remotePath,
  fileName,
  shellIcons,
  onClose,
  onSaved,
  onNotify,
}: LucidEditorModalProps) {
  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const lineNumsRef = useRef<HTMLDivElement>(null);

  const isDirty = content !== savedContent;

  useEffect(() => {
    if (!open || !sessionId || !remotePath) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setContent("");
    setSavedContent("");

    void invoke<string>("read_remote_text", { sessionId, remotePath })
      .then((text) => {
        if (cancelled) return;
        setContent(text);
        setSavedContent(text);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, sessionId, remotePath]);

  const handleSave = async () => {
    if (!sessionId || saving || loading || error) return;
    setSaving(true);
    try {
      await invoke("write_remote_text", {
        sessionId,
        remotePath,
        content,
      });
      setSavedContent(content);
      onNotify(`Enregistré : ${fileName}`);
      onSaved();
    } catch (err) {
      onNotify(`Erreur sauvegarde : ${String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        e.stopPropagation();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  });

  const lineCount = useMemo(() => content.split("\n").length, [content]);

  const syncScroll = () => {
    if (lineNumsRef.current && textareaRef.current) {
      lineNumsRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          className="fixed inset-0 z-[75] bg-black/50 backdrop-blur-xs flex items-center justify-center p-5"
          onClick={() => void invoke("play_windows_beep").catch(() => {})}
        >
          <motion.div
            initial={{ opacity: 0, y: 10, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.985 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-5xl h-[82vh] rounded-2xl bg-[#141418] border border-white/[0.09] shadow-2xl overflow-hidden flex flex-col"
          >

            <div className="h-11 px-4 flex items-center justify-between bg-[#111115] shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <FileIcon name={fileName} kind="file" icons={shellIcons} className="w-4 h-4 shrink-0" />
                <span className="text-[13px] font-semibold text-white truncate">{fileName}</span>
                {isDirty && (
                  <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" title="Modifications non enregistrées" />
                )}
                <span className="text-[11px] text-zinc-500 truncate hidden sm:inline">
                  {remotePath}
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={saving || loading || Boolean(error) || !isDirty}
                  className="flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold bg-white hover:bg-zinc-200 text-[#0f0f12] disabled:opacity-35 transition-colors cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{saving ? "Enregistrement…" : "Enregistrer"}</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="p-1.5 rounded-full hover:bg-white/10 text-zinc-400 hover:text-white transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 flex bg-[#0f0f12] relative">
              {loading ? (
                <div className="flex-1 flex items-center justify-center gap-2 text-xs text-zinc-400">
                  <Loader2 className="w-4 h-4 animate-spin text-zinc-300" />
                  <span>Chargement du fichier…</span>
                </div>
              ) : error ? (
                <div className="flex-1 flex items-center justify-center p-6 text-xs text-rose-400 text-center">
                  {error}
                </div>
              ) : (
                <>
                  <div
                    ref={lineNumsRef}
                    aria-hidden
                    className="w-12 shrink-0 py-3 pr-2.5 text-right font-mono text-xs leading-6 text-zinc-600 select-none overflow-hidden bg-[#111115]/50 tabular-nums"
                  >
                    {Array.from({ length: lineCount }, (_, i) => (
                      <div key={i}>{i + 1}</div>
                    ))}
                  </div>
                  <textarea
                    ref={textareaRef}
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                    onScroll={syncScroll}
                    spellCheck={false}
                    className="flex-1 min-w-0 p-3 font-mono text-xs leading-6 text-zinc-200 bg-transparent outline-none resize-none whitespace-pre overflow-auto selection:bg-white/20"
                  />
                </>
              )}
            </div>

            <div className="h-7 px-4 bg-[#111115] flex items-center justify-between text-[11px] text-zinc-500 shrink-0 tabular-nums">
              <span>{lineCount} lignes • {content.length.toLocaleString("fr-FR")} caractères</span>
              <span>Ctrl+S pour enregistrer</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
