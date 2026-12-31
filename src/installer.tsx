import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { AnimatePresence, motion } from "framer-motion";
import { Check, FolderOpen, Loader2, Minus, Play, X } from "lucide-react";
import { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { LucidLogo } from "./components/LucidLogo";
import { I18nProvider, useI18n } from "./lib/i18n";
import "./index.css";

interface InstallProgress {
  step: string;
  percent: number;
}

function InstallerApp() {
  const { t } = useI18n();
  const [installDir, setInstallDir] = useState("");
  const [desktopShortcut, setDesktopShortcut] = useState(true);
  const [startMenuShortcut, setStartMenuShortcut] = useState(true);
  const [phase, setPhase] = useState<"ready" | "installing" | "done" | "error">("ready");
  const [progress, setProgress] = useState(0);
  const [stepLabel, setStepLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState("0.1.1");
  const [isUpdate, setIsUpdate] = useState(false);

  useEffect(() => {
    void invoke<{ default_dir: string; version: string; is_update?: boolean }>(
      "get_installer_info"
    )
      .then((info) => {
        setInstallDir(info.default_dir);
        setVersion(info.version);
        setIsUpdate(Boolean(info.is_update));
      })
      .catch(() => {});

    let unlisten: (() => void) | undefined;
    void listen<InstallProgress>("install-progress", (ev) => {
      setStepLabel(ev.payload.step);
      setProgress(ev.payload.percent);
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const pickFolder = async () => {
    const selected = await openDialog({
      directory: true,
      defaultPath: installDir || undefined,
    });
    if (typeof selected === "string") {
      setInstallDir(selected);
    }
  };

  const handleInstall = async () => {
    setPhase("installing");
    setError(null);
    setProgress(8);
    setStepLabel("Préparation…");
    try {
      await invoke("run_install", {
        installDir,
        desktopShortcut,
        startMenuShortcut,
      });
      setProgress(100);
      setStepLabel("Installation terminée");
      setPhase("done");
    } catch (err) {
      setError(String(err));
      setPhase("error");
    }
  };

  const handleLaunch = async () => {
    try {
      await invoke("launch_installed_app", { installDir });
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <div className="h-screen w-screen bg-[#0f0f12] text-zinc-100 flex flex-col overflow-hidden select-none border border-white/[0.08]">
      <header
        data-tauri-drag-region
        className="h-10 shrink-0 pl-4 pr-0 flex items-center justify-between bg-[#141418] border-b border-white/[0.06]"
      >
        <div data-tauri-drag-region className="flex items-center gap-2 pointer-events-none">
          <LucidLogo className="w-4 h-4" />
          <span className="text-xs font-semibold text-white tracking-tight">
            LucidFS Setup
          </span>
          <span className="text-[11px] text-zinc-500 tabular-nums">v{version}</span>
        </div>
        <div className="flex items-center h-full">
          <button
            type="button"
            onClick={() => void getCurrentWindow().minimize()}
            className="w-10 h-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void getCurrentWindow().close()}
            className="w-10 h-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-rose-600 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      <main className="flex-1 flex flex-col justify-between p-7">
        <AnimatePresence mode="wait">
          {phase === "ready" && (
            <motion.div
              key="ready"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18 }}
              className="flex-1 flex flex-col justify-between"
            >
              <div className="flex items-center gap-4">
                <LucidLogo className="w-12 h-12 shrink-0" />
                <div>
                  <h1 className="text-lg font-semibold text-white tracking-tight">
                    {isUpdate ? t("installer.updateTitle") : t("installer.title")}
                  </h1>
                  <p className="text-xs text-zinc-500 mt-0.5">
                    {t("installer.subtitle")}
                  </p>
                </div>
              </div>

              <div className="space-y-4 my-6">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-zinc-400">
                    {t("installer.folder")}
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      value={installDir}
                      onChange={(e) => setInstallDir(e.target.value)}
                      className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-white/[0.04] border border-white/[0.09] text-xs text-zinc-100 outline-none focus:border-white/25"
                    />
                    <button
                      type="button"
                      onClick={() => void pickFolder()}
                      className="h-[34px] px-3 rounded-lg bg-white/[0.06] hover:bg-white/[0.11] border border-white/[0.08] text-xs text-zinc-200 flex items-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      {t("common.browse")}
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-6 pt-1">
                  <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={desktopShortcut}
                      onChange={(e) => setDesktopShortcut(e.target.checked)}
                      className="accent-white rounded"
                    />
                    {t("installer.desktopShortcut")}
                  </label>
                  <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={startMenuShortcut}
                      onChange={(e) => setStartMenuShortcut(e.target.checked)}
                      className="accent-white rounded"
                    />
                    {t("installer.startMenuShortcut")}
                  </label>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => void getCurrentWindow().close()}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="button"
                  onClick={() => void handleInstall()}
                  className="px-5 py-2 rounded-lg bg-white hover:bg-zinc-200 text-[#0f0f12] text-xs font-semibold transition-colors cursor-pointer"
                >
                  {isUpdate ? t("installer.updateBtn") : t("installer.install")}
                </button>
              </div>
            </motion.div>
          )}

          {phase === "installing" && (
            <motion.div
              key="installing"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18 }}
              className="flex-1 flex flex-col items-center justify-center text-center gap-5"
            >
              <LucidLogo className="w-12 h-12" />
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-white">
                  {isUpdate ? t("installer.updating") : t("installer.installing")}
                </h2>
                <p className="text-xs text-zinc-500 flex items-center justify-center gap-1.5">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  {stepLabel}
                </p>
              </div>
              <div className="w-full max-w-sm space-y-1.5">
                <div className="w-full h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                  <motion.div
                    className="h-full bg-white rounded-full"
                    initial={{ width: 0 }}
                    animate={{ width: `${progress}%` }}
                    transition={{ duration: 0.25, ease: "easeOut" }}
                  />
                </div>
                <div className="text-[11px] text-zinc-500 text-right tabular-nums">
                  {progress}%
                </div>
              </div>
            </motion.div>
          )}

          {phase === "done" && (
            <motion.div
              key="done"
              initial={{ opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.2 }}
              className="flex-1 flex flex-col items-center justify-center text-center gap-4"
            >
              <Check className="w-9 h-9 text-emerald-400 stroke-[2]" />
              <div>
                <h2 className="text-base font-semibold text-white">
                  {isUpdate ? t("installer.updateDoneTitle") : t("installer.doneTitle")}
                </h2>
                <p className="text-xs text-zinc-500 mt-1 max-w-xs break-all">
                  {installDir}
                </p>
              </div>
              <div className="flex items-center gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => void getCurrentWindow().close()}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                >
                  {t("common.close")}
                </button>
                <button
                  type="button"
                  onClick={() => void handleLaunch()}
                  className="flex items-center gap-1.5 px-5 py-2 rounded-lg bg-white hover:bg-zinc-200 text-[#0f0f12] text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  {t("installer.launch")}
                </button>
              </div>
            </motion.div>
          )}

          {phase === "error" && (
            <motion.div
              key="error"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="flex-1 flex flex-col items-center justify-center text-center gap-4"
            >
              <X className="w-9 h-9 text-rose-400 stroke-[2]" />
              <h2 className="text-base font-semibold text-rose-400">
                {isUpdate ? t("installer.updateErrorTitle") : t("installer.errorTitle")}
              </h2>
              <p className="text-xs text-zinc-400 max-w-sm break-words">{error}</p>
              <button
                type="button"
                onClick={() => setPhase("ready")}
                className="px-4 py-2 rounded-lg bg-white text-[#0f0f12] text-xs font-semibold cursor-pointer"
              >
                {t("common.retry")}
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      </main>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <I18nProvider>
    <InstallerApp />
  </I18nProvider>
);
