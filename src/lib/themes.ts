import { emit, listen } from "@tauri-apps/api/event";

export type ThemeId =
  | "graphite"
  | "obsidian"
  | "midnight"
  | "slate"
  | "nord"
  | "sepia"
  | "sand"
  | "light";

export interface ThemeDef {
  id: ThemeId;
  name: string;
  subtitle: string;
  kind: "dark" | "light";
  bgSurface: string;
  bgPanel: string;
  bgElevated: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  borderSubtle: string;
  accent: string;
  accentText: string;
  terminalBg: string;
  terminalFg: string;
  terminalCursor: string;
}

export const THEMES: ThemeDef[] = [
  {
    id: "graphite",
    name: "Graphite",
    subtitle: "Sombre par défaut",
    kind: "dark",
    bgSurface: "#0f0f12",
    bgPanel: "#111115",
    bgElevated: "#141418",
    textPrimary: "#f4f4f5",
    textSecondary: "#a1a1aa",
    textMuted: "#71717a",
    borderSubtle: "rgba(255, 255, 255, 0.07)",
    accent: "#ffffff",
    accentText: "#0f0f12",
    terminalBg: "#0f0f12",
    terminalFg: "#e4e4e7",
    terminalCursor: "#ffffff",
  },
  {
    id: "obsidian",
    name: "Obsidian",
    subtitle: "Noir OLED profond",
    kind: "dark",
    bgSurface: "#000000",
    bgPanel: "#09090b",
    bgElevated: "#111114",
    textPrimary: "#fafafa",
    textSecondary: "#a1a1aa",
    textMuted: "#71717a",
    borderSubtle: "rgba(255, 255, 255, 0.09)",
    accent: "#ffffff",
    accentText: "#000000",
    terminalBg: "#000000",
    terminalFg: "#f4f4f5",
    terminalCursor: "#ffffff",
  },
  {
    id: "midnight",
    name: "Midnight",
    subtitle: "Bleu nuit feutré",
    kind: "dark",
    bgSurface: "#0d1117",
    bgPanel: "#11161f",
    bgElevated: "#161c28",
    textPrimary: "#e6edf3",
    textSecondary: "#9aa6b8",
    textMuted: "#6e7a8c",
    borderSubtle: "rgba(180, 200, 255, 0.09)",
    accent: "#e6edf3",
    accentText: "#0d1117",
    terminalBg: "#0d1117",
    terminalFg: "#e6edf3",
    terminalCursor: "#79c0ff",
  },
  {
    id: "slate",
    name: "Ardoise",
    subtitle: "Gris neutre équilibré",
    kind: "dark",
    bgSurface: "#1e2024",
    bgPanel: "#24272c",
    bgElevated: "#2a2e35",
    textPrimary: "#f1f3f5",
    textSecondary: "#b0b6bf",
    textMuted: "#7f8793",
    borderSubtle: "rgba(255, 255, 255, 0.08)",
    accent: "#f1f3f5",
    accentText: "#1e2024",
    terminalBg: "#1e2024",
    terminalFg: "#e9ecef",
    terminalCursor: "#f1f3f5",
  },
  {
    id: "nord",
    name: "Nord",
    subtitle: "Gris-bleu apaisant",
    kind: "dark",
    bgSurface: "#242933",
    bgPanel: "#2a303c",
    bgElevated: "#313847",
    textPrimary: "#eceff4",
    textSecondary: "#b7c0cf",
    textMuted: "#7d889c",
    borderSubtle: "rgba(216, 222, 233, 0.1)",
    accent: "#88c0d0",
    accentText: "#1d222b",
    terminalBg: "#242933",
    terminalFg: "#e5e9f0",
    terminalCursor: "#88c0d0",
  },
  {
    id: "sepia",
    name: "Sépia",
    subtitle: "Papier chaud & encre",
    kind: "light",
    bgSurface: "#f4ecd8",
    bgPanel: "#ece1c7",
    bgElevated: "#fbf5e6",
    textPrimary: "#2e2418",
    textSecondary: "#5e4c36",
    textMuted: "#847056",
    borderSubtle: "rgba(70, 50, 25, 0.12)",
    accent: "#3b2c1a",
    accentText: "#fbf5e6",
    terminalBg: "#f4ecd8",
    terminalFg: "#2e2418",
    terminalCursor: "#3b2c1a",
  },
  {
    id: "sand",
    name: "Sable",
    subtitle: "Beige doux et épuré",
    kind: "light",
    bgSurface: "#f5f1ea",
    bgPanel: "#ece6dc",
    bgElevated: "#fcfaf6",
    textPrimary: "#1f1d1a",
    textSecondary: "#5a544b",
    textMuted: "#827a6f",
    borderSubtle: "rgba(40, 34, 24, 0.1)",
    accent: "#1f1d1a",
    accentText: "#fcfaf6",
    terminalBg: "#f5f1ea",
    terminalFg: "#1f1d1a",
    terminalCursor: "#1f1d1a",
  },
  {
    id: "light",
    name: "Clair",
    subtitle: "Blanc cassé moderne",
    kind: "light",
    bgSurface: "#f6f7f9",
    bgPanel: "#eef0f4",
    bgElevated: "#ffffff",
    textPrimary: "#111318",
    textSecondary: "#4b5262",
    textMuted: "#737b8c",
    borderSubtle: "rgba(15, 20, 30, 0.09)",
    accent: "#111318",
    accentText: "#ffffff",
    terminalBg: "#ffffff",
    terminalFg: "#18181b",
    terminalCursor: "#111318",
  },
];

const STORAGE_KEY = "lucidfs.theme";

export function getThemeById(id: string | null | undefined): ThemeDef {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

export function getStoredThemeId(): ThemeId {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (THEMES.some((t) => t.id === raw)) return raw as ThemeId;
  } catch {

  }
  return "graphite";
}

function commitTheme(theme: ThemeDef, broadcast = true) {
  const root = document.documentElement;
  root.setAttribute("data-theme", theme.id);
  root.style.colorScheme = theme.kind;
  try {
    localStorage.setItem(STORAGE_KEY, theme.id);
  } catch {

  }
  window.dispatchEvent(new CustomEvent("lucidfs-theme-change", { detail: theme }));
  if (broadcast) {
    void emit("lucidfs-theme-updated", { themeId: theme.id }).catch(() => {});
  }
}

export function subscribeToGlobalTheme(): () => void {
  let unlisten: (() => void) | undefined;
  void listen<{ themeId: ThemeId }>("lucidfs-theme-updated", (ev) => {
    const id = ev.payload?.themeId;
    if (!id) return;
    if (document.documentElement.getAttribute("data-theme") === id) return;
    commitTheme(getThemeById(id), false);
  })
    .then((fn) => {
      unlisten = fn;
    })
    .catch(() => {});

  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY && e.newValue) {
      if (document.documentElement.getAttribute("data-theme") === e.newValue) return;
      commitTheme(getThemeById(e.newValue), false);
    }
  };
  window.addEventListener("storage", onStorage);

  return () => {
    unlisten?.();
    window.removeEventListener("storage", onStorage);
  };
}

export function applyTheme(id: ThemeId, origin?: { x: number; y: number }): ThemeDef {
  const theme = getThemeById(id);

  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { ready: Promise<void> };
  };

  if (!origin || typeof doc.startViewTransition !== "function") {
    commitTheme(theme);
    return theme;
  }

  const x = origin.x;
  const y = origin.y;
  const endRadius = Math.hypot(
    Math.max(x, window.innerWidth - x),
    Math.max(y, window.innerHeight - y)
  );

  const transition = doc.startViewTransition(() => {
    commitTheme(theme);
  });

  void transition.ready
    .then(() => {
      document.documentElement.animate(
        {
          clipPath: [
            `circle(0px at ${x}px ${y}px)`,
            `circle(${endRadius}px at ${x}px ${y}px)`,
          ],
        },
        {
          duration: 460,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          pseudoElement: "::view-transition-new(root)",
        }
      );
    })
    .catch(() => {});

  return theme;
}
