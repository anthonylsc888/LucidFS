import { save } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRight,
  Code2,
  Copy,
  Download,
  History,
  KeyRound,
  Layers,
  LogIn,
  LogOut,
  Network,
  Play,
  Plus,
  Send,
  Square,
  Terminal,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "../lib/i18n";

export interface CommandSnippet {
  id: string;
  name: string;
  command: string;
}

export interface AuditEntry {
  id: string;
  timestamp: string;
  kind: "connect" | "disconnect" | "command" | "snippet" | string;
  actor: string;
  host: string;
  detail: string;
}

export interface ForwardInfo {
  id: string;
  session_id: string;
  local_port: number;
  remote_host: string;
  remote_port: number;
}

export interface SshKeyInfo {
  name: string;
  private_path: string;
  public_path: string;
  public_key: string;
  key_type: string;
}

export type SidePanelTab = "snippets" | "tunnels" | "keys" | "audit";

interface SshSidePanelProps {
  activeTab: SidePanelTab;
  onTabChange: (tab: SidePanelTab) => void;
  snippets: CommandSnippet[];
  forwards: ForwardInfo[];
  auditLogs: AuditEntry[];
  openTerminalCount: number;
  hasActiveTerminal: boolean;
  activeSessionId?: string | null;
  onRunSnippet: (snippet: CommandSnippet) => void;
  onRunSnippetAll: (snippet: CommandSnippet) => void;
  onSaveSnippet: (name: string, command: string) => Promise<void>;
  onDeleteSnippet: (id: string) => Promise<void>;
  onStartForward: (localPort: number, remoteHost: string, remotePort: number) => Promise<void>;
  onStopForward: (id: string) => Promise<void>;
  onClearAudit: () => Promise<void>;
  onNotify?: (msg: string) => void;
  onClose: () => void;
}

const timeFmt = new Intl.DateTimeFormat("fr-FR", {
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

function formatAuditTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  return timeFmt.format(ts);
}

export function SshSidePanel({
  activeTab,
  onTabChange,
  snippets,
  forwards,
  auditLogs,
  openTerminalCount,
  hasActiveTerminal,
  activeSessionId,
  onRunSnippet,
  onRunSnippetAll,
  onSaveSnippet,
  onDeleteSnippet,
  onStartForward,
  onStopForward,
  onClearAudit,
  onNotify,
}: SshSidePanelProps) {
  const { t } = useI18n();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");

  const [addingTunnel, setAddingTunnel] = useState(false);
  const [localPort, setLocalPort] = useState("5432");
  const [remoteHost, setRemoteHost] = useState("127.0.0.1");
  const [remotePort, setRemotePort] = useState("5432");

  const [keys, setKeys] = useState<SshKeyInfo[]>([]);
  const [addingKey, setAddingKey] = useState(false);
  const [keyName, setKeyName] = useState("id_ed25519_lucidfs");
  const [keyPass, setKeyPass] = useState("");
  const [pushingPath, setPushingPath] = useState<string | null>(null);

  useEffect(() => {
    if (activeTab === "keys") {
      void invoke<SshKeyInfo[]>("ssh_list_keys").then(setKeys).catch(() => {});
    }
  }, [activeTab]);

  const handleGenerateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyName.trim()) return;
    try {
      const created = await invoke<SshKeyInfo>("ssh_keygen_ed25519", {
        name: keyName.trim(),
        passphrase: keyPass || null,
      });
      setKeys((prev) => [...prev, created]);
      setAddingKey(false);
      setKeyPass("");
      onNotify?.(`Clé Ed25519 créée : ${created.name}`);
    } catch (err) {
      onNotify?.(`Erreur keygen : ${String(err)}`);
    }
  };

  const handlePushKey = async (k: SshKeyInfo) => {
    if (!activeSessionId) {
      onNotify?.("Ouvre d'abord une session SSH pour déployer la clé.");
      return;
    }
    setPushingPath(k.public_path);
    try {
      await invoke("ssh_push_key", {
        sessionId: activeSessionId,
        pubKeyPath: k.public_path,
      });
      onNotify?.(`Clé ${k.name} ajoutée à ~/.ssh/authorized_keys.`);
    } catch (err) {
      onNotify?.(`Erreur push clé : ${String(err)}`);
    } finally {
      setPushingPath(null);
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !command.trim()) return;
    await onSaveSnippet(name.trim(), command.trim());
    setName("");
    setCommand("");
    setAdding(false);
  };

  const handleAddTunnel = async (e: React.FormEvent) => {
    e.preventDefault();
    const lp = Number(localPort);
    const rp = Number(remotePort);
    if (!lp || !rp || !remoteHost.trim()) return;
    await onStartForward(lp, remoteHost.trim(), rp);
    setAddingTunnel(false);
  };

  const handleExportAudit = async () => {
    if (auditLogs.length === 0) return;
    const dest = await save({
      defaultPath: "lucidfs-audit.log",
      filters: [{ name: "Journal Audit", extensions: ["log", "txt"] }],
    });
    if (!dest) return;
    const text = auditLogs
      .map((a) => `[${a.timestamp}] [${a.kind.toUpperCase()}] ${a.actor} @ ${a.host} -> ${a.detail}`)
      .join("\n");
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = dest.split(/[\\/]/).pop() || "lucidfs-audit.log";
    a.click();
    URL.revokeObjectURL(url);
    void invoke("audit_append", {
      kind: "command",
      actor: "local",
      host: "lucidfs",
      detail: `Export audit (${auditLogs.length} entrées)`,
    }).catch(() => {});
  };

  return (
    <motion.aside
      initial={{ width: 0, opacity: 0, x: 14 }}
      animate={{ width: 320, opacity: 1, x: 0 }}
      exit={{ width: 0, opacity: 0, x: 14 }}
      transition={{ type: "spring", stiffness: 420, damping: 38, mass: 0.85 }}
      className="shrink-0 h-full bg-[#111115] border-l border-white/[0.06] flex flex-col overflow-hidden"
    >

      <div className="h-9 shrink-0 pl-2.5 pr-11 bg-[#111115] border-b border-white/[0.06] flex items-center gap-0.5 select-none">
        {(
          [
            { id: "snippets", label: t("ssh.side.snippets") },
            { id: "tunnels", label: t("ssh.side.tunnels") },
            { id: "keys", label: t("ssh.side.keys") },
            { id: "audit", label: t("ssh.side.audit") },
          ] as const
        ).map(({ id, label }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onTabChange(id)}
              className={`relative px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                active ? "text-white" : "text-zinc-500 hover:text-zinc-200"
              }`}
            >
              {active && (
                <motion.span
                  layoutId="ssh-side-tab-pill"
                  transition={{ type: "spring", stiffness: 520, damping: 38 }}
                  className="absolute inset-0 rounded-md bg-white/[0.09] border border-white/[0.07]"
                />
              )}
              <span className="relative z-10">{label}</span>
            </button>
          );
        })}
      </div>

      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        <AnimatePresence mode="wait" initial={false}>
          {activeTab === "snippets" ? (
            <motion.div
              key="side-snippets"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
              className="flex-1 min-h-0 flex flex-col overflow-hidden"
            >
              <div className="px-3.5 py-2.5 flex items-center justify-between shrink-0 border-b border-white/[0.04]">
                <span className="text-[11px] font-medium text-zinc-500">
                  {snippets.length} snippet{snippets.length > 1 ? "s" : ""}
                </span>
                <button
                  type="button"
                  onClick={() => setAdding((v) => !v)}
                  className="flex items-center gap-1 px-2 py-1 rounded-md hover:bg-white/[0.06] text-[11px] font-medium text-zinc-300 hover:text-white transition-colors cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  {t("common.new")}
                </button>
              </div>

              <AnimatePresence initial={false}>
                {adding && (
                  <motion.form
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                    onSubmit={(e) => void handleAdd(e)}
                    className="overflow-hidden border-b border-white/[0.06] bg-[#0f0f12]/60 shrink-0"
                  >
                    <div className="p-3.5 space-y-2">
                      <input
                        required
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder={t("ssh.side.snippetName")}
                        className="w-full px-3 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-white placeholder:text-zinc-600 outline-none focus:border-white/25 transition-colors"
                      />
                      <input
                        required
                        value={command}
                        onChange={(e) => setCommand(e.target.value)}
                        placeholder={t("ssh.side.snippetCmd")}
                        className="w-full px-3 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-white placeholder:text-zinc-600 outline-none focus:border-white/25 transition-colors"
                      />
                      <p className="text-[10.5px] text-zinc-600">
                        {t("ssh.side.snippetVars")}
                      </p>
                      <div className="flex justify-end gap-1.5 pt-0.5">
                        <button
                          type="button"
                          onClick={() => setAdding(false)}
                          className="px-2.5 py-1 rounded-md text-[11px] text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                        >
                          {t("common.cancel")}
                        </button>
                        <button
                          type="submit"
                          className="px-2.5 py-1 rounded-md bg-white text-[#0f0f12] text-[11px] font-semibold hover:bg-zinc-200 transition-colors cursor-pointer"
                        >
                          {t("common.add")}
                        </button>
                      </div>
                    </div>
                  </motion.form>
                )}
              </AnimatePresence>

              {snippets.length === 0 && !adding ? (
                <div className="flex-1 flex flex-col items-center justify-center px-6 text-center">
                  <Code2 className="w-6 h-6 text-zinc-500 mb-2.5 stroke-[1.6]" />
                  <p className="text-[13px] font-medium text-white">{t("ssh.side.noSnippets")}</p>
                  <p className="text-[11.5px] text-zinc-500 mt-1">
                    {t("ssh.side.noSnippetsDesc")}
                  </p>
                </div>
              ) : (
                <div className="flex-1 overflow-y-auto divide-y divide-white/[0.04]">
                  {snippets.map((s) => (
                    <div
                      key={s.id}
                      className="group px-3.5 py-2.5 flex items-center gap-2 hover:bg-white/[0.035] transition-colors"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="text-xs font-medium text-zinc-100 truncate">
                          {s.name}
                        </div>
                        <div className="text-[11px] text-zinc-500 truncate">
                          {s.command}
                        </div>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          disabled={!hasActiveTerminal}
                          onClick={() => onRunSnippet(s)}
                          title={hasActiveTerminal ? "Exécuter" : "Ouvre un terminal SSH"}
                          className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.08] disabled:opacity-25 transition-colors cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5" />
                        </button>
                        {openTerminalCount > 1 && (
                          <button
                            type="button"
                            onClick={() => onRunSnippetAll(s)}
                            title={`Exécuter sur les ${openTerminalCount} terminaux`}
                            className="p-1.5 rounded-md text-zinc-400 hover:text-sky-300 hover:bg-sky-500/10 transition-colors cursor-pointer"
                          >
                            <Layers className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void onDeleteSnippet(s.id)}
                          title={t("common.delete")}
                          className="p-1.5 rounded-md text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          ) : activeTab === "tunnels" ? (
            <motion.div
              key="side-tunnels"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
              className="flex-1 min-h-0 flex flex-col overflow-hidden"
            >
              <div className="px-3.5 py-2.5 flex items-center justify-between shrink-0 border-b border-white/[0.04]">
                <span className="text-[11px] font-medium text-zinc-500 tabular-nums">
                  {forwards.length} tunnel{forwards.length > 1 ? "s" : ""} actif{forwards.length > 1 ? "s" : ""}
                </span>
                <button
                  type="button"
                  disabled={!hasActiveTerminal}
                  onClick={() => setAddingTunnel((v) => !v)}
                  title={hasActiveTerminal ? t("common.new") : t("ssh.side.openSshFirst")}
                  className="flex items-center gap-1 px-2 py-1 rounded-md hover:bg-white/[0.06] disabled:opacity-30 text-[11px] font-medium text-zinc-300 hover:text-white transition-colors cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  {t("common.new")}
                </button>
              </div>

              <AnimatePresence initial={false}>
                {addingTunnel && (
                  <motion.form
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                    onSubmit={(e) => void handleAddTunnel(e)}
                    className="overflow-hidden border-b border-white/[0.06] bg-[#0f0f12]/60 shrink-0"
                  >
                    <div className="p-3.5 space-y-2">
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          required
                          type="number"
                          min={1}
                          max={65535}
                          value={localPort}
                          onChange={(e) => setLocalPort(e.target.value)}
                          placeholder="Port local"
                          className="w-full px-3 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-white outline-none focus:border-white/25 transition-colors tabular-nums"
                        />
                        <input
                          required
                          type="number"
                          min={1}
                          max={65535}
                          value={remotePort}
                          onChange={(e) => setRemotePort(e.target.value)}
                          placeholder="Port distant"
                          className="w-full px-3 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-white outline-none focus:border-white/25 transition-colors tabular-nums"
                        />
                      </div>
                      <input
                        required
                        value={remoteHost}
                        onChange={(e) => setRemoteHost(e.target.value)}
                        placeholder="Hôte distant (ex: 127.0.0.1)"
                        className="w-full px-3 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-white placeholder:text-zinc-600 outline-none focus:border-white/25 transition-colors"
                      />
                      <div className="flex justify-end gap-1.5 pt-0.5">
                        <button
                          type="button"
                          onClick={() => setAddingTunnel(false)}
                          className="px-2.5 py-1 rounded-md text-[11px] text-zinc-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
                        >
                          {t("common.cancel")}
                        </button>
                        <button
                          type="submit"
                          className="px-2.5 py-1 rounded-md bg-white text-[#0f0f12] text-[11px] font-semibold hover:bg-zinc-200 cursor-pointer"
                        >
                          {t("common.open")}
                        </button>
                      </div>
                    </div>
                  </motion.form>
                )}
              </AnimatePresence>

              {forwards.length === 0 && !addingTunnel ? (
                <div className="flex-1 flex flex-col items-center justify-center px-6 text-center">
                  <Network className="w-6 h-6 text-zinc-500 mb-2.5 stroke-[1.6]" />
                  <p className="text-[13px] font-medium text-white">{t("ssh.side.noTunnels")}</p>
                  <p className="text-[11.5px] text-zinc-500 mt-1">
                    {t("ssh.side.noTunnelsDesc")}
                  </p>
                </div>
              ) : (
                <div className="flex-1 overflow-y-auto divide-y divide-white/[0.04]">
                  {forwards.map((fw) => (
                    <div
                      key={fw.id}
                      className="px-3.5 py-2.5 flex items-center gap-2 hover:bg-white/[0.035] transition-colors"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                      <div className="min-w-0 flex-1 flex items-center gap-1.5 text-xs text-zinc-200 tabular-nums">
                        <span>:{fw.local_port}</span>
                        <ArrowRight className="w-3 h-3 text-zinc-600 shrink-0" />
                        <span className="truncate text-zinc-400">
                          {fw.remote_host}:{fw.remote_port}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void onStopForward(fw.id)}
                        title="Arrêter le tunnel"
                        className="p-1.5 rounded-md text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                      >
                        <Square className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          ) : activeTab === "keys" ? (
            <motion.div
              key="side-keys"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
              className="flex-1 min-h-0 flex flex-col overflow-hidden"
            >
              <div className="px-3.5 py-2.5 flex items-center justify-between shrink-0 border-b border-white/[0.04]">
                <span className="text-[11px] font-medium text-zinc-500 tabular-nums">
                  {keys.length} clé{keys.length > 1 ? "s" : ""} SSH
                </span>
                <button
                  type="button"
                  onClick={() => setAddingKey((v) => !v)}
                  className="flex items-center gap-1 px-2 py-1 rounded-md hover:bg-white/[0.06] text-[11px] font-medium text-zinc-300 hover:text-white transition-colors cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  Ed25519
                </button>
              </div>

              <AnimatePresence initial={false}>
                {addingKey && (
                  <motion.form
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                    onSubmit={(e) => void handleGenerateKey(e)}
                    className="overflow-hidden border-b border-white/[0.06] bg-[#0f0f12]/60 shrink-0"
                  >
                    <div className="p-3.5 space-y-2">
                      <input
                        required
                        value={keyName}
                        onChange={(e) => setKeyName(e.target.value)}
                        placeholder="Nom de la clé"
                        className="w-full px-3 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-white placeholder:text-zinc-600 outline-none focus:border-white/25 transition-colors"
                      />
                      <input
                        type="password"
                        value={keyPass}
                        onChange={(e) => setKeyPass(e.target.value)}
                        placeholder="Passphrase (optionnel)"
                        className="w-full px-3 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-xs text-white placeholder:text-zinc-600 outline-none focus:border-white/25 transition-colors"
                      />
                      <div className="flex justify-end gap-1.5 pt-0.5">
                        <button
                          type="button"
                          onClick={() => setAddingKey(false)}
                          className="px-2.5 py-1 rounded-md text-[11px] text-zinc-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
                        >
                          {t("common.cancel")}
                        </button>
                        <button
                          type="submit"
                          className="px-2.5 py-1 rounded-md bg-white text-[#0f0f12] text-[11px] font-semibold hover:bg-zinc-200 cursor-pointer"
                        >
                          {t("ssh.side.generate")}
                        </button>
                      </div>
                    </div>
                  </motion.form>
                )}
              </AnimatePresence>

              {keys.length === 0 && !addingKey ? (
                <div className="flex-1 flex flex-col items-center justify-center px-6 text-center">
                  <KeyRound className="w-6 h-6 text-zinc-500 mb-2.5 stroke-[1.6]" />
                  <p className="text-[13px] font-medium text-white">{t("ssh.side.noKeys")}</p>
                  <p className="text-[11.5px] text-zinc-500 mt-1">
                    {t("ssh.side.noKeysDesc")}
                  </p>
                </div>
              ) : (
                <div className="flex-1 overflow-y-auto divide-y divide-white/[0.04]">
                  {keys.map((k) => (
                    <div
                      key={k.public_path}
                      className="px-3.5 py-2.5 flex items-center gap-2 hover:bg-white/[0.035] transition-colors"
                    >
                      <KeyRound className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="text-xs font-medium text-zinc-100 truncate">
                          {k.name}
                        </div>
                        <div className="text-[10.5px] text-zinc-500 truncate">
                          {k.key_type}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(k.public_key);
                          onNotify?.(`Clé publique ${k.name} copiée.`);
                        }}
                        title="Copier la clé publique"
                        className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={!activeSessionId || pushingPath === k.public_path}
                        onClick={() => void handlePushKey(k)}
                        title={
                          activeSessionId
                            ? "Déployer dans ~/.ssh/authorized_keys"
                            : "Ouvre une session SSH"
                        }
                        className="p-1.5 rounded-md text-zinc-400 hover:text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-25 transition-colors cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          ) : (
            <motion.div
              key="side-audit"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
              className="flex-1 min-h-0 flex flex-col overflow-hidden"
            >
              <div className="px-3.5 py-2.5 flex items-center justify-between shrink-0 border-b border-white/[0.04]">
                <span className="text-[11px] font-medium text-zinc-500 tabular-nums">
                  {auditLogs.length} entrée{auditLogs.length > 1 ? "s" : ""}
                </span>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    disabled={auditLogs.length === 0}
                    onClick={() => void handleExportAudit()}
                    title="Exporter en .log"
                    className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06] disabled:opacity-25 transition-colors cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={auditLogs.length === 0}
                    onClick={() => void onClearAudit()}
                    title="Effacer"
                    className="p-1.5 rounded-md text-zinc-400 hover:text-rose-400 hover:bg-rose-500/10 disabled:opacity-25 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {auditLogs.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center px-6 text-center">
                  <History className="w-6 h-6 text-zinc-500 mb-2.5 stroke-[1.6]" />
                  <p className="text-[13px] font-medium text-white">{t("ssh.side.noAudit")}</p>
                  <p className="text-[11.5px] text-zinc-500 mt-1">
                    {t("ssh.side.noAuditDesc")}
                  </p>
                </div>
              ) : (
                <div className="flex-1 overflow-y-auto divide-y divide-white/[0.04]">
                  {auditLogs.map((a) => {
                    const Icon =
                      a.kind === "connect"
                        ? LogIn
                        : a.kind === "disconnect"
                          ? LogOut
                          : a.kind === "snippet"
                            ? Code2
                            : Terminal;
                    const tone =
                      a.kind === "connect"
                        ? "text-emerald-400"
                        : a.kind === "disconnect"
                          ? "text-amber-400"
                          : a.kind === "snippet"
                            ? "text-sky-400"
                            : "text-zinc-500";
                    return (
                      <div
                        key={a.id}
                        className="px-3.5 py-2.5 hover:bg-white/[0.03] transition-colors flex items-start gap-2.5"
                      >
                        <Icon className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${tone}`} />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="text-xs text-zinc-200 break-words leading-snug">
                            {a.detail}
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[10.5px] text-zinc-500">
                            <span className="truncate">{a.actor}</span>
                            <span className="tabular-nums shrink-0">
                              {formatAuditTime(a.timestamp)}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.aside>
  );
}
