import { Check, ChevronDown, Palette } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { DAISYUI_THEMES, useTheme, type DaisyTheme } from "../lib/theme";
import { cn } from "../lib/utils";

interface ThemePickerProps {
  align?: "left" | "right";
  compact?: boolean;
  className?: string;
}

export function ThemePicker({ align = "right", compact = false, className }: ThemePickerProps) {
  const { theme, setTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleOutsideClick(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  function handleSelect(next: DaisyTheme) {
    setTheme(next);
    setOpen(false);
  }

  return (
    <div ref={containerRef} className={cn("relative", className)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="切换主题"
        className={cn(
          "btn btn-ghost btn-sm border border-base-content/10 bg-base-100/80 font-normal capitalize",
          compact ? "px-2.5" : "gap-2 px-3",
        )}
      >
        <Palette className="h-3.5 w-3.5 text-primary" />
        {!compact ? <span className="text-xs font-medium">{theme}</span> : null}
        <ChevronDown
          className={cn("h-3.5 w-3.5 opacity-60 transition-transform", open && "rotate-180")}
        />
      </button>

      {open ? (
        <div
          role="listbox"
          aria-label="选择主题"
          className={cn(
            "absolute top-full z-50 mt-2 w-64 rounded-2xl border border-base-content/10 bg-base-100 p-2 shadow-2xl",
            align === "right" ? "right-0" : "left-0",
          )}
        >
          <div className="mb-1.5 flex items-center justify-between px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-base-content/50">
            <span>主题 ({DAISYUI_THEMES.length})</span>
            <span className="capitalize text-primary">{theme}</span>
          </div>
          <div className="max-h-80 space-y-1 overflow-y-auto pr-0.5">
            {DAISYUI_THEMES.map((item) => {
              const active = item === theme;
              return (
                <button
                  key={item}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => handleSelect(item)}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition hover:bg-base-200",
                    active && "bg-base-200 font-semibold ring-1 ring-primary/40",
                  )}
                >
                  <span className="flex items-center gap-2">
                    <span
                      data-theme={item}
                      className="grid grid-cols-2 gap-0.5 rounded-md border border-base-content/15 bg-base-100 p-1 shadow-xs"
                    >
                      <span className="h-2 w-2 rounded-full bg-base-content" />
                      <span className="h-2 w-2 rounded-full bg-primary" />
                      <span className="h-2 w-2 rounded-full bg-secondary" />
                      <span className="h-2 w-2 rounded-full bg-accent" />
                    </span>
                    <span className="capitalize text-base-content">{item}</span>
                  </span>
                  {active ? <Check className="h-3.5 w-3.5 shrink-0 text-primary" /> : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
