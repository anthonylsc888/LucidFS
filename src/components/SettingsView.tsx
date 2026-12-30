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
import { applyTheme, getStoredThemeId, THEMES, type ThemeId } from "../lib/themes";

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

const CATEGORIES: { id: Category; label: string; icon: typeof SlidersHorizontal }[] = [
  { id: "general", label: "Général", icon: SlidersHorizontal },
  { id: "appearance", label: "Apparence", icon: Palette },
  { id: "transfers", label: "Transferts", icon: Zap },
  { id: "terminal", label: "Terminal", icon: Terminal },
  { id: "security", label: "Sécurité", icon: Lock },
  { id: "advanced", label: "Avancé", icon: Settings2 },
];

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
  const [category, setCategory] = useState<Category>("general");
  const [form, setForm] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [activeTheme, setActiveTheme] = useState<ThemeId>(() => getStoredThemeId());
  const [savedFlash, setSavedFlash] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    void invoke<AppSettings>("get_app_settings")
      .then((s) => setForm({ ...DEFAULT_SETTINGS, ...s }))
      .catch((err) => onNotify(`Erreur chargement paramètres : ${String(err)}`));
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
        .catch((err) => onNotify(`Erreur sauvegarde : ${String(err)}`));
    }, 150);
  };

  const handleExportVault = async () => {
    const dest = await saveDialog({
      defaultPath: "profiles.vault",
      filters: [{ name: "Coffre-fort LucidFS", extensions: ["vault"] }],
    });
    if (!dest) return;
    try {
      await invoke("vault_export", { destPath: dest });
      onNotify("Coffre-fort exporté avec succès.");
    } catch (err) {
      onNotify(`Erreur export : ${String(err)}`);
    }
  };

  const handleImportVault = async () => {
    const src = await openDialog({
      multiple: false,
      filters: [{ name: "Coffre-fort LucidFS", extensions: ["vault"] }],
    });
    if (!src || Array.isArray(src)) return;
    try {
      await invoke("vault_import", { srcPath: src });
      onProfilesImported?.();
      onNotify("Coffre-fort importé avec succès.");
    } catch (err) {
      onNotify(`Erreur import : ${String(err)}`);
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
        onNotify(`Nouvelle version disponible : v${res.latest_version}`);
      } else if (res.latest_version) {
        onNotify(`LucidFS est à jour (v${res.current_version}).`);
      } else if (res.notes) {
        onNotify(res.notes);
      }
    } catch (err) {
      onNotify(`Impossible de vérifier les mises à jour : ${String(err)}`);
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
          Paramètres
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
                Enregistré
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
                <h2 className="text-base font-semibold text-white">Général</h2>
                <p className="text-xs text-zinc-500 mt-1 mb-4">
                  Disposition de l&apos;explorateur et préférences d&apos;utilisation.
                </p>

                <div className="divide-y divide-white/[0.05] border-t border-white/[0.05]">
                  <SettingRow
                    title="Double-panneau local"
                    description="Affiche tes fichiers Windows à gauche et le serveur à droite."
                  >
                    <Toggle
                      checked={form.show_local_pane}
                      onChange={(v) => persist({ ...form, show_local_pane: v })}
                    />
                  </SettingRow>

                  <SettingRow
                    title="Restaurer les onglets au démarrage"
                    description="Rouvre automatiquement tes derniers onglets et dossiers visités."
                  >
                    <Toggle
                      checked={form.restore_tabs_on_start}
                      onChange={(v) => persist({ ...form, restore_tabs_on_start: v })}
                    />
                  </SettingRow>

                  <SettingRow
                    title="Auto-upload à la sauvegarde externe"
                    description="Envoie automatiquement le fichier modifié lorsqu'il est ouvert dans VS Code, Notepad++, etc."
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
                <h2 className="text-base font-semibold text-white">Apparence</h2>
                <p className="text-xs text-zinc-500 mt-1 mb-5">
                  Choisis le thème de l&apos;application et du terminal SSH.
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {THEMES.map((t) => {
                    const selected = activeTheme === t.id;
                    return (
                      <motion.button
                        key={t.id}
                        type="button"
                        whileTap={{ scale: 0.985 }}
                        onClick={(e) => {
                          applyTheme(t.id, { x: e.clientX, y: e.clientY });
                          setActiveTheme(t.id);
                        }}
                        style={{
                          borderColor: selected ? t.accent : "var(--border-subtle)",
                          backgroundColor: "var(--bg-elevated)",
                        }}
                        className="group rounded-xl border p-3 text-left transition-all cursor-pointer flex items-center gap-3 hover:opacity-95"
                      >
                        <div
                          style={{
                            backgroundColor: t.bgSurface,
                            borderColor: t.borderSubtle,
                          }}
                          className="w-12 h-9 rounded-lg border overflow-hidden flex flex-col shrink-0 shadow-xs"
                        >
                          <div
                            style={{
                              backgroundColor: t.bgPanel,
                              borderBottom: `1px solid ${t.borderSubtle}`,
                            }}
                            className="h-3 px-1 flex items-center gap-0.5"
                          >
                            <span
                              style={{ backgroundColor: t.accent }}
                              className="w-1.5 h-1.5 rounded-full"
                            />
                            <span
                              style={{ backgroundColor: t.textMuted }}
                              className="w-3 h-1 rounded-full opacity-50"
                            />
                          </div>
                          <div className="flex-1 p-1 flex flex-col justify-center gap-1">
                            <span
                              style={{ backgroundColor: t.textPrimary }}
                              className="w-6 h-1 rounded-full opacity-80"
                            />
                            <span
                              style={{ backgroundColor: t.textSecondary }}
                              className="w-4 h-1 rounded-full opacity-45"
                            />
                          </div>
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-semibold text-white truncate">
                            {t.name}
                          </div>
                          <div className="text-[11px] text-zinc-500 truncate">
                            {t.subtitle}
                          </div>
                        </div>

                        {selected && (
                          <span
                            style={{
                              backgroundColor: t.accent,
                              color: t.accentText,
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
                <h2 className="text-base font-semibold text-white">Transferts</h2>
                <p className="text-xs text-zinc-500 mt-1 mb-4">
                  Moteur pipeliné, limiteur de débit, reprise persistante et notifications.
                </p>

                <div className="divide-y divide-white/[0.05] border-t border-white/[0.05]">
                  <SettingRow
                    title="Connexions parallèles"
                    description="Nombre de canaux SFTP utilisés par session (1 à 8)."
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
                    title="Taille de chunk (Kio)"
                    description="Taille des blocs lus/écrits lors des transferts en streaming."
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
                    title="Limiteur de débit (Ko/s)"
                    description="0 = vitesse illimitée. Utile pour ne pas saturer ta connexion."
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
                    title="Tentatives de reprise"
                    description="Nombre d'essais automatiques après une coupure réseau."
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
                    title="File de transfert persistante"
                    description="Sauvegarde les transferts en cours pour les reprendre après un redémarrage."
                  >
                    <Toggle
                      checked={form.persist_transfer_queue}
                      onChange={(v) => persist({ ...form, persist_transfer_queue: v })}
                    />
                  </SettingRow>

                  <SettingRow
                    title="Préférer tar + zstd"
                    description="Bascule automatiquement vers gzip si zstd est absent sur le serveur."
                  >
                    <Toggle
                      checked={form.auto_zstd}
                      onChange={(v) => persist({ ...form, auto_zstd: v })}
                    />
                  </SettingRow>

                  <SettingRow
                    title="Notifications Windows"
                    description="Affiche une notification native lorsqu'un gros transfert se termine."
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
                <h2 className="text-base font-semibold text-white">Terminal SSH</h2>
                <p className="text-xs text-zinc-500 mt-1 mb-4">
                  Apparence et mémoire du terminal intégré et de l&apos;espace SSH.
                </p>

                <div className="divide-y divide-white/[0.05] border-t border-white/[0.05]">
                  <SettingRow
                    title="Taille de police (px)"
                    description="Taille des caractères dans le terminal xterm (10 à 22)."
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
                    title="Style du curseur"
                    description="Forme du curseur dans les terminaux distants et locaux."
                  >
                    <div className="flex items-center gap-1 p-0.5 rounded-lg bg-white/[0.05] border border-white/[0.08]">
                      {(
                        [
                          { id: "bar", label: "Barre" },
                          { id: "block", label: "Bloc" },
                          { id: "underline", label: "Ligne" },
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
                    title="Historique (lignes scrollback)"
                    description="Nombre maximum de lignes conservées en mémoire par terminal."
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
                <h2 className="text-base font-semibold text-white">Sécurité</h2>
                <p className="text-xs text-zinc-500 mt-1 mb-4">
                  Coffre-fort local chiffré avec Argon2id et XChaCha20-Poly1305.
                </p>

                <div className="divide-y divide-white/[0.05] border-t border-white/[0.05]">
                  <SettingRow
                    title="Vérification stricte known_hosts"
                    description="Bloque toute connexion dont l'empreinte SHA-256 a changé."
                  >
                    <Toggle
                      checked={form.strict_known_hosts}
                      onChange={(v) => persist({ ...form, strict_known_hosts: v })}
                    />
                  </SettingRow>

                  <SettingRow
                    title="Effacement sécurisé des fichiers temporaires"
                    description="Écrase et supprime les copies locales éditées à la fermeture."
                  >
                    <Toggle
                      checked={form.wipe_temp}
                      onChange={(v) => persist({ ...form, wipe_temp: v })}
                    />
                  </SettingRow>

                  <SettingRow
                    title="Mot de passe maître au démarrage"
                    description="Exige le mot de passe maître Argon2id pour déverrouiller le coffre-fort."
                  >
                    <Toggle
                      checked={form.use_master_password}
                      onChange={(v) => persist({ ...form, use_master_password: v })}
                    />
                  </SettingRow>

                  <SettingRow
                    title="Verrouillage auto (minutes)"
                    description="0 = désactivé. Verrouille l'app après une période d'inactivité."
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
                    title="Sauvegarde du coffre-fort (profiles.vault)"
                    description="Exporte ou restaure une copie chiffrée de tous tes serveurs."
                  >
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleExportVault()}
                        className={actionBtnClass}
                      >
                        <Download className="w-3.5 h-3.5" />
                        Exporter
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleImportVault()}
                        className={actionBtnClass}
                      >
                        <Upload className="w-3.5 h-3.5" />
                        Importer
                      </button>
                    </div>
                  </SettingRow>

                  {onLockNow && (
                    <SettingRow
                      title="Verrouiller LucidFS"
                      description="Affiche immédiatement l'écran de verrouillage."
                    >
                      <button
                        type="button"
                        onClick={onLockNow}
                        className={actionBtnClass}
                      >
                        <Lock className="w-3.5 h-3.5" />
                        Verrouiller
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
                <h2 className="text-base font-semibold text-white">Avancé</h2>
                <p className="text-xs text-zinc-500 mt-1 mb-4">
                  Intégration système Windows et vérification automatique des mises à jour.
                </p>

                <div className="divide-y divide-white/[0.05] border-t border-white/[0.05]">
                  <SettingRow
                    title="Réduire dans la zone de notification"
                    description="Fermer la fenêtre garde LucidFS actif dans le System Tray pour finir les transferts."
                  >
                    <Toggle
                      checked={form.minimize_to_tray}
                      onChange={(v) => persist({ ...form, minimize_to_tray: v })}
                    />
                  </SettingRow>

                  <SettingRow
                    title="Vérifier les mises à jour au lancement"
                    description="Recherche automatiquement les nouvelles versions sur GitHub."
                  >
                    <Toggle
                      checked={form.auto_check_updates}
                      onChange={(v) => persist({ ...form, auto_check_updates: v })}
                    />
                  </SettingRow>

                  <SettingRow
                    title="Mises à jour"
                    description={
                      updateInfo?.latest_version
                        ? updateInfo.update_available
                          ? `Version v${updateInfo.latest_version} disponible (actuelle : v${updateInfo.current_version}).`
                          : `LucidFS est à jour (v${updateInfo.current_version}).`
                        : "Vérifie si une nouvelle version de LucidFS est disponible."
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
                      Vérifier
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
