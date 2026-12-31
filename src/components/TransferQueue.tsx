import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { useI18n } from "../lib/i18n";
import { formatBytes } from "./FileList";

export interface LiveTransfer {
  id: string;
  direction: "upload" | "download";
  name: string;
  remote_path: string;
  local_path: string;
  transferred: number;
  total: number;
  bytes_per_sec: number;
  status: "running" | "done" | "error" | "cancelled";
  error?: string | null;
  files_done?: number | null;
  files_total?: number | null;
}

interface TransferQueueProps {
  items: LiveTransfer[];
  open: boolean;
  onToggle: () => void;
  onCancel: (id: string) => void;
  onClearFinished: () => void;
}

function formatSpeed(bps: number): string {
  if (bps <= 0) return "0 Ko/s";
  const mb = bps / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} Mo/s`;
  return `${Math.max(1, Math.round(bps / 1024))} Ko/s`;
}

function formatEta(transferred: number, total: number, bps: number): string {
  if (total <= 0 || bps <= 0 || transferred >= total) return "";
  const secs = Math.ceil((total - transferred) / bps);
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}m ${String(s).padStart(2, "0")}s`;
}

export function TransferQueue({
  items,
  open,
  onToggle,
  onCancel,
  onClearFinished,
}: TransferQueueProps) {
  const { t } = useI18n();
  if (items.length === 0) return null;

  const active = items.filter((t) => t.status === "running");
  const totalSpeed = active.reduce((acc, t) => acc + t.bytes_per_sec, 0);
  const hasFinished = items.some((t) => t.status !== "running");

  return (
    <div className="shrink-0 bg-[#111115] border-t border-white/[0.06] select-none">

      <button
        type="button"
        onClick={onToggle}
        className="w-full h-8 px-4 flex items-center justify-between text-xs hover:bg-white/[0.03] transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2.5">
          <ChevronDown
            className={`w-3.5 h-3.5 text-zinc-400 transition-transform duration-150 ${
              open ? "" : "rotate-180"
            }`}
          />
          <span className="font-medium text-zinc-200">
            {t("queue.title")}
          </span>
          <span className="text-zinc-500 tabular-nums">
            {active.length > 0
              ? `${t("queue.active", { count: active.length })} · ${formatSpeed(totalSpeed)}`
              : `${items.length} ${t("queue.done").toLowerCase()}`}
          </span>
        </div>

        {hasFinished && (
          <span
            onClick={(e) => {
              e.stopPropagation();
              onClearFinished();
            }}
            className="flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.06] transition-colors"
          >
            <Trash2 className="w-3 h-3" />
            {t("common.clear")}
          </span>
        )}
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden"
          >
            <div className="max-h-44 overflow-y-auto px-4 pb-2.5 space-y-1.5">
              <AnimatePresence initial={false}>
                {items.map((item) => {
                  const pct =
                    item.status === "done"
                      ? 100
                      : item.total > 0
                        ? Math.min(99, Math.round((item.transferred / item.total) * 100))
                        : 0;
                  const eta =
                    item.status === "running"
                      ? formatEta(item.transferred, item.total, item.bytes_per_sec)
                      : "";

                  return (
                    <motion.div
                      key={item.id}
                      layout
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={{ duration: 0.15 }}
                      className="rounded-lg bg-white/[0.03] px-3 py-2 space-y-1.5"
                    >
                      <div className="flex items-center gap-2 text-xs">
                        {item.status === "done" ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        ) : item.status === "error" || item.status === "cancelled" ? (
                          <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                        ) : item.direction === "upload" ? (
                          <ArrowUp className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                        ) : (
                          <ArrowDown className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        )}

                        <span className="text-zinc-200 truncate flex-1">
                          {item.name}
                          {item.files_total != null && item.files_total > 0 && (
                            <span className="ml-2 text-[11px] text-zinc-500 tabular-nums">
                              {item.files_done ?? 0}/{item.files_total}
                            </span>
                          )}
                        </span>

                        <span className="text-[11px] text-zinc-500 tabular-nums shrink-0">
                          {item.status === "running"
                            ? `${formatSpeed(item.bytes_per_sec)}${eta ? ` · ${eta}` : ""}`
                            : item.status === "done"
                              ? formatBytes(item.transferred)
                              : item.status === "cancelled"
                                ? t("queue.cancelled")
                                : item.error ?? t("queue.error")}
                        </span>

                        {item.status === "running" && (
                          <button
                            type="button"
                            onClick={() => onCancel(item.id)}
                            title={t("common.cancel")}
                            className="p-0.5 rounded text-zinc-500 hover:text-white hover:bg-white/[0.08] cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </div>

                      <div className="h-1 w-full rounded-full bg-white/[0.06] overflow-hidden">
                        <motion.div
                          initial={false}
                          animate={{ width: `${pct}%` }}
                          transition={{ duration: 0.12, ease: "linear" }}
                          className={`h-full rounded-full ${
                            item.status === "done"
                              ? "bg-emerald-400"
                              : item.status === "error" || item.status === "cancelled"
                                ? "bg-rose-400"
                                : "bg-white/85"
                          }`}
                        />
                      </div>
                    </motion.div>
                  );
                })}
              </AnimatePresence>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
