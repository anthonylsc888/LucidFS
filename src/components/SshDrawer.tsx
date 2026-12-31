import { invoke } from "@tauri-apps/api/core";
import { motion } from "framer-motion";
import {
  ArrowUpRight,
  FolderSync,
  Maximize2,
  Minimize2,
  Plus,
  Terminal,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "../lib/i18n";
import { SshTerminal } from "./SshTerminal";

export interface PtyTab {
  ptyId: string;
  sessionId: string;
  label: string;
  host?: string;
  port?: number;
  username?: string;
}

interface SshDrawerProps {
  sessionId: string;
  sessionLabel: string;
  remotePath: string;
  tabs: PtyTab[];
  activePtyId: string | null;
  maximized: boolean;
  onSelectTab: (ptyId: string) => void;
  onNewTab: () => void;
  onCloseTab: (ptyId: string) => void;
  onDetachTab: (tab: PtyTab) => void;
  onToggleMaximize: () => void;
  onCloseDrawer: () => void;
}

function shEscape(p: string): string {
  return `'${p.replace(/'/g, "'\\''")}'`;
}

export function SshDrawer({
  sessionLabel,
  remotePath,
  tabs,
  activePtyId,
  maximized,
  onSelectTab,
  onNewTab,
  onCloseTab,
  onDetachTab,
  onToggleMaximize,
  onCloseDrawer,
}: SshDrawerProps) {
  const { t } = useI18n();
  const [height, setHeight] = useState(260);
  const [dragging, setDragging] = useState(false);
  const [noShellIds, setNoShellIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: PointerEvent) => {
      const next = window.innerHeight - e.clientY - 24;
      setHeight(Math.max(150, Math.min(window.innerHeight - 180, next)));
    };
    const onUp = () => setDragging(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [dragging]);

  const activeTab = tabs.find((t) => t.ptyId === activePtyId) ?? tabs[0] ?? null;

  const handleCdToSftp = () => {
    if (!activeTab) return;
    void invoke("ssh_write_pty", {
      ptyId: activeTab.ptyId,
      data: `cd -- ${shEscape(remotePath)}\n`,
    }).catch(() => {});
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 12 }}
      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
      style={maximized ? undefined : { height }}
      className={`shrink-0 flex flex-col bg-[#0f0f12] border-t border-white/[0.08] ${
        maximized ? "flex-1 min-h-0" : ""
      }`}
    >

      {!maximized && (
        <div
          onPointerDown={() => setDragging(true)}
          className="h-1 w-full cursor-row-resize hover:bg-white/20 transition-colors shrink-0"
        />
      )}

      <div className="h-8 shrink-0 px-2.5 bg-[#121216] border-b border-white/[0.06] flex items-center justify-between gap-2 select-none">
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar">
          {tabs.map((t) => {
            const active = t.ptyId === activeTab?.ptyId;
            return (
              <div
                key={t.ptyId}
                onClick={() => onSelectTab(t.ptyId)}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors shrink-0 ${
                  active
                    ? "bg-white/[0.1] text-white"
                    : "text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]"
                }`}
              >
                <Terminal className="w-3 h-3 text-zinc-400" />
                <span className="truncate max-w-[140px]">{t.label}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(t.ptyId);
                  }}
                  className="p-0.5 rounded text-zinc-500 hover:text-white hover:bg-white/[0.08] cursor-pointer"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={onNewTab}
            title={t("tabs.newSshTab")}
            className="p-1 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <span className="hidden lg:inline text-[11px] text-zinc-500 pr-2 truncate max-w-[160px]">
            {sessionLabel}
          </span>
          <button
            type="button"
            onClick={handleCdToSftp}
            title={`cd vers ${remotePath}`}
            className="flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            <FolderSync className="w-3 h-3" />
            <span className="hidden sm:inline">cd SFTP</span>
          </button>
          {activeTab && (
            <button
              type="button"
              onClick={() => onDetachTab(activeTab)}
              title={t("ssh.drawer.detach")}
              className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onToggleMaximize}
            title={maximized ? t("ssh.drawer.restore") : t("ssh.drawer.maximize")}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            {maximized ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={onCloseDrawer}
            title="Masquer le terminal"
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 relative">
        {tabs.map((t) => {
          const isCurrent = t.ptyId === activeTab?.ptyId;
          const unavailable = noShellIds.has(t.ptyId);
          return (
            <div
              key={t.ptyId}
              className={`absolute inset-0 ${isCurrent ? "block" : "hidden"}`}
            >
              {unavailable ? (
                <div className="w-full h-full flex flex-col items-center justify-center px-6 text-center bg-[#0f0f12] select-none">
                  <Terminal className="w-6 h-6 text-zinc-500 mb-2 stroke-[1.6]" />
                  <p className="text-[13px] font-medium text-white">
                    Terminal SSH indisponible
                  </p>
                  <p className="text-[11.5px] text-zinc-500 mt-1 max-w-sm">
                    Ce serveur ne fournit pas de shell SSH interactif (SFTP uniquement).
                  </p>
                </div>
              ) : (
                <SshTerminal
                  ptyId={t.ptyId}
                  active={isCurrent}
                  host={t.host}
                  port={t.port}
                  username={t.username}
                  onNoShell={() => {
                    setNoShellIds((prev) => {
                      const next = new Set(prev);
                      next.add(t.ptyId);
                      return next;
                    });
                  }}
                  onCommand={(cmd) => {
                    const actor = t.username ? `${t.username}@${t.host ?? ""}` : t.label;
                    void invoke("audit_append", {
                      kind: "command",
                      actor,
                      host: t.host ?? "",
                      detail: cmd,
                    }).catch(() => {});
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
    </motion.div>
  );
}
