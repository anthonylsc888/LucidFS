import { AnimatePresence, motion } from "framer-motion";
import { CornerDownLeft, Search } from "lucide-react";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../lib/i18n";

export interface PaletteAction {
  id: string;
  label: string;
  subtitle: string;
  icon: React.ReactNode;
  shortcut?: string;
  onRun: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  actions: PaletteAction[];
  onClose: () => void;
}

export function CommandPalette({ open, actions, onClose }: CommandPaletteProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) =>
        a.label.toLowerCase().includes(q) || a.subtitle.toLowerCase().includes(q)
    );
  }, [actions, query]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-start justify-center pt-[14vh] px-4"
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, y: -12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl rounded-xl overflow-hidden bg-[#151519] border border-white/[0.1] shadow-2xl"
          >
            <div className="flex items-center gap-3 px-4 py-3.5 border-b border-white/10">
              <Search className="w-4 h-4 text-zinc-400" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActiveIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setActiveIdx((i) => Math.min(i + 1, Math.max(0, results.length - 1)));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setActiveIdx((i) => Math.max(0, i - 1));
                  } else if (e.key === "Enter" && results[activeIdx]) {
                    e.preventDefault();
                    results[activeIdx].onRun();
                    onClose();
                  } else if (e.key === "Escape") {
                    onClose();
                  }
                }}
                placeholder={t("palette.placeholder")}
                className="flex-1 bg-transparent text-sm text-white placeholder:text-zinc-500 outline-none"
              />
            </div>

            <div className="max-h-80 overflow-y-auto p-2 space-y-1">
              {results.length === 0 ? (
                <p className="text-center text-xs text-zinc-500 py-8">
                  {t("palette.empty")}
                </p>
              ) : (
                results.map((action, idx) => {
                  const active = idx === activeIdx;
                  return (
                    <button
                      key={action.id}
                      onMouseEnter={() => setActiveIdx(idx)}
                      onClick={() => {
                        action.onRun();
                        onClose();
                      }}
                      className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left transition-colors cursor-pointer ${
                        active
                          ? "bg-white/[0.09] border border-white/[0.1]"
                          : "border border-transparent hover:bg-white/[0.04]"
                      }`}
                    >
                      <div className="w-8 h-8 rounded-lg bg-white/[0.06] border border-white/[0.08] flex items-center justify-center text-zinc-200 shrink-0">
                        {action.icon}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-medium text-white truncate">
                          {action.label}
                        </div>
                        <div className="text-xs text-zinc-500 truncate">
                          {action.subtitle}
                        </div>
                      </div>
                      {action.shortcut ? (
                        <kbd className="px-1.5 py-0.5 rounded bg-black/40 border border-white/[0.08] text-[10px] font-mono text-zinc-400">
                          {action.shortcut}
                        </kbd>
                      ) : active ? (
                        <CornerDownLeft className="w-3.5 h-3.5 text-zinc-400" />
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
