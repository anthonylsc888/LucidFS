import { invoke } from "@tauri-apps/api/core";
import { AnimatePresence, motion } from "framer-motion";
import { AlertCircle, Loader2, LogIn, X } from "lucide-react";
import React, { useEffect, useState } from "react";
import { useI18n } from "../lib/i18n";

export type ConnectPhase =
  | "idle"
  | "connecting"
  | "prompt_password"
  | "auth_failed"
  | "error";

interface ConnectOverlayProps {
  open: boolean;
  phase: ConnectPhase;
  host: string;
  port: number;
  username: string;
  errorMessage?: string | null;
  onRetry: (username: string, password: string) => void;
  onClose: () => void;
}

export function ConnectOverlay({
  open,
  phase,
  host,
  port,
  username,
  errorMessage,
  onRetry,
  onClose,
}: ConnectOverlayProps) {
  const { t } = useI18n();
  const [userInput, setUserInput] = useState(username);
  const [passInput, setPassInput] = useState("");

  useEffect(() => {
    setUserInput(username);
    setPassInput("");
  }, [open, username, phase]);

  const handleBackdropClick = () => {
    void invoke("play_windows_beep").catch(() => {});
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!userInput.trim()) return;
    onRetry(userInput.trim(), passInput);
  };

  const needsAuth = phase === "prompt_password" || phase === "auth_failed";

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          className="fixed inset-0 z-[70] bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={handleBackdropClick}
        >
          <motion.form
            initial={{ opacity: 0, y: 10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.98 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
            onSubmit={handleSubmit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-[#141418] border border-white/[0.09] shadow-2xl overflow-hidden flex flex-col"
          >

            <div className="h-11 px-4 flex items-center justify-between bg-[#111115]">
              <span className="text-[13px] font-semibold text-white">
                {phase === "connecting"
                  ? t("connect.connecting", { host, port })
                  : phase === "prompt_password"
                    ? t("connect.promptPassword", { user: userInput || username, host })
                    : phase === "auth_failed"
                      ? t("connect.authFailed")
                      : t("connect.errorTitle")}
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

              <div className="flex items-center gap-3">
                {phase === "connecting" ? (
                  <Loader2 className="w-5 h-5 text-white animate-spin shrink-0" />
                ) : (
                  <AlertCircle
                    className={`w-5 h-5 shrink-0 ${
                      phase === "prompt_password" ? "text-zinc-300" : "text-rose-400"
                    }`}
                  />
                )}
                <div className="min-w-0 flex-1 leading-snug">
                  <div className="text-sm font-medium text-white truncate">
                    {host}:{port}
                  </div>
                  <div className="text-xs text-zinc-400 truncate">
                    {t("login.username")}: <span className="text-zinc-200">{userInput || username}</span>
                  </div>
                </div>
              </div>

              {phase === "connecting" && (
                <div className="space-y-2 pt-1">
                  <div className="h-1.5 w-full rounded-full bg-white/[0.06] overflow-hidden">
                    <div className="h-full w-full shimmer rounded-full" />
                  </div>
                  <p className="text-xs text-zinc-500">
                    {t("connect.connecting", { host, port })}
                  </p>
                </div>
              )}

              {errorMessage && phase !== "connecting" && (
                <div className="px-3 py-2 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs text-rose-300">
                  {errorMessage}
                </div>
              )}

              {needsAuth && (
                <div className="space-y-3 pt-1">
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1.5">
                      {t("login.username")}
                    </label>
                    <input
                      required
                      value={userInput}
                      onChange={(e) => setUserInput(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-white/[0.04] border border-white/10 text-sm text-white outline-none focus:border-indigo-400"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1.5">
                      {t("login.password")}
                    </label>
                    <input
                      autoFocus
                      required
                      type="password"
                      value={passInput}
                      onChange={(e) => setPassInput(e.target.value)}
                      placeholder={t("connect.passwordPlaceholder")}
                      className="w-full px-3 py-2 rounded-xl bg-white/[0.04] border border-white/10 text-sm text-white outline-none focus:border-indigo-400"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="px-4 py-3 bg-[#111115] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg text-xs font-medium text-zinc-300 hover:bg-white/[0.06] transition-colors cursor-pointer"
              >
                {phase === "connecting" ? t("common.cancel") : t("common.close")}
              </button>

              {needsAuth && (
                <button
                  type="submit"
                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-white hover:bg-zinc-200 text-[#0f0f12] transition-colors cursor-pointer"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>{t("common.retry")}</span>
                </button>
              )}

              {phase === "error" && (
                <button
                  type="button"
                  onClick={() => onRetry(userInput.trim(), passInput)}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-white hover:bg-zinc-200 text-[#0f0f12] transition-colors cursor-pointer"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>{t("common.retry")}</span>
                </button>
              )}
            </div>
          </motion.form>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
