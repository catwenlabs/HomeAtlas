import catwenlabsPreset from "@catwenlabs/ui/tailwind-preset";

/** @type {import('tailwindcss').Config} */
export default {
  presets: [catwenlabsPreset],
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: "var(--ink-primary)",
        canvas: "var(--surface-canvas)",
        primary: catwenlabsPreset.theme.extend.colors.brand
      },
      boxShadow: {
        card: "var(--shadow-card)"
      }
    }
  },
  plugins: []
};
