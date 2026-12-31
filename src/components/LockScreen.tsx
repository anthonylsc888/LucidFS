import { invoke } from "@tauri-apps/api/core";
import { motion } from "framer-motion";
import { Loader2, Lock } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../lib/i18n";
import { LucidLogo } from "./LucidLogo";

interface LockScreenProps {
  onUnlocked: () => void;
}

export function LockScreen({ onUnlocked }: LockScreenProps) {
  const { t } = useI18n();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return;
    setBusy(true);
    setError(null);
    try {
      await invoke("vault_unlock_password", { password });
      setPassword("");
      onUnlocked();
    } catch {
      setError(t("lock.wrongPassword"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[200] bg-[#0f0f12]/95 backdrop-blur-xl flex flex-col items-center justify-center p-6 select-none"
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-xs flex flex-col items-center text-center gap-4"
      >
        <LucidLogo className="w-12 h-12 mb-1" />
        <div>
          <h1 className="text-base font-semibold text-white">{t("lock.title")}</h1>
          <p className="text-xs text-zinc-500 mt-1">
            {t("lock.subtitle")}
          </p>
        </div>

        <input
          type="password"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={t("lock.placeholder")}
          className="w-full px-3.5 py-2.5 rounded-xl bg-white/[0.05] border border-white/[0.1] text-sm text-white placeholder:text-zinc-600 outline-none focus:border-white/25 text-center"
        />

        {error && <p className="text-xs text-rose-400">{error}</p>}

        <button
          type="submit"
          disabled={busy || !password}
          className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-white text-[#0f0f12] text-xs font-semibold hover:bg-zinc-200 disabled:opacity-40 transition-colors cursor-pointer"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Lock className="w-3.5 h-3.5" />}
          {t("lock.submit")}
        </button>
      </form>
    </motion.div>
  );
}
