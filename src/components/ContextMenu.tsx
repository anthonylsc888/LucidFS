import { AnimatePresence, motion } from "framer-motion";
import { Check, ChevronRight } from "lucide-react";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

export type ContextMenuItem =
  | {
      type: "separator";
    }
  | {
      type?: "item";
      id: string;
      label: string;
      icon?: React.ReactNode;
      shortcut?: string;
      checked?: boolean;
      keepOpen?: boolean;
      variant?: "default" | "primary" | "danger";
      disabled?: boolean;
      children?: ContextMenuItem[];
      onSelect?: () => void;
    };

export interface ContextMenuState {
  x: number;
  y: number;
  header?: React.ReactNode;
  items: ContextMenuItem[];
}

interface ContextMenuProps {
  menu: ContextMenuState | null;
  onClose: () => void;
}

export function ContextMenu({ menu, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: menu?.x ?? 0, top: menu?.y ?? 0 });
  const [openSubId, setOpenSubId] = useState<string | null>(null);

  useEffect(() => {
    setOpenSubId(null);
  }, [menu]);

  useLayoutEffect(() => {
    if (!menu) return;
    const el = menuRef.current;
    if (!el) {
      setPos({ left: menu.x, top: menu.y });
      return;
    }
    const rect = el.getBoundingClientRect();
    const pad = 10;
    const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxTop = Math.max(pad, window.innerHeight - rect.height - pad);
    setPos({
      left: Math.min(Math.max(menu.x, pad), maxLeft),
      top: Math.min(Math.max(menu.y, pad), maxTop),
    });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (menuRef.current && target && !menuRef.current.contains(target)) {
        onClose();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const handleScroll = () => onClose();

    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKey, true);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", handleScroll);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKey, true);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", handleScroll);
    };
  }, [menu, onClose]);

  return (
    <AnimatePresence>
      {menu && (
        <motion.div
          key="lucid-context-menu"
          ref={menuRef}
          initial={{ opacity: 0, scale: 0.94, y: -4 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.96, y: -2 }}
          transition={{ type: "spring", stiffness: 520, damping: 34, mass: 0.5 }}
          style={{
            left: pos.left,
            top: pos.top,
            transformOrigin: "top left",
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-subtle)",
          }}
          onContextMenu={(e) => e.preventDefault()}
          className="fixed z-[100] w-60 rounded-xl backdrop-blur-xl border shadow-2xl p-1.5 select-none"
        >
          {menu.header && (
            <div
              style={{ borderColor: "var(--border-subtle)" }}
              className="px-2.5 py-2 mb-1 border-b"
            >
              {menu.header}
            </div>
          )}

          {menu.items.map((item, idx) => {
            if (item.type === "separator") {
              return (
                <div
                  key={`sep-${idx}`}
                  style={{ backgroundColor: "var(--border-subtle)" }}
                  className="h-px my-1"
                />
              );
            }

            const variantClass =
              item.variant === "primary"
                ? "font-semibold mb-0.5 hover:opacity-90"
                : item.variant === "danger"
                  ? "text-rose-400 hover:bg-rose-500/15 hover:text-rose-300"
                  : "text-zinc-200 hover:bg-white/[0.08] hover:text-white";

            const primaryStyle =
              item.variant === "primary"
                ? {
                    backgroundColor: "var(--accent)",
                    color: "var(--accent-text)",
                  }
                : undefined;

            const hasChildren = Boolean(item.children && item.children.length > 0);
            const subOpen = hasChildren && openSubId === item.id;
            const openLeft = pos.left + 240 + 210 > window.innerWidth;

            return (
              <div
                key={item.id}
                className="relative"
                onMouseEnter={() => setOpenSubId(hasChildren ? item.id : null)}
              >
                <button
                  type="button"
                  disabled={item.disabled}
                  onClick={() => {
                    if (item.disabled || hasChildren) return;
                    item.onSelect?.();
                    if (!item.keepOpen) onClose();
                  }}
                  style={subOpen ? { backgroundColor: "var(--hover-bg)" } : primaryStyle}
                  className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs transition-colors text-left disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
                    subOpen ? "text-white" : variantClass
                  }`}
                >
                  {item.icon && <span className="shrink-0 flex items-center">{item.icon}</span>}
                  <span className="flex-1 truncate">{item.label}</span>
                  {item.checked !== undefined && (
                    <Check
                      className={`w-3.5 h-3.5 shrink-0 ${
                        item.checked ? "text-white" : "opacity-0"
                      }`}
                    />
                  )}
                  {hasChildren ? (
                    <ChevronRight className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                  ) : item.shortcut ? (
                    <span className="text-[10px] text-zinc-500 shrink-0">{item.shortcut}</span>
                  ) : null}
                </button>

                <AnimatePresence>
                  {subOpen && item.children && (
                    <motion.div
                      initial={{ opacity: 0, scale: 0.96, x: openLeft ? 4 : -4 }}
                      animate={{ opacity: 1, scale: 1, x: 0 }}
                      exit={{ opacity: 0, scale: 0.96 }}
                      transition={{ type: "spring", stiffness: 520, damping: 34, mass: 0.45 }}
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        borderColor: "var(--border-subtle)",
                      }}
                      className={`absolute top-0 ${
                        openLeft ? "right-full mr-1" : "left-full ml-1"
                      } z-[110] w-48 rounded-xl backdrop-blur-xl border shadow-2xl p-1.5`}
                    >
                      {item.children.map((child, cIdx) => {
                        if (child.type === "separator") {
                          return (
                            <div
                              key={`csep-${cIdx}`}
                              style={{ backgroundColor: "var(--border-subtle)" }}
                              className="h-px my-1"
                            />
                          );
                        }
                        return (
                          <button
                            key={child.id}
                            type="button"
                            disabled={child.disabled}
                            onClick={() => {
                              if (child.disabled) return;
                              child.onSelect?.();
                              if (!child.keepOpen) onClose();
                            }}
                            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs text-zinc-200 hover:bg-white/[0.08] hover:text-white transition-colors text-left cursor-pointer"
                          >
                            {child.icon && (
                              <span className="shrink-0 flex items-center">{child.icon}</span>
                            )}
                            <span className="flex-1 truncate">{child.label}</span>
                          </button>
                        );
                      })}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
