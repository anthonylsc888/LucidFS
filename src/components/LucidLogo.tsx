import { useEffect, useState } from "react";
import { getStoredThemeId, getThemeById, type ThemeDef } from "../lib/themes";

interface LucidLogoProps {
  className?: string;
}

export function LucidLogo({ className = "w-5 h-5" }: LucidLogoProps) {
  const [isLight, setIsLight] = useState(
    () => getThemeById(getStoredThemeId()).kind === "light"
  );

  useEffect(() => {
    const onTheme = (ev: Event) => {
      const next = (ev as CustomEvent<ThemeDef>).detail;
      if (next) setIsLight(next.kind === "light");
    };
    window.addEventListener("lucidfs-theme-change", onTheme);
    return () => window.removeEventListener("lucidfs-theme-change", onTheme);
  }, []);

  const idPrefix = isLight ? "lp-l" : "lp-d";

  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-label="LucidFS"
    >
      <defs>
        {isLight ? (
          <>
            <linearGradient id={`${idPrefix}-left`} x1="10" y1="8" x2="24" y2="40" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#1e293b" stopOpacity="0.92" />
              <stop offset="55%" stopColor="#334155" stopOpacity="0.72" />
              <stop offset="100%" stopColor="#475569" stopOpacity="0.45" />
            </linearGradient>

            <linearGradient id={`${idPrefix}-right`} x1="24" y1="6" x2="40" y2="38" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#475569" stopOpacity="0.68" />
              <stop offset="50%" stopColor="#6366f1" stopOpacity="0.34" />
              <stop offset="100%" stopColor="#0f172a" stopOpacity="0.38" />
            </linearGradient>

            <linearGradient id={`${idPrefix}-base`} x1="8" y1="36" x2="40" y2="36" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.32" />
              <stop offset="50%" stopColor="#1e293b" stopOpacity="0.48" />
              <stop offset="100%" stopColor="#7c3aed" stopOpacity="0.3" />
            </linearGradient>

            <linearGradient id={`${idPrefix}-edge`} x1="24" y1="4" x2="24" y2="42" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#0f172a" stopOpacity="0.9" />
              <stop offset="60%" stopColor="#1e293b" stopOpacity="0.65" />
              <stop offset="100%" stopColor="#334155" stopOpacity="0.45" />
            </linearGradient>

            <radialGradient id={`${idPrefix}-glow`} cx="50%" cy="32%" r="52%">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0.45" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
            </radialGradient>
          </>
        ) : (
          <>
            <linearGradient id={`${idPrefix}-left`} x1="10" y1="8" x2="24" y2="40" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0.95" />
              <stop offset="55%" stopColor="#dbe4ff" stopOpacity="0.58" />
              <stop offset="100%" stopColor="#94a3b8" stopOpacity="0.28" />
            </linearGradient>

            <linearGradient id={`${idPrefix}-right`} x1="24" y1="6" x2="40" y2="38" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#e2e8f0" stopOpacity="0.72" />
              <stop offset="50%" stopColor="#a5b4fc" stopOpacity="0.34" />
              <stop offset="100%" stopColor="#334155" stopOpacity="0.22" />
            </linearGradient>

            <linearGradient id={`${idPrefix}-base`} x1="8" y1="36" x2="40" y2="36" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#93c5fd" stopOpacity="0.28" />
              <stop offset="50%" stopColor="#f8fafc" stopOpacity="0.52" />
              <stop offset="100%" stopColor="#c4b5fd" stopOpacity="0.28" />
            </linearGradient>

            <linearGradient id={`${idPrefix}-edge`} x1="24" y1="4" x2="24" y2="42" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="1" />
              <stop offset="60%" stopColor="#ffffff" stopOpacity="0.55" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0.2" />
            </linearGradient>

            <radialGradient id={`${idPrefix}-glow`} cx="50%" cy="32%" r="52%">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0.7" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
            </radialGradient>
          </>
        )}
      </defs>

      <path d="M24 5.5L6.5 36.5L24 31.5V5.5Z" fill={`url(#${idPrefix}-left)`} />

      <path d="M24 5.5L41.5 36.5L24 31.5V5.5Z" fill={`url(#${idPrefix}-right)`} />

      <path
        d="M6.5 36.5L24 41.5L41.5 36.5L24 31.5L6.5 36.5Z"
        fill={`url(#${idPrefix}-base)`}
      />

      <path
        d="M24 5.5L13.5 34.4L24 31.5V5.5Z"
        fill={`url(#${idPrefix}-glow)`}
        opacity="0.55"
      />

      <path
        d="M24 5.5L6.5 36.5L24 41.5L41.5 36.5L24 5.5Z"
        stroke={`url(#${idPrefix}-edge)`}
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
      <path
        d="M24 5.5V31.5M24 31.5L6.5 36.5M24 31.5L41.5 36.5"
        stroke={isLight ? "rgba(15,23,42,0.45)" : "rgba(255,255,255,0.62)"}
        strokeWidth="1"
        strokeLinejoin="round"
      />
    </svg>
  );
}
