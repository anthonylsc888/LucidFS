import { emit, listen } from "@tauri-apps/api/event";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { de } from "../locales/de";
import { en, type TranslationKey, type Translations } from "../locales/en";
import { es } from "../locales/es";
import { fr } from "../locales/fr";
import { it } from "../locales/it";
import { ja } from "../locales/ja";
import { pt } from "../locales/pt";
import { zh } from "../locales/zh";

export type LocaleId = "en" | "fr" | "es" | "de" | "pt" | "it" | "ja" | "zh";

export interface LocaleOption {
  id: LocaleId;
  label: string;
}

export const LOCALES: LocaleOption[] = [
  { id: "en", label: "English" },
  { id: "fr", label: "Français" },
  { id: "es", label: "Español" },
  { id: "de", label: "Deutsch" },
  { id: "pt", label: "Português" },
  { id: "it", label: "Italiano" },
  { id: "ja", label: "日本語" },
  { id: "zh", label: "简体中文" },
];

const DICTIONARIES: Record<LocaleId, Translations> = {
  en,
  fr,
  es,
  de,
  pt,
  it,
  ja,
  zh,
};

const VALID_LOCALES = new Set<LocaleId>(["en", "fr", "es", "de", "pt", "it", "ja", "zh"]);
const STORAGE_KEY = "lucidfs.locale";
const EVENT_NAME = "lucidfs-locale-updated";

export function getStoredLocale(): LocaleId {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY) as LocaleId | null;
    if (raw && VALID_LOCALES.has(raw)) return raw;
  } catch {}
  return "en";
}

function interpolate(
  template: string,
  vars?: Record<string, string | number>
): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, k) =>
    vars[k] !== undefined ? String(vars[k]) : `{${k}}`
  );
}

let activeLocale: LocaleId = typeof window !== "undefined" ? getStoredLocale() : "en";

export function t(
  key: TranslationKey,
  vars?: Record<string, string | number>
): string {
  const dict = DICTIONARIES[activeLocale] ?? en;
  const raw = dict[key] ?? en[key] ?? key;
  return interpolate(raw, vars);
}

export function applyLocale(locale: LocaleId, broadcast = true): void {
  activeLocale = locale;
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, locale);
  } catch {}
  if (broadcast && typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    void emit(EVENT_NAME, locale).catch(() => {});
  }
}

interface I18nContextValue {
  locale: LocaleId;
  setLocale: (locale: LocaleId) => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nContextValue>({
  locale: "en",
  setLocale: () => {},
  t,
});

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<LocaleId>(() => getStoredLocale());

  useEffect(() => {
    activeLocale = locale;
    if (typeof document !== "undefined") {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    let unlisten: (() => void) | undefined;
    void listen<LocaleId>(EVENT_NAME, (ev) => {
      if (VALID_LOCALES.has(ev.payload)) {
        activeLocale = ev.payload;
        setLocaleState(ev.payload);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const setLocale = useCallback((next: LocaleId) => {
    applyLocale(next, true);
    setLocaleState(next);
  }, []);

  const translate = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number>) => {
      const dict = DICTIONARIES[locale] ?? en;
      const raw = dict[key] ?? en[key] ?? key;
      return interpolate(raw, vars);
    },
    [locale]
  );

  return (
    <I18nContext.Provider value={{ locale, setLocale, t: translate }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
