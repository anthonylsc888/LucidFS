import { invoke } from "@tauri-apps/api/core";
import { AnimatePresence, motion } from "framer-motion";
import { Save, X } from "lucide-react";
import React, { useEffect, useState } from "react";

interface SaveSiteModalProps {
  open: boolean;
  defaultName: string;
  initialSavePassword?: boolean;
  onClose: () => void;
  onConfirm: (name: string, savePassword: boolean) => Promise<void>;
}

export function SaveSiteModal({
  open,
  defaultName,
  initialSavePassword = false,
  onClose,
  onConfirm,
}: SaveSiteModalProps) {
  const [name, setName] = useState(defaultName);
  const [savePassword, setSavePassword] = useState(initialSavePassword);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setName(defaultName);
      setSavePassword(initialSavePassword);
    }
  }, [open, defaultName, initialSavePassword]);

  const handleBackdropClick = () => {
    void invoke("play_windows_beep").catch(() => {});
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      await onConfirm(name.trim(), savePassword);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          className="fixed inset-0 z-[60] bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={handleBackdropClick}
        >
          <motion.form
            initial={{ opacity: 0, y: 10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.98 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
            onSubmit={handleSubmit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl bg-[#141418] border border-white/[0.09] shadow-2xl overflow-hidden flex flex-col"
          >
            <div className="h-11 px-4 flex items-center justify-between bg-[#111115]">
              <span className="text-[13px] font-semibold text-white">
                Enregistrer le site
              </span>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-full hover:bg-white/10 text-zinc-400 hover:text-white transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">
                  Nom du site
                </label>
                <input
                  autoFocus
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Mon serveur"
                  className="w-full px-3 py-2 rounded-xl bg-white/[0.04] border border-white/10 text-sm text-white outline-none focus:border-indigo-400"
                />
              </div>

              <label className="flex items-start gap-2.5 text-xs text-zinc-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={savePassword}
                  onChange={(e) => setSavePassword(e.target.checked)}
                  className="mt-0.5 w-3.5 h-3.5 rounded accent-white cursor-pointer"
                />
                <span>
                  Enregistrer le mot de passe{" "}
                  <span className="text-zinc-500">(déconseillé)</span>
                  <span className="block text-[11px] text-zinc-500 mt-0.5">
                    Chiffré localement dans le coffre sécurisé.
                  </span>
                </span>
              </label>
            </div>

            <div className="px-4 py-3 bg-[#111115] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg text-xs font-medium text-zinc-300 hover:bg-white/[0.06] transition-colors cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={saving || !name.trim()}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-white hover:bg-zinc-200 text-[#0f0f12] disabled:opacity-40 transition-colors cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{saving ? "Enregistrement…" : "Enregistrer"}</span>
              </button>
            </div>
          </motion.form>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
