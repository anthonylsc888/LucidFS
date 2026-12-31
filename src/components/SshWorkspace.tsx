import { invoke } from "@tauri-apps/api/core";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowRight, Columns2, Plus, Terminal, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useI18n } from "../lib/i18n";
import { type ServerProfile } from "./LoginModal";
import { type PtyTab } from "./SshDrawer";
import {
  SshSidePanel,
  type AuditEntry,
  type CommandSnippet,
  type ForwardInfo,
  type SidePanelTab,
} from "./SshSidePanel";
import { SshTerminal } from "./SshTerminal";

interface SshWorkspaceProps {
  profiles: ServerProfile[];
  tabs: PtyTab[];
  activePtyId: string | "home";
  onSelectTab: (id: string | "home") => void;
  onCloseTab: (ptyId: string) => void;
  onConnectProfile: (profile: ServerProfile) => void;
  onOpenConnectModal: () => void;
  onNotify?: (msg: string) => void;
}

export function SshWorkspace({
  profiles,
  tabs,
  activePtyId,
  onSelectTab,
  onCloseTab,
  onConnectProfile,
  onOpenConnectModal,
  onNotify,
}: SshWorkspaceProps) {
  const { t } = useI18n();
  const sshProfiles = profiles.filter((p) => p.protocol === "ssh");
  const [sideOpen, setSideOpen] = useState(false);
  const [sideTab, setSideTab] = useState<SidePanelTab>("snippets");
  const [snippets, setSnippets] = useState<CommandSnippet[]>([]);
  const [forwards, setForwards] = useState<ForwardInfo[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [noShellIds, setNoShellIds] = useState<Set<string>>(() => new Set());
  const [splitPtyId, setSplitPtyId] = useState<string | null>(null);

  const activePty = tabs.find((t) => t.ptyId === activePtyId) ?? null;
  const splitPty =
    splitPtyId && splitPtyId !== activePtyId
      ? tabs.find((t) => t.ptyId === splitPtyId) ?? null
      : null;

  useEffect(() => {
    void invoke<CommandSnippet[]>("snippets_list").then(setSnippets).catch(() => {});
    void invoke<ForwardInfo[]>("ssh_list_forwards").then(setForwards).catch(() => {});
    void invoke<AuditEntry[]>("audit_list").then(setAuditLogs).catch(() => {});
  }, []);

  const recordAudit = useCallback(
    (kind: string, actor: string, host: string, detail: string) => {
      void invoke<AuditEntry[]>("audit_append", { kind, actor, host, detail })
        .then(setAuditLogs)
        .catch(() => {});
    },
    []
  );

  const toggleSide = () => {
    setSideOpen((prev) => {
      const next = !prev;
      if (next && sideTab === "audit") {
        void invoke<AuditEntry[]>("audit_list").then(setAuditLogs).catch(() => {});
      }
      return next;
    });
  };

  const handleRunSnippet = (snippet: CommandSnippet) => {
    if (!activePty) return;
    const expanded = snippet.command
      .replace(/\{host\}/g, activePty.host ?? "")
      .replace(/\{user\}/g, activePty.username ?? "")
      .replace(/\{path\}/g, "~");
    void invoke("ssh_write_pty", {
      ptyId: activePty.ptyId,
      data: `${expanded}\n`,
    }).catch(() => {});
    const actor = activePty.username
      ? `${activePty.username}@${activePty.host ?? ""}`
      : activePty.label;
    recordAudit("snippet", actor, activePty.host ?? "", `${snippet.name} : ${expanded}`);
  };

  const handleRunSnippetAll = (snippet: CommandSnippet) => {
    for (const t of tabs) {
      const expanded = snippet.command
        .replace(/\{host\}/g, t.host ?? "")
        .replace(/\{user\}/g, t.username ?? "")
        .replace(/\{path\}/g, "~");
      void invoke("ssh_write_pty", {
        ptyId: t.ptyId,
        data: `${expanded}\n`,
      }).catch(() => {});
      const actor = t.username ? `${t.username}@${t.host ?? ""}` : t.label;
      recordAudit("snippet", actor, t.host ?? "", `${snippet.name} (multi) : ${expanded}`);
    }
  };

  const handleStartForward = async (localPort: number, remoteHost: string, remotePort: number) => {
    if (!activePty) return;
    const fw = await invoke<ForwardInfo>("ssh_start_forward", {
      sessionId: activePty.sessionId,
      localPort,
      remoteHost,
      remotePort,
    });
    setForwards((prev) => [fw, ...prev]);
    const actor = activePty.username ? `${activePty.username}@${activePty.host ?? ""}` : activePty.label;
    recordAudit("command", actor, activePty.host ?? "", `Tunnel :${fw.local_port} → ${fw.remote_host}:${fw.remote_port}`);
  };

  const handleStopForward = async (id: string) => {
    await invoke("ssh_stop_forward", { forwardId: id });
    setForwards((prev) => prev.filter((x) => x.id !== id));
  };

  const handleSaveSnippet = async (name: string, command: string) => {
    const next = await invoke<CommandSnippet[]>("snippet_save", {
      id: null,
      name,
      command,
    });
    setSnippets(next);
  };

  const handleDeleteSnippet = async (id: string) => {
    const next = await invoke<CommandSnippet[]>("snippet_delete", { id });
    setSnippets(next);
  };

  const handleClearAudit = async () => {
    await invoke("audit_clear");
    setAuditLogs([]);
  };

  return (
    <div className="flex-1 flex min-h-0 overflow-hidden bg-[#0f0f12] relative">

      <motion.button
        type="button"
        whileTap={{ scale: 0.88 }}
        onClick={toggleSide}
        title={sideOpen ? t("ssh.side.closeTooltip") : t("ssh.side.openTooltip")}
        className={`absolute top-1 right-2 z-30 w-7 h-7 flex items-center justify-center rounded-md transition-colors cursor-pointer ${
          sideOpen
            ? "bg-white/[0.09] text-white"
            : "text-zinc-400 hover:text-white hover:bg-white/[0.06]"
        }`}
      >
        <svg viewBox="0 0 18 18" className="w-4 h-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <motion.line
            initial={false}
            animate={
              sideOpen
                ? { x1: 4.5, y1: 4.5, x2: 13.5, y2: 13.5 }
                : { x1: 3, y1: 5, x2: 15, y2: 5 }
            }
            transition={{ type: "spring", stiffness: 520, damping: 34 }}
          />
          <motion.line
            initial={false}
            x1="3"
            x2="15"
            y1="9"
            y2="9"
            animate={{ opacity: sideOpen ? 0 : 1 }}
            transition={{ duration: 0.12 }}
          />
          <motion.line
            initial={false}
            animate={
              sideOpen
                ? { x1: 4.5, y1: 13.5, x2: 13.5, y2: 4.5 }
                : { x1: 3, y1: 13, x2: 15, y2: 13 }
            }
            transition={{ type: "spring", stiffness: 520, damping: 34 }}
          />
        </svg>
      </motion.button>

      <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">

        <div className="h-9 shrink-0 flex items-stretch gap-0 pl-2 pr-11 bg-[#0f0f12] overflow-x-auto no-scrollbar select-none">
          <div className="flex items-stretch gap-0 min-w-0">
            <div
              onClick={() => onSelectTab("home")}
              className={`relative flex items-center gap-1.5 px-3.5 text-[11.5px] font-medium transition-colors cursor-pointer shrink-0 ${
                activePtyId === "home" ? "text-white" : "text-zinc-500 hover:text-zinc-200"
              }`}
            >
              {activePtyId === "home" && (
                <>
                  <motion.span
                    layoutId="ssh-active-bg"
                    transition={{ type: "spring", stiffness: 500, damping: 40 }}
                    style={{ backgroundColor: "var(--pill-bg)" }}
                    className="absolute inset-x-0 top-0 bottom-1 rounded-b-lg border-x border-b border-white/[0.06]"
                  />
                  <motion.span
                    layoutId="ssh-active-line"
                    transition={{ type: "spring", stiffness: 520, damping: 38 }}
                    style={{ backgroundColor: "var(--accent)" }}
                    className="absolute left-3 right-3 top-0 h-[1.5px] rounded-full opacity-85"
                  />
                </>
              )}
              <span className="relative z-10 pb-0.5">{t("tabs.hosts")}</span>
            </div>

            {tabs.map((t) => {
              const active = t.ptyId === activePtyId;
              return (
                <div
                  key={t.ptyId}
                  onClick={() => onSelectTab(t.ptyId)}
                  className={`group relative flex items-center gap-2 px-3.5 text-[11.5px] font-medium transition-colors cursor-pointer shrink-0 ${
                    active ? "text-white" : "text-zinc-500 hover:text-zinc-200"
                  }`}
                >
                  {active && (
                    <>
                      <motion.span
                        layoutId="ssh-active-bg"
                        transition={{ type: "spring", stiffness: 500, damping: 40 }}
                        style={{ backgroundColor: "var(--pill-bg)" }}
                        className="absolute inset-x-0 top-0 bottom-1 rounded-b-lg border-x border-b border-white/[0.06]"
                      />
                      <motion.span
                        layoutId="ssh-active-line"
                        transition={{ type: "spring", stiffness: 520, damping: 38 }}
                        style={{ backgroundColor: "var(--accent)" }}
                        className="absolute left-3 right-3 top-0 h-[1.5px] rounded-full opacity-85"
                      />
                    </>
                  )}
                  <span className="relative z-10 flex items-center gap-2 pb-0.5">
                    <Terminal className="w-3 h-3 opacity-70" />
                    <span className="truncate max-w-[180px]">{t.label}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        const actor = t.username
                          ? `${t.username}@${t.host ?? ""}`
                          : t.label;
                        recordAudit("disconnect", actor, t.host ?? "", "Session fermée");
                        onCloseTab(t.ptyId);
                      }}
                      className={`p-0.5 -mr-1 rounded text-zinc-500 hover:text-white hover:bg-white/[0.08] transition-all cursor-pointer ${
                        active ? "opacity-75 hover:opacity-100" : "opacity-0 group-hover:opacity-80 hover:!opacity-100"
                      }`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                </div>
              );
            })}

            <div className="flex items-center gap-1 pl-1.5">
              <motion.button
                whileHover={{ scale: 1.08 }}
                whileTap={{ scale: 0.92 }}
                transition={{ type: "spring", stiffness: 520, damping: 28 }}
                onClick={() => onSelectTab("home")}
                title={t("tabs.newSshTab")}
                className="w-6 h-6 flex items-center justify-center rounded-md text-zinc-500 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
              </motion.button>
              {tabs.length >= 2 && activePtyId !== "home" && (
                <button
                  type="button"
                  onClick={() => {
                    if (splitPty) {
                      setSplitPtyId(null);
                    } else {
                      const other = tabs.find((t) => t.ptyId !== activePtyId);
                      setSplitPtyId(other ? other.ptyId : null);
                    }
                  }}
                  title={splitPty ? t("tabs.closeSplit") : t("tabs.splitView")}
                  className={`w-6 h-6 flex items-center justify-center rounded-md transition-colors cursor-pointer shrink-0 ${
                    splitPty
                      ? "bg-white/[0.12] text-white"
                      : "text-zinc-500 hover:text-white hover:bg-white/[0.06]"
                  }`}
                >
                  <Columns2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="flex-1 min-w-0 min-h-0 relative">
          {tabs.map((tab) => {
            const unavailable = noShellIds.has(tab.ptyId);
            const isPrimary = activePtyId === tab.ptyId;
            const isSplit = splitPty?.ptyId === tab.ptyId;
            const visible = isPrimary || isSplit;
            const layoutCls = splitPty
              ? isPrimary
                ? "left-0 right-1/2 border-r border-white/[0.07]"
                : "left-1/2 right-0"
              : "inset-0";
            return (
              <div
                key={tab.ptyId}
                className={`absolute top-0 bottom-0 ${layoutCls} ${visible ? "block" : "hidden"}`}
              >
                {unavailable ? (
                  <div className="w-full h-full flex flex-col items-center justify-center px-6 text-center bg-[#0f0f12] select-none">
                    <Terminal className="w-7 h-7 text-zinc-500 mb-3 stroke-[1.6]" />
                    <p className="text-[15px] font-semibold text-white">
                      {t("empty.ssh.noShellTitle")}
                    </p>
                    <p className="text-xs text-zinc-500 mt-1 max-w-sm">
                      {t("empty.ssh.noShellSubtitle")}
                    </p>
                  </div>
                ) : (
                  <SshTerminal
                    ptyId={tab.ptyId}
                    active={visible}
                    host={tab.host}
                    port={tab.port}
                    username={tab.username}
                    onNoShell={() => {
                      setNoShellIds((prev) => {
                        const next = new Set(prev);
                        next.add(tab.ptyId);
                        return next;
                      });
                    }}
                    onCommand={(cmd) => {
                      const actor = tab.username
                        ? `${tab.username}@${tab.host ?? ""}`
                        : tab.label;
                      recordAudit("command", actor, tab.host ?? "", cmd);
                    }}
                  />
                )}
              </div>
            );
          })}

          <AnimatePresence>
            {activePtyId === "home" && (
              <motion.div
                key="ssh-home"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16 }}
                className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center bg-[#0f0f12] overflow-y-auto"
              >
                <motion.div
                  layoutId="workspace-empty-icon"
                  transition={{ type: "spring", stiffness: 460, damping: 34 }}
                  className="mb-3.5"
                >
                  <Terminal className="w-7 h-7 text-zinc-400 stroke-[1.6]" />
                </motion.div>
                <h2 className="text-base font-semibold text-white tracking-tight">
                  {t("empty.ssh.title")}
                </h2>
                <p className="text-xs text-zinc-500 mt-1">
                  {t("empty.ssh.subtitle")}
                </p>

                <motion.button
                  layoutId="workspace-empty-cta"
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  transition={{ type: "spring", stiffness: 460, damping: 34 }}
                  onClick={onOpenConnectModal}
                  className="mt-5 flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white text-[#0f0f12] text-xs font-semibold hover:bg-zinc-200 transition-colors cursor-pointer shadow-sm"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {t("empty.ssh.cta")}
                </motion.button>

                {sshProfiles.length > 0 && (
                  <div className="mt-9 w-full max-w-md space-y-1 text-left">
                    <div className="px-3 pb-1 text-[11px] font-medium text-zinc-500">
                      {t("empty.ssh.savedHosts")}
                    </div>
                    <div className="space-y-0.5">
                      {sshProfiles.map((p, idx) => (
                        <motion.button
                          key={p.id}
                          type="button"
                          initial={{ opacity: 0, y: 4 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{
                            duration: 0.18,
                            delay: idx * 0.03,
                            ease: [0.22, 1, 0.36, 1],
                          }}
                          whileTap={{ scale: 0.99 }}
                          onClick={() => onConnectProfile(p)}
                          className="group w-full h-12 px-3 rounded-xl flex items-center gap-3 hover:bg-white/[0.06] transition-colors text-left cursor-pointer"
                        >
                          <Terminal className="w-4 h-4 text-zinc-500 group-hover:text-white shrink-0 transition-colors" />
                          <div className="min-w-0 flex-1">
                            <div className="text-[13px] font-medium text-zinc-200 group-hover:text-white truncate transition-colors">
                              {p.label || p.host}
                            </div>
                            <div className="text-[11px] text-zinc-500 truncate">
                              {p.username}@{p.host}:{p.port}
                            </div>
                          </div>
                          <span className="text-[10.5px] font-medium text-zinc-600 group-hover:text-zinc-300 uppercase tracking-wide shrink-0 transition-colors">
                            SSH
                          </span>
                          <ArrowRight className="w-3.5 h-3.5 text-zinc-500 opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 group-hover:text-white shrink-0 transition-all duration-150" />
                        </motion.button>
                      ))}
                    </div>
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      <AnimatePresence initial={false}>
        {sideOpen && (
          <SshSidePanel
            activeTab={sideTab}
            onTabChange={(tab) => {
              setSideTab(tab);
              if (tab === "audit") {
                void invoke<AuditEntry[]>("audit_list").then(setAuditLogs).catch(() => {});
              } else if (tab === "tunnels") {
                void invoke<ForwardInfo[]>("ssh_list_forwards").then(setForwards).catch(() => {});
              }
            }}
            snippets={snippets}
            forwards={forwards}
            auditLogs={auditLogs}
            openTerminalCount={tabs.length}
            hasActiveTerminal={Boolean(activePty)}
            activeSessionId={activePty?.sessionId ?? null}
            onRunSnippet={handleRunSnippet}
            onRunSnippetAll={handleRunSnippetAll}
            onSaveSnippet={handleSaveSnippet}
            onDeleteSnippet={handleDeleteSnippet}
            onStartForward={handleStartForward}
            onStopForward={handleStopForward}
            onClearAudit={handleClearAudit}
            onNotify={onNotify}
            onClose={() => setSideOpen(false)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
