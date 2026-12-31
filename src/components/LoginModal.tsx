import { invoke } from "@tauri-apps/api/core";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  ChevronRight,
  FileInput,
  LogIn,
  Monitor,
  Plus,
  Save,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import React, { useEffect, useState } from "react";
import { useI18n } from "../lib/i18n";
import { LucidLogo } from "./LucidLogo";
import { SaveSiteModal } from "./SaveSiteModal";
import { Select, type SelectOption } from "./Select";

export interface ServerProfile {
  id: string;
  label: string;
  protocol?: "sftp" | "ftp" | "ftps" | "ssh" | "s3" | "web_dav";
  host: string;
  port: number;
  username: string;
  auth:
    | { type: "password"; secret: string }
    | { type: "private_key"; key_path: string; passphrase?: string }
    | { type: "ssh_agent" };
  pool_size: number;
  initial_path?: string;
  group?: string;
  startup_command?: string;
  endpoint?: string;
  bucket?: string;
  region?: string;
  jump_host_id?: string;
  known_hosts_policy: "strict" | "ask_on_new";
}

type Protocol = "SFTP" | "SSH" | "SCP" | "FTP" | "FTPS" | "S3" | "WebDAV";

interface LoginModalProps {
  open: boolean;
  mode?: "files" | "ssh";
  profiles: ServerProfile[];
  initialProfileId?: string | null;
  onClose: () => void;
  onConnect: (profile: ServerProfile) => void;
  onSaveProfile: (profile: ServerProfile) => Promise<void>;
  onDeleteProfile: (id: string) => Promise<void>;
  onOpenLocalShell?: (shell: "powershell" | "wsl") => void;
  onImportSshConfig?: () => void;
  onImportFileZilla?: () => void;
  onImportWinScp?: () => void;
  onImportPutty?: () => void;
}

const FILE_PROTOCOL_OPTIONS: SelectOption<Protocol>[] = [
  { value: "SFTP", label: "SFTP" },
  { value: "SCP", label: "SCP" },
  { value: "FTP", label: "FTP" },
  { value: "FTPS", label: "FTPS (TLS)" },
  { value: "S3", label: "S3 / R2 / B2 / MinIO / GCS" },
  { value: "WebDAV", label: "WebDAV / Nextcloud / Azure" },
];

const SSH_PROTOCOL_OPTIONS: SelectOption<Protocol>[] = [
  { value: "SSH", label: "SSH (Terminal)" },
];

const DEFAULT_PORTS: Record<Protocol, string> = {
  SFTP: "22",
  SSH: "22",
  SCP: "22",
  FTP: "21",
  FTPS: "21",
  S3: "443",
  WebDAV: "443",
};

interface ParsedUri {
  protocol?: Protocol;
  username?: string;
  host: string;
  port?: string;
  path?: string;
}

function parseConnectionUri(raw: string): ParsedUri | null {
  const input = raw.trim();
  if (!input.includes("://") && !input.includes("@")) return null;

  try {
    const withScheme = input.includes("://") ? input : `sftp://${input}`;
    const url = new URL(withScheme);
    const scheme = url.protocol.replace(":", "").toLowerCase();
    const protocol: Protocol | undefined =
      scheme === "sftp" || scheme === "ssh"
        ? "SFTP"
        : scheme === "ftp"
          ? "FTP"
          : scheme === "ftps"
            ? "FTPS"
            : scheme === "scp"
              ? "SCP"
              : undefined;

    if (!url.hostname) return null;
    return {
      protocol,
      username: url.username ? decodeURIComponent(url.username) : undefined,
      host: url.hostname,
      port: url.port || undefined,
      path: url.pathname && url.pathname !== "/" ? decodeURIComponent(url.pathname) : undefined,
    };
  } catch {
    return null;
  }
}

export function LoginModal({
  open,
  mode = "files",
  profiles,
  initialProfileId = null,
  onClose,
  onConnect,
  onSaveProfile,
  onDeleteProfile,
  onOpenLocalShell,
  onImportSshConfig,
  onImportFileZilla,
  onImportWinScp,
  onImportPutty,
}: LoginModalProps) {
  const { t } = useI18n();
  const defaultProto: Protocol = mode === "ssh" ? "SSH" : "SFTP";
  const visibleProfiles = profiles.filter((p) =>
    mode === "ssh" ? p.protocol === "ssh" : (p.protocol ?? "sftp") !== "ssh"
  );
  const PROTOCOL_OPTIONS = mode === "ssh" ? SSH_PROTOCOL_OPTIONS : FILE_PROTOCOL_OPTIONS;

  const [selectedId, setSelectedId] = useState<string | "new">("new");
  const [protocol, setProtocol] = useState<Protocol>(defaultProto);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("22");
  const [username, setUsername] = useState("root");
  const [password, setPassword] = useState("");
  const [poolSize, setPoolSize] = useState("2");
  const [initialPath, setInitialPath] = useState("/");
  const [startupCommand, setStartupCommand] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [bucket, setBucket] = useState("");
  const [region, setRegion] = useState("auto");
  const [jumpHostId, setJumpHostId] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [saveModalOpen, setSaveModalOpen] = useState(false);

  const handleBackdropClick = () => {
    void invoke("play_windows_beep").catch(() => {});
  };

  useEffect(() => {
    if (!open) return;
    if (initialProfileId) {
      const target = profiles.find((x) => x.id === initialProfileId);
      if (target) {
        selectProfile(target);
        return;
      }
    }
    setProtocol(defaultProto);
    if (selectedId === "new") return;
    const p = profiles.find((x) => x.id === selectedId);
    if (p) {
      setHost(p.host);
      setPort(String(p.port));
      setUsername(p.username);
      setPassword(p.auth.type === "password" ? p.auth.secret : "");
      setPoolSize(String(p.pool_size));
      setInitialPath(p.initial_path ?? "/");
    }
  }, [open, initialProfileId]);

  const selectNew = () => {
    setSelectedId("new");
    setProtocol(defaultProto);
    setHost("");
    setPort("22");
    setUsername("root");
    setPassword("");
    setPoolSize("2");
    setInitialPath("/");
    setStartupCommand("");
    setEndpoint("");
    setBucket("");
    setRegion("auto");
    setJumpHostId("");
  };

  const selectProfile = (p: ServerProfile) => {
    setSelectedId(p.id);
    const proto: Protocol =
      p.protocol === "ssh"
        ? "SSH"
        : p.protocol === "ftp"
          ? "FTP"
          : p.protocol === "ftps"
            ? "FTPS"
            : p.protocol === "s3"
              ? "S3"
              : p.protocol === "web_dav"
                ? "WebDAV"
                : "SFTP";
    setProtocol(proto);
    setHost(p.host);
    setPort(String(p.port));
    setUsername(p.username);
    setPassword(p.auth.type === "password" ? p.auth.secret : "");
    setPoolSize(String(p.pool_size));
    setInitialPath(p.initial_path ?? "/");
    setStartupCommand(p.startup_command ?? "");
    setEndpoint(p.endpoint ?? "");
    setBucket(p.bucket ?? "");
    setRegion(p.region ?? "auto");
  };

  const buildProfile = (label: string, includePassword: boolean): ServerProfile => ({
    id: selectedId === "new" ? crypto.randomUUID() : selectedId,
    label,
    protocol:
      protocol === "SSH"
        ? "ssh"
        : protocol === "FTP"
          ? "ftp"
          : protocol === "FTPS"
            ? "ftps"
            : protocol === "S3"
              ? "s3"
              : protocol === "WebDAV"
                ? "web_dav"
                : "sftp",
    host: host.trim() || endpoint.trim().replace(/^https?:\/\//i, "").split("/")[0],
    port: Number(port) || (protocol === "FTP" || protocol === "FTPS" ? 21 : protocol === "S3" || protocol === "WebDAV" ? 443 : 22),
    username: username.trim(),
    auth: { type: "password", secret: includePassword ? password : "" },
    pool_size: Math.max(1, Math.min(8, Number(poolSize) || 2)),
    initial_path: initialPath.trim() || "/",
    startup_command: startupCommand.trim() || undefined,
    endpoint: endpoint.trim() || undefined,
    bucket: bucket.trim() || undefined,
    region: region.trim() || undefined,
    jump_host_id: jumpHostId || undefined,
    known_hosts_policy: "ask_on_new",
  });

  const handleProtocolChange = (next: Protocol) => {
    setProtocol(next);
    setPort(DEFAULT_PORTS[next]);
  };

  const handleHostChange = (value: string) => {
    const parsed = parseConnectionUri(value);
    if (parsed) {
      if (parsed.protocol === "SFTP") setProtocol("SFTP");
      if (parsed.username) setUsername(parsed.username);
      setHost(parsed.host);
      if (parsed.port) setPort(parsed.port);
      if (parsed.path) setInitialPath(parsed.path);
      return;
    }
    setHost(value);
  };

  const handleConfirmSave = async (name: string, savePassword: boolean) => {
    const p = buildProfile(name, savePassword);
    await onSaveProfile(p);
    setSelectedId(p.id);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!host.trim() || !username.trim()) return;
    const existing = profiles.find((x) => x.id === selectedId);
    const label = existing?.label ?? `${username.trim()}@${host.trim()}`;
    onConnect(buildProfile(label, true));
  };

  const selectedProfile = profiles.find((p) => p.id === selectedId);
  const defaultSaveName =
    selectedProfile?.label || (host.trim() ? `${username.trim()}@${host.trim()}` : "");

  return (
    <>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={handleBackdropClick}
          >
            <motion.form
              initial={{ opacity: 0, y: 10, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, scale: 0.98 }}
              transition={{ duration: 0.16, ease: "easeOut" }}
              onSubmit={handleSubmit}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[720px] rounded-2xl bg-[#141418] border border-white/[0.09] shadow-2xl overflow-hidden flex flex-col"
            >

              <div className="h-11 px-4 flex items-center justify-between bg-[#111115]">
                <div className="flex items-center gap-2">
                  <LucidLogo className="w-5 h-5 shrink-0" />
                  <span className="text-[13px] font-semibold text-white">Connexion</span>
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  className="p-1.5 rounded-full hover:bg-white/10 text-zinc-400 hover:text-white transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex min-h-[300px]">

                <aside className="w-60 shrink-0 bg-[#101014] p-3 flex flex-col gap-2 overflow-y-auto">
                  <button
                    type="button"
                    onClick={selectNew}
                    className={`relative flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium transition-colors cursor-pointer ${
                      selectedId === "new" ? "text-white" : "text-zinc-400 hover:text-zinc-100"
                    }`}
                  >
                    {selectedId === "new" && (
                      <motion.span
                        layoutId="login-site-pill"
                        transition={{ type: "spring", stiffness: 500, damping: 38 }}
                        className="absolute inset-0 rounded-xl bg-white/[0.1]"
                      />
                    )}
                    <span
                      className={`relative z-10 w-6 h-6 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                        selectedId === "new"
                          ? "bg-white text-[#0f0f12]"
                          : "bg-white/[0.06] text-zinc-300"
                      }`}
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </span>
                    <span className="relative z-10 truncate">{t("login.newSite")}</span>
                  </button>

                  {visibleProfiles.length > 0 && (
                    <div className="pt-2 space-y-1">
                      <div className="px-2.5 pb-1 text-xs font-medium text-zinc-500">
                        {mode === "ssh" ? t("login.sshHosts") : t("login.sessions")}
                      </div>
                      {visibleProfiles.map((p) => {
                        const active = selectedId === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => selectProfile(p)}
                            onDoubleClick={() => onConnect(p)}
                            className={`relative w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-left transition-colors cursor-pointer ${
                              active ? "text-white" : "text-zinc-400 hover:text-zinc-100"
                            }`}
                          >
                            {active && (
                              <motion.span
                                layoutId="login-site-pill"
                                transition={{ type: "spring", stiffness: 500, damping: 38 }}
                                className="absolute inset-0 rounded-xl bg-white/[0.1]"
                              />
                            )}
                            <Monitor
                              className={`relative z-10 w-4 h-4 shrink-0 ${
                                active ? "text-white" : "text-zinc-400"
                              }`}
                            />
                            <div className="relative z-10 min-w-0 flex-1 space-y-0.5">
                              <div className="truncate text-[12.5px] font-medium leading-tight">
                                {p.label || p.host}
                              </div>
                              <div className="truncate text-[11px] font-normal leading-tight text-zinc-500">
                                {(p.protocol ?? "sftp").toUpperCase()}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {(onOpenLocalShell || onImportSshConfig || onImportFileZilla || onImportWinScp || onImportPutty) && (
                    <div className="mt-auto pt-3 border-t border-white/[0.06] space-y-1">
                      <div className="px-2.5 pb-1 text-[11px] font-medium text-zinc-500">
                        {t("login.quick")}
                      </div>
                      {mode === "ssh" && onOpenLocalShell && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              onOpenLocalShell("powershell");
                              onClose();
                            }}
                            className="w-full flex items-center gap-2.5 px-3 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                          >
                            <Terminal className="w-3.5 h-3.5 shrink-0" />
                            <span>{t("login.localPowerShell")}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onOpenLocalShell("wsl");
                              onClose();
                            }}
                            className="w-full flex items-center gap-2.5 px-3 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                          >
                            <Terminal className="w-3.5 h-3.5 shrink-0" />
                            <span>{t("login.localWsl")}</span>
                          </button>
                        </>
                      )}
                      {mode === "ssh" && onImportSshConfig && (
                        <button
                          type="button"
                          onClick={onImportSshConfig}
                          className="w-full flex items-center gap-2.5 px-3 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                        >
                          <FileInput className="w-3.5 h-3.5 shrink-0" />
                          <span>{t("login.importSshConfig")}</span>
                        </button>
                      )}
                      {mode === "ssh" && onImportPutty && (
                        <button
                          type="button"
                          onClick={onImportPutty}
                          className="w-full flex items-center gap-2.5 px-3 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                        >
                          <FileInput className="w-3.5 h-3.5 shrink-0" />
                          <span>Import PuTTY</span>
                        </button>
                      )}
                      {mode !== "ssh" && onImportFileZilla && (
                        <button
                          type="button"
                          onClick={onImportFileZilla}
                          className="w-full flex items-center gap-2.5 px-3 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                        >
                          <FileInput className="w-3.5 h-3.5 shrink-0" />
                          <span>Import FileZilla</span>
                        </button>
                      )}
                      {mode !== "ssh" && onImportWinScp && (
                        <button
                          type="button"
                          onClick={onImportWinScp}
                          className="w-full flex items-center gap-2.5 px-3 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                        >
                          <FileInput className="w-3.5 h-3.5 shrink-0" />
                          <span>Import WinSCP</span>
                        </button>
                      )}
                    </div>
                  )}
                </aside>

                <div className="flex-1 p-5 flex flex-col gap-4">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                    Session
                  </div>

                  <div>
                    <label className="block text-xs text-zinc-400 mb-1.5">
                      {mode === "ssh" ? t("login.protocol") : t("login.fileProtocol")}
                    </label>
                    <Select
                      value={protocol}
                      options={PROTOCOL_OPTIONS}
                      onChange={handleProtocolChange}
                      align="left"
                      fullWidth
                    />
                    {protocol === "FTP" && (
                      <div className="mt-2 flex items-center gap-1.5 text-[11px] text-amber-400">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>FTP is unencrypted — prefer FTPS or SFTP for sensitive servers.</span>
                      </div>
                    )}
                    {(protocol === "WebDAV" || protocol === "S3") &&
                      endpoint.trim().toLowerCase().startsWith("http://") && (
                        <div className="mt-2 flex items-center gap-1.5 text-[11px] text-amber-400">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>Unencrypted HTTP endpoint — recommended only on local networks (NAS / MinIO).</span>
                        </div>
                      )}
                  </div>

                  {(protocol === "S3" || protocol === "WebDAV") && (
                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs text-zinc-400 mb-1.5">
                          {protocol === "S3" ? "Endpoint S3 / R2" : "URL WebDAV"}
                        </label>
                        <input
                          required
                          value={endpoint}
                          onChange={(e) => setEndpoint(e.target.value)}
                          placeholder={
                            protocol === "S3"
                              ? "https://<account>.r2.cloudflarestorage.com"
                              : "https://cloud.example.com/remote.php/dav/files/user"
                          }
                          className="w-full px-3 py-2 rounded-xl bg-white/[0.04] border border-white/10 text-sm text-white placeholder:text-zinc-600 outline-none focus:border-white/25"
                        />
                      </div>
                      {protocol === "S3" && (
                        <div className="grid grid-cols-[1fr_110px] gap-3">
                          <div>
                            <label className="block text-xs text-zinc-400 mb-1.5">Bucket</label>
                            <input
                              required
                              value={bucket}
                              onChange={(e) => setBucket(e.target.value)}
                              placeholder="mon-bucket"
                              className="w-full px-3 py-2 rounded-xl bg-white/[0.04] border border-white/10 text-sm text-white placeholder:text-zinc-600 outline-none focus:border-white/25"
                            />
                          </div>
                          <div>
                            <label className="block text-xs text-zinc-400 mb-1.5">Région</label>
                            <input
                              value={region}
                              onChange={(e) => setRegion(e.target.value)}
                              placeholder="auto"
                              className="w-full px-3 py-2 rounded-xl bg-white/[0.04] border border-white/10 text-sm text-white placeholder:text-zinc-600 outline-none focus:border-white/25"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {protocol !== "S3" && protocol !== "WebDAV" && (
                  <div className="grid grid-cols-[1fr_104px] gap-3">
                    <div>
                      <label className="block text-xs text-zinc-400 mb-1.5">
                        {mode === "ssh" ? t("login.hostOrIpLabel") : t("login.hostLabel")}
                      </label>
                      <input
                        required
                        value={host}
                        onChange={(e) => handleHostChange(e.target.value)}
                        onPaste={(e) => {
                          const text = e.clipboardData.getData("text");
                          if (parseConnectionUri(text)) {
                            e.preventDefault();
                            handleHostChange(text);
                          }
                        }}
                        placeholder="server.example.com"
                        className="w-full px-3 py-2 rounded-xl bg-white/[0.04] border border-white/10 text-sm text-white outline-none focus:border-indigo-400"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-zinc-400 mb-1.5">
                        {t("login.portLabel")}
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        value={port}
                        onChange={(e) => setPort(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl bg-white/[0.04] border border-white/10 text-sm text-white outline-none focus:border-white/25"
                      />
                    </div>
                  </div>
                  )}

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-zinc-400 mb-1.5">
                        {protocol === "S3" ? t("login.accessKey") : t("login.username")}
                      </label>
                      <input
                        required
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder="root"
                        className="w-full px-3 py-2 rounded-xl bg-white/[0.04] border border-white/10 text-sm text-white outline-none focus:border-indigo-400"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-zinc-400 mb-1.5">
                        {protocol === "S3" ? t("login.secretKey") : t("login.password")}
                      </label>
                      <input
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="••••••••"
                        className="w-full px-3 py-2 rounded-xl bg-white/[0.04] border border-white/10 text-sm text-white outline-none focus:border-white/25"
                      />
                    </div>
                  </div>

                  {mode === "ssh" && (
                    <div className="space-y-2">
                      <button
                        type="button"
                        onClick={() => setAdvancedOpen((v) => !v)}
                        className="flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer select-none"
                      >
                        <ChevronRight
                          className={`w-3.5 h-3.5 transition-transform duration-150 ${
                            advancedOpen ? "rotate-90" : ""
                          }`}
                        />
                        <span>Advanced</span>
                      </button>

                      <AnimatePresence initial={false}>
                        {advancedOpen && (
                          <motion.div
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: "auto", opacity: 1 }}
                            exit={{ height: 0, opacity: 0 }}
                            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                            className="overflow-hidden"
                          >
                            <div className="space-y-3 pt-1">
                              <div>
                                <label className="block text-xs text-zinc-400 mb-1.5">
                                  {t("login.startupCmd")}
                                </label>
                                <input
                                  value={startupCommand}
                                  onChange={(e) => setStartupCommand(e.target.value)}
                                  placeholder="cd /var/www && ls"
                                  className="w-full px-3 py-2 rounded-xl bg-white/[0.04] border border-white/10 text-sm text-white placeholder:text-zinc-600 outline-none focus:border-white/25"
                                />
                              </div>
                              {profiles.some((p) => p.protocol === "ssh" && p.id !== selectedId) && (
                                <div>
                                  <label className="block text-xs text-zinc-400 mb-1.5">
                                    Jump Host / Bastion <span className="text-zinc-600">(optional)</span>
                                  </label>
                                  <Select
                                    value={jumpHostId}
                                    options={[
                                      { value: "", label: "Direct (no bastion)" },
                                      ...profiles
                                        .filter((p) => p.protocol === "ssh" && p.id !== selectedId)
                                        .map((p) => ({
                                          value: p.id,
                                          label: `${p.label || p.host} (${p.username}@${p.host}:${p.port})`,
                                        })),
                                    ]}
                                    onChange={setJumpHostId}
                                    align="left"
                                    fullWidth
                                  />
                                </div>
                              )}
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-1 pt-1">
                    {selectedId !== "new" && (
                      <button
                        type="button"
                        onClick={() => {
                          const id = selectedId;
                          selectNew();
                          void onDeleteProfile(id);
                        }}
                        className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                        title={t("menu.deleteProfile")}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setSaveModalOpen(true)}
                      disabled={!host.trim() || !username.trim()}
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-300 hover:text-white hover:bg-white/[0.06] disabled:opacity-35 transition-colors cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{t("login.saveProfile")}</span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="px-4 py-3 bg-[#111115] flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-zinc-300 hover:bg-white/[0.06] border border-white/[0.07] transition-colors cursor-pointer"
                >
                  {t("common.close")}
                </button>
                <button
                  type="submit"
                  disabled={!host.trim() || !username.trim()}
                  className="flex items-center gap-2 px-5 py-2 rounded-lg text-xs font-semibold bg-white hover:bg-zinc-200 text-[#0f0f12] disabled:opacity-40 transition-colors cursor-pointer"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>{t("login.connectBtn")}</span>
                </button>
              </div>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>

      <SaveSiteModal
        open={saveModalOpen}
        defaultName={defaultSaveName}
        initialSavePassword={
          selectedProfile?.auth.type === "password" &&
          selectedProfile.auth.secret.length > 0
        }
        onClose={() => setSaveModalOpen(false)}
        onConfirm={handleConfirmSave}
      />
    </>
  );
}
