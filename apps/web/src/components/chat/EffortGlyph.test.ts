import { describe, expect, it } from "vite-plus/test";

import { resolveEffortGlyph } from "./EffortGlyph";

const descriptor = (ids: ReadonlyArray<string>, promptInjectedValues?: ReadonlyArray<string>) => ({
  id: "effort",
  label: "Reasoning",
  type: "select" as const,
  options: ids.map((id) => ({ id, label: id[0]!.toUpperCase() + id.slice(1) })),
  ...(promptInjectedValues ? { promptInjectedValues } : {}),
});

describe("resolveEffortGlyph", () => {
  const claude = descriptor(
    ["low", "medium", "high", "xhigh", "max", "ultracode", "ultrathink"],
    ["ultrathink"],
  );

  const codex = descriptor(["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]);

  const fx = descriptor(["auto", "low", "medium", "high", "xhigh", "max"]);

  it("fills bars up to the current level and leaves workflow levels off the scale", () => {
    for (const model of [claude, codex, fx]) {
      expect(resolveEffortGlyph(model, "xhigh")).toEqual({
        count: model === codex ? 7 : 5,
        filled: 4,
        special: null,
        label: "Xhigh",
      });
    }
  });

  it("shows every Astra level as a distinct bar", () => {
    for (const [index, option] of codex.options.entries()) {
      expect(resolveEffortGlyph(codex, option.id)).toEqual({
        count: 7,
        filled: index + 1,
        special: null,
        label: option.label,
      });
    }
  });

  it("keeps unfilled bars and no word when no level is chosen, as on Pi", () => {
    const pi = descriptor(["off", "high"]);
    expect(resolveEffortGlyph(pi, null)).toEqual({
      count: 1,
      filled: 0,
      special: null,
      label: "",
    });
    const muse = descriptor(["minimal", "low", "medium", "high", "xhigh", "max"]);
    expect(resolveEffortGlyph(muse, null)).toEqual({
      count: 6,
      filled: 0,
      special: null,
      label: "",
    });
  });

  it("names Auto instead of filling a bar for it", () => {
    expect(resolveEffortGlyph(fx, "auto")).toEqual({
      count: 5,
      filled: 5,
      special: "Auto",
      label: "Auto",
    });
  });
});
