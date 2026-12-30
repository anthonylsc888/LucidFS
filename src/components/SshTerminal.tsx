import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AnimatePresence, motion } from "framer-motion";
import {
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Eraser,
  Search,
  ShieldAlert,
  TextSelect,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { getStoredThemeId, getThemeById, type ThemeDef } from "../lib/themes";
import { ContextMenu, type ContextMenuState } from "./ContextMenu";

interface PtyOutputEvent {
  pty_id: string;
  data_b64: string;
}

interface PtyExitEvent {
  pty_id: string;
  exit_code: number | null;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

const initialBannerCache = new Map<string, Uint8Array>();
const noShellPtyCache = new Set<string>();

interface SshTerminalProps {
  ptyId: string;
  active?: boolean;
  host?: string;
  port?: number;
  username?: string;
  showStatusBar?: boolean;
  onCommand?: (command: string) => void;
  onNoShell?: () => void;
  onExit?: (exitCode: number | null) => void;
}

interface SearchMatch {
  row: number;
  col: number;
  len: number;
}

export function SshTerminal({
  ptyId,
  active = true,
  host,
  port,
  username,
  showStatusBar = true,
  onCommand,
  onNoShell,
  onExit,
}: SshTerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const onExitRef = useRef(onExit);
  onExitRef.current = onExit;
  const onCommandRef = useRef(onCommand);
  onCommandRef.current = onCommand;
  const onNoShellRef = useRef(onNoShell);
  onNoShellRef.current = onNoShell;
  const lineBufRef = useRef("");

  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findMatches, setFindMatches] = useState<SearchMatch[]>([]);
  const [findIndex, setFindIndex] = useState(0);
  const findInputRef = useRef<HTMLInputElement>(null);
  const [rttMs, setRttMs] = useState<number | null>(null);

  const isRoot = username?.trim().toLowerCase() === "root";

  const runSearch = useCallback((query: string): SearchMatch[] => {
    const term = termRef.current;
    const q = query.toLowerCase();
    if (!term || !q) return [];
    const buf = term.buffer.active;
    const found: SearchMatch[] = [];
    for (let r = 0; r < buf.length; r++) {
      const line = buf.getLine(r)?.translateToString(true);
      if (!line) continue;
      const lower = line.toLowerCase();
      let idx = 0;
      while ((idx = lower.indexOf(q, idx)) !== -1) {
        found.push({ row: r, col: idx, len: q.length });
        idx += q.length;
        if (found.length >= 500) return found;
      }
    }
    return found;
  }, []);

  const focusMatch = useCallback((matches: SearchMatch[], idx: number) => {
    const term = termRef.current;
    if (!term || matches.length === 0) return;
    const m = matches[(idx + matches.length) % matches.length];
    term.scrollToLine(Math.max(0, m.row - Math.floor(term.rows / 2)));
    term.select(m.col, m.row, m.len);
  }, []);

  useEffect(() => {
    if (!findOpen) return;
    const matches = runSearch(findQuery);
    setFindMatches(matches);
    setFindIndex(0);
    if (matches.length > 0) focusMatch(matches, 0);
    else termRef.current?.clearSelection();
  }, [findQuery, findOpen, runSearch, focusMatch]);

  useEffect(() => {
    if (!showStatusBar || !host || !port) return;
    let cancelled = false;
    const measure = () => {
      void invoke<number>("ssh_ping_rtt", { host, port })
        .then((ms) => {
          if (!cancelled) setRttMs(ms);
        })
        .catch(() => {
          if (!cancelled) setRttMs(null);
        });
    };
    measure();
    const id = window.setInterval(measure, 10000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [showStatusBar, host, port]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const activeTheme = getThemeById(getStoredThemeId());
    const buildTermTheme = (t: ThemeDef) => ({
      background: t.terminalBg,
      foreground: t.terminalFg,
      cursor: t.terminalCursor,
      cursorAccent: t.terminalBg,
      selectionBackground:
        t.kind === "light" ? "rgba(0, 0, 0, 0.16)" : "rgba(255, 255, 255, 0.22)",
      black: "#18181b",
      red: t.kind === "light" ? "#be123c" : "#f87171",
      green: t.kind === "light" ? "#047857" : "#4ade80",
      yellow: t.kind === "light" ? "#b45309" : "#fbbf24",
      blue: t.kind === "light" ? "#1d4ed8" : "#60a5fa",
      magenta: t.kind === "light" ? "#7e22ce" : "#c084fc",
      cyan: t.kind === "light" ? "#0e7490" : "#22d3ee",
      white: t.terminalFg,
      brightBlack: t.textMuted,
      brightRed: t.kind === "light" ? "#e11d48" : "#fca5a5",
      brightGreen: t.kind === "light" ? "#059669" : "#86efac",
      brightYellow: t.kind === "light" ? "#d97706" : "#fde047",
      brightBlue: t.kind === "light" ? "#2563eb" : "#93c5fd",
      brightMagenta: t.kind === "light" ? "#9333ea" : "#d8b4fe",
      brightCyan: t.kind === "light" ? "#0891b2" : "#67e8f9",
      brightWhite: t.kind === "light" ? "#111318" : "#ffffff",
    });

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: "bar",
      fontSize: 13,
      lineHeight: 1.32,
      fontFamily: '"Cascadia Mono", "JetBrains Mono", Consolas, ui-monospace, monospace',
      scrollback: 5000,
      theme: buildTermTheme(activeTheme),
    });

    const onThemeChange = (ev: Event) => {
      const next = (ev as CustomEvent<ThemeDef>).detail;
      if (next) term.options.theme = buildTermTheme(next);
    };
    window.addEventListener("lucidfs-theme-change", onThemeChange);

    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fitRef.current = fit;
    termRef.current = term;

    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== "keydown") return true;
      const key = ev.key.toLowerCase();
      if (ev.ctrlKey && ev.shiftKey && key === "c") {
        const sel = term.getSelection();
        if (sel) void navigator.clipboard.writeText(sel);
        return false;
      }
      if (ev.ctrlKey && ev.shiftKey && key === "v") {
        void navigator.clipboard.readText().then((txt) => {
          if (txt) void invoke("ssh_write_pty", { ptyId, data: txt }).catch(() => {});
        });
        return false;
      }
      if (ev.ctrlKey && !ev.shiftKey && key === "f") {
        setFindOpen(true);
        window.setTimeout(() => findInputRef.current?.focus(), 20);
        return false;
      }
      return true;
    });

    const syncSize = () => {
      try {
        fit.fit();
        void invoke("ssh_resize_pty", {
          ptyId,
          cols: term.cols,
          rows: term.rows,
        }).catch(() => {});
      } catch {

      }
    };

    const raf = requestAnimationFrame(syncSize);

    const dataSub = term.onData((data) => {

      if (data === "\r" || data === "\n") {
        const cmd = lineBufRef.current.trim();
        lineBufRef.current = "";
        if (cmd.length > 0 && cmd.length <= 300) {
          onCommandRef.current?.(cmd);
        }
      } else if (data === "\x7f") {
        lineBufRef.current = lineBufRef.current.slice(0, -1);
      } else if (data === "\x03" || data === "\x15") {
        lineBufRef.current = "";
      } else if (data.length === 1 && data >= " ") {
        lineBufRef.current += data;
      }
      void invoke("ssh_write_pty", { ptyId, data }).catch(() => {});
    });

    const ro = new ResizeObserver(() => {
      requestAnimationFrame(syncSize);
    });
    ro.observe(el);

    if (noShellPtyCache.has(ptyId)) {
      onNoShellRef.current?.();
      return;
    }

    let hasOutput = false;
    const cachedBanner = initialBannerCache.get(ptyId);
    if (cachedBanner) {
      hasOutput = true;
      term.write(cachedBanner);
    }

    let disposed = false;
    let unlistenOut: (() => void) | undefined;
    let unlistenExit: (() => void) | undefined;

    const noShellTimer = window.setTimeout(() => {
      if (!disposed && !hasOutput) {
        noShellPtyCache.add(ptyId);
        onNoShellRef.current?.();
      }
    }, 2500);

    void listen<PtyOutputEvent>("ssh-pty-output", (ev) => {
      if (disposed || ev.payload.pty_id !== ptyId) return;
      hasOutput = true;
      window.clearTimeout(noShellTimer);
      term.write(base64ToBytes(ev.payload.data_b64));
    }).then((fn) => {
      if (disposed) {
        fn();
        return;
      }
      unlistenOut = fn;
      void invoke<string | null>("ssh_drain_pty_backlog", { ptyId })
        .then((b64) => {
          if (b64) {
            hasOutput = true;
            window.clearTimeout(noShellTimer);
            const bytes = base64ToBytes(b64);
            if (!initialBannerCache.has(ptyId)) {
              initialBannerCache.set(ptyId, bytes);
            }
            if (!disposed) term.write(bytes);
          }
        })
        .catch(() => {});
    });

    void listen<PtyExitEvent>("ssh-pty-exit", (ev) => {
      if (disposed || ev.payload.pty_id !== ptyId) return;
      window.clearTimeout(noShellTimer);
      initialBannerCache.delete(ptyId);
      if (!hasOutput) {
        noShellPtyCache.add(ptyId);
        onNoShellRef.current?.();
        return;
      }
      term.writeln(
        `\r\n\x1b[90m[Session terminée${ev.payload.exit_code != null ? ` (code ${ev.payload.exit_code})` : ""}]\x1b[0m`
      );
      onExitRef.current?.(ev.payload.exit_code);
    }).then((fn) => {
      if (disposed) {
        fn();
        return;
      }
      unlistenExit = fn;
    });

    return () => {
      disposed = true;
      window.removeEventListener("lucidfs-theme-change", onThemeChange);
      window.clearTimeout(noShellTimer);
      cancelAnimationFrame(raf);
      ro.disconnect();
      dataSub.dispose();
      unlistenOut?.();
      unlistenExit?.();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [ptyId]);

  useEffect(() => {
    if (!active) return;
    const t = window.setTimeout(() => {
      try {
        fitRef.current?.fit();
        termRef.current?.focus();
      } catch {

      }
    }, 30);
    return () => window.clearTimeout(t);
  }, [active]);

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const term = termRef.current;
    const selection = term?.getSelection() ?? "";
    setCtxMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          id: "copy",
          label: "Copier",
          shortcut: "Ctrl+Shift+C",
          disabled: !selection,
          icon: <Copy className="w-3.5 h-3.5 text-zinc-400" />,
          onSelect: () => {
            if (selection) void navigator.clipboard.writeText(selection);
          },
        },
        {
          id: "paste",
          label: "Coller",
          shortcut: "Ctrl+Shift+V",
          icon: <ClipboardPaste className="w-3.5 h-3.5 text-zinc-400" />,
          onSelect: () => {
            void navigator.clipboard.readText().then((txt) => {
              if (txt) void invoke("ssh_write_pty", { ptyId, data: txt }).catch(() => {});
            });
          },
        },
        { type: "separator" },
        {
          id: "find",
          label: "Rechercher",
          shortcut: "Ctrl+F",
          icon: <Search className="w-3.5 h-3.5 text-zinc-400" />,
          onSelect: () => {
            setFindOpen(true);
            window.setTimeout(() => findInputRef.current?.focus(), 20);
          },
        },
        {
          id: "select-all",
          label: "Tout sélectionner",
          icon: <TextSelect className="w-3.5 h-3.5 text-zinc-400" />,
          onSelect: () => term?.selectAll(),
        },
        {
          id: "clear",
          label: "Effacer l'écran",
          icon: <Eraser className="w-3.5 h-3.5 text-zinc-400" />,
          onSelect: () => term?.clear(),
        },
      ],
    });
  };

  return (
    <div className="w-full h-full flex flex-col bg-[#0f0f12] relative">

      <div
        className="flex-1 min-h-0 relative overflow-hidden"
        onContextMenu={handleContextMenu}
      >
        <div
          ref={containerRef}
          className="w-full h-full overflow-hidden px-3.5 py-2.5 bg-[#0f0f12]"
        />

        <AnimatePresence>
          {findOpen && (
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.14 }}
              className="absolute top-2.5 right-3.5 z-20 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#18181d] border border-white/[0.1] shadow-2xl"
            >
              <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              <input
                ref={findInputRef}
                value={findQuery}
                onChange={(e) => setFindQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setFindOpen(false);
                    termRef.current?.clearSelection();
                    termRef.current?.focus();
                  } else if (e.key === "Enter" && findMatches.length > 0) {
                    const step = e.shiftKey ? -1 : 1;
                    const nextIdx = (findIndex + step + findMatches.length) % findMatches.length;
                    setFindIndex(nextIdx);
                    focusMatch(findMatches, nextIdx);
                  }
                }}
                placeholder="Rechercher…"
                className="w-40 bg-transparent text-xs text-white placeholder:text-zinc-500 outline-none"
              />
              <span className="text-[11px] text-zinc-500 tabular-nums min-w-[38px] text-right">
                {findQuery
                  ? findMatches.length > 0
                    ? `${findIndex + 1}/${findMatches.length}`
                    : "0/0"
                  : ""}
              </span>
              <button
                type="button"
                disabled={findMatches.length === 0}
                onClick={() => {
                  const nextIdx = (findIndex - 1 + findMatches.length) % findMatches.length;
                  setFindIndex(nextIdx);
                  focusMatch(findMatches, nextIdx);
                }}
                className="p-0.5 rounded text-zinc-400 hover:text-white hover:bg-white/[0.08] disabled:opacity-30 cursor-pointer"
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={findMatches.length === 0}
                onClick={() => {
                  const nextIdx = (findIndex + 1) % findMatches.length;
                  setFindIndex(nextIdx);
                  focusMatch(findMatches, nextIdx);
                }}
                className="p-0.5 rounded text-zinc-400 hover:text-white hover:bg-white/[0.08] disabled:opacity-30 cursor-pointer"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setFindOpen(false);
                  termRef.current?.clearSelection();
                  termRef.current?.focus();
                }}
                className="p-0.5 rounded text-zinc-400 hover:text-white hover:bg-white/[0.08] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {showStatusBar && (host || username) && (
        <div className="h-6 shrink-0 px-3.5 bg-[#111115] border-t border-white/[0.06] flex items-center justify-between text-[11px] text-zinc-400 select-none">
          <div className="flex items-center gap-2 min-w-0">
            <span className="truncate">
              {username ? `${username}@` : ""}
              {host ?? ""}
              {port ? `:${port}` : ""}
            </span>
            {isRoot && (
              <span className="inline-flex items-center gap-1 px-1.5 py-[1px] rounded bg-rose-500/20 border border-rose-500/40 text-[10px] font-semibold text-rose-300 tracking-wide">
                <ShieldAlert className="w-2.5 h-2.5" />
                ROOT
              </span>
            )}
          </div>
          <div className="flex items-center gap-3 tabular-nums shrink-0">
            {rttMs != null ? (
              <span className={rttMs < 60 ? "text-emerald-400" : rttMs < 150 ? "text-amber-400" : "text-rose-400"}>
                {rttMs} ms
              </span>
            ) : (
              <span className="text-zinc-600">— ms</span>
            )}
          </div>
        </div>
      )}

      <ContextMenu menu={ctxMenu} onClose={() => setCtxMenu(null)} />
    </div>
  );
}
