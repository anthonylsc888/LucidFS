import { AnimatePresence, motion } from "framer-motion";
import { Check, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  disabled?: boolean;
}

interface SelectProps<T extends string = string> {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  icon?: React.ReactNode;
  className?: string;
  align?: "left" | "right";
  fullWidth?: boolean;
}

export function Select<T extends string = string>({
  value,
  options,
  onChange,
  icon,
  className = "",
  align = "right",
  fullWidth = false,
}: SelectProps<T>) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div
      ref={rootRef}
      className={`relative select-none ${fullWidth ? "block w-full" : "inline-block"} ${className}`}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`${fullWidth ? "w-full justify-between h-9 px-3 rounded-xl bg-white/[0.04] hover:bg-white/[0.07]" : "h-8 px-2.5 rounded-md bg-[#18181d] hover:bg-[#1f1f26]"} border transition-colors flex items-center gap-1.5 text-xs text-zinc-200 cursor-pointer ${
          open ? "border-white/25 text-white" : fullWidth ? "border-white/10" : "border-white/[0.07]"
        }`}
      >
        <span className="flex items-center gap-1.5 min-w-0">
          {icon && <span className="text-zinc-500 shrink-0 flex items-center">{icon}</span>}
          <span className="whitespace-nowrap truncate">{selected?.label}</span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-zinc-500 shrink-0 transition-transform duration-150 ${
            open ? "rotate-180 text-zinc-300" : ""
          }`}
        />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -4, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -3, scale: 0.97 }}
            transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
            className={`absolute top-full mt-1.5 z-50 ${fullWidth ? "w-full" : "min-w-[168px]"} rounded-xl bg-[#18181d]/95 backdrop-blur-xl border border-white/[0.1] shadow-2xl shadow-black/80 p-1 ${
              align === "right" && !fullWidth ? "right-0" : "left-0"
            }`}
          >
            {options.map((opt) => {
              const active = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={opt.disabled}
                  onClick={() => {
                    if (opt.disabled) return;
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left ${
                    opt.disabled
                      ? "text-zinc-600 cursor-not-allowed"
                      : active
                        ? "bg-white/[0.09] text-white font-medium cursor-pointer"
                        : "text-zinc-300 hover:bg-white/[0.06] hover:text-white cursor-pointer"
                  }`}
                >
                  <span className="truncate">{opt.label}</span>
                  {active && <Check className="w-3.5 h-3.5 text-white shrink-0" />}
                </button>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
