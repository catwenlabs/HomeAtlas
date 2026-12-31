import { describe, expect, it } from "vitest";

import { DAISYUI_THEMES, isValidTheme } from "../theme";

describe("daisyUI theme registry", () => {
  it("contains all 35 official built-in daisyUI v5 themes without duplicates", () => {
    expect(DAISYUI_THEMES).toHaveLength(35);
    expect(new Set(DAISYUI_THEMES).size).toBe(35);
  });

  it("validates official themes and rejects unknown values", () => {
    expect(isValidTheme("light")).toBe(true);
    expect(isValidTheme("dark")).toBe(true);
    expect(isValidTheme("caramellatte")).toBe(true);
    expect(isValidTheme("abyss")).toBe(true);
    expect(isValidTheme("silk")).toBe(true);
    expect(isValidTheme("nonexistent")).toBe(false);
    expect(isValidTheme(null)).toBe(false);
  });
});
