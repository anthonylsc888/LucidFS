import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { sql } from "@codemirror/lang-sql";
import { xml } from "@codemirror/lang-xml";
import { yaml } from "@codemirror/lang-yaml";
import type { Extension } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView } from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { save } from "@tauri-apps/plugin-dialog";
import CodeMirror from "@uiw/react-codemirror";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowDownToLine,
  CheckSquare,
  ClipboardPaste,
  Copy,
  FileDown,
  Loader2,
  Minus,
  Redo2,
  RefreshCw,
  Replace,
  Save,
  Scissors,
  Search,
  Square,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactDOM from "react-dom/client";
import { FileIcon, prefetchShellIcons } from "./components/FileIcon";
import { LucidLogo } from "./components/LucidLogo";
import { disableBrowserFeatures } from "./lib/lockdown";
import {
  applyTheme,
  getStoredThemeId,
  getThemeById,
  subscribeToGlobalTheme,
  type ThemeDef,
} from "./lib/themes";
import "./index.css";

disableBrowserFeatures();
applyTheme(getStoredThemeId());
subscribeToGlobalTheme();

type Encoding = "UTF-8" | "UTF-8 BOM" | "Windows-1252" | "ISO-8859-1" | "UTF-16 LE";

const ENCODING_OPTIONS: { value: Encoding; label: string }[] = [
  { value: "UTF-8", label: "UTF-8" },
  { value: "UTF-8 BOM", label: "UTF-8 (BOM)" },
  { value: "Windows-1252", label: "Windows-1252" },
  { value: "ISO-8859-1", label: "ISO-8859-1" },
  { value: "UTF-16 LE", label: "UTF-16 LE" },
];

function detectLanguage(fileName: string): { label: string; ext: Extension | null } {
  const lower = fileName.toLowerCase();
  const dot = lower.lastIndexOf(".");
  const ext = dot > 0 ? lower.slice(dot + 1) : "";

  switch (ext) {
    case "js":
    case "mjs":
    case "cjs":
      return { label: "JavaScript", ext: javascript() };
    case "jsx":
      return { label: "JSX", ext: javascript({ jsx: true }) };
    case "ts":
      return { label: "TypeScript", ext: javascript({ typescript: true }) };
    case "tsx":
      return { label: "TSX", ext: javascript({ jsx: true, typescript: true }) };
    case "json":
    case "jsonc":
      return { label: "JSON", ext: json() };
    case "html":
    case "htm":
      return { label: "HTML", ext: html() };
    case "css":
    case "scss":
    case "sass":
      return { label: "CSS", ext: css() };
    case "py":
      return { label: "Python", ext: python() };
    case "rs":
      return { label: "Rust", ext: rust() };
    case "yml":
    case "yaml":
      return { label: "YAML", ext: yaml() };
    case "sql":
      return { label: "SQL", ext: sql() };
    case "xml":
    case "svg":
      return { label: "XML", ext: xml() };
    case "md":
    case "markdown":
      return { label: "Markdown", ext: markdown() };
    default:
      return { label: "Texte brut", ext: null };
  }
}

const lucidTheme = EditorView.theme(
  {
    "&": {
      height: "100%",
      backgroundColor: "var(--bg-surface) !important",
      color: "var(--text-primary)",
      fontSize: "12.5px",
    },
    ".cm-scroller": {
      overflow: "auto",
      backgroundColor: "var(--bg-surface) !important",
      fontFamily: '"Cascadia Code", "JetBrains Mono", Consolas, ui-monospace, monospace',
      lineHeight: "1.6",
    },
    ".cm-content": {
      padding: "12px 0",
    },
    ".cm-gutters": {
      backgroundColor: "var(--bg-surface) !important",
      color: "var(--text-muted)",
      borderRight: "1px solid var(--border-subtle)",
      paddingLeft: "6px",
      paddingRight: "6px",
    },
    ".cm-activeLine": {
      backgroundColor: "var(--hover-bg)",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "transparent",
      color: "#e4e4e7",
    },
    ".cm-cursor, .cm-dropCursor": {
      borderLeftColor: "#ffffff",
    },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
      backgroundColor: "rgba(255,255,255,0.16) !important",
    },
  },
  { dark: true }
);

function ToolbarButton({
  title,
  onClick,
  disabled,
  active,
  children,
}: {
  title: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  children: React.ReactNode;
}) {
  return (
    <motion.button
      type="button"
      whileTap={disabled ? undefined : { scale: 0.9 }}
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`p-1.5 rounded-md transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-default ${
        active
          ? "bg-white/[0.12] text-white"
          : "text-zinc-400 hover:text-white hover:bg-white/[0.07]"
      }`}
    >
      {children}
    </motion.button>
  );
}

function EditorApp() {
  const params = new URLSearchParams(window.location.search);
  const sessionId = params.get("sessionId") ?? "";
  const remotePath = params.get("path") ?? "";
  const fileName = params.get("name") ?? "Sans titre";

  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [history, setHistory] = useState<string[]>([""]);
  const [historyIdx, setHistoryIdx] = useState(0);

  const [encoding, setEncoding] = useState<Encoding>("UTF-8");
  const [encOpen, setEncOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);
  const [activeTheme, setActiveTheme] = useState<ThemeDef>(() =>
    getThemeById(getStoredThemeId())
  );

  useEffect(() => {
    const onTheme = (ev: Event) => {
      const next = (ev as CustomEvent<ThemeDef>).detail;
      if (next) setActiveTheme(next);
    };
    window.addEventListener("lucidfs-theme-change", onTheme);
    return () => window.removeEventListener("lucidfs-theme-change", onTheme);
  }, []);
  const [shellIcons, setShellIcons] = useState<Map<string, string>>(() => new Map());

  const [findOpen, setFindOpen] = useState(false);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [gotoOpen, setGotoOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceQuery, setReplaceQuery] = useState("");
  const [gotoLine, setGotoLine] = useState("");

  const viewRef = useRef<EditorView | null>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const gotoInputRef = useRef<HTMLInputElement>(null);
  const appWindow = getCurrentWindow();

  const langInfo = useMemo(() => detectLanguage(fileName), [fileName]);
  const extensions = useMemo<Extension[]>(() => {
    const list: Extension[] = [lucidTheme];
    if (langInfo.ext) list.push(langInfo.ext);
    return list;
  }, [langInfo]);

  const isDirty = content !== savedContent;
  const isDirtyRef = useRef(isDirty);
  useEffect(() => {
    isDirtyRef.current = isDirty;
  }, [isDirty]);

  const requestClose = useCallback(() => {
    if (isDirtyRef.current) {
      void invoke("play_windows_beep").catch(() => {});
      setConfirmCloseOpen(true);
    } else {
      void appWindow.destroy();
    }
  }, [appWindow]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void appWindow
      .onCloseRequested((event) => {
        if (isDirtyRef.current) {
          event.preventDefault();
          void invoke("play_windows_beep").catch(() => {});
          setConfirmCloseOpen(true);
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      if (unlisten) unlisten();
    };
  }, [appWindow]);
  const canUndo = historyIdx > 0;
  const canRedo = historyIdx < history.length - 1;

  const flashStatus = useCallback((msg: string) => {
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg((cur) => (cur === msg ? null : cur)), 2200);
  }, []);

  const pushHistory = useCallback(
    (next: string) => {
      setContent(next);
      setHistory((prev) => {
        const sliced = prev.slice(0, historyIdx + 1);
        sliced.push(next);
        if (sliced.length > 200) sliced.shift();
        setHistoryIdx(sliced.length - 1);
        return sliced;
      });
    },
    [historyIdx]
  );

  const loadFile = useCallback(async () => {
    if (!sessionId || !remotePath) {
      setError("Paramètres de fichier manquants");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const text = await invoke<string>("read_remote_text", { sessionId, remotePath });
      setContent(text);
      setSavedContent(text);
      setHistory([text]);
      setHistoryIdx(0);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [sessionId, remotePath]);

  useEffect(() => {
    void appWindow.isMaximized().then(setIsMaximized).catch(() => {});
    let unlisten: (() => void) | undefined;
    void appWindow
      .onResized(() => {
        void appWindow.isMaximized().then(setIsMaximized).catch(() => {});
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      if (unlisten) unlisten();
    };
  }, [appWindow]);

  useEffect(() => {
    void prefetchShellIcons([{ name: fileName, kind: "file" }]).then(setShellIcons);
    void loadFile();
  }, [fileName, loadFile]);

  const handleSave = useCallback(async () => {
    if (!sessionId || saving || loading || error) return;
    setSaving(true);
    try {
      await invoke("write_remote_text", { sessionId, remotePath, content });
      setSavedContent(content);
      flashStatus("Enregistré");
    } catch (err) {
      flashStatus(`Erreur : ${String(err)}`);
    } finally {
      setSaving(false);
    }
  }, [sessionId, remotePath, content, saving, loading, error, flashStatus]);

  const handleSaveAs = useCallback(async () => {
    if (!sessionId || loading || error) return;
    const chosen = await save({ defaultPath: fileName, title: "Enregistrer sous…" });
    if (!chosen) return;
    try {
      await invoke("transfer_file", {
        direction: "download",
        sessionId,
        localPath: chosen,
        remotePath,
      });
      flashStatus("Copie enregistrée");
    } catch (err) {
      flashStatus(`Erreur : ${String(err)}`);
    }
  }, [sessionId, fileName, remotePath, loading, error, flashStatus]);

  const handleUndo = useCallback(() => {
    if (!canUndo) return;
    const idx = historyIdx - 1;
    setHistoryIdx(idx);
    setContent(history[idx]);
  }, [canUndo, historyIdx, history]);

  const handleRedo = useCallback(() => {
    if (!canRedo) return;
    const idx = historyIdx + 1;
    setHistoryIdx(idx);
    setContent(history[idx]);
  }, [canRedo, historyIdx, history]);

  const handleCopy = () => {
    const view = viewRef.current;
    if (!view) return;
    const sel = view.state.selection.main;
    const text = view.state.sliceDoc(sel.from, sel.to);
    if (text) {
      void navigator.clipboard?.writeText(text);
      flashStatus("Copié");
    }
  };

  const handleCut = () => {
    const view = viewRef.current;
    if (!view) return;
    const sel = view.state.selection.main;
    if (sel.empty) return;
    void navigator.clipboard?.writeText(view.state.sliceDoc(sel.from, sel.to));
    view.dispatch({ changes: { from: sel.from, to: sel.to, insert: "" } });
    view.focus();
  };

  const handlePaste = async () => {
    const view = viewRef.current;
    if (!view) return;
    try {
      const clip = await navigator.clipboard.readText();
      const sel = view.state.selection.main;
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: clip },
        selection: { anchor: sel.from + clip.length },
      });
      view.focus();
    } catch {

    }
  };

  const handleDeleteSelection = () => {
    const view = viewRef.current;
    if (!view) return;
    const sel = view.state.selection.main;
    if (sel.empty) return;
    view.dispatch({ changes: { from: sel.from, to: sel.to, insert: "" } });
    view.focus();
  };

  const handleSelectAll = () => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    view.focus();
  };

  const handleFindNext = () => {
    const view = viewRef.current;
    if (!view || !findQuery) return;
    const doc = view.state.doc.toString();
    const from = view.state.selection.main.to;
    const lower = doc.toLowerCase();
    const q = findQuery.toLowerCase();
    let idx = lower.indexOf(q, from);
    if (idx === -1) idx = lower.indexOf(q, 0);
    if (idx === -1) {
      flashStatus("Aucune occurrence");
      return;
    }
    view.dispatch({
      selection: { anchor: idx, head: idx + findQuery.length },
      scrollIntoView: true,
    });
    view.focus();
  };

  const handleReplaceAll = () => {
    if (!findQuery) return;
    const parts = content.split(findQuery);
    if (parts.length <= 1) {
      flashStatus("Aucune occurrence");
      return;
    }
    pushHistory(parts.join(replaceQuery));
    flashStatus(`${parts.length - 1} remplacement${parts.length - 1 > 1 ? "s" : ""}`);
  };

  const handleGotoSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const view = viewRef.current;
    const target = parseInt(gotoLine, 10);
    if (!view || Number.isNaN(target) || target < 1) return;
    const clamped = Math.min(target, view.state.doc.lines);
    const line = view.state.doc.line(clamped);
    view.dispatch({
      selection: { anchor: line.from },
      scrollIntoView: true,
    });
    view.focus();
    setGotoOpen(false);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (ctrl && e.shiftKey && key === "s") {
        e.preventDefault();
        e.stopPropagation();
        void handleSaveAs();
      } else if (ctrl && key === "s") {
        e.preventDefault();
        e.stopPropagation();
        void handleSave();
      } else if (ctrl && key === "f") {
        e.preventDefault();
        e.stopPropagation();
        setFindOpen(true);
        setReplaceOpen(false);
        setGotoOpen(false);
        setTimeout(() => findInputRef.current?.focus(), 20);
      } else if (ctrl && key === "h") {
        e.preventDefault();
        e.stopPropagation();
        setFindOpen(true);
        setReplaceOpen(true);
        setGotoOpen(false);
        setTimeout(() => findInputRef.current?.focus(), 20);
      } else if (ctrl && key === "g") {
        e.preventDefault();
        e.stopPropagation();
        setGotoOpen((v) => !v);
        setTimeout(() => gotoInputRef.current?.focus(), 20);
      } else if (ctrl && key === "z" && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        handleUndo();
      } else if (ctrl && (key === "y" || (e.shiftKey && key === "z"))) {
        e.preventDefault();
        e.stopPropagation();
        handleRedo();
      } else if (e.key === "F5") {
        e.preventDefault();
        e.stopPropagation();
        void loadFile();
      } else if (e.key === "Escape") {
        setFindOpen(false);
        setReplaceOpen(false);
        setGotoOpen(false);
        setEncOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [handleSave, handleSaveAs, handleUndo, handleRedo, loadFile]);

  const lineCount = useMemo(() => content.split("\n").length, [content]);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0f0f12] text-zinc-100 overflow-hidden">

      <header
        data-tauri-drag-region
        className="h-10 shrink-0 pl-4 pr-0 bg-[#141418] flex items-center justify-between select-none"
      >
        <div data-tauri-drag-region className="flex items-center gap-2.5 min-w-0">
          <LucidLogo className="w-5 h-5 pointer-events-none shrink-0" />
          <FileIcon name={fileName} kind="file" icons={shellIcons} className="w-4 h-4 shrink-0" />
          <span
            data-tauri-drag-region
            className="text-[13px] font-semibold text-white truncate pointer-events-none"
          >
            {fileName}
          </span>
          {isDirty && (
            <span
              className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
              title="Modifications non enregistrées"
            />
          )}
          <span
            data-tauri-drag-region
            className="text-[11px] text-zinc-500 truncate hidden md:inline pointer-events-none"
          >
            {remotePath}
          </span>
        </div>

        <div data-tauri-drag-region className="flex-1 h-full" />

        <div className="flex items-center h-full">
          <button
            onClick={() => void appWindow.minimize()}
            title="Réduire"
            className="w-11 h-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => void appWindow.toggleMaximize()}
            title={isMaximized ? "Restaurer" : "Agrandir"}
            className="w-11 h-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            {isMaximized ? <Copy className="w-3 h-3" /> : <Square className="w-3 h-3" />}
          </button>
          <button
            onClick={requestClose}
            title="Fermer"
            className="w-11 h-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-rose-600 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      <div className="h-10 shrink-0 px-3 bg-[#111115] border-b border-white/[0.06] flex items-center gap-0.5 select-none">
        <ToolbarButton
          title="Enregistrer (Ctrl+S)"
          onClick={() => void handleSave()}
          disabled={saving || loading || Boolean(error) || !isDirty}
          active={isDirty}
        >
          <Save className="w-3.5 h-3.5" />
        </ToolbarButton>
        <ToolbarButton
          title="Enregistrer sous… (Ctrl+Shift+S)"
          onClick={() => void handleSaveAs()}
          disabled={loading || Boolean(error)}
        >
          <FileDown className="w-3.5 h-3.5" />
        </ToolbarButton>
        <ToolbarButton title="Recharger (F5)" onClick={() => void loadFile()}>
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
        </ToolbarButton>

        <div className="w-px h-4 bg-white/[0.07] mx-1.5" />

        <ToolbarButton title="Annuler (Ctrl+Z)" onClick={handleUndo} disabled={!canUndo}>
          <Undo2 className="w-3.5 h-3.5" />
        </ToolbarButton>
        <ToolbarButton title="Refaire (Ctrl+Y)" onClick={handleRedo} disabled={!canRedo}>
          <Redo2 className="w-3.5 h-3.5" />
        </ToolbarButton>

        <div className="w-px h-4 bg-white/[0.07] mx-1.5" />

        <ToolbarButton title="Couper (Ctrl+X)" onClick={handleCut}>
          <Scissors className="w-3.5 h-3.5" />
        </ToolbarButton>
        <ToolbarButton title="Copier (Ctrl+C)" onClick={handleCopy}>
          <Copy className="w-3.5 h-3.5" />
        </ToolbarButton>
        <ToolbarButton title="Coller (Ctrl+V)" onClick={() => void handlePaste()}>
          <ClipboardPaste className="w-3.5 h-3.5" />
        </ToolbarButton>
        <ToolbarButton title="Effacer la sélection (Suppr)" onClick={handleDeleteSelection}>
          <Trash2 className="w-3.5 h-3.5" />
        </ToolbarButton>
        <ToolbarButton title="Tout sélectionner (Ctrl+A)" onClick={handleSelectAll}>
          <CheckSquare className="w-3.5 h-3.5" />
        </ToolbarButton>

        <div className="w-px h-4 bg-white/[0.07] mx-1.5" />

        <ToolbarButton
          title="Rechercher (Ctrl+F)"
          active={findOpen && !replaceOpen}
          onClick={() => {
            setFindOpen((v) => !v || replaceOpen);
            setReplaceOpen(false);
            setGotoOpen(false);
            setTimeout(() => findInputRef.current?.focus(), 20);
          }}
        >
          <Search className="w-3.5 h-3.5" />
        </ToolbarButton>
        <ToolbarButton
          title="Remplacer (Ctrl+H)"
          active={replaceOpen}
          onClick={() => {
            setFindOpen(true);
            setReplaceOpen((v) => !v);
            setGotoOpen(false);
            setTimeout(() => findInputRef.current?.focus(), 20);
          }}
        >
          <Replace className="w-3.5 h-3.5" />
        </ToolbarButton>
        <ToolbarButton
          title="Aller à la ligne (Ctrl+G)"
          active={gotoOpen}
          onClick={() => {
            setGotoOpen((v) => !v);
            setFindOpen(false);
            setReplaceOpen(false);
            setTimeout(() => gotoInputRef.current?.focus(), 20);
          }}
        >
          <ArrowDownToLine className="w-3.5 h-3.5" />
        </ToolbarButton>

        <div className="w-px h-4 bg-white/[0.07] mx-1.5" />

        <div className="relative">
          <button
            type="button"
            onClick={() => setEncOpen((v) => !v)}
            title="Encodage"
            className="h-7 px-2 rounded-md text-[11.5px] font-medium text-zinc-400 hover:text-white hover:bg-white/[0.07] transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <span>{encoding}</span>
          </button>
          <AnimatePresence>
            {encOpen && (
              <motion.div
                initial={{ opacity: 0, y: -3, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -2, scale: 0.97 }}
                transition={{ duration: 0.12 }}
                className="absolute top-full left-0 mt-1 z-50 min-w-[140px] rounded-xl bg-[#18181d]/95 backdrop-blur-xl border border-white/[0.1] shadow-2xl p-1"
              >
                {ENCODING_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setEncoding(opt.value);
                      setEncOpen(false);
                      flashStatus(`Encodage : ${opt.value}`);
                    }}
                    className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer ${
                      encoding === opt.value
                        ? "bg-white/[0.1] text-white font-medium"
                        : "text-zinc-300 hover:bg-white/[0.06] hover:text-white"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      <AnimatePresence initial={false}>
        {findOpen && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="overflow-hidden bg-[#141418] border-b border-white/[0.06]"
          >
            <div className="px-3 py-2 flex flex-wrap items-center gap-2 text-xs">
              <input
                ref={findInputRef}
                value={findQuery}
                onChange={(e) => setFindQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleFindNext()}
                placeholder="Rechercher…"
                className="w-56 px-2.5 py-1 rounded-md bg-white/[0.04] border border-white/10 text-white outline-none focus:border-indigo-400"
              />
              <button
                type="button"
                onClick={handleFindNext}
                className="px-2.5 py-1 rounded-md bg-white/[0.07] hover:bg-white/[0.12] text-zinc-200 cursor-pointer"
              >
                Suivant
              </button>
              {replaceOpen && (
                <>
                  <input
                    value={replaceQuery}
                    onChange={(e) => setReplaceQuery(e.target.value)}
                    placeholder="Remplacer par…"
                    className="w-56 px-2.5 py-1 rounded-md bg-white/[0.04] border border-white/10 text-white outline-none focus:border-indigo-400"
                  />
                  <button
                    type="button"
                    onClick={handleReplaceAll}
                    className="px-2.5 py-1 rounded-md bg-white hover:bg-zinc-200 text-[#0f0f12] font-medium cursor-pointer"
                  >
                    Tout remplacer
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  setFindOpen(false);
                  setReplaceOpen(false);
                }}
                className="ml-auto p-1 rounded hover:bg-white/10 text-zinc-400 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {gotoOpen && (
          <motion.form
            onSubmit={handleGotoSubmit}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="overflow-hidden bg-[#141418] border-b border-white/[0.06]"
          >
            <div className="px-3 py-2 flex items-center gap-2 text-xs">
              <span className="text-zinc-400">Aller à la ligne :</span>
              <input
                ref={gotoInputRef}
                type="number"
                min={1}
                max={lineCount}
                value={gotoLine}
                onChange={(e) => setGotoLine(e.target.value)}
                placeholder={`1–${lineCount}`}
                className="w-28 px-2.5 py-1 rounded-md bg-white/[0.04] border border-white/10 text-white outline-none focus:border-indigo-400"
              />
              <button
                type="submit"
                className="px-2.5 py-1 rounded-md bg-white hover:bg-zinc-200 text-[#0f0f12] font-medium cursor-pointer"
              >
                Aller
              </button>
              <button
                type="button"
                onClick={() => setGotoOpen(false)}
                className="ml-auto p-1 rounded hover:bg-white/10 text-zinc-400 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </motion.form>
        )}
      </AnimatePresence>

      <div className="flex-1 min-h-0 bg-[#0f0f12] overflow-hidden">
        {loading ? (
          <div className="h-full flex items-center justify-center gap-2 text-xs text-zinc-400">
            <Loader2 className="w-4 h-4 animate-spin text-zinc-300" />
            <span>Chargement du fichier…</span>
          </div>
        ) : error ? (
          <div className="h-full flex items-center justify-center p-6 text-xs text-rose-400 text-center">
            {error}
          </div>
        ) : (
          <CodeMirror
            value={content}
            height="100%"
            theme={activeTheme.kind === "dark" ? oneDark : "light"}
            extensions={extensions}
            onCreateEditor={(view) => {
              viewRef.current = view;
            }}
            onChange={(value) => pushHistory(value)}
            basicSetup={{
              lineNumbers: true,
              highlightActiveLineGutter: true,
              highlightActiveLine: true,
              foldGutter: true,
              bracketMatching: true,
              closeBrackets: true,
              autocompletion: false,
              indentOnInput: true,
              searchKeymap: false,
              history: false,
            }}
            className="h-full"
          />
        )}
      </div>

      <footer className="h-7 shrink-0 px-4 bg-[#111115] border-t border-white/[0.06] flex items-center justify-between text-[11px] text-zinc-500 tabular-nums">
        <span>
          {lineCount} lignes • {content.length.toLocaleString("fr-FR")} caractères
        </span>
        <span className={statusMsg ? "text-emerald-400" : ""}>
          {statusMsg ?? `${langInfo.label} · ${encoding}`}
        </span>
      </footer>

      <AnimatePresence>
        {confirmCloseOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={() => void invoke("play_windows_beep").catch(() => {})}
          >
            <motion.div
              initial={{ opacity: 0, y: 10, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, scale: 0.98 }}
              transition={{ duration: 0.16, ease: "easeOut" }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-2xl bg-[#141418] border border-white/[0.09] shadow-2xl overflow-hidden flex flex-col"
            >
              <div className="h-11 px-4 flex items-center justify-between bg-[#111115]">
                <span className="text-[13px] font-semibold text-white">
                  Modifications non enregistrées
                </span>
                <button
                  type="button"
                  onClick={() => setConfirmCloseOpen(false)}
                  className="p-1.5 rounded-full hover:bg-white/10 text-zinc-400 hover:text-white transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-5 text-xs text-zinc-300 leading-relaxed">
                Le fichier <span className="text-white font-medium">{fileName}</span> contient des
                modifications non enregistrées. Que veux-tu faire ?
              </div>
              <div className="px-4 py-3 bg-[#111115] flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmCloseOpen(false)}
                  className="px-3.5 py-2 rounded-lg text-xs font-medium text-zinc-300 hover:bg-white/[0.06] transition-colors cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  onClick={() => void appWindow.destroy()}
                  className="px-3.5 py-2 rounded-lg text-xs font-medium text-rose-300 hover:text-rose-200 hover:bg-rose-500/15 transition-colors cursor-pointer"
                >
                  Quitter sans enregistrer
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void (async () => {
                      await handleSave();
                      await appWindow.destroy();
                    })();
                  }}
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-white hover:bg-zinc-200 text-[#0f0f12] transition-colors cursor-pointer"
                >
                  Enregistrer et quitter
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <EditorApp />
  </React.StrictMode>
);
