import { invoke } from "@tauri-apps/api/core";
import { AnimatePresence, motion } from "framer-motion";
import { Loader2, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { FileIcon } from "./FileIcon";
import { formatBytes } from "./FileList";

interface VfsEntry {
  name: string;
  path: string;
  kind: "file" | "directory" | "symlink" | "other";
  size: number;
  modified?: string;
  permissions?: number | string;
}

interface RemoteSearchModalProps {
  open: boolean;
  sessionId: string | null;
  rootPath: string;
  shellIcons: Map<string, string>;
  onClose: () => void;
  onNavigateTo: (entry: VfsEntry) => void;
}

export function RemoteSearchModal({
  open,
  sessionId,
  rootPath,
  shellIcons,
  onClose,
  onNavigateTo,
}: RemoteSearchModalProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<VfsEntry[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 40);
    } else {
      setResults([]);
      setSearched(false);
    }
  }, [open]);

  const runSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!sessionId || !query.trim()) return;
    setSearching(true);
    setSearched(true);
    try {
      const found = await invoke<VfsEntry[]>("search_remote_recursive", {
        sessionId,
        rootPath,
        query: query.trim(),
        maxResults: 200,
      });
      setResults(found);
    } catch {
      setResults([]);
    } finally {
      setSearching(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="search-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          onClick={onClose}
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-start justify-center pt-[12vh] p-4 select-none"
        >
          <motion.div
            key="search-panel"
            initial={{ opacity: 0, scale: 0.97, y: -6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: -6 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[620px] rounded-2xl bg-[#141418] border border-white/[0.09] shadow-2xl overflow-hidden flex flex-col max-h-[68vh]"
          >
            <form onSubmit={(e) => void runSearch(e)} className="flex items-center gap-2.5 px-4 h-12 bg-[#111115]">
              {searching ? (
                <Loader2 className="w-4 h-4 text-zinc-400 animate-spin shrink-0" />
              ) : (
                <Search className="w-4 h-4 text-zinc-400 shrink-0" />
              )}
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Rechercher dans ${rootPath} (ex: config, *.log)…`}
                className="flex-1 bg-transparent text-xs text-white placeholder:text-zinc-500 outline-none"
              />
              <button
                type="submit"
                disabled={searching || !query.trim()}
                className="px-2.5 py-1 rounded-lg bg-white text-[#0f0f12] text-[11px] font-semibold hover:bg-zinc-200 disabled:opacity-40 transition-colors cursor-pointer"
              >
                Chercher
              </button>
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </form>

            <div className="flex-1 overflow-y-auto p-2 space-y-0.5 min-h-[120px]">
              {!searched && (
                <p className="text-center text-xs text-zinc-500 py-8">
                  Saisis un nom de fichier, un mot-clé ou une extension (<code className="text-zinc-400">*.json</code>) puis appuie sur Entrée.
                </p>
              )}
              {searched && !searching && results.length === 0 && (
                <p className="text-center text-xs text-zinc-500 py-8">
                  Aucun résultat pour « {query} ».
                </p>
              )}
              {results.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => {
                    onNavigateTo(entry);
                    onClose();
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-white/[0.06] text-left transition-colors cursor-pointer"
                >
                  <FileIcon
                    name={entry.name}
                    kind={entry.kind}
                    icons={shellIcons}
                    className="w-4 h-4 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs text-zinc-100 truncate">{entry.name}</div>
                    <div className="text-[11px] text-zinc-500 truncate">{entry.path}</div>
                  </div>
                  <span className="text-[11px] text-zinc-500 tabular-nums shrink-0">
                    {entry.kind === "directory" ? "Dossier" : formatBytes(entry.size)}
                  </span>
                </button>
              ))}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
