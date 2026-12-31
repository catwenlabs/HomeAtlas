import { useSyncExternalStore } from "react";

export const DAISYUI_THEMES = [
  "light",
  "dark",
  "cupcake",
  "bumblebee",
  "emerald",
  "corporate",
  "synthwave",
  "retro",
  "cyberpunk",
  "valentine",
  "halloween",
  "garden",
  "forest",
  "aqua",
  "lofi",
  "pastel",
  "fantasy",
  "wireframe",
  "black",
  "luxury",
  "dracula",
  "cmyk",
  "autumn",
  "business",
  "acid",
  "lemonade",
  "night",
  "coffee",
  "winter",
  "dim",
  "nord",
  "sunset",
  "caramellatte",
  "abyss",
  "silk",
] as const;

export type DaisyTheme = (typeof DAISYUI_THEMES)[number];

export const THEME_STORAGE_KEY = "homeatlas-theme";

const THEME_SET = new Set<string>(DAISYUI_THEMES);

export function isValidTheme(value: unknown): value is DaisyTheme {
  return typeof value === "string" && THEME_SET.has(value);
}

export function getInitialTheme(): DaisyTheme {
  if (typeof document !== "undefined") {
    const attr = document.documentElement.getAttribute("data-theme");
    if (isValidTheme(attr)) return attr;
  }
  if (typeof window !== "undefined") {
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (isValidTheme(saved)) return saved;
    } catch {
      // Ignore storage access errors.
    }
    if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) {
      return "dark";
    }
  }
  return "light";
}

let currentTheme: DaisyTheme = getInitialTheme();
const listeners = new Set<() => void>();

export function applyTheme(theme: DaisyTheme): void {
  if (!isValidTheme(theme)) return;
  currentTheme = theme;
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-theme", theme);
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage write errors.
    }
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): DaisyTheme {
  return currentTheme;
}

export function useTheme(): {
  theme: DaisyTheme;
  setTheme: (theme: DaisyTheme) => void;
  themes: readonly DaisyTheme[];
} {
  const theme = useSyncExternalStore<DaisyTheme>(subscribe, getSnapshot, () => "light");
  return {
    theme,
    setTheme: applyTheme,
    themes: DAISYUI_THEMES,
  };
}
