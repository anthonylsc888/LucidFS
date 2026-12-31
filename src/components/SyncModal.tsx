import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRight,
  Eye,
  FolderOpen,
  GitCompare,
  Loader2,
  Play,
  RefreshCw,
  Square,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useState } from "react";
import { useI18n } from "../lib/i18n";
import { formatBytes } from "./FileList";

interface SyncAction {
  kind: string;
  rel_path: string;
  local_size?: number;
  remote_size?: number;
}

interface SyncPlan {
  actions: SyncAction[];
  total_bytes?: number;
}

interface SyncModalProps {
  open: boolean;
  sessionId: string | null;
  defaultLocalDir: string;
  defaultRemoteDir: string;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function SyncModal({
  open,
  sessionId,
  defaultLocalDir,
  defaultRemoteDir,
  onClose,
  onNotify,
}: SyncModalProps) {
  const { t } = useI18n();
  const [localDir, setLocalDir] = useState(defaultLocalDir);
  const [remoteDir, setRemoteDir] = useState(defaultRemoteDir);
  const [useBlake3, setUseBlake3] = useState(false);
  const [mirrorDelete, setMirrorDelete] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [running, setRunning] = useState(false);
  const [plan, setPlan] = useState<SyncPlan | null>(null);
  const [watchId, setWatchId] = useState<string | null>(null);
  const [diffView, setDiffView] = useState<{
    relPath: string;
    localText: string;
    remoteText: string;
  } | null>(null);

  const toggleWatch = async () => {
    if (!sessionId) return;
    if (watchId) {
      await invoke("watch_sync_stop", { watchId }).catch(() => {});
      setWatchId(null);
      onNotify("Real-time watch stopped");
      return;
    }
    try {
      const id = await invoke<string>("watch_sync_start", {
        sessionId,
        localDir,
        remoteDir,
      });
      setWatchId(id);
      onNotify("Real-time watch active — local edits auto-upload");
    } catch (err) {
      onNotify(`${t("common.error")}: ${String(err)}`);
    }
  };

  const openDiff = async (relPath: string) => {
    if (!sessionId) return;
    const lp = `${localDir.replace(/[\\/]+$/, "")}\\${relPath.replace(/\//g, "\\")}`;
    const rp = `${remoteDir.replace(/\/+$/, "")}/${relPath.replace(/^\/+/, "")}`;
    try {
      const res = await invoke<{ local_text: string; remote_text: string }>(
        "diff_local_and_remote",
        { sessionId, localPath: lp, remotePath: rp }
      );
      setDiffView({
        relPath,
        localText: res.local_text,
        remoteText: res.remote_text,
      });
    } catch (err) {
      onNotify(`${t("common.error")}: ${String(err)}`);
    }
  };

  const pickLocal = async () => {
    const dir = await openDialog({ directory: true, defaultPath: localDir || undefined });
    if (typeof dir === "string") setLocalDir(dir);
  };

  const runDryRun = async () => {
    if (!sessionId || !localDir.trim() || !remoteDir.trim()) return;
    setScanning(true);
    setPlan(null);
    try {
      const res = await invoke<SyncPlan>("sync_dry_run_local_to_sftp", {
        sessionId,
        localDir: localDir.trim(),
        remoteDir: remoteDir.trim(),
        useBlake3,
        mirrorDelete,
      });
      setPlan(res);
    } catch (err) {
      onNotify(`Erreur analyse synchro : ${String(err)}`);
    } finally {
      setScanning(false);
    }
  };

  const executePlan = async () => {
    if (!sessionId || !plan || plan.actions.length === 0) return;
    setRunning(true);
    let done = 0;
    try {
      const lBase = localDir.replace(/[\\/]+$/, "");
      const rBase = remoteDir.replace(/\/+$/, "");
      for (const act of plan.actions) {
        const rel = act.rel_path.replace(/^[/\\]+/, "");
        const lp = `${lBase}\\${rel.replace(/\//g, "\\")}`;
        const rp = `${rBase}/${rel.replace(/\\/g, "/")}`;
        if (act.kind.toLowerCase().includes("delete")) {
          await invoke("fs_delete", {
            side: "remote",
            sessionId,
            path: rp,
            recursive: false,
          }).catch(() => {});
        } else {
          await invoke("enqueue_transfer", {
            direction: "upload",
            sessionId,
            localPath: lp,
            remotePath: rp,
            fileName: rel.split(/[/\\]/).pop() || rel,
            totalBytes: act.local_size ?? 0,
          });
        }
        done++;
      }
      onNotify(t("sync.summary", { count: done }));
      onClose();
    } catch (err) {
      onNotify(`${t("common.error")}: ${String(err)}`);
    } finally {
      setRunning(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="sync-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          onClick={onClose}
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4 select-none"
        >
          <motion.div
            key="sync-panel"
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 6 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
            }}
            className="w-full max-w-[600px] rounded-2xl border shadow-2xl overflow-hidden flex flex-col max-h-[80vh]"
          >
            <div
              style={{
                backgroundColor: "var(--bg-panel)",
                borderColor: "var(--border-subtle)",
              }}
              className="h-11 px-4 border-b flex items-center justify-between"
            >
              <div className="flex items-center gap-2 text-[13px] font-semibold text-white">
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{t("sync.title")}</span>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-full hover:bg-white/10 text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto">
              <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-2.5">
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">{t("sync.localDir")}</label>
                  <div className="flex items-center gap-1">
                    <input
                      value={localDir}
                      onChange={(e) => setLocalDir(e.target.value)}
                      placeholder="C:\Users\..."
                      className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-white outline-none focus:border-white/25"
                    />
                    <button
                      type="button"
                      onClick={() => void pickLocal()}
                      className="p-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-zinc-300 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-zinc-600 mb-2" />
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">{t("sync.remoteDir")}</label>
                  <input
                    value={remoteDir}
                    onChange={(e) => setRemoteDir(e.target.value)}
                    placeholder="/var/www"
                    className="w-full px-3 py-2 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-white outline-none focus:border-white/25"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-5 text-xs text-zinc-300">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useBlake3}
                    onChange={(e) => setUseBlake3(e.target.checked)}
                    className="accent-white cursor-pointer"
                  />
                  {t("sync.blake3")}
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mirrorDelete}
                    onChange={(e) => setMirrorDelete(e.target.checked)}
                    className="accent-white cursor-pointer"
                  />
                  {t("sync.mirrorDelete")}
                </label>
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={!sessionId || !localDir.trim() || !remoteDir.trim()}
                  onClick={() => void toggleWatch()}
                  className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium disabled:opacity-40 cursor-pointer transition-colors ${
                    watchId
                      ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/30"
                      : "bg-white/[0.05] text-zinc-300 border border-white/[0.08] hover:bg-white/[0.1] hover:text-white"
                  }`}
                >
                  {watchId ? (
                    <>
                      <Square className="w-3 h-3" />
                      Stop watch
                    </>
                  ) : (
                    <>
                      <Eye className="w-3.5 h-3.5" />
                      Watch live
                    </>
                  )}
                </button>
                <button
                  type="button"
                  disabled={scanning || !sessionId}
                  onClick={() => void runDryRun()}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-xs font-medium text-white disabled:opacity-40 cursor-pointer transition-colors"
                >
                  {scanning ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  {scanning ? t("sync.analyzing") : t("sync.analyze")}
                </button>
              </div>

              {plan && (
                <div className="space-y-2 pt-2 border-t border-white/[0.06]">
                  <div className="flex items-center justify-between text-xs text-zinc-400">
                    <span>
                      {plan.actions.length === 0
                        ? t("sync.upToDate")
                        : t("sync.summary", { count: plan.actions.length })}
                    </span>
                    {plan.total_bytes != null && plan.total_bytes > 0 && (
                      <span className="tabular-nums">{formatBytes(plan.total_bytes)}</span>
                    )}
                  </div>

                  {plan.actions.length > 0 && (
                    <div className="max-h-52 overflow-y-auto divide-y divide-white/[0.04] rounded-xl border border-white/[0.06]">
                      {plan.actions.map((act, i) => {
                        const isDel = act.kind.toLowerCase().includes("delete");
                        return (
                          <div
                            key={`${act.rel_path}-${i}`}
                            className="px-3 py-2 flex items-center gap-2.5 text-xs"
                          >
                            {isDel ? (
                              <Trash2 className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                            ) : (
                              <Upload className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                            )}
                            <span className="flex-1 truncate text-zinc-200">{act.rel_path}</span>
                            {!isDel && (
                              <button
                                type="button"
                                onClick={() => void openDiff(act.rel_path)}
                                title="Side-by-side diff"
                                className="p-1 rounded text-zinc-500 hover:text-white hover:bg-white/[0.08] cursor-pointer"
                              >
                                <GitCompare className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <span className="text-[11px] text-zinc-500 tabular-nums shrink-0">
                              {isDel
                                ? t("common.delete")
                                : act.local_size != null
                                  ? formatBytes(act.local_size)
                                  : t("common.upload")}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {plan.actions.length > 0 && (
                    <div className="flex justify-end pt-2">
                      <button
                        type="button"
                        disabled={running}
                        onClick={() => void executePlan()}
                        className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white text-[#0f0f12] text-xs font-semibold hover:bg-zinc-200 disabled:opacity-40 cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                        {t("sync.apply", { count: plan.actions.length })}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {diffView && (
                <div className="space-y-2 pt-2 border-t border-white/[0.06]">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-white truncate">
                      Diff: {diffView.relPath}
                    </span>
                    <button
                      type="button"
                      onClick={() => setDiffView(null)}
                      className="text-zinc-500 hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-lg bg-[#0f0f12] border border-white/[0.06] overflow-hidden">
                      <div className="px-2.5 py-1 text-[10.5px] font-medium text-zinc-400 border-b border-white/[0.05]">
                        Local
                      </div>
                      <pre className="p-2.5 text-[11px] text-zinc-300 font-mono overflow-auto max-h-48 whitespace-pre-wrap break-words">
                        {diffView.localText || "—"}
                      </pre>
                    </div>
                    <div className="rounded-lg bg-[#0f0f12] border border-white/[0.06] overflow-hidden">
                      <div className="px-2.5 py-1 text-[10.5px] font-medium text-zinc-400 border-b border-white/[0.05]">
                        Remote
                      </div>
                      <pre className="p-2.5 text-[11px] text-zinc-300 font-mono overflow-auto max-h-48 whitespace-pre-wrap break-words">
                        {diffView.remoteText || "—"}
                      </pre>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
