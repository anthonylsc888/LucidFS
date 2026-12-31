import { getCurrentWindow } from "@tauri-apps/api/window";
import { motion } from "framer-motion";
import {
  Copy,
  Download,
  Folder,
  Minus,
  Search,
  Settings,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "../lib/i18n";
import { LucidLogo } from "./LucidLogo";

export type AppMode = "files" | "ssh";

interface TopBarProps {
  mode: AppMode;
  onModeChange: (mode: AppMode) => void;
  settingsActive: boolean;
  onToggleSettings: () => void;
  onOpenPalette: () => void;
  updateAvailable?: boolean;
  onOpenUpdate?: () => void;
}

const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export function TopBar({
  mode,
  onModeChange,
  settingsActive,
  onToggleSettings,
  onOpenPalette,
  updateAvailable,
  onOpenUpdate,
}: TopBarProps) {
  const { t } = useI18n();
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    if (!isTauri()) return;
    const appWindow = getCurrentWindow();
    void appWindow.isMaximized().then(setIsMaximized).catch(() => {});
    let unlisten: (() => void) | undefined;
    void appWindow
      .onResized(() => {
        void appWindow.isMaximized().then(setIsMaximized).catch(() => {});
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  return (
    <header
      data-tauri-drag-region
      className="relative h-11 shrink-0 pl-4 pr-0 bg-[#141418] border-b border-white/[0.07] flex items-center justify-between select-none z-30"
    >

      <div
        data-tauri-drag-region
        className="flex items-center gap-2 pr-2 cursor-default shrink-0"
      >
        <motion.div
          layoutId="lucid-brand-mark"
          transition={{ type: "spring", stiffness: 240, damping: 26, mass: 0.9 }}
          data-tauri-drag-region
          className="w-5 h-5 flex items-center justify-center pointer-events-none shrink-0"
        >
          <LucidLogo className="w-5 h-5" />
        </motion.div>
        <span
          data-tauri-drag-region
          className="text-[13px] font-semibold tracking-tight text-white pointer-events-none"
        >
          LucidFS
        </span>
      </div>

      <nav
        aria-label="Mode principal"
        className="absolute left-1/2 -translate-x-1/2 h-full flex items-center gap-1"
      >
        {(
          [
            { id: "files", label: t("topbar.files"), icon: Folder },
            { id: "ssh", label: t("topbar.ssh"), icon: Terminal },
          ] as const
        ).map(({ id, label, icon: Icon }) => {
          const active = !settingsActive && mode === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onModeChange(id)}
              style={{
                color: active ? "var(--text-primary)" : "var(--text-muted)",
              }}
              className="relative h-8 flex items-center gap-1.5 px-3.5 rounded-full text-xs font-medium transition-colors cursor-pointer hover:opacity-100"
            >
              {active && (
                <motion.span
                  layoutId="top-mode-pill"
                  transition={{ type: "spring", stiffness: 520, damping: 38 }}
                  style={{
                    backgroundColor: "var(--pill-bg)",
                  }}
                  className="absolute inset-0 rounded-full"
                />
              )}
              <Icon className="relative z-10 w-3.5 h-3.5" />
              <span className="relative z-10">{label}</span>
            </button>
          );
        })}
      </nav>

      <div data-tauri-drag-region className="flex-1 h-full" />

      <div className="flex items-center h-full">
        <div className="flex items-center gap-1.5 pr-3">
          <button
            onClick={onOpenPalette}
            style={{
              backgroundColor: "var(--hover-bg)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
            className="hidden md:flex items-center gap-2 pl-2.5 pr-1.5 py-1 rounded-md border text-[11px] hover:opacity-90 transition-opacity cursor-pointer"
            title={t("topbar.searchTooltip")}
          >
            <Search className="w-3 h-3 opacity-80" />
            <span>{t("topbar.search")}</span>
            <kbd
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-muted)",
              }}
              className="px-1.5 py-[1px] rounded border text-[10px] font-medium tracking-tight"
            >
              Ctrl K
            </kbd>
          </button>

          <motion.button
            whileHover={{ rotate: 45 }}
            whileTap={{ scale: 0.9 }}
            transition={{ type: "spring", stiffness: 520, damping: 28 }}
            onClick={onToggleSettings}
            title={t("topbar.settings")}
            className={`p-1.5 rounded-md border transition-colors cursor-pointer ${
              settingsActive
                ? "bg-white/[0.1] border-white/[0.12] text-white"
                : "bg-transparent border-transparent text-zinc-400 hover:text-white hover:bg-white/[0.06]"
            }`}
          >
            <Settings className="w-3.5 h-3.5" />
          </motion.button>

          {updateAvailable && onOpenUpdate && (
            <motion.button
              type="button"
              initial={{ opacity: 0, scale: 0.94 }}
              animate={{ opacity: 1, scale: 1 }}
              whileTap={{ scale: 0.96 }}
              onClick={onOpenUpdate}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white hover:bg-zinc-200 text-[#0f0f12] text-[11px] font-semibold transition-colors cursor-pointer shrink-0"
            >
              <Download className="w-3 h-3" />
              <span>{t("topbar.updateAvailable")}</span>
            </motion.button>
          )}
        </div>

        <div className="w-px h-5 bg-white/[0.08] mr-1" />

        <div className="flex items-center h-full">
          <button
            onClick={() => isTauri() && void getCurrentWindow().minimize()}
            title={t("common.minimize")}
            className="w-11 h-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => isTauri() && void getCurrentWindow().toggleMaximize()}
            title={isMaximized ? t("common.restore") : t("common.maximize")}
            className="w-11 h-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            {isMaximized ? <Copy className="w-3 h-3" /> : <Square className="w-3 h-3" />}
          </button>
          <button
            onClick={() => isTauri() && void getCurrentWindow().close()}
            title={t("common.close")}
            className="w-11 h-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-rose-600 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </header>
  );
}
