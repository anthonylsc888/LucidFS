import { invoke } from "@tauri-apps/api/core";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { AnimatePresence, motion } from "framer-motion";
import {
  Check,
  Download,
  Lock,
  Palette,
  RefreshCw,
  Settings2,
  SlidersHorizontal,
  Terminal,
  Upload,
  Zap,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { LOCALES, useI18n, type LocaleId } from "../lib/i18n";
import { applyTheme, getStoredThemeId, THEMES, type ThemeId } from "../lib/themes";
import { Select } from "./Select";

export interface AppSettings {
  pool_size: number;
  chunk_size_kib: number;
  max_retries: number;
  use_master_password: boolean;
  strict_known_hosts: boolean;
  auto_zstd: boolean;
  wipe_temp: boolean;
  show_local_pane: boolean;
  bandwidth_limit_kbps: number;
  persist_transfer_queue: boolean;
  notify_on_transfer_done: boolean;
  minimize_to_tray: boolean;
  auto_upload_external_edit: boolean;
  restore_tabs_on_start: boolean;
  lock_timeout_minutes: number;
  terminal_font_size: number;
  terminal_cursor_style: string;
  terminal_scrollback: number;
  auto_check_updates: boolean;
  update_feed_url: string;
}

interface UpdateCheckResult {
  current_version: string;
  latest_version: string | null;
  update_available: boolean;
  release_url: string | null;
  notes: string | null;
}

interface SettingsViewProps {
  onNotify: (msg: string) => void;
  onSettingsChanged?: (settings: AppSettings) => void;
  onLockNow?: () => void;
  onProfilesImported?: () => void;
}

type Category =
  | "general"
  | "appearance"
  | "transfers"
  | "terminal"
  | "security"
  | "advanced";

export const DEFAULT_SETTINGS: AppSettings = {
  pool_size: 2,
  chunk_size_kib: 256,
  max_retries: 5,
  use_master_password: false,
  strict_known_hosts: true,
  auto_zstd: true,
  wipe_temp: true,
  show_local_pane: false,
  bandwidth_limit_kbps: 0,
  persist_transfer_queue: true,
  notify_on_transfer_done: true,
  minimize_to_tray: false,
  auto_upload_external_edit: true,
  restore_tabs_on_start: true,
  lock_timeout_minutes: 0,
  terminal_font_size: 13,
  terminal_cursor_style: "bar",
  terminal_scrollback: 5000,
  auto_check_updates: true,
  update_feed_url: "https://api.github.com/repos/anthonylsc888/LucidFS/releases/latest",
};

function Toggle({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`relative w-9 h-5 rounded-full transition-colors cursor-pointer shrink-0 ${
        checked ? "bg-white" : "bg-white/[0.12] hover:bg-white/[0.18]"
      }`}
    >
      <motion.span
        animate={{ x: checked ? 18 : 2 }}
        transition={{ type: "spring", stiffness: 580, damping: 36 }}
        className={`block w-4 h-4 rounded-full shadow-xs ${
          checked ? "bg-[#0f0f12]" : "bg-zinc-300"
        }`}
      />
    </button>
  );
}

function SettingRow({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <div className="py-4 flex items-center justify-between gap-6">
      <div className="min-w-0">
        <div className="text-[13px] font-medium text-white">{title}</div>
        <div className="text-xs text-zinc-500 mt-0.5 leading-relaxed">{description}</div>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

const numberInputClass =
  "w-24 px-2.5 py-1.5 rounded-lg bg-white/[0.05] border border-white/[0.09] text-xs text-white text-right outline-none focus:border-white/25 tabular-nums transition-colors";

const actionBtnClass =
  "flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.11] border border-white/[0.08] text-xs font-medium text-zinc-200 hover:text-white transition-colors cursor-pointer";

export function SettingsView({
  onNotify,
  onSettingsChanged,
  onLockNow,
  onProfilesImported,
}: SettingsViewProps) {
  const { locale, setLocale, t } = useI18n();
  const [category, setCategory] = useState<Category>("general");
  const [form, setForm] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [activeTheme, setActiveTheme] = useState<ThemeId>(() => getStoredThemeId());
  const [savedFlash, setSavedFlash] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  const CATEGORIES: { id: Category; label: string; icon: typeof SlidersHorizontal }[] = [
    { id: "general", label: t("settings.cat.general"), icon: SlidersHorizontal },
    { id: "appearance", label: t("settings.cat.appearance"), icon: Palette },
    { id: "transfers", label: t("settings.cat.transfers"), icon: Zap },
    { id: "terminal", label: t("settings.cat.terminal"), icon: Terminal },
    { id: "security", label: t("settings.cat.security"), icon: Lock },
    { id: "advanced", label: t("settings.cat.advanced"), icon: Settings2 },
  ];

  useEffect(() => {
    void invoke<AppSettings>("get_app_settings")
      .then((s) => setForm({ ...DEFAULT_SETTINGS, ...s }))
      .catch((err) => onNotify(`${t("common.error")}: ${String(err)}`));
  }, []);

  const persist = (next: AppSettings) => {
    setForm(next);
    onSettingsChanged?.(next);
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void invoke<AppSettings>("save_app_settings", { settings: next })
        .then(() => {
          setSavedFlash(true);
          window.setTimeout(() => setSavedFlash(false), 1200);
        })
        .catch((err) => onNotify(`${t("common.error")}: ${String(err)}`));
    }, 150);
  };

  const handleExportVault = async () => {
    const dest = await saveDialog({
      defaultPath: "profiles.vault",
      filters: [{ name: "LucidFS Vault", extensions: ["vault"] }],
    });
    if (!dest) return;
    try {
      await invoke("vault_export", { destPath: dest });
      onNotify(t("settings.security.vaultExported"));
    } catch (err) {
      onNotify(`${t("common.error")}: ${String(err)}`);
    }
  };

  const handleImportVault = async () => {
    const src = await openDialog({
      multiple: false,
      filters: [{ name: "LucidFS Vault", extensions: ["vault"] }],
    });
    if (!src || Array.isArray(src)) return;
    try {
      await invoke("vault_import", { srcPath: src });
      onProfilesImported?.();
      onNotify(t("settings.security.vaultImported"));
    } catch (err) {
      onNotify(`${t("common.error")}: ${String(err)}`);
    }
  };

  const handleCheckUpdates = async () => {
    setCheckingUpdate(true);
    try {
      const res = await invoke<UpdateCheckResult>("check_for_updates", {
        feedUrl: form.update_feed_url?.trim() || DEFAULT_SETTINGS.update_feed_url,
      });
      setUpdateInfo(res);
      if (res.update_available && res.latest_version) {
        onNotify(
          t("settings.advanced.updateFound", {
            latest: res.latest_version,
            current: res.current_version,
          })
        );
      } else if (res.latest_version) {
        onNotify(t("settings.advanced.upToDate", { version: res.current_version }));
      } else if (res.notes) {
        onNotify(res.notes);
      }
    } catch (err) {
      onNotify(`${t("common.error")}: ${String(err)}`);
    } finally {
      setCheckingUpdate(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16 }}
      className="flex-1 min-h-0 flex bg-[#0f0f12] overflow-hidden"
    >
      <aside className="w-52 shrink-0 bg-[#111115] border-r border-white/[0.06] p-3 flex flex-col gap-1 select-none">
        <div className="px-2.5 pt-1 pb-2 text-[11px] font-medium text-zinc-500">
          {t("settings.title")}
        </div>
        {CATEGORIES.map(({ id, label, icon: Icon }) => {
          const active = category === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setCategory(id)}
              className={`relative flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                active ? "text-white" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {active && (
                <motion.span
                  layoutId="settings-nav-pill"
                  transition={{ type: "spring", stiffness: 520, damping: 38 }}
                  className="absolute inset-0 rounded-lg bg-white/[0.09] border border-white/[0.07]"
                />
              )}
              <Icon className="relative z-10 w-3.5 h-3.5" />
              <span className="relative z-10">{label}</span>
            </button>
          );
        })}

        <div className="mt-auto px-2.5 py-2 text-[11px] text-zinc-600 flex items-center gap-1.5">
          <AnimatePresence>
            {savedFlash && (
              <motion.span
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -2 }}
                className="flex items-center gap-1 text-emerald-400"
              >
                <Check className="w-3 h-3" />
                {t("common.saved")}
              </motion.span>
            )}
          </AnimatePresence>
        </div>
      </aside>

      <div className="flex-1 min-w-0 overflow-y-auto px-10 py-8">
        <div className="max-w-xl">
          <AnimatePresence mode="wait" initial={false}>
            {category === "general" && (
              <motion.div
                key="cat-general"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
              >
                <h2 className="text-base font-semibold text-white">
                  {t("settings.general.title")}
                </h2>
                <p className="text-xs text-zinc-500 mt-1 mb-4">
                  {t("settings.general.subtitle")}
                </p>

                <div className="divide-y divide-white/[0.05] border-t border-white/[0.05]">
                  <SettingRow
                    title={t("settings.general.language")}
                    description={t("settings.general.languageDesc")}
                  >
                    <div className="w-40">
                      <Select<LocaleId>
                        value={locale}
                        options={LOCALES.map((opt) => ({
                          value: opt.id,
                          label: opt.label,
                        }))}
                        onChange={(next) => {
                          setLocale(next);
                          setSavedFlash(true);
                          window.setTimeout(() => setSavedFlash(false), 1200);
                        }}
                        fullWidth
                      />
                    </div>
                  </SettingRow>

                  <SettingRow
                    title={t("settings.general.dualPane")}
                    description={t("settings.general.dualPaneDesc")}
                  >
                    <Toggle
                      checked={form.show_local_pane}
                      onChange={(v) => persist({ ...form, show_local_pane: v })}
                    />
                  </SettingRow>

                  <SettingRow
                    title={t("settings.general.restoreTabs")}
                    description={t("settings.general.restoreTabsDesc")}
                  >
                    <Toggle
                      checked={form.restore_tabs_on_start}
                      onChange={(v) => persist({ ...form, restore_tabs_on_start: v })}
                    />
                  </SettingRow>

                  <SettingRow
                    title={t("settings.general.autoUpload")}
                    description={t("settings.general.autoUploadDesc")}
                  >
                    <Toggle
                      checked={form.auto_upload_external_edit}
                      onChange={(v) => persist({ ...form, auto_upload_external_edit: v })}
                    />
                  </SettingRow>
                </div>
              </motion.div>
            )}

            {category === "appearance" && (
              <motion.div
                key="cat-appearance"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
              >
                <h2 className="text-base font-semibold text-white">
                  {t("settings.appearance.title")}
                </h2>
                <p className="text-xs text-zinc-500 mt-1 mb-5">
                  {t("settings.appearance.subtitle")}
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {THEMES.map((theme) => {
                    const selected = activeTheme === theme.id;
                    const themeName = t(`theme.${theme.id}.name` as Parameters<typeof t>[0]);
                    const themeSubtitle = t(`theme.${theme.id}.subtitle` as Parameters<typeof t>[0]);
                    return (
                      <motion.button
                        key={theme.id}
                        type="button"
                        whileTap={{ scale: 0.985 }}
                        onClick={(e) => {
                          applyTheme(theme.id, { x: e.clientX, y: e.clientY });
                          setActiveTheme(theme.id);
                        }}
                        style={{
                          borderColor: selected ? theme.accent : "var(--border-subtle)",
                          backgroundColor: "var(--bg-elevated)",
                        }}
                        className="group rounded-xl border p-3 text-left transition-all cursor-pointer flex items-center gap-3 hover:opacity-95"
                      >
                        <div
                          style={{
                            backgroundColor: theme.bgSurface,
                            borderColor: theme.borderSubtle,
                          }}
                          className="w-12 h-9 rounded-lg border overflow-hidden flex flex-col shrink-0 shadow-xs"
                        >
                          <div
                            style={{
                              backgroundColor: theme.bgPanel,
                              borderBottom: `1px solid ${theme.borderSubtle}`,
                            }}
                            className="h-3 px-1 flex items-center gap-0.5"
                          >
                            <span
                              style={{ backgroundColor: theme.accent }}
                              className="w-1.5 h-1.5 rounded-full"
                            />
                            <span
                              style={{ backgroundColor: theme.textMuted }}
                              className="w-3 h-1 rounded-full opacity-50"
                            />
                          </div>
                          <div className="flex-1 p-1 flex flex-col justify-center gap-1">
                            <span
                              style={{ backgroundColor: theme.textPrimary }}
                              className="w-6 h-1 rounded-full opacity-80"
                            />
                            <span
                              style={{ backgroundColor: theme.textSecondary }}
                              className="w-4 h-1 rounded-full opacity-45"
                            />
                          </div>
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-semibold text-white truncate">
                            {themeName}
                          </div>
                          <div className="text-[11px] text-zinc-500 truncate">
                            {themeSubtitle}
                          </div>
                        </div>

                        {selected && (
                          <span
                            style={{
                              backgroundColor: theme.accent,
                              color: theme.accentText,
                            }}
                            className="w-5 h-5 rounded-full flex items-center justify-center shrink-0"
                          >
                            <Check className="w-3 h-3" />
                          </span>
                        )}
                      </motion.button>
                    );
                  })}
                </div>
              </motion.div>
            )}

            {category === "transfers" && (
              <motion.div
                key="cat-transfers"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
              >
                <h2 className="text-base font-semibold text-white">
                  {t("settings.transfers.title")}
                </h2>
                <p className="text-xs text-zinc-500 mt-1 mb-4">
                  {t("settings.transfers.subtitle")}
                </p>

                <div className="divide-y divide-white/[0.05] border-t border-white/[0.05]">
                  <SettingRow
                    title={t("settings.transfers.poolSize")}
                    description={t("settings.transfers.poolSizeDesc")}
                  >
                    <input
                      type="number"
                      min={1}
                      max={8}
                      value={form.pool_size}
                      onChange={(e) =>
                        persist({
                          ...form,
                          pool_size: Math.max(1, Math.min(8, Number(e.target.value) || 1)),
                        })
                      }
                      className={numberInputClass}
                    />
                  </SettingRow>

                  <SettingRow
                    title={t("settings.transfers.chunkSize")}
                    description={t("settings.transfers.chunkSizeDesc")}
                  >
                    <input
                      type="number"
                      min={64}
                      max={256}
                      step={64}
                      value={form.chunk_size_kib}
                      onChange={(e) =>
                        persist({
                          ...form,
                          chunk_size_kib: Math.max(64, Math.min(256, Number(e.target.value) || 128)),
                        })
                      }
                      className={numberInputClass}
                    />
                  </SettingRow>

                  <SettingRow
                    title={t("settings.transfers.bandwidthLimit")}
                    description={t("settings.transfers.bandwidthLimitDesc")}
                  >
                    <input
                      type="number"
                      min={0}
                      max={1000000}
                      step={512}
                      value={form.bandwidth_limit_kbps}
                      onChange={(e) =>
                        persist({
                          ...form,
                          bandwidth_limit_kbps: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className={numberInputClass}
                    />
                  </SettingRow>

                  <SettingRow
                    title={t("settings.transfers.maxRetries")}
                    description={t("settings.transfers.maxRetriesDesc")}
                  >
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={form.max_retries}
                      onChange={(e) =>
                        persist({
                          ...form,
                          max_retries: Math.max(1, Math.min(20, Number(e.target.value) || 5)),
                        })
                      }
                      className={numberInputClass}
                    />
                  </SettingRow>

                  <SettingRow
                    title={t("settings.transfers.persistQueue")}
                    description={t("settings.transfers.persistQueueDesc")}
                  >
                    <Toggle
                      checked={form.persist_transfer_queue}
                      onChange={(v) => persist({ ...form, persist_transfer_queue: v })}
                    />
                  </SettingRow>

                  <SettingRow
                    title={t("settings.transfers.autoZstd")}
                    description={t("settings.transfers.autoZstdDesc")}
                  >
                    <Toggle
                      checked={form.auto_zstd}
                      onChange={(v) => persist({ ...form, auto_zstd: v })}
                    />
                  </SettingRow>

                  <SettingRow
                    title={t("settings.transfers.toastNotify")}
                    description={t("settings.transfers.toastNotifyDesc")}
                  >
                    <Toggle
                      checked={form.notify_on_transfer_done}
                      onChange={(v) => persist({ ...form, notify_on_transfer_done: v })}
                    />
                  </SettingRow>
                </div>
              </motion.div>
            )}

            {category === "terminal" && (
              <motion.div
                key="cat-terminal"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
              >
                <h2 className="text-base font-semibold text-white">
                  {t("settings.terminal.title")}
                </h2>
                <p className="text-xs text-zinc-500 mt-1 mb-4">
                  {t("settings.terminal.subtitle")}
                </p>

                <div className="divide-y divide-white/[0.05] border-t border-white/[0.05]">
                  <SettingRow
                    title={t("settings.terminal.fontSize")}
                    description={t("settings.terminal.fontSizeDesc")}
                  >
                    <input
                      type="number"
                      min={10}
                      max={22}
                      value={form.terminal_font_size}
                      onChange={(e) =>
                        persist({
                          ...form,
                          terminal_font_size: Math.max(10, Math.min(22, Number(e.target.value) || 13)),
                        })
                      }
                      className={numberInputClass}
                    />
                  </SettingRow>

                  <SettingRow
                    title={t("settings.terminal.cursorStyle")}
                    description={t("settings.terminal.cursorStyleDesc")}
                  >
                    <div className="flex items-center gap-1 p-0.5 rounded-lg bg-white/[0.05] border border-white/[0.08]">
                      {(
                        [
                          { id: "bar", label: t("settings.terminal.cursorBar") },
                          { id: "block", label: t("settings.terminal.cursorBlock") },
                          { id: "underline", label: t("settings.terminal.cursorUnderline") },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => persist({ ...form, terminal_cursor_style: opt.id })}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                            form.terminal_cursor_style === opt.id
                              ? "bg-white text-[#0f0f12]"
                              : "text-zinc-400 hover:text-white"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </SettingRow>

                  <SettingRow
                    title={t("settings.terminal.scrollback")}
                    description={t("settings.terminal.scrollbackDesc")}
                  >
                    <input
                      type="number"
                      min={1000}
                      max={50000}
                      step={1000}
                      value={form.terminal_scrollback}
                      onChange={(e) =>
                        persist({
                          ...form,
                          terminal_scrollback: Math.max(
                            1000,
                            Math.min(50000, Number(e.target.value) || 5000)
                          ),
                        })
                      }
                      className={numberInputClass}
                    />
                  </SettingRow>
                </div>
              </motion.div>
            )}

            {category === "security" && (
              <motion.div
                key="cat-security"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
              >
                <h2 className="text-base font-semibold text-white">
                  {t("settings.security.title")}
                </h2>
                <p className="text-xs text-zinc-500 mt-1 mb-4">
                  {t("settings.security.subtitle")}
                </p>

                <div className="divide-y divide-white/[0.05] border-t border-white/[0.05]">
                  <SettingRow
                    title={t("settings.security.knownHosts")}
                    description={t("settings.security.knownHostsDesc")}
                  >
                    <Toggle
                      checked={form.strict_known_hosts}
                      onChange={(v) => persist({ ...form, strict_known_hosts: v })}
                    />
                  </SettingRow>

                  <SettingRow
                    title={t("settings.security.wipeTemp")}
                    description={t("settings.security.wipeTempDesc")}
                  >
                    <Toggle
                      checked={form.wipe_temp}
                      onChange={(v) => persist({ ...form, wipe_temp: v })}
                    />
                  </SettingRow>

                  <SettingRow
                    title={t("settings.security.masterPassword")}
                    description={t("settings.security.masterPasswordDesc")}
                  >
                    <Toggle
                      checked={form.use_master_password}
                      onChange={(v) => persist({ ...form, use_master_password: v })}
                    />
                  </SettingRow>

                  <SettingRow
                    title={t("settings.security.lockTimeout")}
                    description={t("settings.security.lockTimeoutDesc")}
                  >
                    <input
                      type="number"
                      min={0}
                      max={120}
                      value={form.lock_timeout_minutes}
                      onChange={(e) =>
                        persist({
                          ...form,
                          lock_timeout_minutes: Math.max(0, Math.min(120, Number(e.target.value) || 0)),
                        })
                      }
                      className={numberInputClass}
                    />
                  </SettingRow>

                  <SettingRow
                    title={t("settings.security.vaultBackup")}
                    description={t("settings.security.vaultBackupDesc")}
                  >
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleExportVault()}
                        className={actionBtnClass}
                      >
                        <Download className="w-3.5 h-3.5" />
                        {t("common.export")}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleImportVault()}
                        className={actionBtnClass}
                      >
                        <Upload className="w-3.5 h-3.5" />
                        {t("common.import")}
                      </button>
                    </div>
                  </SettingRow>

                  {onLockNow && (
                    <SettingRow
                      title={t("settings.security.lockNow")}
                      description={t("settings.security.lockNowDesc")}
                    >
                      <button
                        type="button"
                        onClick={onLockNow}
                        className={actionBtnClass}
                      >
                        <Lock className="w-3.5 h-3.5" />
                        {t("common.lock")}
                      </button>
                    </SettingRow>
                  )}
                </div>
              </motion.div>
            )}

            {category === "advanced" && (
              <motion.div
                key="cat-advanced"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
              >
                <h2 className="text-base font-semibold text-white">
                  {t("settings.advanced.title")}
                </h2>
                <p className="text-xs text-zinc-500 mt-1 mb-4">
                  {t("settings.advanced.subtitle")}
                </p>

                <div className="divide-y divide-white/[0.05] border-t border-white/[0.05]">
                  <SettingRow
                    title={t("settings.advanced.tray")}
                    description={t("settings.advanced.trayDesc")}
                  >
                    <Toggle
                      checked={form.minimize_to_tray}
                      onChange={(v) => persist({ ...form, minimize_to_tray: v })}
                    />
                  </SettingRow>

                  <SettingRow
                    title={t("settings.advanced.autoCheck")}
                    description={t("settings.advanced.autoCheckDesc")}
                  >
                    <Toggle
                      checked={form.auto_check_updates}
                      onChange={(v) => persist({ ...form, auto_check_updates: v })}
                    />
                  </SettingRow>

                  <SettingRow
                    title="URL protocol handlers (sftp://, ssh://)"
                    description="Register LucidFS in Windows to open sftp:// and ssh:// links directly."
                  >
                    <button
                      type="button"
                      onClick={() => {
                        void invoke("register_url_handlers")
                          .then(() => onNotify("Registered sftp:// and ssh:// handlers"))
                          .catch((err) => onNotify(`${t("common.error")}: ${String(err)}`));
                      }}
                      className={actionBtnClass}
                    >
                      Register
                    </button>
                  </SettingRow>

                  <SettingRow
                    title={t("settings.advanced.updates")}
                    description={
                      updateInfo?.latest_version
                        ? updateInfo.update_available
                          ? t("settings.advanced.updateFound", {
                              latest: updateInfo.latest_version,
                              current: updateInfo.current_version,
                            })
                          : t("settings.advanced.upToDate", {
                              version: updateInfo.current_version,
                            })
                        : t("settings.advanced.updatesDesc")
                    }
                  >
                    <button
                      type="button"
                      disabled={checkingUpdate}
                      onClick={() => void handleCheckUpdates()}
                      className={actionBtnClass}
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${checkingUpdate ? "animate-spin" : ""}`}
                      />
                      {t("common.check")}
                    </button>
                  </SettingRow>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </motion.div>
  );
}
