import { emit, listen } from "@tauri-apps/api/event";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { en, type TranslationKey, type Translations } from "../locales/en";
import { fr } from "../locales/fr";

export type LocaleId = "en" | "fr";

export interface LocaleOption {
  id: LocaleId;
  label: string;
}

export const LOCALES: LocaleOption[] = [
  { id: "en", label: "English" },
  { id: "fr", label: "Français" },
];

const DICTIONARIES: Record<LocaleId, Translations> = { en, fr };
const STORAGE_KEY = "lucidfs.locale";
const EVENT_NAME = "lucidfs-locale-updated";

export function getStoredLocale(): LocaleId {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === "fr" || raw === "en") return raw;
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
      if (ev.payload === "en" || ev.payload === "fr") {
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
