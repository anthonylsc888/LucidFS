import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { save } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Copy,
  CopyPlus,
  Download,
  Edit3,
  ExternalLink,
  FilePlus2,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Info,
  Link2,
  Lock,
  LogIn,
  Monitor,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  Star,
  Terminal,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { CommandPalette, type PaletteAction } from "./components/CommandPalette";
import { ConflictModal, type ConflictAction, type ConflictInfo } from "./components/ConflictModal";
import { ConnectOverlay, type ConnectPhase } from "./components/ConnectOverlay";
import { ContextMenu, type ContextMenuState } from "./components/ContextMenu";
import { FileIcon, prefetchShellIcons } from "./components/FileIcon";
import { FileList, formatBytes, prepareEntries, type PreparedEntry } from "./components/FileList";
import { LockScreen } from "./components/LockScreen";
import { LoginModal, type ServerProfile } from "./components/LoginModal";
import { LucidLogo } from "./components/LucidLogo";
import { PromptModal } from "./components/PromptModal";
import { PropertiesModal } from "./components/PropertiesModal";
import { QuickLookModal } from "./components/QuickLookModal";
import { RemoteSearchModal } from "./components/RemoteSearchModal";
import { SettingsView, type AppSettings } from "./components/SettingsView";
import { SshDrawer, type PtyTab } from "./components/SshDrawer";
import { SshWorkspace } from "./components/SshWorkspace";
import { SyncModal } from "./components/SyncModal";
import { TopBar, type AppMode } from "./components/TopBar";
import { TransferQueue, type LiveTransfer } from "./components/TransferQueue";
import { UpdateModal, type UpdateCheckResult } from "./components/UpdateModal";
import { applyTheme, THEMES } from "./lib/themes";
import { useI18n } from "./lib/i18n";

interface VfsEntry {
  name: string;
  path: string;
  kind: "file" | "directory" | "symlink" | "other";
  size: number;
  modified?: string;
  permissions?: number | string;
}

interface DirPageResponse {
  total: number;
  entries: VfsEntry[];
}

interface HostKeyAlert {
  type: "unknown" | "mismatch";
  hostKeyId: string;
  algorithm: string;
  fingerprint: string;
  expected?: string;
  rawKeyB64?: string;
  profile?: ServerProfile;
}

interface SessionTab {
  tabId: string;
  kind: "home" | "session";
  label: string;
  sessionId?: string;
  host?: string;
  path?: string;
  profile?: ServerProfile;
}

function duplicateName(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return `${name}_copie`;
  return `${name.slice(0, dot)}_copie${name.slice(dot)}`;
}

function parentPath(fullPath: string): string {
  const trimmed = fullPath.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  return idx > 0 ? trimmed.slice(0, idx) : "/";
}

function parseHostKeyError(raw: string): HostKeyAlert | null {
  if (raw.includes("UNKNOWN_HOST_KEY|")) {
    const [, hostKeyId, algorithm, fingerprint, rawKeyB64] = raw.split("|");
    return { type: "unknown", hostKeyId, algorithm, fingerprint, rawKeyB64 };
  }
  if (raw.includes("MISMATCH_MITM|")) {
    const [, hostKeyId, algorithm, expected, fingerprint] = raw.split("|");
    return { type: "mismatch", hostKeyId, algorithm, expected, fingerprint };
  }
  return null;
}

export default function App() {
  const { t } = useI18n();
  const [showSettings, setShowSettings] = useState(false);
  const [isBooting, setIsBooting] = useState(true);

  const [savedProfiles, setSavedProfiles] = useState<ServerProfile[]>([]);
  const [profilesLoading, setProfilesLoading] = useState(true);
  const [tabs, setTabs] = useState<SessionTab[]>([
    { tabId: "home-initial", kind: "home", label: "Accueil" },
  ]);
  const [activeTabId, setActiveTabId] = useState<string>("home-initial");
  const activeTab = tabs.find((t) => t.tabId === activeTabId) ?? tabs[0];
  const activeSessionId = activeTab?.kind === "session" ? activeTab.sessionId ?? null : null;
  const [remotePath, setRemotePath] = useState("/");
  const [remoteEntries, setRemoteEntries] = useState<PreparedEntry[]>([]);
  const [remoteTotal, setRemoteTotal] = useState(0);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [refreshSpin, setRefreshSpin] = useState(0);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [remoteSelected, setRemoteSelected] = useState<Set<string>>(new Set());
  const [shellIcons, setShellIcons] = useState<Map<string, string>>(() => new Map());
  const [showLocalPane, setShowLocalPane] = useState(false);

  const [localRoots, setLocalRoots] = useState<string[]>([]);
  const [localPath, setLocalPath] = useState("");
  const [localEntries, setLocalEntries] = useState<PreparedEntry[]>([]);
  const [localLoading, setLocalLoading] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localSelected, setLocalSelected] = useState<Set<string>>(new Set());

  const [transfers, setTransfers] = useState<LiveTransfer[]>([]);
  const [queueOpen, setQueueOpen] = useState(true);
  const [dragOver, setDragOver] = useState(false);

  const dirCacheRef = useRef<Map<string, { entries: PreparedEntry[]; total: number }>>(new Map());

  const historyRef = useRef<Map<string, { stack: string[]; index: number }>>(new Map());
  const [, setHistoryTick] = useState(0);

  const [filter, setFilter] = useState("");
  const deferredFilter = useDeferredValue(filter);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [showConnectModal, setShowConnectModal] = useState(false);
  const [editProfileId, setEditProfileId] = useState<string | null>(null);
  const [hostKeyAlert, setHostKeyAlert] = useState<HostKeyAlert | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [connectTarget, setConnectTarget] = useState<ServerProfile | null>(null);
  const [connectPhase, setConnectPhase] = useState<ConnectPhase>("idle");
  const [connectError, setConnectError] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [renameTarget, setRenameTarget] = useState<PreparedEntry | null>(null);
  const [moveTarget, setMoveTarget] = useState<PreparedEntry | null>(null);
  const [propertiesTarget, setPropertiesTarget] = useState<PreparedEntry | null>(null);
  const [createKind, setCreateKind] = useState<"dir" | "file" | "link" | null>(null);
  const [appMode, setAppMode] = useState<AppMode>("files");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerMaximized, setDrawerMaximized] = useState(false);
  const [drawerPtys, setDrawerPtys] = useState<PtyTab[]>([]);
  const [activeDrawerPtyId, setActiveDrawerPtyId] = useState<string | null>(null);
  const [sshTabs, setSshTabs] = useState<PtyTab[]>([]);
  const [activeSshPtyId, setActiveSshPtyId] = useState<string | "home">("home");
  const [remoteSearchOpen, setRemoteSearchOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [quickLookTarget, setQuickLookTarget] = useState<PreparedEntry | null>(null);
  const [locked, setLocked] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [bookmarks, setBookmarks] = useState<
    { id: string; session_id: string; path: string; label: string }[]
  >([]);
  const [conflictInfo, setConflictInfo] = useState<ConflictInfo | null>(null);
  const conflictResolverRef = useRef<((res: { action: ConflictAction; applyAll: boolean } | null) => void) | null>(null);
  const conflictAllRef = useRef<ConflictAction | null>(null);

  const askConflict = useCallback(
    (info: ConflictInfo): Promise<{ action: ConflictAction; applyAll: boolean } | null> => {
      if (conflictAllRef.current) {
        return Promise.resolve({ action: conflictAllRef.current, applyAll: true });
      }
      return new Promise((resolve) => {
        conflictResolverRef.current = resolve;
        setConflictInfo(info);
      });
    },
    []
  );

  const enqueueFileWithConflictCheck = useCallback(
    async (params: {
      direction: "upload" | "download";
      sessionId: string;
      localPath: string;
      remotePath: string;
      fileName: string;
      sourceSize: number;
    }) => {
      const destSide = params.direction === "upload" ? "remote" : "local";
      const destPath = params.direction === "upload" ? params.remotePath : params.localPath;
      let targetStat: { exists: boolean; size: number; modified_ms?: number | null } = {
        exists: false,
        size: 0,
      };
      try {
        targetStat = await invoke("stat_transfer_target", {
          side: destSide,
          sessionId: destSide === "remote" ? params.sessionId : null,
          path: destPath,
        });
      } catch {

      }

      let finalLocal = params.localPath;
      let finalRemote = params.remotePath;
      let finalName = params.fileName;

      if (targetStat.exists) {
        const res = await askConflict({
          fileName: params.fileName,
          sourceSize: params.sourceSize,
          destSize: targetStat.size,
          destModifiedMs: targetStat.modified_ms,
        });
        if (!res || res.action === "skip") return;
        if (res.applyAll) conflictAllRef.current = res.action;
        if (res.action === "rename") {
          const dot = params.fileName.lastIndexOf(".");
          const renamed =
            dot > 0
              ? `${params.fileName.slice(0, dot)} (2)${params.fileName.slice(dot)}`
              : `${params.fileName} (2)`;
          finalName = renamed;
          if (params.direction === "upload") {
            const idx = params.remotePath.lastIndexOf("/");
            finalRemote = `${params.remotePath.slice(0, idx + 1)}${renamed}`;
          } else {
            const idx = Math.max(
              params.localPath.lastIndexOf("\\"),
              params.localPath.lastIndexOf("/")
            );
            finalLocal = `${params.localPath.slice(0, idx + 1)}${renamed}`;
          }
        }

      }

      setQueueOpen(true);
      await invoke("enqueue_transfer", {
        direction: params.direction,
        sessionId: params.sessionId,
        localPath: finalLocal,
        remotePath: finalRemote,
        fileName: finalName,
        totalBytes: params.sourceSize,
      });
    },
    [askConflict]
  );

  const notify = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  const loadRemoteDir = useCallback(
    async (
      sessionId: string,
      targetPath: string,
      forceRefresh = false,
      recordHistory = true,
      silent = false
    ) => {
      if (recordHistory) {
        const current = historyRef.current.get(sessionId) ?? { stack: [], index: -1 };
        if (current.stack[current.index] !== targetPath) {
          const nextStack = current.stack.slice(0, current.index + 1);
          nextStack.push(targetPath);
          historyRef.current.set(sessionId, {
            stack: nextStack,
            index: nextStack.length - 1,
          });
          setHistoryTick((n) => n + 1);
        }
      }

      const cacheKey = `${sessionId}::${targetPath}`;
      const cached = !forceRefresh ? dirCacheRef.current.get(cacheKey) : undefined;

      setTabs((prev) =>
        prev.map((t) =>
          t.kind === "session" && t.sessionId === sessionId
            ? { ...t, path: targetPath }
            : t
        )
      );

      if (cached) {

        setRemotePath(targetPath);
        setRemoteEntries(cached.entries);
        setRemoteTotal(cached.total);
        setRemoteSelected(new Set());
        setRemoteError(null);
        setRemoteLoading(false);
        return;
      }

      if (!silent) setRemoteLoading(true);
      setRemoteError(null);
      try {
        const res = await invoke<DirPageResponse>("list_sftp_dir_page", {
          sessionId,
          path: targetPath,
          offset: 0,
          limit: 50000,
          filter: null,
          forceRefresh,
        });
        const prepared = prepareEntries(res.entries);
        dirCacheRef.current.set(cacheKey, { entries: prepared, total: res.total });
        setRemotePath(targetPath);
        setRemoteEntries(prepared);
        setRemoteTotal(res.total);
        setRemoteSelected(new Set());
        void prefetchShellIcons(res.entries).then((map) => setShellIcons(map));
      } catch (err) {
        setRemoteError(String(err));
        notify(`Erreur SFTP : ${String(err)}`);
      } finally {
        if (!silent) setRemoteLoading(false);
      }
    },
    [notify]
  );

  useEffect(() => {
    let cancelled = false;
    void invoke<ServerProfile[]>("vault_unlock_keyring")
      .then((profiles) => {
        if (!cancelled) setSavedProfiles(profiles);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setProfilesLoading(false);
      });
    void invoke<AppSettings>("get_app_settings")
      .then((s) => {
        if (cancelled) return;
        setShowLocalPane(Boolean(s.show_local_pane));
        if (s.use_master_password) setLocked(true);
        if (s.auto_check_updates) {
          void invoke<UpdateCheckResult>("check_for_updates", {
            feedUrl: s.update_feed_url?.trim() || "",
          })
            .then((res) => {
              if (!cancelled && res.update_available && res.latest_version) {
                setUpdateInfo(res);
              }
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
    const timer = window.setTimeout(() => {
      if (!cancelled) setIsBooting(false);
    }, 950);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  const loadLocalDir = useCallback(
    async (targetPath: string) => {
      setLocalLoading(true);
      setLocalError(null);
      try {
        const res = await invoke<DirPageResponse>("list_local_dir_page", {
          path: targetPath,
          offset: 0,
          limit: 50000,
          filter: null,
        });
        setLocalPath(targetPath);
        setLocalEntries(prepareEntries(res.entries));
        setLocalSelected(new Set());
        void prefetchShellIcons(res.entries).then((map) => setShellIcons(map));
      } catch (err) {
        setLocalError(String(err));
      } finally {
        setLocalLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!showLocalPane || localPath) return;
    void (async () => {
      try {
        const [roots, defDir] = await Promise.all([
          invoke<string[]>("list_local_roots"),
          invoke<string>("get_default_local_dir"),
        ]);
        setLocalRoots(roots);
        await loadLocalDir(defDir);
      } catch {

      }
    })();
  }, [showLocalPane, localPath, loadLocalDir]);

  const invalidateSessionCache = useCallback((sessionId: string) => {
    const prefix = `${sessionId}::`;
    for (const k of dirCacheRef.current.keys()) {
      if (k.startsWith(prefix)) dirCacheRef.current.delete(k);
    }
  }, []);

  useEffect(() => {
    if (!activeSessionId) {
      setBookmarks([]);
      return;
    }
    void invoke<{ id: string; session_id: string; path: string; label: string }[]>(
      "bookmarks_list",
      { sessionId: activeSessionId }
    )
      .then(setBookmarks)
      .catch(() => {});
  }, [activeSessionId]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<{ session_id: string; remote_path: string; name: string }>(
      "external-edit-uploaded",
      (ev) => {
        const { session_id, name } = ev.payload;
        notify(t("toast.autoUploaded", { name }));
        invalidateSessionCache(session_id);
        if (session_id === activeSessionId) {
          void loadRemoteDir(activeSessionId, remotePath, true, false, true);
        }
      }
    ).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, [activeSessionId, remotePath, invalidateSessionCache, loadRemoteDir, notify]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<LiveTransfer>("transfer-progress", (ev) => {
      const item = ev.payload;
      setTransfers((prev) => {
        const idx = prev.findIndex((x) => x.id === item.id);
        if (idx >= 0) {
          const next = prev.slice();
          next[idx] = item;
          return next;
        }
        return [item, ...prev];
      });
      if (item.status === "done") {
        if (item.direction === "upload" && activeSessionId) {
          invalidateSessionCache(activeSessionId);
          void loadRemoteDir(activeSessionId, remotePath, true, false, true);
        } else if (item.direction === "download" && showLocalPane && localPath) {
          void loadLocalDir(localPath);
        }
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, [activeSessionId, remotePath, showLocalPane, localPath, invalidateSessionCache, loadRemoteDir, loadLocalDir]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (!activeSessionId || showSettings) {
          setDragOver(false);
          return;
        }
        if (event.payload.type === "over" || event.payload.type === "enter") {
          setDragOver(true);
        } else if (event.payload.type === "leave") {
          setDragOver(false);
        } else if (event.payload.type === "drop") {
          setDragOver(false);
          const base = remotePath.replace(/\/+$/, "");
          setQueueOpen(true);
          for (const localFilePath of event.payload.paths) {
            const parts = localFilePath.split(/[\\/]/);
            const fileName = parts[parts.length - 1];
            if (!fileName) continue;
            const targetRemote = base ? `${base}/${fileName}` : `/${fileName}`;
            void invoke("enqueue_transfer", {
              direction: "upload",
              sessionId: activeSessionId,
              localPath: localFilePath,
              remotePath: targetRemote,
              fileName,
              totalBytes: 0,
            }).catch((err) => notify(`Erreur envoi ${fileName} : ${String(err)}`));
          }
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      if (unlisten) unlisten();
    };
  }, [activeSessionId, remotePath, showSettings, notify]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key === "Escape") {
        setPaletteOpen(false);
        setHostKeyAlert(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const startConnect = (profile: ServerProfile) => {
    setConnectTarget(profile);
    setConnectError(null);
    setShowConnectModal(false);

    const hasPw = profile.auth.type === "password" && profile.auth.secret.length > 0;
    if (!hasPw) {
      setConnectPhase("prompt_password");
      return;
    }
    void runConnect(profile);
  };

  const openNewTab = () => {
    const id = crypto.randomUUID();
    setTabs((prev) => [...prev, { tabId: id, kind: "home", label: "Accueil" }]);
    setActiveTabId(id);
    setShowSettings(false);
  };

  const runConnect = async (profile: ServerProfile) => {
    const targetTabId = activeTabId;
    setConnectTarget(profile);
    setConnectError(null);
    setConnectPhase("connecting");
    try {
      const sessionId = await invoke<string>("connect_sftp", { profile });
      if (profile.protocol === "ssh") {
        const ptyId = await invoke<string>("ssh_open_pty", {
          sessionId,
          cols: 120,
          rows: 32,
          initialCwd: profile.initial_path ?? null,
        });
        setSshTabs((prev) => [
          ...prev,
          {
            ptyId,
            sessionId,
            label: profile.label || `${profile.username}@${profile.host}`,
            host: profile.host,
            port: profile.port,
            username: profile.username,
          },
        ]);
        void invoke("audit_append", {
          kind: "connect",
          actor: `${profile.username}@${profile.host}`,
          host: profile.host,
          detail: `Connexion SSH (${profile.host}:${profile.port})`,
        }).catch(() => {});
        if (profile.startup_command?.trim()) {
          window.setTimeout(() => {
            void invoke("ssh_write_pty", {
              ptyId,
              data: `${profile.startup_command!.trim()}\n`,
            }).catch(() => {});
          }, 500);
        }
        setActiveSshPtyId(ptyId);
        setAppMode("ssh");
        setShowSettings(false);
        setConnectPhase("idle");
        setConnectTarget(null);
        notify(t("toast.sshConnected", { target: `${profile.username}@${profile.host}:${profile.port}` }));
        return;
      }
      const startPath = profile.initial_path || "/";
      const newTab: SessionTab = {
        tabId: targetTabId,
        kind: "session",
        label: profile.label || `${profile.username}@${profile.host}`,
        sessionId,
        host: profile.host,
        path: startPath,
        profile,
      };
      setTabs((prev) => {
        const exists = prev.some((t) => t.tabId === targetTabId && t.kind === "home");
        if (exists) {
          return prev.map((t) => (t.tabId === targetTabId ? newTab : t));
        }
        const newId = crypto.randomUUID();
        setActiveTabId(newId);
        return [...prev, { ...newTab, tabId: newId }];
      });
      setShowSettings(false);
      setConnectPhase("idle");
      setConnectTarget(null);
      notify(t("toast.connected", { target: `${profile.username}@${profile.host}:${profile.port}` }));
      await loadRemoteDir(sessionId, startPath);
    } catch (err) {
      const msg = String(err);
      const alert = parseHostKeyError(msg);
      if (alert) {
        setConnectPhase("idle");
        setConnectTarget(null);
        setHostKeyAlert({ ...alert, profile });
        return;
      }
      const isAuthError =
        msg.toLowerCase().includes("authentication") ||
        msg.toLowerCase().includes("permission denied");
      setConnectError(msg);
      setConnectPhase(isAuthError ? "auth_failed" : "error");
    }
  };

  const handleSaveProfile = async (profile: ServerProfile) => {
    try {
      const updated = await invoke<ServerProfile[]>("profile_save", { profile });
      setSavedProfiles(updated);
      notify(t("toast.profileSaved", { target: `${profile.username}@${profile.host}` }));
    } catch (err) {
      notify(`Erreur sauvegarde : ${String(err)}`);
    }
  };

  const handleDeleteProfile = async (id: string) => {
    try {
      await invoke("profile_delete", { id });
      setSavedProfiles((prev) => prev.filter((p) => p.id !== id));
      notify(t("toast.profileDeleted"));
    } catch (err) {
      notify(`Erreur suppression : ${String(err)}`);
    }
  };

  const handleCloseTab = async (tab: SessionTab) => {
    if (tab.kind === "session" && tab.sessionId) {
      historyRef.current.delete(tab.sessionId);
      const prefix = `${tab.sessionId}::`;
      for (const k of dirCacheRef.current.keys()) {
        if (k.startsWith(prefix)) dirCacheRef.current.delete(k);
      }
      try {
        await invoke("disconnect_sftp", { sessionId: tab.sessionId });
      } catch {

      }
    }
    setTabs((prev) => {
      const next = prev.filter((t) => t.tabId !== tab.tabId);
      if (next.length === 0) {
        const fresh: SessionTab = {
          tabId: crypto.randomUUID(),
          kind: "home",
          label: "Accueil",
        };
        setActiveTabId(fresh.tabId);
        setRemoteEntries([]);
        setRemoteTotal(0);
        setRemoteSelected(new Set());
        return [fresh];
      }
      if (activeTabId === tab.tabId) {
        const fallback = next[next.length - 1];
        setActiveTabId(fallback.tabId);
        if (fallback.kind === "session" && fallback.sessionId) {
          void loadRemoteDir(fallback.sessionId, fallback.path || "/");
        } else {
          setRemoteEntries([]);
          setRemoteTotal(0);
          setRemoteSelected(new Set());
        }
      }
      return next;
    });
  };

  const { fileCount, dirCount } = useMemo(() => {
    let dirs = 0;
    for (const e of remoteEntries) {
      if (e.kind === "directory") dirs++;
    }
    return { dirCount: dirs, fileCount: remoteEntries.length - dirs };
  }, [remoteEntries]);

  const handleSelectRow = useCallback((path: string, multi: boolean) => {
    setRemoteSelected((prev) => {
      const next = multi ? new Set(prev) : new Set<string>();
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const handleOpenDir = useCallback(
    (path: string) => {
      if (activeSessionId) void loadRemoteDir(activeSessionId, path);
    },
    [activeSessionId, loadRemoteDir]
  );

  const handleRenameConfirm = async (newName: string) => {
    if (!renameTarget || !activeSessionId) return;
    const parent = renameTarget.path.replace(/\/+$/, "");
    const idx = parent.lastIndexOf("/");
    const targetPath = idx > 0 ? `${parent.slice(0, idx)}/${newName}` : `/${newName}`;
    try {
      await invoke("fs_rename", {
        side: "remote",
        sessionId: activeSessionId,
        from: renameTarget.path,
        to: targetPath,
      });
      invalidateSessionCache(activeSessionId);
      notify(t("toast.renamed", { name: newName }));
      await loadRemoteDir(activeSessionId, remotePath, true, false, true);
    } catch (err) {
      notify(`Erreur renommage : ${String(err)}`);
    }
  };

  const handleMoveConfirm = async (newPath: string) => {
    if (!moveTarget || !activeSessionId) return;
    try {
      await invoke("fs_rename", {
        side: "remote",
        sessionId: activeSessionId,
        from: moveTarget.path,
        to: newPath,
      });
      invalidateSessionCache(activeSessionId);
      notify(t("toast.moved", { name: newPath }));
      await loadRemoteDir(activeSessionId, remotePath, true, false, true);
    } catch (err) {
      notify(`Erreur déplacement : ${String(err)}`);
    }
  };

  const handlePropertiesApply = async (newName: string | null, newMode: number | null) => {
    if (!propertiesTarget || !activeSessionId) return;
    let currentPath = propertiesTarget.path;
    try {
      if (newName) {
        const trimmed = currentPath.replace(/\/+$/, "");
        const idx = trimmed.lastIndexOf("/");
        const targetPath = idx > 0 ? `${trimmed.slice(0, idx)}/${newName}` : `/${newName}`;
        await invoke("fs_rename", {
          side: "remote",
          sessionId: activeSessionId,
          from: currentPath,
          to: targetPath,
        });
        currentPath = targetPath;
      }
      if (newMode !== null) {
        await invoke("fs_chmod", {
          side: "remote",
          sessionId: activeSessionId,
          path: currentPath,
          mode: newMode,
        });
      }
      invalidateSessionCache(activeSessionId);
      notify(t("toast.propsSaved"));
      await loadRemoteDir(activeSessionId, remotePath, true, false, true);
    } catch (err) {
      notify(`${t("common.error")}: ${String(err)}`);
    }
  };

  const handleCreateConfirm = async (value: string) => {
    if (!createKind || !activeSessionId) return;
    const base = remotePath.replace(/\/+$/, "");
    const makePath = (n: string) => (base ? `${base}/${n}` : `/${n}`);
    try {
      if (createKind === "dir") {
        await invoke("fs_mkdir", {
          side: "remote",
          sessionId: activeSessionId,
          path: makePath(value),
        });
        notify(t("toast.createdFolder", { name: value }));
      } else if (createKind === "file") {
        await invoke("fs_create_file", {
          sessionId: activeSessionId,
          path: makePath(value),
        });
        notify(t("toast.createdFile", { name: value }));
      } else {
        const parts = value.split("->").map((s) => s.trim());
        const linkName = parts[0];
        const target = parts[1];
        if (!linkName || !target) {
          notify("Format attendu : nom_du_lien -> /chemin/cible");
          return;
        }
        await invoke("fs_symlink", {
          sessionId: activeSessionId,
          linkPath: makePath(linkName),
          targetPath: target,
        });
        notify(t("toast.createdLink", { name: linkName }));
      }
      invalidateSessionCache(activeSessionId);
      await loadRemoteDir(activeSessionId, remotePath, true, false, true);
    } catch (err) {
      notify(`Erreur création : ${String(err)}`);
    }
  };

  const handleEmptyContextMenu = useCallback(
    (e: React.MouseEvent) => {
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        items: [
          {
            id: "empty-refresh",
            label: t("common.refresh"),
            icon: <RefreshCw className="w-3.5 h-3.5 text-zinc-400" />,
            onSelect: () => {
              if (activeSessionId) void loadRemoteDir(activeSessionId, remotePath, true, false);
            },
          },
          { type: "separator" },
          {
            id: "new-menu",
            label: t("menu.new"),
            icon: <Plus className="w-3.5 h-3.5 text-zinc-400" />,
            children: [
              {
                id: "new-file",
                label: t("menu.newFile"),
                icon: <FilePlus2 className="w-3.5 h-3.5 text-zinc-400" />,
                onSelect: () => setCreateKind("file"),
              },
              {
                id: "new-dir",
                label: t("menu.newFolder"),
                icon: <FolderPlus className="w-3.5 h-3.5 text-zinc-400" />,
                onSelect: () => setCreateKind("dir"),
              },
              {
                id: "new-link",
                label: t("menu.newLink"),
                icon: <Link2 className="w-3.5 h-3.5 text-zinc-400" />,
                onSelect: () => setCreateKind("link"),
              },
            ],
          },
        ],
      });
    },
    [activeSessionId, loadRemoteDir, remotePath]
  );

  const handleEntryContextMenu = useCallback(
    (entry: PreparedEntry, e: React.MouseEvent) => {
      const isDir = entry.kind === "directory";
      const runDuplicate = () => {
        if (!activeSessionId) return;
        const copyName = duplicateName(entry.name);
        const parent = parentPath(entry.path);
        const to = parent === "/" ? `/${copyName}` : `${parent}/${copyName}`;
        void (async () => {
          try {
            notify(`Duplication de ${entry.name}…`);
            await invoke("fs_duplicate", {
              sessionId: activeSessionId,
              from: entry.path,
              to,
              isDir,
            });
            invalidateSessionCache(activeSessionId);
            notify(t("toast.duplicated", { name: copyName }));
            await loadRemoteDir(activeSessionId, remotePath, true, false, true);
          } catch (err) {
            notify(`Erreur duplication : ${String(err)}`);
          }
        })();
      };

      const runDownload = () => {
        if (!activeSessionId) return;
        void (async () => {
          try {
            const dlDir = await invoke<string>("get_downloads_dir");
            const suggested = isDir
              ? `${dlDir}\\${entry.name}.tar.zst`
              : `${dlDir}\\${entry.name}`;
            const chosenPath = await save({
              defaultPath: suggested,
              title: isDir ? t("menu.saveArchiveTitle") : t("menu.saveAsTitle"),
            });
            if (!chosenPath) return;

            if (isDir) {
              notify(`Compression & téléchargement de ${entry.name}…`);
              await invoke("download_remote_compressed", {
                sessionId: activeSessionId,
                remoteDir: entry.path,
                localArchivePath: chosenPath,
                useZstd: true,
              });
              notify(t("toast.archiveSaved", { name: entry.name }));
            } else {
              setQueueOpen(true);
              await invoke("enqueue_transfer", {
                direction: "download",
                sessionId: activeSessionId,
                localPath: chosenPath,
                remotePath: entry.path,
                fileName: entry.name,
                totalBytes: entry.size,
              });
            }
          } catch (err) {
            notify(`Erreur téléchargement : ${String(err)}`);
          }
        })();
      };

      const runEditInternal = () => {
        if (!activeSessionId) return;
        void invoke("open_editor_window", {
          sessionId: activeSessionId,
          remotePath: entry.path,
          fileName: entry.name,
        }).catch((err) => notify(`Erreur ouverture éditeur : ${String(err)}`));
      };

      const runEditExternal = () => {
        if (!activeSessionId) return;
        void (async () => {
          try {
            notify(`Ouverture de ${entry.name}…`);
            const localEditedPath = await invoke<string>("open_remote_edit", {
              sessionId: activeSessionId,
              remotePath: entry.path,
              fileName: entry.name,
            });
            void invoke("watch_external_edit", {
              sessionId: activeSessionId,
              localPath: localEditedPath,
              remotePath: entry.path,
            }).catch(() => {});
          } catch (err) {
            notify(`Erreur ouverture : ${String(err)}`);
          }
        })();
      };

      const runOpenWithDialog = () => {
        if (!activeSessionId) return;
        void (async () => {
          try {
            const localEditedPath = await invoke<string>("open_remote_with_dialog", {
              sessionId: activeSessionId,
              remotePath: entry.path,
              fileName: entry.name,
            });
            void invoke("watch_external_edit", {
              sessionId: activeSessionId,
              localPath: localEditedPath,
              remotePath: entry.path,
            }).catch(() => {});
          } catch (err) {
            notify(`${t("common.error")}: ${String(err)}`);
          }
        })();
      };

      const buildMenuItems = (defaultAppName: string | null) => [
        isDir
          ? {
              id: "open",
              label: t("common.open"),
              variant: "primary" as const,
              icon: <FolderOpen className="w-3.5 h-3.5" />,
              onSelect: () => {
                if (activeSessionId) void loadRemoteDir(activeSessionId, entry.path);
              },
            }
          : {
              id: "edit",
              label: t("common.edit"),
              variant: "primary" as const,
              icon: <Edit3 className="w-3.5 h-3.5" />,
              onSelect: runEditInternal,
            },
        ...(!isDir
          ? [
              {
                id: "open-with",
                label: t("menu.openWith"),
                icon: <ExternalLink className="w-3.5 h-3.5 text-zinc-400" />,
                children: [
                  {
                    id: "open-lucid",
                    label: t("menu.lucidEditor"),
                    icon: <Edit3 className="w-3.5 h-3.5 text-zinc-400" />,
                    onSelect: runEditInternal,
                  },
                  ...(defaultAppName
                    ? [
                        {
                          id: "open-default-app",
                          label: t("menu.withApp", { app: defaultAppName }),
                          icon: (
                            <FileIcon
                              name={entry.name}
                              kind={entry.kind}
                              icons={shellIcons}
                              className="w-3.5 h-3.5"
                            />
                          ),
                          onSelect: runEditExternal,
                        },
                      ]
                    : []),
                  { type: "separator" as const },
                  {
                    id: "open-with-dialog",
                    label: t("menu.openWithDialog"),
                    icon: <ExternalLink className="w-3.5 h-3.5 text-zinc-400" />,
                    onSelect: runOpenWithDialog,
                  },
                ],
              },
            ]
          : []),
        ...(isDir
          ? [
              {
                id: "download-folder",
                label: t("menu.downloadFolder"),
                icon: <Download className="w-3.5 h-3.5 text-zinc-400" />,
                onSelect: () => {
                  if (!activeSessionId) return;
                  void (async () => {
                    const destBase = localPath || (await invoke<string>("get_downloads_dir"));
                    const dst = `${destBase.replace(/[\\/]+$/, "")}\\${entry.name}`;
                    setQueueOpen(true);
                    void invoke("enqueue_folder_transfer", {
                      direction: "download",
                      sessionId: activeSessionId,
                      localDir: dst,
                      remoteDir: entry.path,
                      folderName: entry.name,
                    }).catch((err) => notify(`Erreur téléchargement dossier : ${String(err)}`));
                  })();
                },
              },
              {
                id: "download-tar",
                label: t("menu.downloadTar"),
                icon: <Download className="w-3.5 h-3.5 text-zinc-400" />,
                onSelect: runDownload,
              },
            ]
          : [
              {
                id: "download",
                label: t("common.download"),
                icon: <Download className="w-3.5 h-3.5 text-zinc-400" />,
                onSelect: runDownload,
              },
            ]),
        { type: "separator" as const },
        {
          id: "duplicate",
          label: t("menu.duplicate"),
          icon: <CopyPlus className="w-3.5 h-3.5 text-zinc-400" />,
          onSelect: runDuplicate,
        },
        {
          id: "rename",
          label: t("common.rename"),
          shortcut: "F2",
          icon: <Pencil className="w-3.5 h-3.5 text-zinc-400" />,
          onSelect: () => setRenameTarget(entry),
        },
        {
          id: "copy-path",
          label: t("menu.copyPath"),
          icon: <Copy className="w-3.5 h-3.5 text-zinc-400" />,
          onSelect: () => {
            void navigator.clipboard?.writeText(entry.path);
            notify(t("toast.pathCopied"));
          },
        },
        {
          id: "move",
          label: t("menu.moveEllipsis"),
          icon: <FolderInput className="w-3.5 h-3.5 text-zinc-400" />,
          onSelect: () => setMoveTarget(entry),
        },
        { type: "separator" as const },
        {
          id: "refresh",
          label: t("common.refresh"),
          icon: <RefreshCw className="w-3.5 h-3.5 text-zinc-400" />,
          onSelect: () => {
            if (activeSessionId) void loadRemoteDir(activeSessionId, remotePath, true, false);
          },
        },
        ...(isDir
          ? [
              {
                id: "calc-size",
                label: t("menu.calcSize"),
                icon: <Info className="w-3.5 h-3.5 text-zinc-400" />,
                onSelect: () => {
                  if (!activeSessionId) return;
                  const targetPath = entry.path;
                  const cacheKey = `${activeSessionId}::${remotePath}`;
                  setRemoteEntries((prev) =>
                    prev.map((x) =>
                      x.path === targetPath ? { ...x, sizeLabel: "__loading__" } : x
                    )
                  );
                  void invoke<number>("fs_dir_size", {
                    sessionId: activeSessionId,
                    path: targetPath,
                  })
                    .then((bytes) => {
                      const label = formatBytes(bytes);
                      setRemoteEntries((prev) =>
                        prev.map((x) =>
                          x.path === targetPath
                            ? { ...x, size: bytes, sizeLabel: label }
                            : x
                        )
                      );
                      const cached = dirCacheRef.current.get(cacheKey);
                      if (cached) {
                        dirCacheRef.current.set(cacheKey, {
                          ...cached,
                          entries: cached.entries.map((x) =>
                            x.path === targetPath
                              ? { ...x, size: bytes, sizeLabel: label }
                              : x
                          ),
                        });
                      }
                    })
                    .catch((err) => {
                      setRemoteEntries((prev) =>
                        prev.map((x) =>
                          x.path === targetPath ? { ...x, sizeLabel: "—" } : x
                        )
                      );
                      notify(`Erreur calcul taille : ${String(err)}`);
                    });
                },
              },
            ]
          : []),
        {
          id: "properties",
          label: t("menu.properties"),
          icon: <Info className="w-3.5 h-3.5 text-zinc-400" />,
          onSelect: () => setPropertiesTarget(entry),
        },
        { type: "separator" as const },
        {
          id: "delete",
          label:
            remoteSelected.size > 1
              ? t("menu.deleteMany", { count: remoteSelected.size })
              : t("common.delete"),
          variant: "danger" as const,
          icon: <Trash2 className="w-3.5 h-3.5" />,
          onSelect: () => {
            if (!activeSessionId) return;
            const targets =
              remoteSelected.size > 1
                ? remoteEntries.filter((x) => remoteSelected.has(x.path))
                : [entry];
            void (async () => {
              try {
                for (const t of targets) {
                  await invoke("fs_delete", {
                    side: "remote",
                    sessionId: activeSessionId,
                    path: t.path,
                    recursive: t.kind === "directory",
                  });
                }
                invalidateSessionCache(activeSessionId);
                setRemoteSelected(new Set());
                notify(
                  targets.length > 1
                    ? t("toast.deletedMany", { count: targets.length })
                    : t("toast.deleted", { name: entry.name })
                );
                await loadRemoteDir(activeSessionId, remotePath, true, false, true);
              } catch (err) {
                notify(`Erreur : ${String(err)}`);
              }
            })();
          },
        },
      ];

      const header = (
        <div className="flex items-center gap-2.5">
          <FileIcon name={entry.name} kind={entry.kind} icons={shellIcons} className="w-5 h-5 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-white truncate">{entry.name}</p>
            <p className="text-[11px] text-zinc-500 truncate mt-0.5 tabular-nums">
              {isDir ? "Dossier" : entry.sizeLabel} · {entry.dateLabel}
            </p>
          </div>
        </div>
      );

      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        header,
        items: buildMenuItems(null),
      });

      if (!isDir) {
        void invoke<string | null>("get_default_app_for_file", {
          fileName: entry.name,
        })
          .then((appName) => {
            if (!appName) return;
            setContextMenu((prev) =>
              prev && prev.x === e.clientX && prev.y === e.clientY
                ? { ...prev, items: buildMenuItems(appName) }
                : prev
            );
          })
          .catch(() => {});
      }
    },
    [activeSessionId, invalidateSessionCache, loadRemoteDir, notify, remotePath, shellIcons]
  );

  const currentHistory = activeSessionId
    ? historyRef.current.get(activeSessionId) ?? null
    : null;
  const canGoBack = Boolean(currentHistory && currentHistory.index > 0);
  const canGoForward = Boolean(
    currentHistory && currentHistory.index < currentHistory.stack.length - 1
  );

  const handleGoBack = useCallback(() => {
    if (!activeSessionId) return;
    const h = historyRef.current.get(activeSessionId);
    if (!h || h.index <= 0) return;
    const nextIdx = h.index - 1;
    historyRef.current.set(activeSessionId, { ...h, index: nextIdx });
    setHistoryTick((n) => n + 1);
    void loadRemoteDir(activeSessionId, h.stack[nextIdx], false, false);
  }, [activeSessionId, loadRemoteDir]);

  const handleGoForward = useCallback(() => {
    if (!activeSessionId) return;
    const h = historyRef.current.get(activeSessionId);
    if (!h || h.index >= h.stack.length - 1) return;
    const nextIdx = h.index + 1;
    historyRef.current.set(activeSessionId, { ...h, index: nextIdx });
    setHistoryTick((n) => n + 1);
    void loadRemoteDir(activeSessionId, h.stack[nextIdx], false, false);
  }, [activeSessionId, loadRemoteDir]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === "INPUT" || tag === "TEXTAREA";

      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        handleGoBack();
      } else if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        handleGoForward();
      } else if (e.key === "Backspace" && !inInput && activeSessionId && !showSettings) {
        e.preventDefault();
        handleGoBack();
      } else if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "a" &&
        !inInput &&
        activeSessionId &&
        !showSettings
      ) {
        e.preventDefault();
        setRemoteSelected(new Set(remoteEntries.map((x) => x.path)));
      } else if (e.key === "F2" && !inInput && activeSessionId && remoteSelected.size === 1) {
        e.preventDefault();
        const onlyPath = remoteSelected.values().next().value;
        const found = remoteEntries.find((x) => x.path === onlyPath);
        if (found) setRenameTarget(found);
      } else if (
        e.key === " " &&
        !inInput &&
        activeSessionId &&
        !showSettings &&
        appMode === "files" &&
        remoteSelected.size === 1
      ) {
        const onlyPath = remoteSelected.values().next().value;
        const found = remoteEntries.find((x) => x.path === onlyPath);
        if (found && found.kind === "file") {
          e.preventDefault();
          setQuickLookTarget((prev) => (prev?.path === found.path ? null : found));
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "j" && activeSessionId && !showSettings) {
        e.preventDefault();
        if (drawerOpen) {
          setDrawerOpen(false);
        } else {
          setDrawerOpen(true);
          if (!drawerPtys.some((p) => p.sessionId === activeSessionId)) {
            void (async () => {
              try {
                const ptyId = await invoke<string>("ssh_open_pty", {
                  sessionId: activeSessionId,
                  cols: 100,
                  rows: 22,
                  initialCwd: remotePath,
                });
                const tab: PtyTab = {
                  ptyId,
                  sessionId: activeSessionId,
                  label: `${activeTab?.label || "SSH"}`,
                };
                setDrawerPtys((prev) => [...prev, tab]);
                setActiveDrawerPtyId(ptyId);
              } catch (err) {
                notify(`Erreur terminal SSH : ${String(err)}`);
                setDrawerOpen(false);
              }
            })();
          }
        }
      }
    };
    const onMouseUp = (e: MouseEvent) => {
      if (!activeSessionId || showSettings) return;
      if (e.button === 3) {
        e.preventDefault();
        handleGoBack();
      } else if (e.button === 4) {
        e.preventDefault();
        handleGoForward();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [activeSessionId, showSettings, handleGoBack, handleGoForward, remoteEntries, remoteSelected, drawerOpen, drawerPtys, remotePath, activeTab, notify]);

  const openDrawerPtyForSession = useCallback(
    async (sessionId: string, label: string, cwd?: string) => {
      try {
        const ptyId = await invoke<string>("ssh_open_pty", {
          sessionId,
          cols: 100,
          rows: 22,
          initialCwd: cwd ?? null,
        });
        const next: PtyTab = {
          ptyId,
          sessionId,
          label,
          host: activeTab?.profile?.host ?? activeTab?.host,
          port: activeTab?.profile?.port,
          username: activeTab?.profile?.username,
        };
        setDrawerPtys((prev) => [...prev, next]);
        setActiveDrawerPtyId(ptyId);
        setDrawerOpen(true);
      } catch (err) {
        notify(`Erreur terminal SSH : ${String(err)}`);
      }
    },
    [notify]
  );

  const toggleDrawer = useCallback(() => {
    if (!activeSessionId) return;
    if (drawerOpen) {
      setDrawerOpen(false);
      return;
    }
    const existing = drawerPtys.find((p) => p.sessionId === activeSessionId);
    if (existing) {
      setActiveDrawerPtyId(existing.ptyId);
      setDrawerOpen(true);
    } else {
      void openDrawerPtyForSession(
        activeSessionId,
        activeTab?.label || "SSH",
        remotePath
      );
    }
  }, [activeSessionId, activeTab, drawerOpen, drawerPtys, openDrawerPtyForSession, remotePath]);

  const openSshWorkspaceForProfile = useCallback(
    async (profile: ServerProfile) => {

      const alreadyConnected = tabs.find(
        (t) => t.kind === "session" && t.sessionId === profile.id
      );
      if (alreadyConnected?.sessionId) {
        try {
          const ptyId = await invoke<string>("ssh_open_pty", {
            sessionId: alreadyConnected.sessionId,
            cols: 120,
            rows: 32,
            initialCwd: profile.initial_path ?? null,
          });
          setSshTabs((prev) => [
            ...prev,
            {
              ptyId,
              sessionId: alreadyConnected.sessionId!,
              label: profile.label || profile.host,
              host: profile.host,
              port: profile.port,
              username: profile.username,
            },
          ]);
          void invoke("audit_append", {
            kind: "connect",
            actor: `${profile.username}@${profile.host}`,
            host: profile.host,
            detail: `Connexion SSH (${profile.host}:${profile.port})`,
          }).catch(() => {});
          if (profile.startup_command?.trim()) {
          window.setTimeout(() => {
            void invoke("ssh_write_pty", {
              ptyId,
              data: `${profile.startup_command!.trim()}\n`,
            }).catch(() => {});
          }, 500);
        }
        setActiveSshPtyId(ptyId);
          setAppMode("ssh");
          return;
        } catch (err) {
          notify(`Erreur SSH : ${String(err)}`);
          return;
        }
      }

      startConnect(profile);
    },
    [tabs, notify]
  );

  const handleUp = useCallback(() => {
    if (!activeSessionId) return;
    const trimmed = remotePath.replace(/\/+$/, "");
    const idx = trimmed.lastIndexOf("/");
    void loadRemoteDir(activeSessionId, idx > 0 ? trimmed.slice(0, idx) : "/");
  }, [activeSessionId, remotePath, loadRemoteDir]);

  const paletteActions: PaletteAction[] = useMemo(() => {
    const actions: PaletteAction[] = [
      {
        id: "connect",
        label: t("palette.newConnection"),
        subtitle: t("palette.newConnectionSub"),
        icon: <Plus className="w-4 h-4" />,
        onRun: () => setShowConnectModal(true),
      },
      ...(activeSessionId
        ? [
            {
              id: "sync-folders",
              label: t("palette.sync"),
              subtitle: t("palette.syncSub", { path: remotePath }),
              icon: <RefreshCw className="w-4 h-4" />,
              onRun: () => setSyncOpen(true),
            },
            {
              id: "remote-search",
              label: t("palette.recursiveSearch"),
              subtitle: t("palette.recursiveSearchSub", { path: remotePath }),
              icon: <Search className="w-4 h-4" />,
              onRun: () => setRemoteSearchOpen(true),
            },
          ]
        : []),
      {
        id: "mode-files",
        label: t("palette.goFiles"),
        subtitle: t("palette.goFilesSub"),
        icon: <FolderOpen className="w-4 h-4" />,
        onRun: () => {
          setShowSettings(false);
          setAppMode("files");
        },
      },
      {
        id: "mode-ssh",
        label: t("palette.goSsh"),
        subtitle: t("palette.goSshSub"),
        icon: <Terminal className="w-4 h-4" />,
        onRun: () => {
          setShowSettings(false);
          setAppMode("ssh");
        },
      },
      {
        id: "settings",
        label: t("palette.settings"),
        subtitle: t("palette.settingsSub"),
        icon: <Server className="w-4 h-4" />,
        onRun: () => setShowSettings(true),
      },
      {
        id: "lock",
        label: t("palette.lock"),
        subtitle: t("palette.lockSub"),
        icon: <Lock className="w-4 h-4" />,
        onRun: () => setLocked(true),
      },
    ];

    for (const p of savedProfiles) {
      actions.push({
        id: `profile-${p.id}`,
        label: t("palette.connectPrefix", { name: p.label || p.host }),
        subtitle: `${(p.protocol ?? "sftp").toUpperCase()} · ${p.username}@${p.host}:${p.port}`,
        icon:
          p.protocol === "ssh" ? (
            <Terminal className="w-4 h-4" />
          ) : (
            <Server className="w-4 h-4" />
          ),
        onRun: () => startConnect(p),
      });
    }

    for (const theme of THEMES) {
      actions.push({
        id: `theme-${theme.id}`,
        label: t("palette.themePrefix", { name: t(`theme.${theme.id}.name` as Parameters<typeof t>[0]) }),
        subtitle: t(`theme.${theme.id}.subtitle` as Parameters<typeof t>[0]),
        icon: <Palette className="w-4 h-4" />,
        onRun: () => applyTheme(theme.id),
      });
    }

    return actions;
  }, [activeSessionId, remotePath, savedProfiles, t]);

  return (
    <LayoutGroup>
      <div className="h-screen w-screen flex flex-col bg-[#0f0f12] text-zinc-100 overflow-hidden relative">

        <AnimatePresence>
          {isBooting && (
            <motion.div
              key="splash"
              data-tauri-drag-region
              initial={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
              className="fixed inset-0 z-50 bg-[#0f0f12] flex flex-col items-center justify-center gap-5 select-none"
            >

              <motion.div
                layoutId="lucid-brand-mark"
                initial={{ scale: 0.88, opacity: 0.85 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ type: "spring", stiffness: 240, damping: 26, mass: 0.9 }}
                className="relative z-10 w-14 h-14 flex items-center justify-center drop-shadow-[0_12px_28px_rgba(255,255,255,0.16)]"
              >
                <LucidLogo className="w-14 h-14" />
              </motion.div>

              <motion.div
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
                className="relative z-10 flex flex-col items-center gap-3"
              >
                <span className="text-sm font-semibold tracking-tight text-white/95">
                  LucidFS
                </span>
                <div className="w-28 h-[2px] rounded-full bg-white/[0.08] overflow-hidden">
                  <motion.div
                    initial={{ x: "-100%" }}
                    animate={{ x: "0%" }}
                    transition={{ duration: 0.85, ease: [0.22, 1, 0.36, 1] }}
                    className="h-full w-full bg-white/80 rounded-full"
                  />
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {!isBooting && (
          <motion.div
            key="app-shell"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
            className="h-screen w-screen flex flex-col bg-[#0f0f12] text-zinc-100 overflow-hidden"
          >
            <TopBar
              mode={appMode}
              onModeChange={(m) => {
                setShowSettings(false);
                setAppMode(m);
              }}
              settingsActive={showSettings}
              onToggleSettings={() => setShowSettings((v) => !v)}
              onOpenPalette={() => setPaletteOpen(true)}
              updateAvailable={Boolean(updateInfo?.update_available)}
              onOpenUpdate={() => setUpdateModalOpen(true)}
            />

            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.36, delay: 0.1, ease: [0.22, 1, 0.36, 1] }}
              className="flex-1 flex flex-col min-h-0 overflow-hidden"
            >

      <AnimatePresence mode="wait" initial={false}>
      {appMode === "ssh" && !showSettings ? (
        <motion.div
          key="workspace-ssh"
          initial={{ opacity: 0, x: 14 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: -10 }}
          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          className="flex-1 flex flex-col min-h-0 overflow-hidden"
        >
        <SshWorkspace
          profiles={savedProfiles}
          tabs={sshTabs}
          activePtyId={activeSshPtyId}
          onSelectTab={setActiveSshPtyId}
          onCloseTab={(ptyId) => {
            void invoke("ssh_close_pty", { ptyId }).catch(() => {});
            setSshTabs((prev) => {
              const next = prev.filter((x) => x.ptyId !== ptyId);
              if (activeSshPtyId === ptyId) {
                setActiveSshPtyId(next[next.length - 1]?.ptyId ?? "home");
              }
              return next;
            });
          }}
          onConnectProfile={(p) => void openSshWorkspaceForProfile(p)}
          onOpenConnectModal={() => setShowConnectModal(true)}
          onNotify={notify}
        />
        </motion.div>
      ) : (
      <motion.div
        key="workspace-files"
        initial={{ opacity: 0, x: -14 }}
        animate={{ opacity: 1, x: 0 }}
        exit={{ opacity: 0, x: 10 }}
        transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
        className="flex-1 flex flex-col min-h-0 overflow-hidden"
      >

      <div className="h-9 shrink-0 flex items-stretch gap-0 px-2 bg-[#0f0f12] overflow-x-auto no-scrollbar select-none">
        {tabs.map((tab) => {
          const active = !showSettings && tab.tabId === activeTabId;
          return (
            <div
              key={tab.tabId}
              onClick={() => {
                setShowSettings(false);
                setActiveTabId(tab.tabId);
                if (tab.kind === "session" && tab.sessionId) {
                  void loadRemoteDir(tab.sessionId, tab.path || "/");
                }
              }}
              className={`group relative flex items-center gap-2 px-3.5 text-[11.5px] font-medium transition-colors cursor-pointer shrink-0 ${
                active ? "text-white" : "text-zinc-500 hover:text-zinc-200"
              }`}
            >
              {active && (
                <>
                  <motion.span
                    layoutId="session-active-bg"
                    transition={{ type: "spring", stiffness: 500, damping: 40 }}
                    style={{ backgroundColor: "var(--pill-bg)" }}
                    className="absolute inset-x-0 top-0 bottom-1 rounded-b-lg border-x border-b border-white/[0.06]"
                  />
                  <motion.span
                    layoutId="session-active-line"
                    transition={{ type: "spring", stiffness: 520, damping: 38 }}
                    style={{ backgroundColor: "var(--accent)" }}
                    className="absolute left-3 right-3 top-0 h-[1.5px] rounded-full opacity-85"
                  />
                </>
              )}
              <span className="relative z-10 flex items-center gap-2 pb-0.5">
                <span className="truncate max-w-[180px]">
                  {tab.kind === "home" ? t("tabs.home") : tab.label}
                </span>
                {tabs.length > 1 || tab.kind === "session" ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleCloseTab(tab);
                    }}
                    className={`p-0.5 -mr-1 rounded text-zinc-500 hover:text-white hover:bg-white/[0.08] transition-all cursor-pointer ${
                      active ? "opacity-75 hover:opacity-100" : "opacity-0 group-hover:opacity-80 hover:!opacity-100"
                    }`}
                  >
                    <X className="w-3 h-3" />
                  </button>
                ) : null}
              </span>
            </div>
          );
        })}

        <div className="flex items-center pl-1.5">
          <motion.button
            whileHover={{ scale: 1.08 }}
            whileTap={{ scale: 0.92 }}
            transition={{ type: "spring", stiffness: 520, damping: 28 }}
            onClick={openNewTab}
            title={t("tabs.newTab")}
            className="w-6 h-6 flex items-center justify-center rounded-md text-zinc-500 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
          </motion.button>
        </div>
      </div>

      <AnimatePresence mode="wait">
        {showSettings ? (
          <SettingsView
            key="settings"
            onNotify={notify}
            onSettingsChanged={(s) => setShowLocalPane(Boolean(s.show_local_pane))}
            onLockNow={() => setLocked(true)}
            onProfilesImported={() => {
              void invoke<ServerProfile[]>("profile_list")
                .then(setSavedProfiles)
                .catch(() => {});
            }}
          />
        ) : (
          <motion.main
            key="main"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="flex min-h-0 flex-1 flex-col bg-[#0f0f12]"
          >
            {!activeSessionId ? (
              <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
                <motion.div
                  layoutId="workspace-empty-icon"
                  transition={{ type: "spring", stiffness: 460, damping: 34 }}
                  className="mb-3.5"
                >
                  <Server className="w-7 h-7 text-zinc-400" />
                </motion.div>
                <h1 className="text-base font-semibold text-white">
                  {t("empty.sftp.title")}
                </h1>
                <p className="text-xs text-zinc-500 mt-1 max-w-sm">
                  {t("empty.sftp.subtitle")}
                </p>
                <motion.button
                  layoutId="workspace-empty-cta"
                  whileTap={{ scale: 0.97 }}
                  transition={{ type: "spring", stiffness: 460, damping: 34 }}
                  onClick={() => setShowConnectModal(true)}
                  className="mt-5 flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-white hover:bg-zinc-200 text-[#0f0f12] transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {t("empty.sftp.cta")}
                </motion.button>

                {profilesLoading ? (
                  <div className="mt-9 w-full max-w-md space-y-1 text-left">
                    <div className="px-3 pb-1 text-[11px] font-medium text-zinc-500">
                      {t("empty.sftp.savedProfiles")}
                    </div>
                    {Array.from({ length: 2 }).map((_, i) => (
                      <div key={i} className="h-12 px-3 rounded-xl flex items-center gap-3">
                        <div className="w-4 h-4 rounded shimmer shrink-0" />
                        <div className="flex-1 space-y-1.5">
                          <div className="h-3 w-1/3 rounded shimmer" />
                          <div className="h-2.5 w-1/2 rounded shimmer opacity-60" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : savedProfiles.filter((p) => (p.protocol ?? "sftp") !== "ssh").length > 0 && (
                  <div className="mt-9 w-full max-w-md space-y-1 text-left">
                    <div className="px-3 pb-1 text-[11px] font-medium text-zinc-500">
                      {t("empty.sftp.savedProfiles")}
                    </div>
                    <div className="space-y-0.5">
                      {savedProfiles
                        .filter((p) => (p.protocol ?? "sftp") !== "ssh")
                        .map((p, idx) => (
                        <motion.button
                          key={p.id}
                          initial={{ opacity: 0, y: 4 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{
                            duration: 0.18,
                            delay: idx * 0.03,
                            ease: [0.22, 1, 0.36, 1],
                          }}
                          whileTap={{ scale: 0.99 }}
                          onClick={() => startConnect(p)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setContextMenu({
                              x: e.clientX,
                              y: e.clientY,
                              header: (
                                <div className="flex items-center gap-2.5">
                                  <Monitor className="w-4 h-4 text-zinc-300 shrink-0" />
                                  <div className="min-w-0 flex-1">
                                    <p className="text-xs font-semibold text-white truncate">
                                      {p.label || p.host}
                                    </p>
                                    <p className="text-[11px] text-zinc-500 truncate mt-0.5">
                                      {(p.protocol ?? "sftp").toUpperCase()} · {p.username}@{p.host}:{p.port}
                                    </p>
                                  </div>
                                </div>
                              ),
                              items: [
                                {
                                  id: "connect",
                                  label: t("common.connect"),
                                  variant: "primary",
                                  icon: <LogIn className="w-3.5 h-3.5" />,
                                  onSelect: () => startConnect(p),
                                },
                                {
                                  id: "edit-profile",
                                  label: t("menu.editProfile"),
                                  icon: <Pencil className="w-3.5 h-3.5 text-zinc-400" />,
                                  onSelect: () => {
                                    setEditProfileId(p.id);
                                    setShowConnectModal(true);
                                  },
                                },
                                { type: "separator" },
                                {
                                  id: "delete-profile",
                                  label: t("menu.deleteProfile"),
                                  variant: "danger",
                                  icon: <Trash2 className="w-3.5 h-3.5" />,
                                  onSelect: () => void handleDeleteProfile(p.id),
                                },
                              ],
                            });
                          }}
                          className="group w-full h-12 px-3 rounded-xl flex items-center gap-3 hover:bg-white/[0.06] transition-colors text-left cursor-pointer"
                        >
                          <Monitor className="w-4 h-4 text-zinc-500 group-hover:text-white shrink-0 transition-colors" />
                          <div className="min-w-0 flex-1">
                            <div className="text-[13px] font-medium text-zinc-200 group-hover:text-white truncate transition-colors">
                              {p.label || p.host}
                            </div>
                            <div className="text-[11px] text-zinc-500 truncate">
                              {p.username}@{p.host}:{p.port}
                            </div>
                          </div>
                          <span className="text-[10.5px] font-medium text-zinc-600 group-hover:text-zinc-300 uppercase tracking-wide shrink-0 transition-colors">
                            {(p.protocol ?? "sftp").toUpperCase()}
                          </span>
                          <ArrowRight className="w-3.5 h-3.5 text-zinc-500 opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 group-hover:text-white shrink-0 transition-all duration-150" />
                        </motion.button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <>

                <div className="flex items-center gap-0.5 px-3 pt-2 pb-1 bg-[#0f0f12]">
                  <motion.button
                    whileHover={canGoBack ? { x: -1.5 } : undefined}
                    whileTap={canGoBack ? { scale: 0.9 } : undefined}
                    transition={{ type: "spring", stiffness: 560, damping: 28 }}
                    onClick={handleGoBack}
                    disabled={!canGoBack}
                    title={t("files.tooltip.back")}
                    className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06] disabled:opacity-25 disabled:hover:bg-transparent disabled:hover:text-zinc-400 transition-colors cursor-pointer disabled:cursor-default"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                  </motion.button>
                  <motion.button
                    whileHover={canGoForward ? { x: 1.5 } : undefined}
                    whileTap={canGoForward ? { scale: 0.9 } : undefined}
                    transition={{ type: "spring", stiffness: 560, damping: 28 }}
                    onClick={handleGoForward}
                    disabled={!canGoForward}
                    title={t("files.tooltip.forward")}
                    className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06] disabled:opacity-25 disabled:hover:bg-transparent disabled:hover:text-zinc-400 transition-colors cursor-pointer disabled:cursor-default"
                  >
                    <ArrowRight className="w-3.5 h-3.5" />
                  </motion.button>
                  <motion.button
                    whileHover={{ y: -1.5 }}
                    whileTap={{ scale: 0.9, y: 0.5 }}
                    transition={{ type: "spring", stiffness: 560, damping: 28 }}
                    onClick={handleUp}
                    title={t("files.tooltip.parent")}
                    className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </motion.button>
                  <motion.button
                    whileTap={{ scale: 0.9 }}
                    onClick={() => {
                      setRefreshSpin((n) => n + 1);
                      void loadRemoteDir(activeSessionId, remotePath, true);
                    }}
                    title={t("files.tooltip.refresh")}
                    className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                  >
                    <motion.span
                      className="block"
                      animate={{ rotate: refreshSpin * 360 }}
                      transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${remoteLoading ? "animate-spin" : ""}`} />
                    </motion.span>
                  </motion.button>

                  <form
                    className="flex-1 min-w-0"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void loadRemoteDir(activeSessionId, remotePath);
                    }}
                  >
                    <input
                      value={remotePath}
                      onChange={(e) => setRemotePath(e.target.value)}
                      className="w-full bg-transparent hover:bg-white/[0.035] focus:bg-white/[0.055] rounded-md px-2.5 py-1 text-xs text-zinc-200 outline-none transition-colors"
                    />
                  </form>

                  <div className="relative flex items-center gap-1">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-zinc-500" />
                      <input
                        value={filter}
                        onChange={(e) => setFilter(e.target.value)}
                        placeholder={t("common.filter")}
                        className="w-36 bg-transparent hover:bg-white/[0.035] focus:bg-white/[0.055] rounded-md pl-7 pr-2.5 py-1 text-xs text-zinc-100 outline-none placeholder:text-zinc-600 transition-colors"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (!activeSessionId) return;
                        const label =
                          remotePath === "/"
                            ? "/"
                            : remotePath.replace(/\/+$/, "").split("/").pop() || remotePath;
                        void invoke<
                          { id: string; session_id: string; path: string; label: string }[]
                        >("bookmark_toggle", {
                          sessionId: activeSessionId,
                          path: remotePath,
                          label,
                        })
                          .then(setBookmarks)
                          .catch(() => {});
                      }}
                      title={
                        bookmarks.some((b) => b.path === remotePath)
                          ? t("files.tooltip.unpin")
                          : t("files.tooltip.pin")
                      }
                      className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                        bookmarks.some((b) => b.path === remotePath)
                          ? "text-amber-400 hover:bg-amber-500/10"
                          : "text-zinc-400 hover:text-white hover:bg-white/[0.06]"
                      }`}
                    >
                      <Star className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSyncOpen(true)}
                      title={t("files.tooltip.sync")}
                      className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setRemoteSearchOpen(true)}
                      title={t("files.tooltip.recursiveSearch")}
                      className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={toggleDrawer}
                      title={t("files.tooltip.sshDrawer")}
                      className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                        drawerOpen
                          ? "bg-white/[0.1] text-white"
                          : "text-zinc-400 hover:text-white hover:bg-white/[0.06]"
                      }`}
                    >
                      <Terminal className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {bookmarks.length > 0 && (
                  <div className="flex items-center gap-1.5 px-3 pb-1.5 overflow-x-auto no-scrollbar bg-[#0f0f12]">
                    {bookmarks.map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => void loadRemoteDir(activeSessionId, b.path)}
                        className={`flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] transition-colors cursor-pointer shrink-0 ${
                          remotePath === b.path
                            ? "bg-white/[0.1] text-white"
                            : "bg-white/[0.04] text-zinc-400 hover:text-white hover:bg-white/[0.08]"
                        }`}
                      >
                        <Star className="w-2.5 h-2.5 text-amber-400/90" />
                        <span>{b.label}</span>
                      </button>
                    ))}
                  </div>
                )}

                <div className={drawerOpen && drawerMaximized ? "hidden" : "flex min-h-0 flex-1 relative"}>
                  {showLocalPane && (
                    <div className="flex-1 min-w-0 flex flex-col border-r border-white/[0.06] bg-[#0f0f12]">
                      <div className="flex items-center gap-1 px-3 pt-1.5 pb-1 text-[11px] text-zinc-400">
                        {localRoots.length > 0 && (
                          <select
                            value={
                              localRoots.find((r) =>
                                localPath.toUpperCase().startsWith(r.toUpperCase())
                              ) ?? localRoots[0]
                            }
                            onChange={(e) => void loadLocalDir(e.target.value)}
                            className="bg-transparent hover:bg-white/[0.05] rounded px-1.5 py-0.5 text-zinc-300 outline-none cursor-pointer"
                          >
                            {localRoots.map((r) => (
                              <option key={r} value={r} className="bg-[#141418]">
                                {r}
                              </option>
                            ))}
                          </select>
                        )}
                        <input
                          value={localPath}
                          onChange={(e) => setLocalPath(e.target.value)}
                          onKeyDown={(e) => e.key === "Enter" && void loadLocalDir(localPath)}
                          className="flex-1 min-w-0 bg-transparent hover:bg-white/[0.035] focus:bg-white/[0.055] rounded px-2 py-0.5 text-xs text-zinc-300 outline-none"
                        />
                        <button
                          onClick={() => void loadLocalDir(localPath)}
                          title={t("files.tooltip.refreshLocal")}
                          className="p-1 rounded hover:bg-white/[0.06] text-zinc-400 hover:text-white cursor-pointer"
                        >
                          <RefreshCw className={`w-3 h-3 ${localLoading ? "animate-spin" : ""}`} />
                        </button>
                      </div>
                      <FileList
                        entries={localEntries}
                        filter=""
                        loading={localLoading}
                        error={localError}
                        selected={localSelected}
                        shellIcons={shellIcons}
                        dropPaneId="local"
                        onCrossPaneDrop={(source, targetPane) => {
                          if (targetPane !== "remote" || !activeSessionId) return;
                          const base = remotePath.replace(/\/+$/, "");
                          const target = base ? `${base}/${source.name}` : `/${source.name}`;
                          if (source.kind === "directory") {
                            setQueueOpen(true);
                            void invoke("enqueue_folder_transfer", {
                              direction: "upload",
                              sessionId: activeSessionId,
                              localDir: source.path,
                              remoteDir: target,
                              folderName: source.name,
                            }).catch((err) => notify(`Erreur envoi dossier : ${String(err)}`));
                          } else if (source.kind === "file") {
                            void enqueueFileWithConflictCheck({
                              direction: "upload",
                              sessionId: activeSessionId,
                              localPath: source.path,
                              remotePath: target,
                              fileName: source.name,
                              sourceSize: source.size,
                            }).catch((err) => notify(`Erreur envoi : ${String(err)}`));
                          }
                        }}
                        onSelectMany={(paths) => setLocalSelected(new Set(paths))}
                        onSelect={(p, m) =>
                          setLocalSelected((prev) => {
                            const next = m ? new Set(prev) : new Set<string>();
                            if (next.has(p)) next.delete(p);
                            else next.add(p);
                            return next;
                          })
                        }
                        onClearSelection={() => setLocalSelected(new Set())}
                        onOpenDir={(p) => void loadLocalDir(p)}
                        onDragOutside={(entry) => {
                          void invoke("start_os_drag", { paths: [entry.path] }).catch((err) =>
                            notify(`Erreur drag Windows : ${String(err)}`)
                          );
                        }}
                        onDropIntoFolder={(source, targetFolder) => {
                          const sep = "\\";
                          const trimmed = localPath.replace(/[\\/]+$/, "");
                          const parentIdx = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
                          const parentDir =
                            parentIdx === 2 && trimmed[1] === ":"
                              ? trimmed.slice(0, 3)
                              : parentIdx > 0
                                ? trimmed.slice(0, parentIdx)
                                : trimmed;
                          const resolved = targetFolder === "__parent__" ? parentDir : targetFolder;
                          const dst = `${resolved.replace(/[\\/]+$/, "")}${sep}${source.name}`;
                          if (dst === source.path) return;
                          void (async () => {
                            try {
                              await invoke("fs_rename", {
                                side: "local",
                                sessionId: null,
                                from: source.path,
                                to: dst,
                              });
                              notify(`Déplacé en local : ${source.name}`);
                              await loadLocalDir(localPath);
                            } catch (err) {
                              notify(`Erreur déplacement : ${String(err)}`);
                            }
                          })();
                        }}
                        onUp={() => {
                          const trimmed = localPath.replace(/[\\/]+$/, "");
                          const idx = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
                          if (idx === 2 && trimmed[1] === ":") {
                            void loadLocalDir(trimmed.slice(0, 3));
                          } else if (idx > 0) {
                            void loadLocalDir(trimmed.slice(0, idx));
                          }
                        }}
                        onContextMenu={(entry, e) => {
                          if (entry.kind !== "file") return;
                          e.preventDefault();
                          setContextMenu({
                            x: e.clientX,
                            y: e.clientY,
                            header: (
                              <div className="flex items-center gap-2">
                                <FileIcon name={entry.name} kind="file" icons={shellIcons} className="w-4 h-4" />
                                <span className="text-xs font-semibold text-white truncate">{entry.name}</span>
                              </div>
                            ),
                            items: [
                              {
                                id: "upload-to-remote",
                                label: t("menu.uploadToRemote"),
                                variant: "primary",
                                icon: <Upload className="w-3.5 h-3.5" />,
                                onSelect: () => {
                                  if (!activeSessionId) return;
                                  const base = remotePath.replace(/\/+$/, "");
                                  const target = base ? `${base}/${entry.name}` : `/${entry.name}`;
                                  setQueueOpen(true);
                                  void invoke("enqueue_transfer", {
                                    direction: "upload",
                                    sessionId: activeSessionId,
                                    localPath: entry.path,
                                    remotePath: target,
                                    fileName: entry.name,
                                    totalBytes: entry.size,
                                  }).catch((err) => notify(`Erreur envoi : ${String(err)}`));
                                },
                              },
                            ],
                          });
                        }}
                      />
                    </div>
                  )}

                  <div className="flex-1 min-w-0 flex flex-col relative">
                    <FileList
                      entries={remoteEntries}
                      filter={deferredFilter}
                      loading={remoteLoading}
                      error={remoteError}
                      selected={remoteSelected}
                      shellIcons={shellIcons}
                      dropPaneId="remote"
                      onCrossPaneDrop={(source, targetPane) => {
                        if (targetPane !== "local" || !activeSessionId || !localPath) return;
                        const dst = `${localPath.replace(/[\\/]+$/, "")}\\${source.name}`;
                        if (source.kind === "directory") {
                          setQueueOpen(true);
                          void invoke("enqueue_folder_transfer", {
                            direction: "download",
                            sessionId: activeSessionId,
                            localDir: dst,
                            remoteDir: source.path,
                            folderName: source.name,
                          }).catch((err) => notify(`Erreur téléchargement dossier : ${String(err)}`));
                        } else if (source.kind === "file") {
                          void enqueueFileWithConflictCheck({
                            direction: "download",
                            sessionId: activeSessionId,
                            localPath: dst,
                            remotePath: source.path,
                            fileName: source.name,
                            sourceSize: source.size,
                          }).catch((err) => notify(`Erreur téléchargement : ${String(err)}`));
                        }
                      }}
                      onSelectMany={(paths) => setRemoteSelected(new Set(paths))}
                      onSelect={handleSelectRow}
                      onClearSelection={() => setRemoteSelected(new Set())}
                      onOpenDir={handleOpenDir}
                      onOpenFile={(entry) => {
                        if (!activeSessionId) return;
                        void invoke("open_editor_window", {
                          sessionId: activeSessionId,
                          remotePath: entry.path,
                          fileName: entry.name,
                        }).catch((err) => notify(`Erreur ouverture éditeur : ${String(err)}`));
                      }}
                      onDropIntoFolder={(source, targetFolder) => {
                        if (!activeSessionId) return;
                        const resolvedFolder =
                          targetFolder === "__parent__" ? parentPath(remotePath) : targetFolder;
                        const target = resolvedFolder.replace(/\/+$/, "");
                        const dst = target ? `${target}/${source.name}` : `/${source.name}`;
                        if (dst === source.path) return;
                        void (async () => {
                          try {
                            await invoke("fs_rename", {
                              side: "remote",
                              sessionId: activeSessionId,
                              from: source.path,
                              to: dst,
                            });
                            invalidateSessionCache(activeSessionId);
                            notify(`Déplacé : ${source.name}`);
                            await loadRemoteDir(activeSessionId, remotePath, true, false, true);
                          } catch (err) {
                            notify(`Erreur déplacement : ${String(err)}`);
                          }
                        })();
                      }}
                      onDragOutside={(entry) => {
                        if (!activeSessionId) return;
                        void (async () => {
                          let showedToast = false;
                          const toastTimer = window.setTimeout(() => {
                            showedToast = true;
                            notify(`Préparation de ${entry.name}…`);
                          }, 250);
                          try {
                            const localPath = await invoke<string>("prepare_remote_drag", {
                              sessionId: activeSessionId,
                              remotePath: entry.path,
                              fileName: entry.name,
                              isDir: entry.kind === "directory",
                            });
                            window.clearTimeout(toastTimer);
                            if (showedToast) setToast(null);
                            await invoke("start_os_drag", { paths: [localPath] });
                          } catch (err) {
                            window.clearTimeout(toastTimer);
                            notify(`Erreur drag Windows : ${String(err)}`);
                          }
                        })();
                      }}
                      onUp={handleUp}
                      onContextMenu={handleEntryContextMenu}
                      onEmptyContextMenu={handleEmptyContextMenu}
                    />

                    <AnimatePresence>
                      {dragOver && (
                        <motion.div
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.12 }}
                          className="absolute inset-2 z-30 rounded-xl bg-[#0f0f12]/80 backdrop-blur-xs border border-dashed border-white/30 flex flex-col items-center justify-center gap-2 pointer-events-none"
                        >
                          <Upload className="w-6 h-6 text-white" />
                          <span className="text-sm font-medium text-white">
                            {t("files.dropUpload", { path: remotePath })}
                          </span>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </div>

                <AnimatePresence>
                  {drawerOpen && activeSessionId && drawerPtys.some((p) => p.sessionId === activeSessionId) && (
                    <SshDrawer
                      sessionId={activeSessionId}
                      sessionLabel={activeTab?.label || "SSH"}
                      remotePath={remotePath}
                      tabs={drawerPtys.filter((p) => p.sessionId === activeSessionId)}
                      activePtyId={activeDrawerPtyId}
                      maximized={drawerMaximized}
                      onSelectTab={setActiveDrawerPtyId}
                      onNewTab={() =>
                        void openDrawerPtyForSession(
                          activeSessionId,
                          `${activeTab?.label || "SSH"} (${drawerPtys.filter((p) => p.sessionId === activeSessionId).length + 1})`,
                          remotePath
                        )
                      }
                      onCloseTab={(ptyId) => {
                        void invoke("ssh_close_pty", { ptyId }).catch(() => {});
                        setDrawerPtys((prev) => {
                          const next = prev.filter((x) => x.ptyId !== ptyId);
                          const remaining = next.filter((x) => x.sessionId === activeSessionId);
                          if (remaining.length === 0) {
                            setDrawerOpen(false);
                            setDrawerMaximized(false);
                            setActiveDrawerPtyId(null);
                          } else if (activeDrawerPtyId === ptyId) {
                            setActiveDrawerPtyId(remaining[remaining.length - 1].ptyId);
                          }
                          return next;
                        });
                      }}
                      onDetachTab={(tab) => {
                        setDrawerPtys((prev) => prev.filter((x) => x.ptyId !== tab.ptyId));
                        setDrawerOpen(false);
                        setDrawerMaximized(false);
                        setSshTabs((prev) => [...prev, tab]);
                        setActiveSshPtyId(tab.ptyId);
                        setAppMode("ssh");
                      }}
                      onToggleMaximize={() => setDrawerMaximized((v) => !v)}
                      onCloseDrawer={() => {
                        setDrawerOpen(false);
                        setDrawerMaximized(false);
                      }}
                    />
                  )}
                </AnimatePresence>

                <TransferQueue
                  items={transfers}
                  open={queueOpen}
                  onToggle={() => setQueueOpen((v) => !v)}
                  onCancel={(id) => {
                    void invoke("cancel_transfer", { transferId: id }).catch(() => {});
                  }}
                  onClearFinished={() =>
                    setTransfers((prev) => prev.filter((t) => t.status === "running"))
                  }
                />

                <footer className="h-7 shrink-0 flex items-center justify-between px-4 border-t border-white/[0.06] bg-[#111115] text-[11px] text-zinc-500">
                  <span>
                    {t("files.footer.counts", {
                      dirs: dirCount.toLocaleString("fr-FR"),
                      files: fileCount.toLocaleString("fr-FR"),
                      total: remoteTotal.toLocaleString("fr-FR"),
                    })}
                  </span>
                  <span className="text-zinc-300">
                    {remoteSelected.size > 0
                      ? t("files.footer.selected", { count: remoteSelected.size })
                      : remoteLoading
                        ? t("common.loading")
                        : t("common.ready")}
                  </span>
                </footer>
              </>
            )}
          </motion.main>
        )}
      </AnimatePresence>
      </motion.div>
      )}
      </AnimatePresence>

            </motion.div>
          </motion.div>
        )}

      <CommandPalette
        open={paletteOpen}
        actions={paletteActions}
        onClose={() => setPaletteOpen(false)}
      />

      <LoginModal
        open={showConnectModal}
        mode={appMode}
        profiles={savedProfiles}
        initialProfileId={editProfileId}
        onClose={() => {
          setShowConnectModal(false);
          setEditProfileId(null);
        }}
        onConnect={(p) => startConnect(p)}
        onSaveProfile={handleSaveProfile}
        onDeleteProfile={handleDeleteProfile}
        onOpenLocalShell={(shell) => {
          void invoke<string>("ssh_open_local_pty", { shell })
            .then((ptyId) => {
              setSshTabs((prev) => [
                ...prev,
                {
                  ptyId,
                  sessionId: "local",
                  label: shell === "wsl" ? "WSL" : "PowerShell",
                  host: "localhost",
                  username: "local",
                },
              ]);
              setActiveSshPtyId(ptyId);
              setAppMode("ssh");
              setShowSettings(false);
            })
            .catch((err) => notify(`Erreur terminal local : ${String(err)}`));
        }}
        onImportSshConfig={() => {
          void invoke<ServerProfile[]>("ssh_import_config")
            .then((profiles) => {
              setSavedProfiles(profiles);
              notify(t("toast.sshImported"));
            })
            .catch((err) => notify(`${t("common.error")}: ${String(err)}`));
        }}
        onImportFileZilla={() => {
          void invoke<ServerProfile[]>("import_filezilla_sites")
            .then((profiles) => {
              setSavedProfiles(profiles);
              notify("FileZilla sites imported");
            })
            .catch((err) => notify(`${t("common.error")}: ${String(err)}`));
        }}
        onImportWinScp={() => {
          void invoke<ServerProfile[]>("import_winscp_sessions")
            .then((profiles) => {
              setSavedProfiles(profiles);
              notify("WinSCP sessions imported");
            })
            .catch((err) => notify(`${t("common.error")}: ${String(err)}`));
        }}
        onImportPutty={() => {
          void invoke<ServerProfile[]>("import_putty_sessions")
            .then((profiles) => {
              setSavedProfiles(profiles);
              notify("PuTTY sessions imported");
            })
            .catch((err) => notify(`${t("common.error")}: ${String(err)}`));
        }}
      />

      <ConnectOverlay
        open={connectPhase !== "idle" && connectTarget !== null}
        phase={connectPhase}
        host={connectTarget?.host ?? ""}
        port={connectTarget?.port ?? 22}
        username={connectTarget?.username ?? ""}
        errorMessage={connectError}
        onRetry={(nextUser, nextPassword) => {
          if (!connectTarget) return;
          void runConnect({
            ...connectTarget,
            username: nextUser,
            auth: { type: "password", secret: nextPassword },
          });
        }}
        onClose={() => {
          setConnectPhase("idle");
          setConnectTarget(null);
          setConnectError(null);
        }}
      />

      <AnimatePresence>
        {hostKeyAlert && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={() => setHostKeyAlert(null)}
          >
            <motion.div
              initial={{ opacity: 0, y: 10, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, scale: 0.98 }}
              transition={{ duration: 0.16, ease: "easeOut" }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg rounded-2xl bg-[#141418] border border-white/[0.09] shadow-2xl overflow-hidden flex flex-col"
            >
              <div className="h-11 px-4 flex items-center justify-between bg-[#111115]">
                <span className="text-[13px] font-semibold text-white">
                  {hostKeyAlert.type === "mismatch"
                    ? t("hostKey.mismatchTitle")
                    : t("hostKey.unknownTitle")}
                </span>
                <button
                  type="button"
                  onClick={() => setHostKeyAlert(null)}
                  className="p-1.5 rounded-full hover:bg-white/10 text-zinc-400 hover:text-white transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                <div className="flex items-start gap-3">
                  {hostKeyAlert.type === "mismatch" ? (
                    <ShieldAlert className="h-5 w-5 text-rose-500 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
                  )}
                  <p className="text-xs text-zinc-300 leading-relaxed">
                    {hostKeyAlert.type === "mismatch"
                      ? t("hostKey.mismatchDesc")
                      : t("hostKey.unknownDesc")}
                  </p>
                </div>

                <div className="rounded-xl bg-white/[0.03] px-4 py-3 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-zinc-500 shrink-0">{t("hostKey.host")}</span>
                    <span className="text-zinc-100 font-medium truncate">
                      {hostKeyAlert.hostKeyId}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-zinc-500 shrink-0">{t("hostKey.algorithm")}</span>
                    <span className="text-zinc-300 truncate">{hostKeyAlert.algorithm}</span>
                  </div>
                  <div className="space-y-1">
                    <span className="text-zinc-500 block">{t("hostKey.presented")}</span>
                    <span className="text-white text-[11.5px] break-all block select-text">
                      {hostKeyAlert.fingerprint}
                    </span>
                  </div>
                  {hostKeyAlert.expected && (
                    <div className="space-y-1">
                      <span className="text-rose-400 block">{t("hostKey.expected")}</span>
                      <span className="text-rose-300 text-[11.5px] break-all block select-text">
                        {hostKeyAlert.expected}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <div className="px-4 py-3 bg-[#111115] flex items-center justify-end gap-2">
                <button
                  onClick={() => setHostKeyAlert(null)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-zinc-300 hover:bg-white/[0.06] transition-colors cursor-pointer"
                >
                  {hostKeyAlert.type === "mismatch"
                    ? t("hostKey.closeReject")
                    : t("hostKey.reject")}
                </button>
                {hostKeyAlert.type === "unknown" &&
                  hostKeyAlert.rawKeyB64 &&
                  hostKeyAlert.profile && (
                    <button
                      onClick={() => {
                        const alert = hostKeyAlert;
                        const prof = alert.profile!;
                        setHostKeyAlert(null);
                        void (async () => {
                          try {
                            await invoke("trust_host_key", {
                              host: prof.host,
                              port: prof.port,
                              algorithm: alert.algorithm,
                              rawKeyB64: alert.rawKeyB64,
                            });
                            await runConnect(prof);
                          } catch (err) {
                            notify(`Erreur known_hosts : ${String(err)}`);
                          }
                        })();
                      }}
                      className="px-4 py-2 rounded-lg text-xs font-semibold bg-white hover:bg-zinc-200 text-[#0f0f12] transition-colors cursor-pointer"
                    >
                      {t("hostKey.trustConnect")}
                    </button>
                  )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />

      <PromptModal
        open={renameTarget !== null}
        title={t("modal.rename.title")}
        label={t("modal.rename.label")}
        initialValue={renameTarget?.name ?? ""}
        confirmLabel={t("common.rename")}
        onClose={() => setRenameTarget(null)}
        onConfirm={handleRenameConfirm}
      />

      <PromptModal
        open={moveTarget !== null}
        title={t("modal.move.title")}
        label={t("modal.move.label")}
        initialValue={moveTarget?.path ?? ""}
        confirmLabel={t("common.move")}
        onClose={() => setMoveTarget(null)}
        onConfirm={handleMoveConfirm}
      />

      <PropertiesModal
        entry={propertiesTarget}
        sessionId={activeSessionId}
        shellIcons={shellIcons}
        onFolderSizeCalculated={(targetPath, bytes) => {
          if (!activeSessionId) return;
          const label = formatBytes(bytes);
          const cacheKey = `${activeSessionId}::${remotePath}`;
          setRemoteEntries((prev) =>
            prev.map((x) =>
              x.path === targetPath ? { ...x, size: bytes, sizeLabel: label } : x
            )
          );
          const cached = dirCacheRef.current.get(cacheKey);
          if (cached) {
            dirCacheRef.current.set(cacheKey, {
              ...cached,
              entries: cached.entries.map((x) =>
                x.path === targetPath ? { ...x, size: bytes, sizeLabel: label } : x
              ),
            });
          }
        }}
        onClose={() => setPropertiesTarget(null)}
        onApply={handlePropertiesApply}
      />

      <PromptModal
        open={createKind !== null}
        title={
          createKind === "dir"
            ? t("modal.create.dirTitle")
            : createKind === "file"
              ? t("modal.create.fileTitle")
              : t("modal.create.linkTitle")
        }
        label={
          createKind === "dir"
            ? t("modal.create.dirLabel")
            : createKind === "file"
              ? t("modal.create.fileLabel")
              : t("modal.create.linkLabel")
        }
        initialValue=""
        placeholder={
          createKind === "link" ? t("modal.create.linkPlaceholder") : undefined
        }
        confirmLabel={t("common.create")}
        onClose={() => setCreateKind(null)}
        onConfirm={handleCreateConfirm}
      />

      <ConflictModal
        conflict={conflictInfo}
        onResolve={(action, applyAll) => {
          const resolve = conflictResolverRef.current;
          conflictResolverRef.current = null;
          setConflictInfo(null);
          resolve?.({ action, applyAll });
        }}
        onCancel={() => {
          const resolve = conflictResolverRef.current;
          conflictResolverRef.current = null;
          conflictAllRef.current = null;
          setConflictInfo(null);
          resolve?.(null);
        }}
      />

      <RemoteSearchModal
        open={remoteSearchOpen}
        sessionId={activeSessionId}
        rootPath={remotePath}
        shellIcons={shellIcons}
        onClose={() => setRemoteSearchOpen(false)}
        onNavigateTo={(entry) => {
          if (!activeSessionId) return;
          if (entry.kind === "directory") {
            void loadRemoteDir(activeSessionId, entry.path);
          } else {
            const idx = entry.path.lastIndexOf("/");
            const dir = idx > 0 ? entry.path.slice(0, idx) : "/";
            void loadRemoteDir(activeSessionId, dir).then(() => {
              setRemoteSelected(new Set([entry.path]));
            });
          }
        }}
      />

      <SyncModal
        open={syncOpen}
        sessionId={activeSessionId}
        defaultLocalDir={localPath}
        defaultRemoteDir={remotePath}
        onClose={() => setSyncOpen(false)}
        onNotify={notify}
      />

      <QuickLookModal
        entry={quickLookTarget}
        sessionId={activeSessionId}
        shellIcons={shellIcons}
        onClose={() => setQuickLookTarget(null)}
        onOpenEditor={(entry) => {
          if (!activeSessionId) return;
          void invoke("open_editor_window", {
            sessionId: activeSessionId,
            remotePath: entry.path,
            fileName: entry.name,
          }).catch((err) => notify(`Erreur ouverture éditeur : ${String(err)}`));
        }}
      />

      <UpdateModal
        open={updateModalOpen}
        info={updateInfo}
        onClose={() => setUpdateModalOpen(false)}
        onNotify={notify}
      />

      <AnimatePresence>
        {locked && (
          <LockScreen
            onUnlocked={() => {
              setLocked(false);
              void invoke<ServerProfile[]>("profile_list")
                .then(setSavedProfiles)
                .catch(() => {});
            }}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {toast && (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: 0.16 }}
            className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 px-3.5 py-2 rounded-lg text-xs font-medium border bg-[#18181d] border-white/10 text-zinc-200 shadow-2xl"
          >
            {toast}
          </motion.div>
        )}
      </AnimatePresence>
      </div>
    </LayoutGroup>
  );
}
